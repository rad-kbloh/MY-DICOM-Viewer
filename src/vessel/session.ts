/**
 * Vessel analysis session state (zustand). Deliberately independent of the viewer's
 * store: opening or closing the Vessel workspace never changes the viewer's viewports.
 */
import { create } from 'zustand';
import type { AnalysisMode, BranchCandidate, Centerline, PatientMeta, SegSettings, Segmentation, StentPlan, VVol } from './types';
import type { AnalysisResult } from './analysis';
import { DEFAULT_SEG, loadSegSettings, saveSegSettings } from './segmentation';

export type VesselTab = 'segment' | 'centreline' | 'analyse' | 'stent' | 'report';

export interface VesselSession {
  /** workspace open */
  open: boolean;
  tab: VesselTab;
  /** series the current volume was built from ('' = demo volume) */
  seriesUid: string;
  /** true while the volume / segmentation is being prepared */
  busy: { text: string; progress: number } | null;
  error: string | null;

  vol: VVol | null;
  /** volume currently selected in the picker (before loading) */
  pickUid: string | null;
  settings: SegSettings;
  seg: Segmentation | null;
  /** pending segmentation because a seed component is used without one */
  segStale: boolean;

  seeds: { start: [number, number, number] | null; end: [number, number, number] | null };
  /** click mode for the seeds; labels which seed the next click sets */
  pickMode: 'none' | 'start' | 'end' | 'branch';
  cl: Centerline | null;
  clBusy: boolean;
  clError: string | null;

  branches: BranchCandidate[];
  branchesBusy: boolean;
  selectedBranch: number | null;
  /** landing-zone arcs, null = automatic */
  zones: { proximal: [number, number]; distal: [number, number]; iliacL: [number, number]; iliacR: [number, number] } | null;
  /** manually placed landing zone markers in the profile (arc positions) */
  zoneEdits: null;
  mode: AnalysisMode;
  analysis: AnalysisResult | null;

  patient: PatientMeta | null;
  /** plan edited by the user (diameter / length overrides) */
  planOverride: Partial<Record<'proximal' | 'distal' | 'limbL' | 'limbR', { diameter: number; length: number }>>;
}

interface VesselStore extends VesselSession {
  /** add a centreline traced into a side branch (e.g. the iliac the main line missed) */
  appendBranch: (b: Omit<BranchCandidate, 'id'>) => void;
  openWorkspace: () => void;
  closeWorkspace: () => void;
  setTab: (t: VesselTab) => void;
  setPickUid: (uid: string | null) => void;
  setBusy: (b: { text: string; progress: number } | null) => void;
  setError: (e: string | null) => void;
  setVol: (v: VVol | null) => void;
  setSettings: (s: Partial<SegSettings>) => void;
  setSeg: (s: Segmentation | null) => void;
  setStale: (v: boolean) => void;
  setPickMode: (m: VesselSession['pickMode']) => void;
  setSeed: (which: 'start' | 'end', v: [number, number, number] | null) => void;
  setSeeds: (s: { start: [number, number, number] | null; end: [number, number, number] | null }) => void;
  setCl: (c: Centerline | null) => void;
  setClBusy: (v: boolean) => void;
  setClError: (e: string | null) => void;
  setBranches: (b: BranchCandidate[]) => void;
  setBranchesBusy: (v: boolean) => void;
  selectBranch: (id: number | null) => void;
  renameBranch: (id: number, name: string) => void;
  setZones: (z: VesselSession['zones']) => void;
  setMode: (m: AnalysisMode) => void;
  setAnalysis: (a: AnalysisResult | null) => void;
  reset: () => void;
  setPatient: (p: PatientMeta | null) => void;
  setPlanOverride: (slot: 'proximal' | 'distal' | 'limbL' | 'limbR', patch: { diameter?: number; length?: number }) => void;
  clearPlanOverride: () => void;
  getPlan: () => StentPlan | null;
}

const initial = (): VesselSession => ({
  open: false,
  tab: 'segment',
  seriesUid: '',
  busy: null,
  error: null,
  vol: null,
  pickUid: null,
  settings: loadSegSettings(),
  seg: null,
  segStale: false,
  seeds: { start: null, end: null },
  pickMode: 'none',
  cl: null,
  clBusy: false,
  clError: null,
  branches: [],
  branchesBusy: false,
  selectedBranch: null,
  zones: null,
  zoneEdits: null,
  mode: 'evar',
  analysis: null,
  patient: null,
  planOverride: {},
});

