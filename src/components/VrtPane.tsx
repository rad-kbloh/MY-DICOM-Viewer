import { useCallback, useEffect, useRef, useState } from 'react';
import { Bone, Download, Pause, Play, RefreshCw, Rotate3d, Scissors, Undo2 } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import type { Volume } from '../viewer/volume';
import { VRT_PRESETS, VrtRenderer, defaultPresetFor, resolvePreset } from '../viewer/vrt';
import type { VrtPoint } from '../viewer/vrt';
import { VRT_DEFAULTS, loadVrtSettings, saveVrtSettings } from '../viewer/vrtSettings';
import { BONE_FILL_HU } from '../viewer/boneSegment';
import { Btn } from './ui';

type Pt = { x: number; y: number };
type Tool = 'rotate' | 'scissor';
type Shape = 'lasso' | 'rect';
type CutMode = 'inside' | 'outside';

const segBtn = (on: boolean) =>
  `flex items-center gap-1 px-2 py-0.5 text-[11px] ${on ? 'bg-[#3d8bfd] text-white' : 'bg-[#2a2f37] text-gray-200 hover:bg-[#3a4150]'}`;

const mipDefault = (v: Volume) => (v.unit === 'HU' ? { wl: 250, ww: 1000 } : { wl: (v.min + v.max) / 2, ww: Math.max(v.max - v.min, 1e-6) });

/**
 * The VRT pane of the merged MPR/VRT workspace.
 *
 * Renders the volume in a grid cell alongside the three MPR planes. It shares the volume
 * and the bone mask with the rest of the workspace: the MPR panes paint the mask with the
 * brush, and this pane applies the mask as a cut whenever the mask changes (bone.dirty).
 */
