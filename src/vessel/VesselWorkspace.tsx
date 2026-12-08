/**
 * VesselWorkspace — 3mensio-style vessel analysis, mounted inside the viewer window.
 *
 * Nothing here touches the viewer's stores: the workspace is mounted by the viewer's
 * ViewportGrid as a sibling of MPR / VRT and it reads the MPR volume through bridge.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, CircleDot, Download, FileText, GitBranch, Loader2, MousePointerClick, Play, Ruler, Sparkles, X, ZoomIn } from 'lucide-react';
import { useVessel, autoZones } from './session';
import { listSeries, loadVVol, seriesByUid, defaultSeries, toast } from './bridge';
import { segmentVolume } from './segmentation';
import { measureSection, sectionImage, cprImage } from './section';
import { suggestSeeds, traceCenterline, srcToSegVox } from './centerline';
import { detectBranches } from './branches';
import { analyse } from './analysis';
import { buildReport, reportHtml, diameterChartSvg, clockSvg, reportJson } from './report';
import { buildVesselMesh, VesselScene, sceneFrame } from './scene';
import type { SceneLine } from './scene';
import { maskToStl } from './stl';
import { generateVesselDemoVol, vesselDemoPatient } from './demo';
import type { V3, CenterlinePoint } from './types';
import { clockOf, vadd, vmul, vnorm, vsub } from './geometry';
import { Btn } from '../components/ui';
import SegmentationPanel from './panels/SegmentationPanel';
import CentrelinePanel from './panels/CentrelinePanel';
import AnalysisPanel from './panels/AnalysisPanel';
import StentPanel from './panels/StentPanel';
import ReportPanel from './panels/ReportPanel';
import CprStrip from './panels/CprStrip';

// debug handles used by tests/vessel.test.mjs (the viewer exposes __store / __vrt the same way)
declare global {
  interface Window {
    __vessel?: typeof useVessel;
  }
}
if (typeof window !== 'undefined') window.__vessel = useVessel;

const tabBtn = (on: boolean) =>
  `flex items-center gap-1.5 rounded-sm px-2.5 py-1 text-[12px] ${on ? 'bg-[#3d8bfd] text-white' : 'text-gray-300 hover:bg-[#363c46]'}`;

// ------------------------------------------------------------------------------------- small UI

// ------------------------------------------------------------------------------------- workspace

export default function VesselWorkspace() {
  const S = useVessel();
  const seriesOptions = useMemo(() => listSeries(), [S.open, S.vol === null]);
  const [demoLoading, setDemoLoading] = useState(false);
  const [cursorArc, setCursorArc] = useState(0);
  const [win, setWin] = useState({ wc: 320, ww: 700 });
  const [showOverlay, setShowOverlay] = useState(true);
  const [showOuter, setShowOuter] = useState(true);
  const [cprScale, setCprScale] = useState(1);
  const [progress, setProgress] = useState<{ text: string; p: number } | null>(null);
  const [clProgress, setClProgress] = useState(0);
  const [sceneReady, setSceneReady] = useState(false);
  const [noWebgl, setNoWebgl] = useState(false);
  const sceneRef = useRef<VesselScene | null>(null);
  const [showBranchCpr, setShowBranchCpr] = useState(false);

  const vol = S.vol;
  const seg = S.seg;
  const cl = S.cl;
  const branches = S.branches;
  const analysis = S.analysis;

  // ---------------------------------------------------------------- default series choice
  useEffect(() => {
    if (S.pickUid) return;
    const d = defaultSeries();
    if (d) useVessel.getState().setPickUid(d.series.uid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------- volume loading
  const loadSeries = useCallback(async () => {
    const uid = useVessel.getState().pickUid;
    if (!uid) return;
    const opt = seriesByUid(uid);
    if (!opt) return;
    if (!opt.supported) {
      toast('That series cannot be reconstructed (needs ≥ 3 slices with position/orientation).', 'error');
      return;
    }
    useVessel.getState().reset();
    useVessel.getState().setPickUid(uid);
    useVessel.getState().setBusy({ text: 'Reconstructing volume…', progress: 0 });
    try {
      const v = await loadVVol(uid, (p) => useVessel.getState().setBusy({ text: 'Reconstructing volume…', progress: p }));
      useVessel.getState().setVol(v);
      useVessel.getState().setPatient(v.patient);
      useVessel.getState().setBusy(null);
      toast(`Volume ready: ${v.cols}×${v.rows}×${v.depth} (${v.sx.toFixed(2)}×${v.sy.toFixed(2)}×${v.sz.toFixed(2)} mm)`, 'success');
    } catch (e) {
      useVessel.getState().setBusy(null);
      useVessel.getState().setError((e as Error).message);
      toast(`Volume failed: ${(e as Error).message}`, 'error');
    }
  }, []);

  const loadDemo = useCallback(async () => {
    setDemoLoading(true);
    useVessel.getState().reset();
    useVessel.getState().setBusy({ text: 'Generating synthetic CTA…', progress: 0 });
    try {
      const v = await generateVesselDemoVol((p, label) => useVessel.getState().setBusy({ text: label, progress: p }));
      useVessel.getState().setVol(v);
      useVessel.getState().setPatient(vesselDemoPatient);
      useVessel.getState().setBusy(null);
      toast('Synthetic abdominal CTA loaded — aorto-iliac aneurysm phantom with renal / SMA / IMA branches.', 'success');
    } catch (e) {
      useVessel.getState().setBusy(null);
      useVessel.getState().setError((e as Error).message);
    } finally {
      setDemoLoading(false);
    }
  }, []);

  // ---------------------------------------------------------------- segmentation
  const runSegmentation = useCallback(async () => {
    const v = useVessel.getState().vol;
    if (!v) return;
    const st = useVessel.getState();
    setProgress({ text: 'Segmenting…', p: 0 });
    try {
      const s = await segmentVolume(
        {
          vol: v,
          settings: st.settings,
          seed: st.seeds.start ? srcToSegVox(st.seeds.start, 1) : null,
        },
        (stage, p) => setProgress({ text: stage, p })
      );
      useVessel.getState().setSeg(s);
      useVessel.getState().setCl(null);
      useVessel.getState().setBranches([]);
      useVessel.getState().setAnalysis(null);
      const good = s.stats.lumenMl;
      toast(
        `Segmented ${s.components.filter((c) => c.kept).length} vessel component(s) · lumen ${good.toFixed(1)} mL · wall ${s.stats.wallMl.toFixed(1)} mL · threshold ${s.threshold} HU`,
        'success'
      );
      // seeds: auto-suggest if empty
      const seeds = suggestSeeds(s);
      if (seeds) useVessel.getState().setSeeds({ start: seeds.start, end: seeds.end });
    } catch (e) {
      toast(`Segmentation failed: ${(e as Error).message}`, 'error');
    } finally {
      setProgress(null);
    }
  }, []);

  // ---------------------------------------------------------------- centreline
  const runCenterline = useCallback(async () => {
    const st = useVessel.getState();
    const v = st.vol;
    const s = st.seg;
    if (!v || !s) return;
    const seeds = st.seeds.start && st.seeds.end ? { start: st.seeds.start, end: st.seeds.end } : suggestSeeds(s);
    if (!seeds) {
      toast('No vessel found — adjust the threshold and segment again.', 'error');
      return;
    }
    useVessel.getState().setClBusy(true);
    setClProgress(0);
    try {
      const c = traceCenterline(s, v, seeds.start, seeds.end, { smooth: 2, spacing: 2, onProgress: (p) => setClProgress(p) }, measureSection);
      useVessel.getState().setCl(c);
      useVessel.getState().setClError(null);
      useVessel.getState().setTab('analyse');
      useVessel.getState().setSeeds(seeds);
      setCursorArc(c.length * 0.5);
      toast(`Centreline: ${c.length.toFixed(0)} mm, ${c.pts.length} points, ${c.ms} ms`, 'success');
    } catch (e) {
      useVessel.getState().setClError((e as Error).message);
      toast(`Centreline failed: ${(e as Error).message}`, 'error');
    } finally {
      useVessel.getState().setClBusy(false);
    }
  }, []);

  // ---------------------------------------------------------------- branches
  const runBranches = useCallback(async () => {
    const st = useVessel.getState();
    const v = st.vol;
    const s = st.seg;
    const c = st.cl;
    if (!v || !s || !c) return;
    useVessel.getState().setBranchesBusy(true);
    try {
      const br = detectBranches(s, v, c, { probeMm: 8, stepMm: 2, minStations: 2, fromArc: 0, toArc: c.length });
      useVessel.getState().setBranches(br);
      toast(br.length ? `${br.length} side branch(es) detected.` : 'No side branches detected above the size threshold.', br.length ? 'success' : 'info');
    } catch (e) {
      toast(`Branch detection failed: ${(e as Error).message}`, 'error');
    } finally {
      useVessel.getState().setBranchesBusy(false);
    }
  }, []);

  // ---------------------------------------------------------------- branch centreline
  // Trace the main centreline out to a selected branch end point and store it as a
  // branch of its own (its centreline, calibre, clock and length). This is how the
  // second iliac — which the main aortic centreline cannot reach — gets measured.
  const traceBranchTo = useCallback(async (end: V3) => {
    const st = useVessel.getState();
    const c = st.cl;
    if (!c || !st.seg || !st.vol) return null;
    const start = c.pts[Math.max(0, Math.round((c.pts.length - 1) * 0.62))];
    try {
      const mid = await Promise.resolve(
        traceCenterline(st.seg, st.vol, start.vox as [number, number, number], end, { smooth: 2, spacing: 2 }, measureSection)
      );
      const endArc = mid.length;
      const ostiumArc = start.arc;
      const measured = mid.pts.filter((p) => p.arc > endArc * 0.3);
      const diameters = measured.map((p) => p.dEq).filter((v) => v > 0.5).sort((a, b) => a - b);
      const diameter = diameters.length ? diameters[Math.floor(diameters.length / 2)] : 0;
      const dir = vnorm(vsub(mid.pts[mid.pts.length - 1].mm, mid.pts[0].mm));
      const clock = clockOf(dir, start.tangent);
      const side: 'L' | 'R' | '' = dir[0] > 0.25 ? 'L' : dir[0] < -0.25 ? 'R' : '';
      return {
        name: side === 'L' ? 'Left iliac (traced)' : side === 'R' ? 'Right iliac (traced)' : 'Traced branch',
        ostiumArc,
        clock,
        diameter,
        length: endArc,
        dir,
        path: mid.pts,
        side,
        custom: true,
        diverging: true,
        calibreRatio: diameter / Math.max(1, start.dEq),
      } as const;
    } catch (e) {
      toast(`Could not trace into that branch: ${(e as Error).message}`, 'error');
      return null;
    }
  }, []);

  // add the traced branch to the session and report it
  const addTracedBranch = useCallback(
    async (end: V3): Promise<string | null> => {
      const b = await traceBranchTo(end);
      if (!b) return null;
      useVessel.getState().appendBranch(b);
      return b.name;
    },
    [traceBranchTo]
  );

  // test hook + the 3D click both go through addTracedBranch (tests/vessel.test.mjs)
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__vesselTraceTo = addTracedBranch;
    return () => {
      delete w.__vesselTraceTo;
    };
  }, [addTracedBranch]);

  // ---------------------------------------------------------------- analysis + plan
  useEffect(() => {
    const st = useVessel.getState();
    if (!st.seg || !st.vol || !st.cl) return;
    const zones =
      st.zones ??
      autoZones(st.cl.pts, st.branches, st.mode);
    const res = analyse({ seg: st.seg, vvol: st.vol, cl: st.cl, branches: st.branches, mode: st.mode, zones });
    useVessel.getState().setAnalysis(res);
    if (!st.zones) useVessel.getState().setZones(zones);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S.seg, S.cl, S.branches, S.mode, S.zones]);

  // ---------------------------------------------------------------- 3D scene
  const canvasHost = useRef<HTMLDivElement>(null);
  const canvas3d = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const host = canvasHost.current;
    const cv = canvas3d.current;
    if (!host || !cv || !seg || !vol) return;
    let scene: VesselScene;
    try {
      scene = new VesselScene(cv);
    } catch {
      setSceneReady(false);
      setNoWebgl(true);
      return;
    }
    sceneRef.current = scene;
    setSceneReady(true);
    setNoWebgl(false);
    if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).__vesselScene = scene;
    scene.setSize(host.clientWidth, host.clientHeight);
    fit3d();
    const paint = (s: VesselScene) => (window as unknown as Record<string, unknown>).__vesselScene = s;
    paint(scene);
    const fit = () => {
      scene.setSize(host.clientWidth, host.clientHeight);
      scene.render();
    };
    const ro = new ResizeObserver(() => fit());
    ro.observe(host);
    return () => {
      ro.disconnect();
      scene.dispose();
      sceneRef.current = null;
      setSceneReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seg, vol]);

  // rebuild the meshes when the segmentation / centreline / branches change
  const fit3d = useCallback(() => {
    const scene = sceneRef.current;
    if (!scene || !seg || !vol) return;
    const t0 = performance.now();
    const mstep = Math.max(1.2, Math.max(vol.sx, vol.sy, vol.sz) * 1.5);
    const lumen = buildVesselMesh({ ...seg, fg: seg.lumen }, { stepMm: mstep });
    const wall = buildVesselMesh(seg, { stepMm: mstep });
    const frame = sceneFrame(vol);
    const lines: SceneLine[] = [];
    const st = useVessel.getState();
    if (st.cl) lines.push({ pts: st.cl.pts.map((p) => p.mm), color: [0.5, 0.9, 1], width: 2, alpha: 0.95 });
    for (const b of st.branches) {
      if (b.path.length) lines.push({ pts: b.path.map((p) => p.mm), color: [1, 0.55, 0.24], width: 1.5, alpha: 0.9 });
    }
    // landing zone rings as short line loops
    const zoneRanges: Array<[number, number]> = st.zones ? [st.zones.proximal, st.zones.distal, st.zones.iliacL, st.zones.iliacR] : [];
    for (const z of zoneRanges) {
      if (z[1] <= z[0] || !st.cl) continue;
      for (const arc of z) {
        const p = st.cl.pts.reduce((a, b) => (Math.abs(b.arc - arc) < Math.abs(a.arc - arc) ? b : a), st.cl.pts[0]);
        if (!p) continue;
        const ring: V3[] = [];
        for (let k = 0; k <= 24; k++) {
          const th = (k / 24) * Math.PI * 2;
          ring.push(vadd(p.mm, vadd(vmul(p.u, Math.cos(th) * (p.radius + 3)), vmul(p.v, Math.sin(th) * (p.radius + 3)))));
        }
        lines.push({ pts: ring, color: [0.24, 0.55, 1], width: 1.5, alpha: 0.8 });
      }
    }
    scene.setModel({
      lumen,
      wall,
      lines,
      markers: [
        ...(st.seeds.start ? [{ p: st.seeds.start as unknown as V3, r: 4, color: [0.3, 1, 0.4] as [number, number, number] }] : []),
        ...(st.seeds.end ? [{ p: st.seeds.end as unknown as V3, r: 4, color: [1, 0.3, 0.3] as [number, number, number] }] : []),
      ],
      center: frame.center,
      scale: frame.scale,
    });
    scene.render();
    void t0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seg, vol]);

  useEffect(() => {
    fit3d();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S.cl, S.branches, S.zones, S.seeds, sceneReady]);

  // 3D mouse + touch controls
  useEffect(() => {
    const cv = canvas3d.current;
    if (!cv) return;
    let dragging = false;
    let moved = 0;
    let lx = 0;
    let ly = 0;
    const down = (e: PointerEvent) => {
      dragging = true;
      moved = 0;
      lx = e.clientX;
      ly = e.clientY;
      cv.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const sc = sceneRef.current;
      if (!sc) return;
      moved += Math.abs(e.clientX - lx) + Math.abs(e.clientY - ly);
      sc.rotate(-(e.clientX - lx) * 0.008, (e.clientY - ly) * 0.008);
      lx = e.clientX;
      ly = e.clientY;
      sc.render();
    };
    const up = (e: PointerEvent) => {
      dragging = false;
      cv.releasePointerCapture(e.pointerId);
      const st = useVessel.getState();
      if (moved > 6 || st.pickMode === 'none') return;
      const segv = st.seg;
      if (!segv) return;
      // candidate vessel voxels on the centreline / surface, in patient mm
      const cand: V3[] = [];
      if (st.cl) for (const p of st.cl.pts) cand.push(p.mm);
      else {
        // no centreline yet: sample the mask, stride to keep the pick cheap
        const d = segv.dims;
        const stride = Math.max(1, Math.round(Math.cbrt((d.cols * d.rows * d.depth) / 40000)));
        for (let k = 0; k < d.depth; k += stride)
          for (let j = 0; j < d.rows; j += stride)
            for (let i = 0; i < d.cols; i += stride) {
              if (!segv.lumen[i + d.cols * (j + d.rows * k)]) continue;
              const vv = useVessel.getState().vol!;
              cand.push([
                vv.origin[0] + vv.rowCos[0] * i * d.sx + vv.colCos[0] * j * d.sy + vv.normal[0] * k * d.sz,
                vv.origin[1] + vv.rowCos[1] * i * d.sx + vv.colCos[1] * j * d.sy + vv.normal[1] * k * d.sz,
                vv.origin[2] + vv.rowCos[2] * i * d.sx + vv.colCos[2] * j * d.sy + vv.normal[2] * k * d.sz,
              ]);
            }
      }
      const sc = sceneRef.current;
      const hit = sc ? sc.pick(e.clientX, e.clientY, cand) : null;
      if (!hit) {
        toast('No vessel under the cursor — rotate the model and click on the vessel.', 'info');
        return;
      }
      if (st.pickMode === 'branch') {
        st.setPickMode('none');
        void addTracedBranch(hit).then((name) => {
          if (!name) return;
          const added = useVessel.getState().branches[useVessel.getState().branches.length - 1];
          toast(`${name}: ${added.length.toFixed(0)} mm, Ø ${added.diameter.toFixed(1)} mm.`, 'success');
          fit3d();
        });
        return;
      }
      const which = st.pickMode;
      st.setSeed(which === 'start' ? 'start' : 'end', hit);
      st.setPickMode('none');
      toast(which === 'start' ? 'Proximal seed placed.' : 'Distal seed placed.', 'success');
      fit3d();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const sc = sceneRef.current;
      if (!sc) return;
      sc.zoom(1 + Math.sign(e.deltaY) * 0.08);
      sc.render();
    };
    const dbl = () => {
      sceneRef.current?.reset();
      sceneRef.current?.render();
    };
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('wheel', wheel, { passive: false });
    cv.addEventListener('dblclick', dbl);
    return () => {
      cv.removeEventListener('pointerdown', down);
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerup', up);
      cv.removeEventListener('pointercancel', up);
      cv.removeEventListener('wheel', wheel);
      cv.removeEventListener('dblclick', dbl);
    };
  }, []);

  // ---------------------------------------------------------------- derived values for the views
  const cursorPoint: CenterlinePoint | null = useMemo(() => {
    if (!cl) return null;
    return cl.pts.reduce((a, b) => (Math.abs(b.arc - cursorArc) < Math.abs(a.arc - cursorArc) ? b : a), cl.pts[0]);
  }, [cl, cursorArc]);

  const section = useMemo(() => {
    if (!seg || !vol || !cursorPoint) return null;
    return sectionImage(seg, vol, cursorPoint, { sizeMm: Math.max(24, cursorPoint.radius * 5 + 16), maxSamples: 190, anatomic: true });
  }, [seg, vol, cursorPoint]);

  const cpr = useMemo(() => {
    if (!seg || !vol || !cl) return null;
    return cprImage(seg, vol, cl.pts, 0, cl.length, { heightMm: Math.max(30, Math.min(90, maxRadius(cl.pts) * 5 + 26)), maxCols: 900, maxRows: 170 });
  }, [seg, vol, cl]);

  const selectedBranch = branches.find((b) => b.id === S.selectedBranch) ?? null;

  // ---------------------------------------------------------------- pointer interactions

  // ---------------------------------------------------------------- window / level of the reformats
  useEffect(() => {
    if (!vol) return;
    if (vol.unit === 'HU') setWin({ wc: vol.wc || 320, ww: vol.ww || 700 });
    else setWin({ wc: vol.wc, ww: vol.ww || Math.max(1, vol.max - vol.min) });
  }, [vol]);

  // ---------------------------------------------------------------- exports
  const exportReport = (mode: 'html' | 'json') => {
    if (!analysis || !cl || !vol || !seg) return;
    const st = useVessel.getState();
    const rep = buildReport({
      patient: st.patient ?? vol.patient,
      series: {
        description: vol.description,
        modality: vol.modality,
        source: vol.source,
        dims: `${vol.cols} × ${vol.rows} × ${vol.depth}`,
        spacing: `${vol.sx.toFixed(2)} × ${vol.sy.toFixed(2)} × ${vol.sz.toFixed(2)} mm`,
        threshold: seg.threshold,
      },
      mode: st.mode,
      centerline: cl,
      branches,
      analysis,
      segmentation: { ...seg.stats, threshold: seg.threshold, decim: seg.decim },
      tortuosity: analysis.tortuosity,
      maxTortuosity: analysis.maxTort.value,
      notes: [],
    });
    const name = `${(st.patient?.id || 'vessel').replace(/[^\w.-]+/g, '_')}_${st.mode}_report`;
    if (mode === 'json') {
      download(new Blob([reportJson(rep)], { type: 'application/json' }), `${name}.json`);
      return;
    }
    const html = reportHtml(
      rep,
      diameterChartSvg(rep.profile, rep.landing, rep.landmarks.map((l) => ({ arc: l.arc, text: l.label.split(' ')[0].slice(0, 10) }))),
      clockSvg(rep.branches)
    );
    download(new Blob([html], { type: 'text/html' }), `${name}.html`);
    toast('Report exported as a self-contained HTML file.', 'success');
  };

  const exportStl = (surface: 'lumen' | 'outer') => {
    if (!seg || !vol) return;
    const stl = maskToStl({ fg: seg.fg, lumen: seg.lumen, dims: seg.dims }, vol, { surface, largestOnly: true });
    download(new Blob([stl], { type: 'model/stl' }), `vessel_${surface}.stl`);
    toast(`STL exported (${(stl.length / 1024 / 1024).toFixed(1)} MB, ${surface}).`, 'success');
  };

  // ---------------------------------------------------------------- render
  const busy = S.busy;
  const tabs: Array<{ id: typeof S.tab; text: string; icon: React.ReactNode }> = [
    { id: 'segment', text: 'Segmentation', icon: <Sparkles size={13} /> },
    { id: 'centreline', text: 'Centreline', icon: <GitBranch size={13} /> },
    { id: 'analyse', text: 'Analysis', icon: <Activity size={13} /> },
    { id: 'stent', text: 'Stent plan', icon: <Ruler size={13} /> },
    { id: 'report', text: 'Report', icon: <FileText size={13} /> },
  ];

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#14181d] text-gray-200" data-vessel-workspace>
      {/* ─────────────── top bar ─────────────── */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-black bg-[#232a33] px-3 py-1 text-[12px]">
        <span className="flex items-center gap-1.5 font-semibold text-white">
          <Activity size={14} className="text-[#ff8b3d]" /> Vessel Analysis
        </span>
        <div className="flex items-center overflow-hidden rounded-sm border border-[#3a414c]">
          {tabs.map((t) => (
            <button key={t.id} onClick={() => S.setTab(t.id)} className={`${tabBtn(S.tab === t.id)} rounded-none border-r border-[#3a414c] last:border-0`} data-vessel-tab={t.id}>
              {t.icon} {t.text}
            </button>
          ))}
        </div>
        <div className="mx-1 h-5 w-px bg-[#3b424d]" />
        <div className="flex items-center gap-1.5">
          <select
            value={S.pickUid ?? ''}
            onChange={(e) => S.setPickUid(e.target.value || null)}
            className="h-[26px] max-w-[260px] rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[11.5px] text-gray-100 outline-none"
            aria-label="Series to analyse"
            data-vessel-series
          >
            {!seriesOptions.length && <option value="">No DICOM study loaded</option>}
            {seriesOptions.map((o) => (
              <option key={o.series.uid} value={o.series.uid} disabled={!o.supported}>
                {o.label}
              </option>
            ))}
          </select>
          <button onClick={() => void loadSeries()} disabled={!S.pickUid || !!busy} className="flex items-center gap-1 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-2 py-[3px] text-[11.5px] text-white hover:bg-[#5a9dff] disabled:opacity-40" data-vessel-load>
            Load
          </button>
          <button onClick={() => void loadDemo()} disabled={demoLoading || !!busy} className="flex items-center gap-1 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-[3px] text-[11.5px] hover:bg-[#4a5260] disabled:opacity-40" data-vessel-demo>
            {demoLoading ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} Synthetic CTA
          </button>
        </div>
        <div className="flex-1" />
        {vol && (
          <span className="hidden text-[11px] text-gray-500 xl:inline">
            {vol.cols}×{vol.rows}×{vol.depth} · {vol.sx.toFixed(2)}×{vol.sy.toFixed(2)}×{vol.sz.toFixed(2)} mm · {vol.unit}
            {seg && ` · decim ×${seg.decim}`}
          </span>
        )}
        <button onClick={() => S.closeWorkspace()} className="flex items-center gap-1 rounded-sm border border-[#4a5260] bg-[#363c46] px-2.5 py-[3px] text-[11.5px] hover:bg-[#4a5260]" data-vessel-close>
          <X size={12} /> Exit
        </button>
      </div>

      {/* pick mode banner */}
      {S.pickMode !== 'none' && (
        <div className="flex shrink-0 items-center gap-2 border-b border-[#5a4a1a] bg-[#3a3118] px-3 py-1 text-[11.5px] text-[#ffe08a]">
          <MousePointerClick size={13} />
          {S.pickMode === 'branch' ? (
            <>Click the far end of a <b>branch</b> (e.g. the other iliac) — its centreline is traced from the main line and added to the branch list.</>
          ) : (
            <>Click in the 3D view to place the <b>{S.pickMode === 'start' ? 'proximal' : 'distal'}</b> seed. Hold the mouse and drag to rotate; right-drag to pan.</>
          )}
          <button onClick={() => S.setPickMode('none')} className="ml-auto rounded-sm border border-[#6a5a24] bg-[#4a3f1e] px-2 py-[1px] text-[11px] hover:bg-[#5a4a24]">
            Cancel
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* ─────────────── 3-D view ─────────────── */}
        <div className="flex min-w-0 flex-[1.15] flex-col border-r border-black">
          <div ref={canvasHost} className="relative min-h-0 flex-1 bg-[#0b0e12]">
            <canvas ref={canvas3d} className="block h-full w-full touch-none" data-vessel-3d style={{ cursor: S.pickMode !== 'none' ? 'crosshair' : 'grab' }} />
            {!vol && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                <Activity size={40} strokeWidth={1.1} className="text-[#ff8b3d]" />
                <div className="text-[14px] font-semibold text-white">Vessel analysis</div>
                <p className="max-w-[420px] text-[12px] text-gray-400">
                  Automated 3D segmentation, centreline detection, straight-line CPR, diameter / length measurement, clock-position analysis and stent planning —
                  in the spirit of 3mensio Vascular. Pick a loaded CT series above, or try the built-in synthetic CTA.
                </p>
                <div className="flex gap-2">
                  <button onClick={() => void loadSeries()} disabled={!S.pickUid} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-3 py-1.5 text-[12px] hover:bg-[#4a5260] disabled:opacity-40">
                    Load selected series
                  </button>
                  <button onClick={() => void loadDemo()} className="flex items-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12px] text-white hover:bg-[#5a9dff]">
                    <Play size={13} /> Load synthetic CTA
                  </button>
                </div>
                <p className="text-[10.5px] text-gray-600">All processing stays in your browser — nothing is uploaded.</p>
              </div>
            )}
            {busy && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80">
                <div className="text-[13px] text-gray-200">{busy.text}</div>
                <div className="h-1.5 w-64 overflow-hidden rounded bg-[#2a2f37]">
                  <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round(busy.progress * 100)}%` }} />
                </div>
              </div>
            )}
            {progress && (
              <div className="absolute inset-x-0 bottom-0 bg-black/80 px-3 py-1.5">
                <div className="mb-1 flex justify-between text-[11px] text-gray-300">
                  <span>{progress.text}</span>
                  <span>{Math.round(progress.p * 100)} %</span>
                </div>
                <div className="h-1 overflow-hidden rounded bg-[#2a2f37]">
                  <div className="h-full bg-[#4cd964]" style={{ width: `${Math.round(progress.p * 100)}%` }} />
                </div>
              </div>
            )}
            {vol && (
              <div className="pointer-events-none absolute left-2 top-2 select-none text-[11px] leading-[14px] text-[#f4d77a] [text-shadow:0_0_3px_#000]">
                <div className="font-semibold">{S.patient?.name || '—'}</div>
                <div>ID {S.patient?.id || '—'} {S.patient?.sex}</div>
                <div className="opacity-60">{cliDate(S.patient?.studyDate)}</div>
              </div>
            )}
            {vol && (
              <div className="pointer-events-none absolute right-2 top-2 select-none text-right text-[11px] leading-[14px] text-[#f4d77a] [text-shadow:0_0_3px_#000]">
                <div>{vol.description}</div>
                <div className="opacity-70">{vol.modality} · {vol.unit}</div>
                {seg && <div className="opacity-70">lumen {seg.stats.lumenMl.toFixed(0)} mL · wall {seg.stats.wallMl.toFixed(0)} mL</div>}
              </div>
            )}
            {noWebgl && (
              <div className="absolute inset-x-0 top-0 bg-[#3a3118] px-3 py-1 text-center text-[11px] text-[#ffe08a]">
                3-D view unavailable (WebGL2 is off in this browser). Segmentation, CPR, measurements and reports still work.
              </div>
            )}
            {seg && sceneReady && (
              <div className="absolute bottom-1.5 left-1.5 flex items-center gap-2 text-[10.5px] text-gray-400">
                <span>drag rotate · wheel zoom · dbl-click reset</span>
              </div>
            )}
          </div>
          {/* 3D toolbar */}
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-t border-black bg-[#232a33] px-2 py-1">
            <Btn onClick={() => { sceneRef.current?.reset(); sceneRef.current?.render(); }} ariaLabel="Reset 3D view" title="Reset the camera">
              <span className="flex items-center gap-1 text-[11.5px]"><ZoomIn size={12} /> Reset 3D</span>
            </Btn>
            <Btn onClick={() => S.setPickMode(S.pickMode === 'start' ? 'none' : 'start')} pressed={S.pickMode === 'start'} ariaLabel="Pick proximal seed" title="Place the proximal seed by clicking in the 3D view">
              <span className="flex items-center gap-1 text-[11.5px]"><CircleDot size={12} className="text-[#4cd964]" /> Proximal seed</span>
            </Btn>
            <Btn onClick={() => S.setPickMode(S.pickMode === 'end' ? 'none' : 'end')} pressed={S.pickMode === 'end'} ariaLabel="Pick distal seed" title="Place the distal seed by clicking in the 3D view">
              <span className="flex items-center gap-1 text-[11.5px]"><CircleDot size={12} className="text-[#ff5a4a]" /> Distal seed</span>
            </Btn>
            <Btn onClick={() => S.setPickMode(S.pickMode === 'branch' ? 'none' : 'branch')} pressed={S.pickMode === 'branch'} disabled={!cl} ariaLabel="Trace into a branch" title="Click the far end of a branch (the second iliac) to trace a centreline into it">
              <span className="flex items-center gap-1 text-[11.5px]"><GitBranch size={12} className="text-[#ffd633]" /> Branch</span>
            </Btn>
            <Btn onClick={() => sceneRef.current?.snapshot() && downloadDataUrl(sceneRef.current!.snapshot(), 'vessel_3d.png')} ariaLabel="Save 3D screenshot" title="Save the 3D view as PNG">
              <span className="flex items-center gap-1 text-[11.5px]"><Download size={12} /> PNG</span>
            </Btn>
            <div className="mx-1 h-5 w-px bg-[#3b424d]" />
            <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500">seeds</span>
            <span className="text-[11px] text-gray-400">
              {S.seeds.start ? 'prox ✓' : 'prox —'} · {S.seeds.end ? 'dist ✓' : 'dist —'}
            </span>
            <button onClick={() => S.setSeeds({ start: null, end: null })} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-[2px] text-[11px] hover:bg-[#4a5260]">
              Clear
            </button>
            <Btn onClick={() => { const s = suggestSeeds(seg!); if (s) { S.setSeeds({ start: s.start, end: s.end }); toast('Automatic seeds placed at the ends of the segmented vessel.', 'info'); } }} disabled={!seg} ariaLabel="Auto seeds">
              <span className="flex items-center gap-1 text-[11.5px]"><Sparkles size={12} /> Auto seeds</span>
            </Btn>
            <div className="ml-auto text-[11px] text-gray-500">
              {seg ? `${seg.components.filter((c) => c.kept).length} vessels · ${seg.threshold} HU` : 'not segmented'}
            </div>
          </div>
        </div>

        {/* ─────────────── right panel ─────────────── */}
        <div className="flex w-[420px] shrink-0 flex-col overflow-hidden border-l border-black bg-[#181d23]">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {S.tab === 'segment' && (
              <SegmentationPanel onRun={runSegmentation} onDemo={loadDemo} />
            )}
            {S.tab === 'centreline' && (
              <CentrelinePanel
                onRun={runCenterline}
                onBranches={runBranches}
                progress={clProgress}
                onNeedSeg={runSegmentation}
                branchCpr={showBranchCpr}
                setBranchCpr={setShowBranchCpr}
              />
            )}
            {S.tab === 'analyse' && (
              <AnalysisPanel
                cursorArc={cursorArc}
                setCursorArc={setCursorArc}
                win={win}
                setWin={setWin}
                section={section}
                cpr={cpr}
                cursorPoint={cursorPoint}
                showOverlay={showOverlay}
                setShowOverlay={setShowOverlay}
                showOuter={showOuter}
                setShowOuter={setShowOuter}
                branchCpr={showBranchCpr}
                selectedBranch={selectedBranch}
              />
            )}
            {S.tab === 'stent' && <StentPanel />}
            {S.tab === 'report' && (
              <ReportPanel onExport={exportReport} onStl={exportStl} />
            )}
          </div>
        </div>
      </div>

      {/* ─────────────── bottom: CPR strip + profile ─────────────── */}
      {vol && cl && (
        <CprStrip
          cursorArc={cursorArc}
          setCursorArc={setCursorArc}
          win={win}
          showOverlay={showOverlay}
          cprScale={cprScale}
          setCprScale={setCprScale}
          cpr={cpr}
          branches={branches}
        />
      )}
    </div>
  );
}

function maxRadius(pts: CenterlinePoint[]): number {
  let m = 2;
  for (const p of pts) if (p.radius > m) m = p.radius;
  return m;
}

function cliDate(d?: string) {
  if (!d || !/^\d{8}$/.test(d)) return '';
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
function downloadDataUrl(dataUrl: string, name: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = name;
  a.click();
}
