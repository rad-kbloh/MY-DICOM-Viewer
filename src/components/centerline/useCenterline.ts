import { useEffect, useRef, useState } from 'react';
import type { V3 } from '../../dicom/types';
import { findSeries } from '../../dicom/library';
import { phantomSeeds } from '../../dicom/phantom';
import { useStore } from '../../state/store';
import type { Cursor, Plane, Volume } from '../../viewer/volume';
import { clamp } from '../../viewer/math';
import { distance, station, toMm, toVoxel } from '../../viewer/centerline/geometry';
import { trackCenterline, trimTrace, type Trace } from '../../viewer/centerline/analysis';
import { DEFAULT_TRACKING } from '../../viewer/centerline/lumen';

export type Mode = 'navigate' | 'seed' | 'end';
export type PaneId = Plane | 'model' | 'section' | 'cpr';
export interface Branch extends Trace {
  id: number;
  color: string;
  visible: boolean;
}
interface Session {
  branches: Branch[];
  nextId: number;
  activeId: number;
  index: number;
}
const COLORS = ['#ffd438', '#ff7478', '#56d5ff', '#74ed9c', '#c29aff', '#ffae55'];
const empty: Session = { branches: [], nextId: 1, activeId: 0, index: 0 };
// Keep edits when revisiting the *same* cached volume, never in localStorage.
const sessions = new WeakMap<Volume, Session>();