export const useVessel = create<VesselStore>()((set, get) => ({
  ...initial(),
  openWorkspace: () => {
    // remember the series the user is looking at so the workspace opens on it
    if (!get().pickUid && defaultPick) set({ pickUid: defaultPick() });
    // The vessel workspace takes over the main window; stand the viewer's other
    // workspaces down using only their public actions (no edits to their modules).
    try {
      const viewer = viewerStore;
      if (viewer) {
        const s = viewer.getState();
        if (s.mpr) s.exitMpr();
        if (s.vrt) s.exitVrt();
      }
    } catch {
      /* store not ready */
    }
    set({ open: true });
  },
  closeWorkspace: () => set({ open: false, pickMode: 'none' }),
  setTab: (tab) => set({ tab }),
  setPickUid: (pickUid) => set({ pickUid }),
  setBusy: (busy) => set({ busy }),
  setError: (error) => set({ error }),
  setVol: (vol) => set({ vol }),
  setSettings: (patch) => {
    const settings = { ...get().settings, ...patch };
    saveSegSettings(settings);
    set({ settings, segStale: !!get().seg });
  },
  setSeg: (seg) => set({ seg, segStale: false }),
  setStale: (segStale) => set({ segStale }),
  setPickMode: (pickMode) => set({ pickMode }),
  setSeed: (which, v) => set((s) => ({ seeds: { ...s.seeds, [which]: v } })),
  setSeeds: (seeds) => set({ seeds }),
  setCl: (cl) => set({ cl }),
  setClBusy: (clBusy) => set({ clBusy }),
  setClError: (clError) => set({ clError }),
  setBranches: (branches) => set({ branches }),
  appendBranch: (b: Omit<BranchCandidate, 'id'>) =>
    set((st) => ({
      branches: [...st.branches, { ...b, id: Math.max(0, ...st.branches.map((x) => x.id)) + 1 }],
      // a new branch changes which zones exist (the second iliac!) — recompute them
      zones: st.cl ? autoZones(st.cl.pts, [...st.branches, b as BranchCandidate], st.mode) : null,
    })),
  setBranchesBusy: (branchesBusy) => set({ branchesBusy }),
  selectBranch: (selectedBranch) => set({ selectedBranch }),
  renameBranch: (id, name) => set((s) => ({ branches: s.branches.map((b) => (b.id === id ? { ...b, name, custom: true } : b)) })),
  setZones: (zones) => set({ zones }),
  setMode: (mode) => set({ mode }),
  setAnalysis: (analysis) => set({ analysis }),
  setPatient: (patient) => set({ patient }),
  setPlanOverride: (slot, patch) =>
    set({ planOverride: { ...get().planOverride, [slot]: { ...(get().planOverride[slot] ?? { diameter: 0, length: 0 }), ...patch } } }),
  clearPlanOverride: () => set({ planOverride: {} }),
  getPlan: () => get().analysis?.plan ?? null,
  reset: () => set({ ...initial(), open: get().open, settings: get().settings }),
}));

/**
 * Optional handle on the viewer's store, injected by the host (App) so the vessel
 * module can stand down MPR / VRT when it opens. The module never *reads* study state
 * from it — volumes still come through bridge.ts.
 */
type ViewerStore = { getState: () => { mpr: unknown; vrt: unknown; exitMpr: () => void; exitVrt: () => void } };
let viewerStore: ViewerStore | null = null;
export function connectViewerStore(store: ViewerStore) {
  viewerStore = store;
}
/** injected by bridge.ts: the series the viewer is showing, used as the default pick */
let defaultPick: (() => string | null) | null = null;
export function connectDefaultSeries(fn: () => string | null) {
  defaultPick = fn;
}

/** current effective settings with defaults filled in */
export const effectiveSettings = (s: SegSettings): SegSettings => ({ ...DEFAULT_SEG, ...s });

export { DEFAULT_SEG };

