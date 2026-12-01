import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bone, Download, Lasso, Pause, Play, RefreshCw, Rotate3d, Scissors, SlidersHorizontal, SquareDashed, Undo2 } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import type { Volume } from '../viewer/volume';
import { VRT_PRESETS, VrtRenderer, defaultPresetFor, resolvePreset, volumeHistogram } from '../viewer/vrt';
import type { VrtPoint } from '../viewer/vrt';
import { VRT_DEFAULTS, loadVrtSettings, saveVrtSettings } from '../viewer/vrtSettings';
import { BONE_FILL_HU, BoneCancelled, autoBoneThreshold, computeBoneMask } from '../viewer/boneRemoval';
import type { BoneInfo } from '../viewer/boneRemoval';
import type { VrtSettings } from '../viewer/vrtSettings';
import { Btn } from './ui';
import VrtPanel from './VrtPanel';

type Pt = { x: number; y: number };
type Tool = 'rotate' | 'scissor';
type Shape = 'lasso' | 'rect';
type CutMode = 'inside' | 'outside';

const segBtn = (on: boolean) => `flex items-center gap-1 px-2.5 py-0.5 text-[11.5px] ${on ? 'bg-[#3d8bfd] text-white' : 'bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'}`;
const sel = 'h-[24px] rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12px] text-gray-100 outline-none focus:border-[#3d8bfd]';

const mipDefault = (v: Volume) => (v.unit === 'HU' ? { wl: 250, ww: 1000 } : { wl: (v.min + v.max) / 2, ww: Math.max(v.max - v.min, 1e-6) });
const luminance = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};

/**
 * VRT workspace — the 3D counterpart of the MPR layout: a control bar on top, the rendered volume
 * in the middle and a docked settings panel (look-up table, shading, rendering, mouse) on the side.
 */