export function useCenterline(vol: Volume, initial: Cursor) {
  const [session, setSession] = useState(() => sessions.get(vol) ?? empty);
  const [undo, setUndo] = useState<Session | null>(null);
  const { activeId, branches, index } = session;
  const active = branches.find((b) => b.id === activeId);
  const point = active?.points[index];
  const [free, setFree] = useState<Cursor | null>(null);
  const cursor = free ?? (point ? toVoxel(vol, point.p) : initial);
  const [mode, changeMode] = useState<Mode>(active ? 'navigate' : 'seed');
  const [options, setOptions] = useState(active?.options ?? DEFAULT_TRACKING);
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  const [panel, setPanel] = useState(() => window.innerWidth >= 980);
  const [max, setMax] = useState<PaneId | null>(null);
  const [wl, setWL] = useState({ ww: 600, wc: 200 });
  const [rotation, setRotation] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const exit = useStore((s) => s.exitCenterline);
  const invertWheel = useStore((s) => s.settings.invertWheel);
  const instance = useStore((s) => findSeries(s.studies, vol.seriesUid)?.images[0]?.inst);
  const examples = instance && phantomSeeds.get(instance);

  function setMode(next: Mode) {
    if (next !== 'navigate' && (max === 'model' || max === 'section' || max === 'cpr')) setMax(null);
    setError(null);
    changeMode(next);
  }
  function commit(next: Session, edit = false) {
    if (edit) setUndo(session);
    sessions.set(vol, next);
    setSession(next);
  }

  function focus(b: Branch, i = station(b.points, b.stats.length / 2)) {
    commit({ ...session, activeId: b.id, index: i });
    if (activeId !== b.id) setOptions(b.options);
    focusMode();
  }
  function seek(mm: number) {
    if (active) focus(active, station(active.points, mm));
  }
  function advance(delta: number) {
    if (point) seek(point.s + delta);
  }
  function toggleMax(pane: PaneId) {
    setMax((old) => old === pane ? null : pane);
  }

  async function run(inputs: { seed: V3; end: V3 | null }[], replace?: Branch) {
    if (job.current) return;
    const task = new AbortController();
    job.current = task;
    setBusy(true);
    setError(null);
    try {
      let { nextId } = session;
      const list = [...branches];
      const replaceAt = replace ? branches.indexOf(replace) : -1;
      for (const { seed, end } of inputs) {
        const trace = await trackCenterline(vol, seed, end, options, task.signal);
        if (task.signal.aborted) return;
        const id = replace?.id ?? nextId++;
        const b = { ...trace, id, visible: true, color: COLORS[(id - 1) % COLORS.length] };
        if (replaceAt >= 0) list[replaceAt] = b;
        else list.push(b);
      }
      const b = list[replaceAt >= 0 ? replaceAt : list.length - 1];
      // Keep a new seed in view, or stay near the last inspected location on re-track.
      const target = replace && point ? point.p : b.seed;
      const selected = inputs === examples ? station(b.points, b.stats.length * 0.45) :
        b.points.reduce((i, pt, j) => distance(pt.p, target) < distance(b.points[i].p, target) ? j : i, 0);
      commit({ branches: list, nextId, activeId: b.id, index: selected }, inputs !== examples);
      focusMode();
    } catch (error) {
      if (!task.signal.aborted) setError((error as Error).message);
    } finally {
      if (job.current === task) { job.current = null; setBusy(false); }
    }
  }
  function pick(c: Cursor) {
    if (mode === 'seed') void run([{ seed: toMm(vol, c), end: null }]);
    else if (mode === 'end' && active) void run([{ seed: active.seed, end: toMm(vol, c) }], active);
    else setFree(c);
  }
  function retrack(both = false) {
    if (active) void run([{ seed: active.seed, end: both ? null : active.end }], active);
  }
  function trim(side: 'before' | 'after') {
    if (!active) return;
    try {
      const b = { ...active, ...trimTrace(active, index, side) };
      commit({ ...session, branches: branches.map((x) => x === active ? b : x), index: side === 'before' ? 0 : index }, true);
      focusMode();
    } catch (e) { setError((e as Error).message); }
  }
  function focusMode() {
    setMode('navigate');
    setFree(null);
  }
  function remove(b: Branch) {
    const list = branches.filter((x) => x !== b);
    const next = active === b ? list[0] : active;
    commit({ ...session, branches: list, activeId: next?.id ?? 0, index: active === b ? 0 : index }, true);
    if (active === b) {
      if (next) { focusMode(); setOptions(next.options); }
      else { setFree(cursor); setMode('seed'); setMax(null); }
    }
  }
  function toggle(b: Branch) {
    commit({ ...session, branches: branches.map((x) => x === b ? { ...x, visible: !b.visible } : x) });
  }
  function restore() {
    if (!undo) return;
    commit(undo);
    setUndo(null);
    setOptions(undo.branches.find((b) => b.id === undo.activeId)?.options ?? DEFAULT_TRACKING);
    focusMode();
    if (!undo.branches.length) { setMax(null); setMode('seed'); }
  }

  useEffect(() => {
    if (examples && !sessions.has(vol)) void run(examples);
    return () => { job.current?.abort(); job.current = null; };
  }, [vol, examples]);

  useEffect(() => {
    const wide = window.matchMedia('(min-width: 980px)');
    const resize = () => setPanel(wide.matches);
    wide.addEventListener('change', resize);
    return () => wide.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        if (job.current) job.current.abort();
        else if (error) setError(null);
        else if (max) setMax(null);
        else if (mode !== 'navigate') setMode('navigate');
        else if (panel && window.innerWidth < 980) setPanel(false);
        else exit();
        return;
      }
      if (k === 'c' && e.shiftKey) return exit();
      if (busy || (e.target as HTMLElement)?.matches('input:not([aria-label="Position along centerline"]), select, textarea')) return;
      const step = e.shiftKey ? 10 : 1;
      if (k === 'arrowleft' || k === 'arrowright') advance(k === 'arrowleft' ? -step : step);
      else if (k === 'home') seek(0);
      else if (k === 'end' && active) seek(active.stats.length);
      else if (k === 'arrowup' || k === 'arrowdown') setFree({ ...cursor, k: clamp(Math.round(cursor.k) + (k === 'arrowup' ? -step : step), 0, vol.depth - 1) });
      else if (k === 'n') setMode('navigate');
      else if (k === 's') setMode('seed');
      else if (k === 'e' && active) setMode('end');
      else if (k === 'enter' && mode !== 'navigate' && !(e.target instanceof HTMLButtonElement)) pick(cursor);
      else return;
      e.preventDefault();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return {
    vol, branches, active, point, cursor, mode, setMode, free, setFree, focus, seek, advance, pick,
    retrack, trim, remove, toggle, restore, canUndo: !!undo, busy, cancel: () => job.current?.abort(), exit,
    options, setOptions, wl, setWL, panel, setPanel, rotation, setRotation, max, toggleMax, invertWheel,
    example: !!examples, error, clearError: () => setError(null),
  };
}
export type Workspace = ReturnType<typeof useCenterline>;