/**
 * Automatic landing zones from the detected branches.
 *
 * EVAR: the proximal neck is the 15 mm segment *below* the lowest renal artery (the
 * sealing zone that stays below the renal ostia), the distal zone is the 15 mm above
 * the aortic bifurcation, the iliac zone is whatever the centreline reaches beyond it.
 * TEVAR: the proximal zone sits above the first supra-aortic branch.
 */
export function autoZones(pts: Centerline['pts'], branches: BranchCandidate[], mode: AnalysisMode): NonNullable<VesselSession['zones']> {
  const total = pts.length ? pts[pts.length - 1].arc : 0;
  const renal = branches
    .filter((b) => /renal/i.test(b.name))
    .sort((a, b) => b.ostiumArc - a.ostiumArc)[0];
  // aortic bifurcation: the narrow *iliac* branch, not the wide continuation lobe
  const iliacs = branches.filter((b) => /iliac/i.test(b.name));
  const bif = iliacs.filter((b) => !b.diverging).sort((a, b) => a.ostiumArc - b.ostiumArc)[0] ?? iliacs.sort((a, b) => a.ostiumArc - b.ostiumArc)[0];

  if (mode === 'tevar') {
    // proximal landing in the arch: above the first of the supra-aortic branches
    const first = branches.filter((b) => (b.clock >= 10.4 || b.clock <= 1.6) && b.ostiumArc < total * 0.55).sort((a, b) => a.ostiumArc - b.ostiumArc)[0];
    const proxEnd = first ? Math.max(total * 0.12, first.ostiumArc - 2) : total * 0.2;
    const proxStart = Math.max(0, proxEnd - 40);
    const distEnd = Math.min(total * 0.92, proxEnd + total * 0.55);
    return {
      proximal: [proxStart, Math.max(proxStart + 15, proxEnd)],
      distal: [Math.max(proxEnd + 20, distEnd - 20), distEnd],
      iliacL: [0, 0],
      iliacR: [0, 0],
    };
  }

  // ---- EVAR
  // proximal neck: 15 mm below the lowest renal, or the mid-aorta when none is seen
  let proxEnd: number;
  if (renal && renal.ostiumArc > total * 0.12 && renal.ostiumArc < total * 0.9) proxEnd = Math.min(total * 0.85, renal.ostiumArc + 3);
  else proxEnd = total * 0.58;
  const proxStart = Math.max(0, proxEnd - 15);
  // distal landing: just above the aortic bifurcation
  const distEnd = bif ? Math.min(total - 6, Math.max(bif.ostiumArc - 2, proxEnd + 10)) : Math.min(total - 6, total * 0.9);
  const distStart = Math.max(proxEnd + 4, distEnd - 15);
  const iliacEnd = total;
  const iliacStart = Math.min(total - 3, bif ? Math.max(distEnd + 4, bif.ostiumArc + 2) : distEnd + 8);
  // a centreline reaches only one iliac: work out which side from the last 15 mm
  const endSide = (() => {
    if (!bif || total <= bif.ostiumArc + 2) return '';
    const a = pts[pts.length - 1];
    const b = pts.reduce((best, q) => (Math.abs(q.arc - (total - 15)) < Math.abs(best.arc - (total - 15)) ? q : best), pts[0]);
    const dx = a.mm[0] - b.mm[0];
    return dx > 1.5 ? 'L' : dx < -1.5 ? 'R' : '';
  })();
  const hasIliac = iliacEnd - iliacStart >= 8;
  // a branch centreline traced into the *other* iliac is measured on its own path (in
  // analysis.ts), so its zone is enabled here and the main-path zone is disabled
  const traced = (side: 'L' | 'R') => {
    const b = branches.find((q) => q.path.length > 3 && q.side === side && /iliac/i.test(q.name));
    if (!b) return null;
    // the traced path starts inside the aorta: skip the first 8 mm of it
    const len = b.path[b.path.length - 1].arc;
    return [Math.min(8, len * 0.25), len] as [number, number];
  };
  const tracedL = traced('L');
  const tracedR = traced('R');
  return {
    proximal: [proxStart, proxEnd],
    distal: [distStart, distEnd],
    iliacL: (hasIliac && endSide !== 'R' ? [iliacStart, iliacEnd] : tracedL ?? [0, 0]) as [number, number],
    iliacR: (hasIliac && endSide !== 'L' ? [iliacStart, iliacEnd] : tracedR ?? [0, 0]) as [number, number],
  };
}