export default function VrtPane() {
  const vrt = useStore((s) => s.vrt)!;
  const studies = useStore((s) => s.studies);
  const bone = useStore((s) => s.bone);
  const vol = vrt.volume;

  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const rRef = useRef<VrtRenderer | null>(null);
  const painted = useRef(false);
  /** remembers the last mask we applied so a no-op dirty flag does not re-cut */
  const appliedSig = useRef('');

  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [spin, setSpin] = useState(false);
  const [tool, setTool] = useState<Tool>('rotate');
  const [shape, setShape] = useState<Shape>('lasso');
  const [cutMode, setCutMode] = useState<CutMode>('inside');
  const [depth, setDepth] = useState(100);
  const [cuts, setCuts] = useState(0);
  const [working, setWorking] = useState(false);
  const [boneApplied, setBoneApplied] = useState(false);

  const [cfg] = useState<typeof VRT_DEFAULTS>(loadVrtSettings);
  useEffect(() => saveVrtSettings(cfg), [cfg]);

  const [presetId, setPresetId] = useState('bone');
  const [points, setPoints] = useState<VrtPoint[]>([]);
  const [domain, setDomain] = useState({ lo: -1000, hi: 2000 });
  const [win, setWin] = useState({ wl: 500, ww: 3000 });
  const [mipWin, setMipWin] = useState({ wl: 250, ww: 1000 });
  const [edited, setEdited] = useState(false);

  const series = findSeries(studies, vrt.seriesUid);
  const meta = series?.images[0]?.inst.meta;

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

  useEffect(() => {
    if (!vol) return;
    choosePreset(defaultPresetFor(meta?.modality ?? '', vol.unit), vol);
    setMipWin(mipDefault(vol));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vol]);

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
    setCuts(0);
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
      g.lineWidth = 1.4;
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
      const mask = new Uint8Array(mw * mh);
      for (let y = 0; y < mh; y++) {
        const src = (mh - 1 - y) * mw;
        for (let x = 0; x < mw; x++) mask[y * mw + x] = data[(src + x) * 4 + 3];
      }
      setWorking(true);
      await new Promise((r) => setTimeout(r, 30));
      const o = opt.current;
      const removed = renderer.cut({ mask, mw, mh, mode: o.cutMode, depth: o.depth / 100 });
      renderer.render();
      setWorking(false);
      setCuts(renderer.cuts);
      if (removed < 0) useStore.getState().toast('Cut limit reached — undo or reset the cuts first', 'error');
      else if (removed === 0) useStore.getState().toast('Nothing to cut inside that region', 'info');
    };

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
      try { canvas.setPointerCapture(e.pointerId); } catch { /* */ }
      const p = local(e);
      pts.set(e.pointerId, p);
      if (pts.size === 2) {
        pinch = two();
        lasso = null; rect0 = null; gesture = null;
        clearOverlay();
        return;
      }
      last = p;
      const secondary = e.pointerType === 'mouse' && e.button !== 0;
      if (opt.current.tool === 'scissor' && !secondary) {
        gesture = 'cut';
        if (opt.current.shape === 'lasso') lasso = [p];
        else { rect0 = p; rectEnd = p; }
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
      lasso = null; rect0 = null; rectEnd = null;
      clearOverlay();
      if (shapePts) void applyCut(shapePts);
    };
    const cancel = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      gesture = null; lasso = null; rect0 = null; rectEnd = null;
      clearOverlay();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      renderer.zoom(Math.exp(e.deltaY * 0.0012));
      renderer.render();
    };
    const dbl = () => {
      // double-click toggles the VRT between the four-pane layout and a single full-view pane
      const st = useStore.getState();
      st.toggleMaximize('vrt');
    };
    const menu = (e: Event) => e.preventDefault();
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
      renderer.dispose();
      rRef.current = null;
      setReady(false);
    };
  }, [vol]);

  // ---------------------------------------------------------------- apply options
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

  // ---------------------------------------------------------------- apply the shared bone mask
  // The MPR panes paint the mask with the brush; whenever it changes, re-apply it as a
  // single 'Bone removal' cut in the renderer. The cut is replaced (not stacked) so the
  // VRT always reflects the current mask.
  const boneOn = !!bone?.mask && boneApplied;

  const applyBone = () => {
    const r = rRef.current;
    if (!r || !ready || !bone?.mask) return;
    // remove any previous bone cut so the new mask replaces it
    const prevId = r.hasCut('Bone removal');
    if (prevId > 0) r.removeCut(prevId);
    const removed = r.applyMask(bone.mask, 'Bone removal', BONE_FILL_HU);
    r.render();
    setCuts(r.cuts);
    if (removed < 0) useStore.getState().toast('Cut limit reached — reset the cuts to re-apply bone removal', 'error');
    else if (removed > 0) useStore.getState().toast(`Bone removed: ${removed.toLocaleString()} voxels`, 'success');
  };

  const removeBone = () => {
    const r = rRef.current;
    if (!r) return;
    const id = r.hasCut('Bone removal');
    if (id > 0) r.removeCut(id);
    r.render();
    setCuts(r.cuts);
  };

  // auto-re-apply when the mask changes (and bone removal is active)
  useEffect(() => {
    const r = rRef.current;
    if (!r || !ready || !bone?.mask || !boneOn) return;
    const sig = `${bone.mask.length}|${bone.info?.boneVoxels ?? 0}`;
    if (sig === appliedSig.current) return;
    // remove any previous bone cut so the new mask replaces it
    const prevId = r.hasCut('Bone removal');
    if (prevId > 0) r.removeCut(prevId);
    const removed = r.applyMask(bone.mask, 'Bone removal', BONE_FILL_HU);
    appliedSig.current = sig;
    r.render();
    setCuts(r.cuts);
    if (removed < 0) useStore.getState().toast('Cut limit reached — reset the cuts to re-apply bone removal', 'error');
  }, [bone?.mask, boneOn, ready]);

  // reset the applied flag when the volume changes (new segmentation needs a fresh apply)
  useEffect(() => { setBoneApplied(false); appliedSig.current = ''; }, [vol]);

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
  };
  const resetCuts = () => {
    const r = rRef.current;
    if (!r) return;
    r.resetCuts();
    appliedSig.current = '';
    r.render();
    setCuts(0);
  };

  const scissorCuts = cuts - (boneOn ? 1 : 0);

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      <div className="flex min-h-[28px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-black bg-[#2a2f37] px-2 py-1 text-[11px] text-gray-300">
        <span className="font-semibold text-white">VRT</span>
        <span className="max-w-[140px] truncate text-gray-400">{meta?.seriesDescription || series?.description || '3D'}</span>
        <div className="flex overflow-hidden rounded-sm border border-[#4a5260]">
          <button className={segBtn(!(tool === 'scissor'))} onClick={() => setTool('rotate')} aria-label="Rotate tool">
            <Rotate3d size={11} /> Rotate
          </button>
          <button className={segBtn(tool === 'scissor')} onClick={() => setTool('scissor')} disabled={!ready} aria-label="Scissor tool">
            <Scissors size={11} /> Scissor
          </button>
        </div>
        {tool === 'scissor' && (
          <>
            <div className="flex overflow-hidden rounded-sm border border-[#4a5260]">
              <button className={segBtn(shape === 'lasso')} onClick={() => setShape('lasso')} aria-label="Lasso">Lasso</button>
              <button className={segBtn(shape === 'rect')} onClick={() => setShape('rect')} aria-label="Rect">Rect</button>
            </div>
            <div className="flex overflow-hidden rounded-sm border border-[#4a5260]">
              <button className={segBtn(cutMode === 'inside')} onClick={() => setCutMode('inside')} aria-label="Cut inside">Inside</button>
              <button className={segBtn(cutMode === 'outside')} onClick={() => setCutMode('outside')} aria-label="Keep inside">Keep</button>
            </div>
            <label className="flex items-center gap-1">
              <input type="range" min={5} max={100} step={5} value={depth} disabled={cutMode === 'outside'} onChange={(e) => setDepth(+e.target.value)} className="w-16 accent-[#3d8bfd]" aria-label="Cut depth" />
              <span className="tabular-nums text-gray-100">{depth}%</span>
            </label>
          </>
        )}
        <div className="flex-1" />
        <Btn onClick={() => setSpin((v) => !v)} disabled={!ready || tool === 'scissor'} pressed={spin} ariaLabel="Spin" className={spin ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}>
          <span className="flex items-center gap-1">{spin ? <Pause size={11} /> : <Play size={11} />} Spin</span>
        </Btn>
        <Btn onClick={() => { rRef.current?.reset(); rRef.current?.render(); }} disabled={!ready} ariaLabel="Reset view">
          <RefreshCw size={11} />
        </Btn>
        <Btn onClick={saveSnapshot} disabled={!ready} ariaLabel="Save PNG">
          <Download size={11} />
        </Btn>
        {bone?.mask && (
          <Btn
            onClick={boneApplied ? removeBone : applyBone}
            disabled={!ready}
            pressed={boneApplied}
            ariaLabel={boneApplied ? 'Restore bone' : 'Remove bone'}
            title={boneApplied ? 'Restore the removed bone' : 'Apply the bone segmentation as a removal cut'}
            className={boneApplied ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}
          >
            <span className="flex items-center gap-1">
              <Bone size={11} /> {boneApplied ? 'Bone on' : 'Remove bone'}
            </span>
          </Btn>
        )}
      </div>
      <div className="relative min-h-0 flex-1 bg-[#0b0d10] p-[1px]">
        <div ref={hostRef} style={{ backgroundColor: cfg.background }} className="relative min-h-0 min-w-0 overflow-hidden outline outline-1 -outline-offset-1 outline-[#3d8bfd]/60">
          <canvas
            ref={canvasRef}
            data-vrt-canvas
            className={`block h-full w-full touch-none ${tool === 'scissor' ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
          />
          <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          {ready && (
            <div className="pointer-events-none absolute inset-0 select-none text-[10.5px] leading-[13px]" style={{ color: '#c8ccd4', textShadow: '0 1px 2px rgba(0,0,0,0.9)' }}>
              <div className="absolute left-1.5 top-1.5">
                {mode === 'mip' ? 'MIP' : `VRT: ${presetName}`} · {ortho ? 'parallel' : 'perspective'}
              </div>
              {boneOn && <div data-bone-overlay>Bone removed</div>}
              <div className="absolute bottom-1.5 left-1.5" style={{ opacity: 0.75 }}>
                {tool === 'scissor' ? 'draw a region · right-drag = rotate' : 'drag = rotate · wheel = zoom · dbl = maximise / restore'}
              </div>
              {vol && <div className="absolute bottom-1.5 right-1.5 text-right">{vol.cols}×{vol.rows}×{vol.depth}</div>}
            </div>
          )}
          {working && <div className="absolute left-1/2 top-2 -translate-x-1/2 rounded-sm border border-[#4a5260] bg-[#2a2f37]/95 px-2 py-0.5 text-[10.5px] text-gray-100">Cutting…</div>}
          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/85 p-4 text-center">
              <span className="text-[12px] text-amber-400">{error}</span>
            </div>
          )}
        </div>
      </div>
      {scissorCuts > 0 && (
        <div className="flex shrink-0 items-center gap-1.5 border-t border-black bg-[#2a2f37] px-2 py-0.5 text-[10.5px] text-gray-300">
          <Undo2 size={11} />
          <Btn onClick={undo} ariaLabel="Undo cut" className="!py-0 !text-[10.5px]">Undo</Btn>
          <span data-vrt-cuts={scissorCuts}>{scissorCuts} cut{scissorCuts > 1 ? 's' : ''}</span>
          <Btn onClick={resetCuts} ariaLabel="Reset cuts" className="!py-0 !text-[10.5px]">Reset</Btn>
        </div>
      )}
    </div>
  );
}