export default function VrtWorkspace() {
  const vrt = useStore((s) => s.vrt)!;
  const studies = useStore((s) => s.studies);
  const exit = useStore((s) => s.exitVrt);
  const series = findSeries(studies, vrt.seriesUid);
  const meta = series?.images[0]?.inst.meta;
  const vol = vrt.volume;

  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const rRef = useRef<VrtRenderer | null>(null);
  /** false until the user's settings have been applied, so the first frame is not drawn with the neutral look */
  const painted = useRef(false);

  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [spin, setSpin] = useState(false);
  const [tool, setTool] = useState<Tool>('rotate');
  const [shape, setShape] = useState<Shape>('lasso');
  const [cutMode, setCutMode] = useState<CutMode>('inside');
  const [depth, setDepth] = useState(100);
  const [cuts, setCuts] = useState(0);
  const [working, setWorking] = useState(false);
  // bone removal
  const [boneOn, setBoneOn] = useState(false);
  const [boneBusy, setBoneBusy] = useState<number | null>(null);
  const [boneInfo, setBoneInfo] = useState<BoneInfo | null>(null);
  const boneRun = useRef(0);
  const appliedKey = useRef('');

  // ---- persisted rendering options
  const [cfg, setCfg] = useState<VrtSettings>(loadVrtSettings);
  const patch = useCallback((p: Partial<VrtSettings>) => setCfg((c) => ({ ...c, ...p })), []);
  useEffect(() => saveVrtSettings(cfg), [cfg]);

  // ---- look-up table state: preset, editable curve, window
  const [presetId, setPresetId] = useState('bone');
  const [points, setPoints] = useState<VrtPoint[]>([]);
  const [domain, setDomain] = useState({ lo: -1000, hi: 2000 });
  const [win, setWin] = useState({ wl: 500, ww: 3000 });
  const [mipWin, setMipWin] = useState({ wl: 250, ww: 1000 });
  const [edited, setEdited] = useState(false);

  const choosePreset = useCallback(
    (id: string, v: Volume | null = vol) => {
      const p = VRT_PRESETS.find((x) => x.id === id) ?? VRT_PRESETS[0];
      const r = resolvePreset(p, v);
      setPresetId(p.id);
      setPoints(r.points);
      setDomain({ lo: r.lo, hi: r.hi });
      setWin({ wl: (r.lo + r.hi) / 2, ww: r.hi - r.lo });
      setEdited(false);
    },
    [vol]
  );

  // pick a sensible preset for the data as soon as the volume exists
  useEffect(() => {
    if (!vol) return;
    choosePreset(defaultPresetFor(meta?.modality ?? '', vol.unit), vol);
    setMipWin(mipDefault(vol));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol]);

  const hist = useMemo(() => (vol ? volumeHistogram(vol) : null), [vol]);

  // latest values for the long-lived pointer handlers
  const opt = useRef({ tool, shape, cutMode, depth, invert: cfg.invertMouse });
  opt.current = { tool, shape, cutMode, depth, invert: cfg.invertMouse };

  // ---------------------------------------------------------------- renderer lifecycle
  useEffect(() => {
    if (!vol || !canvasRef.current || !hostRef.current) return;
    const canvas = canvasRef.current;
    const host = hostRef.current;
    const overlay = overlayRef.current!;
    let renderer: VrtRenderer;
    try {
      renderer = new VrtRenderer(canvas, vol);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    rRef.current = renderer;
    painted.current = false;
    if (/[?&]debug\b/.test(window.location.search)) (window as unknown as Record<string, unknown>).__vrt = renderer;
    setCuts(0);
    setBoneOn(false);
    setBoneInfo(null);
    setBoneBusy(null);
    appliedKey.current = '';
    setReady(true);

    const fit = () => {
      const r = host.getBoundingClientRect();
      renderer.setSize(r.width, r.height);
      const dpr = window.devicePixelRatio || 1;
      overlay.width = Math.max(2, Math.round(r.width * dpr));
      overlay.height = Math.max(2, Math.round(r.height * dpr));
      if (painted.current) renderer.render();
    };
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    fit();

    // ---- scissors overlay
    const clearOverlay = () => overlay.getContext('2d')?.clearRect(0, 0, overlay.width, overlay.height);
    const drawOverlay = (pts: Pt[], kind: Shape) => {
      const g = overlay.getContext('2d')!;
      const dpr = window.devicePixelRatio || 1;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, overlay.width, overlay.height);
      if (pts.length < 2) return;
      g.beginPath();
      if (kind === 'rect') {
        const [a, b] = [pts[0], pts[pts.length - 1]];
        g.rect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      } else {
        g.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
        g.closePath();
      }
      g.fillStyle = opt.current.cutMode === 'inside' ? 'rgba(255,90,90,0.16)' : 'rgba(80,200,120,0.16)';
      g.fill();
      g.setLineDash([6, 4]);
      g.lineWidth = 1.6;
      g.strokeStyle = '#ffe27a';
      g.stroke();
    };

    const applyCut = async (pts: Pt[]) => {
      const W = host.getBoundingClientRect().width;
      const H = host.getBoundingClientRect().height;
      const mw = Math.max(2, Math.round(W / 2));
      const mh = Math.max(2, Math.round(H / 2));
      const c = document.createElement('canvas');
      c.width = mw;
      c.height = mh;
      const g = c.getContext('2d', { willReadFrequently: true })!;
      g.fillStyle = '#fff';
      g.beginPath();
      pts.forEach((p, i) => (i ? g.lineTo((p.x * mw) / W, (p.y * mh) / H) : g.moveTo((p.x * mw) / W, (p.y * mh) / H)));
      g.closePath();
      g.fill();
      const data = g.getImageData(0, 0, mw, mh).data;
      // GL orientation: row 0 is the bottom of the view
      const mask = new Uint8Array(mw * mh);
      for (let y = 0; y < mh; y++) {
        const src = (mh - 1 - y) * mw;
        for (let x = 0; x < mw; x++) mask[y * mw + x] = data[(src + x) * 4 + 3];
      }
      setWorking(true);
      await new Promise((r) => setTimeout(r, 30)); // let the "Cutting…" label paint
      const o = opt.current;
      const removed = renderer.cut({ mask, mw, mh, mode: o.cutMode, depth: o.depth / 100 });
      renderer.render();
      setWorking(false);
      setCuts(renderer.cuts);
      setBoneOn(renderer.hasCut('Bone removal') > 0);
      const st = useStore.getState();
      if (removed < 0) st.toast('Cut limit reached — undo or reset the cuts first', 'error');
      else if (removed === 0) st.toast('Nothing to cut inside that region', 'info');
    };

    // ---- pointer handling: rotate / pinch-zoom / scissors
    const pts = new Map<number, Pt>();
    let gesture: 'rotate' | 'cut' | null = null;
    let lasso: Pt[] | null = null;
    let rect0: Pt | null = null;
    let rectEnd: Pt | null = null;
    let last: Pt = { x: 0, y: 0 };
    let pinch = 0;
    const local = (e: PointerEvent): Pt => {
      const r = canvas.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const two = () => {
      const [a, b] = [...pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y) || 1;
    };
    const down = (e: PointerEvent) => {
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        /* capture is only a convenience (synthetic / already released pointers) */
      }
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        pinch = two();
        lasso = null;
        rect0 = null;
        gesture = null;
        clearOverlay();
        return;
      }
      last = p;
      // the scissors draw with the primary button; right / middle drags always rotate
      const secondary = e.pointerType === 'mouse' && e.button !== 0;
      if (opt.current.tool === 'scissor' && !secondary) {
        gesture = 'cut';
        if (opt.current.shape === 'lasso') lasso = [p];
        else {
          rect0 = p;
          rectEnd = p;
        }
      } else gesture = 'rotate';
    };
    const move = (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        const d = two();
        renderer.zoom(pinch / d);
        pinch = d;
        renderer.render();
        return;
      }
      if (gesture === 'cut') {
        if (lasso) {
          const l = lasso[lasso.length - 1];
          if (Math.hypot(p.x - l.x, p.y - l.y) > 2) lasso.push(p);
          drawOverlay(lasso, 'lasso');
        } else if (rect0) {
          rectEnd = p;
          drawOverlay([rect0, p], 'rect');
        }
      } else if (gesture === 'rotate') {
        // inverted (default): the volume follows the cursor; otherwise the camera orbits
        const s = opt.current.invert ? -1 : 1;
        renderer.rotate(s * (p.x - last.x) * 0.008, -s * (p.y - last.y) * 0.008);
        last = p;
        renderer.render();
      }
    };
    const up = (e: PointerEvent) => {
      const wasTwo = pts.size === 2;
      pts.delete(e.pointerId);
      if (wasTwo) {
        const rest = [...pts.values()][0];
        if (rest) last = rest;
        return;
      }
      const g = gesture;
      gesture = null;
      if (g !== 'cut') return;
      let shapePts: Pt[] | null = null;
      if (lasso && lasso.length >= 3) shapePts = lasso;
      else if (rect0 && rectEnd && Math.abs(rectEnd.x - rect0.x) > 4 && Math.abs(rectEnd.y - rect0.y) > 4) {
        shapePts = [rect0, { x: rectEnd.x, y: rect0.y }, rectEnd, { x: rect0.x, y: rectEnd.y }];
      }
      lasso = null;
      rect0 = null;
      rectEnd = null;
      clearOverlay();
      if (shapePts) void applyCut(shapePts);
    };
    const cancel = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      gesture = null;
      lasso = null;
      rect0 = null;
      rectEnd = null;
      clearOverlay();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      renderer.zoom(Math.exp(e.deltaY * 0.0012));
      renderer.render();
    };
    const dbl = () => {
      renderer.reset();
      renderer.render();
    };
    const menu = (e: Event) => e.preventDefault(); // right-drag rotates, so no context menu
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('dblclick', dbl);
    canvas.addEventListener('contextmenu', menu);

    return () => {
      ro.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', cancel);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('dblclick', dbl);
      canvas.removeEventListener('contextmenu', menu);
      boneRun.current++;
      renderer.dispose();
      rRef.current = null;
      setReady(false);
    };
  }, [vol]);

  // ---------------------------------------------------------------- apply every option to the renderer
  const { opacity, mode, ortho, shading, ambient, diffuse, specular, specPower, steps } = cfg;
  useEffect(() => {
    const r = rRef.current;
    if (!r || !ready || !points.length) return;
    r.setTransfer(points, domain.lo, domain.hi, opacity);
    r.setWindow(win.wl, win.ww);
    r.setMipWindow(mipWin.wl, mipWin.ww);
    r.mode = mode;
    r.ortho = ortho;
    r.shading = shading;
    r.ambient = ambient;
    r.diffuse = diffuse;
    r.specular = specular;
    r.specPower = specPower;
    r.steps = steps;
    painted.current = true;
    r.render();
  }, [ready, points, domain, win, mipWin, opacity, mode, ortho, shading, ambient, diffuse, specular, specPower, steps]);

  // cutting is defined against the current camera, so never spin while the scissors are armed
  useEffect(() => {
    if (tool === 'scissor') setSpin(false);
  }, [tool]);

  useEffect(() => {
    if (!spin || !ready) return;
    let raf = 0;
    const tick = () => {
      const r = rRef.current;
      if (!r) return;
      r.rotate(0.012, 0);
      r.render();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spin, ready]);

  // ---------------------------------------------------------------- actions
  const presetName = edited ? 'Custom' : (VRT_PRESETS.find((p) => p.id === presetId)?.name ?? '');

  const saveSnapshot = () => {
    const r = rRef.current;
    const c = canvasRef.current;
    if (!r || !c) return;
    r.render();
    const t = document.createElement('canvas');
    t.width = c.width;
    t.height = c.height;
    const g = t.getContext('2d')!;
    g.fillStyle = cfg.background;
    g.fillRect(0, 0, t.width, t.height);
    g.drawImage(c, 0, 0);
    const a = document.createElement('a');
    a.href = t.toDataURL('image/png');
    a.download = `VRT_${presetId}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const undo = () => {
    const r = rRef.current;
    if (!r) return;
    r.undoCut();
    r.render();
    setCuts(r.cuts);
    syncBone(r);
  };
  const resetCuts = () => {
    const r = rRef.current;
    if (!r) return;
    r.resetCuts();
    r.render();
    setCuts(0);
    syncBone(r);
  };
  const resetCurve = () => {
    if (!vol) return;
    const p = VRT_PRESETS.find((x) => x.id === presetId) ?? VRT_PRESETS[0];
    const r = resolvePreset(p, vol);
    setPoints(r.points);
    setDomain({ lo: r.lo, hi: r.hi });
    setEdited(false);
  };
  const resetWindow = () => setWin({ wl: (domain.lo + domain.hi) / 2, ww: domain.hi - domain.lo });
  const resetAll = () => {
    if (!vol) return;
    setCfg((c) => ({ ...VRT_DEFAULTS, panel: c.panel }));
    choosePreset(defaultPresetFor(meta?.modality ?? '', vol.unit), vol);
    setMipWin(mipDefault(vol));
  };

  // ---------------------------------------------------------------- bone removal
  const isCT = !!vol && vol.unit === 'HU';
  const autoT = useMemo(() => (vol && isCT ? autoBoneThreshold(vol) : 300), [vol, isCT]);
  const boneT = cfg.boneAuto ? autoT : cfg.boneThreshold;
  const boneMaxT = vol ? Math.max(400, Math.min(2500, Math.round(vol.max / 5) * 5)) : 2000;
  const boneKey = `${boneT}|${cfg.boneMargin}|${cfg.boneMinSize}`;

  const syncBone = (r: VrtRenderer) => {
    const on = r.hasCut('Bone removal') > 0;
    setBoneOn(on);
    if (!on) {
      setBoneInfo(null);
      appliedKey.current = '';
    }
  };

  const runBone = async () => {
    const r = rRef.current;
    if (!r || !vol || !isCT) return;
    const id = ++boneRun.current;
    const key = boneKey;
    setBoneBusy(0);
    const toast = useStore.getState().toast;
    try {
      const res = await computeBoneMask(
        vol,
        { threshold: boneT, margin: cfg.boneMargin, minSize: cfg.boneMinSize },
        { onProgress: (p) => boneRun.current === id && setBoneBusy(p), isCancelled: () => boneRun.current !== id }
      );
      if (boneRun.current !== id || rRef.current !== r) return;
      const old = r.hasCut('Bone removal');
      if (old) r.removeCut(old);
      setBoneInfo(res.info);
      appliedKey.current = key;
      if (res.info.boneVoxels === 0) {
        r.render();
        setCuts(r.cuts);
        setBoneOn(false);
        toast(`No bone found at ${Math.round(boneT)} HU or above — lower the threshold`, 'info');
        return;
      }
      const removed = r.applyMask(res.mask, 'Bone removal', BONE_FILL_HU);
      r.render();
      setCuts(r.cuts);
      setBoneOn(r.hasCut('Bone removal') > 0);
      if (removed < 0) toast('Cut limit reached — undo or reset some cuts first', 'error');
      else toast(`Bone removed — ${res.info.percent.toFixed(1)} % of the volume (${(res.info.ms / 1000).toFixed(1)} s)`, 'success');
    } catch (e) {
      if (!(e instanceof BoneCancelled)) toast(`Bone removal failed: ${(e as Error).message}`, 'error');
    } finally {
      if (boneRun.current === id) setBoneBusy(null);
    }
  };
  const runBoneRef = useRef(runBone);
  runBoneRef.current = runBone;

  const restoreBone = () => {
    const r = rRef.current;
    if (!r) return;
    boneRun.current++;
    setBoneBusy(null);
    const id = r.hasCut('Bone removal');
    if (id) {
      r.removeCut(id);
      r.render();
    }
    setCuts(r.cuts);
    setBoneOn(false);
    setBoneInfo(null);
    appliedKey.current = '';
  };
  const toggleBone = () => (boneOn ? restoreBone() : void runBone());

  // changing a bone setting while the bone is removed re-applies it (debounced)
  useEffect(() => {
    if (!boneOn || appliedKey.current === boneKey) return;
    const t = setTimeout(() => void runBoneRef.current(), 450);
    return () => clearTimeout(t);
  }, [boneKey, boneOn]);

  const scissors = tool === 'scissor';
  const scissorCuts = cuts - (boneOn ? 1 : 0);
  const inkDark = luminance(cfg.background) > 0.55;
  const ink = inkDark ? '#1b1b1b' : '#f4eab4';
  const inkShadow = inkDark ? '0 0 3px #fff, 0 0 3px #fff' : '0 0 3px #000, 0 0 3px #000';

  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-vrt>
      {/* ───────────── control bar (same look as the MPR bar) ─────────────
          Two fixed rows so the 3D view never changes size when the tool changes:
          row 1 = look + actions, row 2 = 3D tool, scissors options, undo. */}
      <div className="touch-bar shrink-0 border-b border-black bg-[#2a2f37] text-[12px] text-gray-300">
        <div className="flex min-h-[40px] flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-1">
          <span className="font-semibold text-white">VRT</span>
          <span className="max-w-[200px] truncate text-gray-400">{meta?.seriesDescription || series?.description || 'Series'}</span>
          <div className="hidden h-5 w-px bg-[#3b424d] sm:block" />

          <label className="flex items-center gap-1.5">
            Preset
            <select className={sel} value={edited ? 'custom' : presetId} onChange={(e) => e.target.value !== 'custom' && choosePreset(e.target.value)} disabled={!ready} aria-label="Transfer function">
              {VRT_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              {edited && <option value="custom">Custom (edited)</option>}
            </select>
          </label>

          <div className="flex-1" />
          <Btn onClick={() => patch({ panel: !cfg.panel })} pressed={cfg.panel} ariaLabel="Toggle VRT settings" title="Show / hide the rendering settings (look-up table, shading, rendering, mouse)">
            <span className="flex items-center gap-1">
              <SlidersHorizontal size={13} /> Settings
            </span>
          </Btn>
          <Btn onClick={() => setSpin((v) => !v)} disabled={!ready || scissors} ariaLabel="Spin" pressed={spin} title="Auto-rotate the volume">
            <span className="flex items-center gap-1">
              {spin ? <Pause size={13} /> : <Play size={13} />} Spin
            </span>
          </Btn>
          <Btn
            onClick={() => {
              rRef.current?.reset();
              rRef.current?.render();
            }}
            disabled={!ready}
            ariaLabel="Reset view"
            title="Reset the camera (double-click also works)"
          >
            <span className="flex items-center gap-1">
              <RefreshCw size={13} /> Reset view
            </span>
          </Btn>
          <Btn onClick={saveSnapshot} disabled={!ready} ariaLabel="Save PNG" title="Save the 3D view as a PNG">
            <span className="flex items-center gap-1">
              <Download size={13} /> PNG
            </span>
          </Btn>
          <Btn onClick={exit} primary ariaLabel="Exit VRT" title="Back to the viewports (Shift+V)">
            Exit VRT
          </Btn>
        </div>

        <div className="flex min-h-[40px] flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-[#353b45] px-3 py-1">
          {/* mouse tool: rotate the volume or cut it */}
          <div className="flex overflow-hidden rounded-sm border border-[#4a5260]" role="group" aria-label="3D tool">
            <button className={segBtn(!scissors)} onClick={() => setTool('rotate')} aria-pressed={!scissors} aria-label="Rotate tool" title="Drag to rotate the volume">
              <Rotate3d size={13} /> Rotate
            </button>
            <button className={segBtn(scissors)} onClick={() => setTool('scissor')} disabled={!ready} aria-pressed={scissors} aria-label="Scissor tool" title="Draw a region to cut structures away (right / middle drag still rotates)">
              <Scissors size={13} /> Scissor
            </button>
          </div>

          {scissors ? (
            <>
              <div className="flex overflow-hidden rounded-sm border border-[#4a5260]" role="group" aria-label="Scissor shape">
                <button className={segBtn(shape === 'lasso')} onClick={() => setShape('lasso')} aria-pressed={shape === 'lasso'} aria-label="Lasso" title="Freehand outline">
                  <Lasso size={13} /> Lasso
                </button>
                <button className={segBtn(shape === 'rect')} onClick={() => setShape('rect')} aria-pressed={shape === 'rect'} aria-label="Rectangle" title="Rectangular region">
                  <SquareDashed size={13} /> Rect
                </button>
              </div>
              <div className="flex overflow-hidden rounded-sm border border-[#4a5260]" role="group" aria-label="Scissor mode">
                <button className={segBtn(cutMode === 'inside')} onClick={() => setCutMode('inside')} aria-pressed={cutMode === 'inside'} aria-label="Cut inside" title="Remove everything inside the region">
                  Cut inside
                </button>
                <button className={segBtn(cutMode === 'outside')} onClick={() => setCutMode('outside')} aria-pressed={cutMode === 'outside'} aria-label="Keep inside" title="Keep only what is inside the region">
                  Keep inside
                </button>
              </div>
              <label className={`flex items-center gap-1.5 ${cutMode === 'outside' ? 'opacity-40' : ''}`} title="How deep a 'cut inside' reaches, measured from the viewer. 100% cuts all the way through.">
                Depth
                <input type="range" min={5} max={100} step={5} value={depth} disabled={cutMode === 'outside'} onChange={(e) => setDepth(+e.target.value)} className="w-24 accent-[#3d8bfd]" aria-label="Cut depth" />
                <span className="w-9 tabular-nums text-gray-100">{depth}%</span>
              </label>
            </>
          ) : (
            <span className="hidden text-[11.5px] text-gray-500 md:inline">Drag to rotate · Scissor cuts structures away · Remove bone strips the skeleton</span>
          )}

          <div className="flex-1" />
          <Btn
            onClick={toggleBone}
            disabled={!ready || !isCT || boneBusy !== null}
            pressed={boneOn}
            ariaLabel="Bone removal"
            title={isCT ? 'Smart bone removal — strips the skeleton and keeps contrast-filled vessels (settings: Bone removal)' : 'Bone removal needs a CT series in Hounsfield units'}
            className={boneOn ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}
          >
            <span className="flex items-center gap-1" data-bone-label>
              <Bone size={13} /> {boneBusy !== null ? `Analysing ${Math.round(boneBusy * 100)} %` : boneOn ? 'Restore bone' : 'Remove bone'}
            </span>
          </Btn>
          {scissorCuts > 0 && (
            <span className="rounded-sm bg-[#4a5260] px-1.5 py-[1px] text-[11px] text-white" data-vrt-cuts={scissorCuts}>
              {scissorCuts} cut{scissorCuts > 1 ? 's' : ''}
            </span>
          )}
          <Btn onClick={undo} disabled={!cuts} ariaLabel="Undo cut" title="Undo the last cut">
            <span className="flex items-center gap-1">
              <Undo2 size={13} /> Undo
            </span>
          </Btn>
          <Btn onClick={resetCuts} disabled={!cuts} ariaLabel="Reset cuts" title="Restore everything that was cut away">
            Reset cuts
          </Btn>
        </div>
      </div>

      {/* ───────────── 3D view + settings panel ───────────── */}
      <div className="relative flex min-h-0 flex-1 bg-[#0b0d10] p-[2px]">
        <div ref={hostRef} style={{ backgroundColor: cfg.background }} className="relative min-w-0 flex-1 overflow-hidden outline outline-1 -outline-offset-1 outline-[#3d8bfd]/70">
          <canvas ref={canvasRef} data-vrt-canvas className={`block h-full w-full touch-none ${scissors ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`} />
          <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 h-full w-full" />

          {/* text overlay, styled like the MPR panes */}
          {ready && (
            <div className="pointer-events-none absolute inset-0 select-none text-[12px] leading-[15px]" style={{ color: ink, textShadow: inkShadow }}>
              <div className="absolute left-2 top-2">
                {meta?.patientName && <div>{meta.patientName}</div>}
                {meta?.patientId && <div>ID: {meta.patientId}</div>}
              </div>
              <div className="absolute right-2 top-2 text-right">
                <div>{meta?.studyDescription}</div>
                <div>{meta?.seriesDescription}</div>
              </div>
              <div className="absolute bottom-2 left-2">
                <div>
                  {mode === 'mip' ? 'MIP' : `VRT: ${presetName}`} · {ortho ? 'parallel' : 'perspective'}
                </div>
                {boneOn && <div data-bone-overlay>Bone removed</div>}
                <div style={{ opacity: 0.75 }}>
                  {scissors ? `scissors: ${shape === 'lasso' ? 'draw an outline' : 'drag a rectangle'} to ${cutMode === 'inside' ? 'cut it away' : 'keep only that'} · right-drag = rotate` : 'drag = rotate · wheel / pinch = zoom · double-click = reset'}
                </div>
              </div>
              {vol && (
                <div className="absolute bottom-2 right-2 text-right">
                  <div>
                    {vol.cols} × {vol.rows} × {vol.depth}
                  </div>
                  <div>{cuts ? `${cuts} cut${cuts > 1 ? 's' : ''} applied` : ''}</div>
                </div>
              )}
            </div>
          )}

          {boneBusy !== null && <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-sm border border-[#4a5260] bg-[#2a2f37]/95 px-3 py-1 text-[12px] text-gray-100">Removing bone… {Math.round(boneBusy * 100)} %</div>}
          {working && <div className="absolute left-1/2 top-3 -translate-x-1/2 rounded-sm border border-[#4a5260] bg-[#2a2f37]/95 px-3 py-1 text-[12px] text-gray-100">Cutting…</div>}

          {vrt.status === 'loading' && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 text-gray-300">
              <div className="text-sm">Building volume…</div>
              <div className="h-1.5 w-64 overflow-hidden rounded bg-[#2a2f37]">
                <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round(vrt.progress * 100)}%` }} />
              </div>
            </div>
          )}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/85 p-6 text-center">
              <span className="text-[13px] text-amber-400">{error}</span>
              <span className="text-[11.5px] text-gray-500">VRT needs WebGL2 and a series with ≥ 3 slices and image position / orientation.</span>
            </div>
          )}
        </div>

        {vol && cfg.panel && (
          <VrtPanel
            vol={vol}
            cfg={cfg}
            patch={patch}
            presetId={presetId}
            edited={edited}
            onPreset={(id) => choosePreset(id)}
            points={points.length ? points : resolvePreset(VRT_PRESETS[0], vol).points}
            onPoints={(p) => {
              setPoints(p);
              setEdited(true);
            }}
            onResetCurve={resetCurve}
            domain={domain}
            win={win}
            onWin={setWin}
            onResetWin={resetWindow}
            mipWin={mipWin}
            onMipWin={setMipWin}
            hist={hist}
            onResetAll={resetAll}
            bone={{ supported: isCT, on: boneOn, busy: boneBusy, info: boneInfo, autoT, threshold: boneT, maxT: boneMaxT }}
            onBoneToggle={toggleBone}
            onClose={() => patch({ panel: false })}
          />
        )}
      </div>
    </div>
  );
}
