import { create } from 'zustand';
import type { Instance, Series, Study, WindowLevel } from '../dicom/types';
import { addInstances, findSeries } from '../dicom/library';
import { applyIdentity } from '../dicom/identity';
import type { IdentityPatch } from '../dicom/identity';
import { defaultDicomWeb, type DicomWebConfig } from '../dicom/dicomweb';
import { resampleHU, matchSlice, getOverlayWL } from '../viewer/fusion';
import { detectNuclear, isNuclearSeries, seriesQuant, quantUnit } from '../dicom/pet';
import { clearFrameCache, getFrame } from '../dicom/decode';
import type { Ann, AnnType } from '../viewer/annotations';
import { clearVolumeCache, cursorIndex, getVolume, planeDims, sliceFrame } from '../viewer/volume';
import { isRotated, moveAlongNormal, mprLines, nativeFrames, obliqueFrame, rotateFrames } from '../viewer/oblique';
import type { Frames } from '../viewer/oblique';
import { DSA_SHIFT_MAX, shiftImage } from '../viewer/dsa';
import { autoBoneThreshold, computeBoneMask } from '../viewer/boneRemoval';
import { segmentBone, brushMask, BONE_LOW_HU } from '../viewer/boneSegment';
import type { SmartBoneInfo, SmartBoneParams } from '../viewer/boneSegment';
import { SMART_BONE_DEFAULTS } from '../viewer/boneSegment';
import type { Cursor, Plane, SlabMode, Volume } from '../viewer/volume';
import type { CurvedMprPoint } from '../viewer/curvedMpr';
import { autoWindow, fullWindow, nuclearWindow } from '../viewer/render';
import { WL_PRESETS } from '../viewer/presets';
import { cross, dot, norm3 } from '../viewer/math';
import { checkCenterlineSeries } from '../viewer/centerline/geometry';

export type ToolId = 'wl' | 'scroll' | 'zoom' | 'pan' | 'rotate' | 'magnify' | 'crosshair' | 'bone-brush' | AnnType;
export type WheelTool = 'scroll' | 'zoom' | 'none';
export type DialogId = 'tags' | 'wl' | 'help' | 'settings' | 'about' | 'query' | 'patient' | 'video' | 'dicom-export' | 'fusion' | null;

export interface VP {
  id: string;
  seriesUid: string | null;
  index: number;
  mprPlane: Plane | null;
  zoom: number;
  panX: number;
  panY: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  invert: boolean;
  palette: string;
  wl: WindowLevel | null;
  /** digital subtraction angiography */
  dsa: boolean;
  /** index of the mask image (stack position) */
  dsaMask: number | null;
  /** pixel shift of the DSA mask relative to the live image (positive x = right, positive y = down) */
  dsaShift: { x: number; y: number };
  /** second series colour-blended on top (PET-CT fusion) */
  fusion: { seriesUid: string; palette: string; opacity: number; wc: number; ww: number } | null;
  /** second series subtracted from this one (pre- vs post-contrast) */
  subtract: { seriesUid: string } | null;
  /** colour-scale ruler drawn beside a fused PET/SPECT overlay */
  fusionScale: boolean;
  /** the fusion window follows the PET series when it is windowed in its own viewport */
  fusionLinkWL: boolean;
}

/** Loading state shared by the 3D workspaces that use the original stack. */
export interface VolumeState {
  seriesUid: string;
  status: 'loading' | 'ready';
  progress: number;
  volume: Volume | null;
}

export type VrtState = VolumeState;
export interface CenterlineState extends VolumeState {
  cursor: Cursor;
}

export interface ReformatState extends VolumeState {
  viewportId: string;
  plane: Plane;
  index: number;
}

export interface MprState extends VolumeState {
  cursor: Cursor;
  slab: { n: number; mode: SlabMode };
  /** show the crosshair lines and let the crosshair tool move the planes */
  crosshair: boolean;
  /** the crosshair tool was swapped for windowing when the crosshair was switched off */
  restoreTool: boolean;
  /** orientation of the three planes (rotated by dragging a crosshair line in oblique mode) */
  frames: Frames;
  /** crosshair lines carry rotation handles and can be dragged to tilt the other planes */
  obliqueMode: boolean;
  /** axial control points for the curved MPR reformat */
  curvedPath: CurvedMprPoint[];
  /** while active, left-clicking the axial pane adds a path point */
  curvedDrawing: boolean;
}

export interface BoneState {
  seriesUid: string | null;
  mask: Uint8Array | null;
  grid: { nx: number; ny: number; nz: number; stx: number; sty: number; stz: number } | null;
  info: SmartBoneInfo | null;
  params: SmartBoneParams;
  brush: 'add' | 'subtract';
  brushSize: number;
  dirty: boolean;
  running: boolean;
  progress: number;
}

export interface Settings {
  dicomweb: DicomWebConfig;
  overlay: 'full' | 'minimal' | 'none';
  fontSize: number;
  smooth: boolean;
  ruler: boolean;
  orientation: boolean;
  refLines: boolean;
  showAnnotations: boolean;
  invertWheel: boolean;
}

export const MPR_IDS = ['m-axial', 'm-coronal', 'm-sagittal'] as const;
export const CURVED_MPR_ID = 'm-curved';
export const MPR_PLANES: Record<string, Plane> = { 'm-axial': 'axial', 'm-coronal': 'coronal', 'm-sagittal': 'sagittal' };
export const PLANE_COLORS: Record<Plane, string> = { axial: '#4aa8ff', coronal: '#4cd964', sagittal: '#ff9f1a' };

const newVP = (id: string, mprPlane: Plane | null = null): VP => ({
  id,
  seriesUid: null,
  index: 0,
  mprPlane,
  zoom: 1,
  panX: 0,
  panY: 0,
  rotation: 0,
  flipH: false,
  flipV: false,
  invert: false,
  palette: 'gray',
  wl: null,
  dsa: false,
  dsaMask: null,
  dsaShift: { x: 0, y: 0 },
  fusion: null,
  subtract: null,
  fusionScale: true,
  fusionLinkWL: true,
});

const VIEW_KEYS = ['zoom', 'panX', 'panY', 'rotation', 'flipH', 'flipV'] as const;

const defaultSettings: Settings = {
  dicomweb: defaultDicomWeb,
  overlay: 'full',
  fontSize: 12,
  smooth: true,
  ruler: true,
  orientation: true,
  refLines: true,
  showAnnotations: true,
  invertWheel: false,
};

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem('webdicom.settings');
    if (raw) return { ...defaultSettings, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return defaultSettings;
}

let annCounter = 1;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

export interface Drawing {
  vpId: string;
  key: string;
  id: number;
  type: AnnType;
}

interface Store {
  studies: Study[];
  viewports: Record<string, VP>;
  layout: { rows: number; cols: number };
  gridIds: string[];
  activeId: string;
  maximized: string | null;
  tools: { left: ToolId; middle: ToolId; right: ToolId; wheel: WheelTool };
  lastMeasure: AnnType;
  prevLeft: ToolId | null;
  annotations: Record<string, Ann[]>;
  selected: { key: string; id: number } | null;
  drawing: Drawing | null;
  settings: Settings;
  cine: { playing: boolean; fps: number; mode: 'loop' | 'bounce'; dir: 1 | -1 };
  sync: { scroll: 'off' | 'position' | 'index'; wl: boolean; view: boolean };
  mpr: MprState | null;
  reformat: ReformatState | null;
  vrt: VrtState | null;
  centerline: CenterlineState | null;
  /** shared bone mask: segmentation/removal settings live in VRT; MPR can make optional fine edits */
  bone: BoneState | null;
  ui: {
    panel: boolean;
    dialog: DialogId;
    dialogPayload: string | null;
    busy: { text: string; progress: number } | null;
    toast: { text: string; kind: 'info' | 'error' | 'success' } | null;
    textDialog: { key: string; x: number; y: number } | null;
  };

  // library
  ingest: (insts: Instance[]) => { added: number; newSeries: string[] };
  clearAll: () => void;
  setLayout: (rows: number, cols: number) => void;
  setActive: (id: string) => void;
  toggleMaximize: (id: string) => void;
  assignSeries: (id: string, uid: string) => void;
  // tools
  setTool: (button: 'left' | 'middle' | 'right', tool: ToolId) => void;
  setWheel: (w: WheelTool) => void;
  // view
  patchView: (id: string, patch: Partial<VP>) => void;
  setWL: (id: string, wl: WindowLevel | null) => void;
  setIndex: (id: string, idx: number) => void;
  scrollBy: (id: string, delta: number, wrap?: boolean) => void;
  rotateBy: (id: string, delta: number) => void;
  toggleFlip: (id: string, axis: 'h' | 'v') => void;
  toggleInvert: (id: string) => void;
  setPalette: (id: string, p: string) => void;
  toggleDsa: (id: string) => void;
  setDsaMask: (id: string, index: number) => void;
  setDsaShift: (id: string, shift: { x: number; y: number }) => void;
  nudgeDsaShift: (id: string, dx: number, dy: number) => void;
  setFusion: (id: string, cfg: VP['fusion']) => void;
  /** toggle the colour-scale ruler / window-follow switch of a fused viewport */
  setFusionPanels: (id: string, patch: Partial<Pick<VP, 'fusionScale' | 'fusionLinkWL'>>) => void;
  /** apply the SUV / percentile window that a PET / SPECT stack should open with */
  setOpeningWindow: (id: string, series: Series) => void;
  setSubtract: (id: string, seriesUid: string | null) => void;
  resetView: (id: string) => void;
  applyPreset: (presetId: string) => Promise<void>;
  // annotations
  addAnn: (key: string, ann: Omit<Ann, 'id'>) => number;
  updateAnn: (key: string, id: number, fn: (a: Ann) => Ann) => void;
  removeAnn: (key: string, id: number) => void;
  clearAnns: (key: string) => void;
  selectAnn: (sel: { key: string; id: number } | null) => void;
  setDrawing: (d: Drawing | null) => void;
  finishDrawing: () => void;
  cancelDrawing: () => void;
  // misc
  setCine: (patch: Partial<Store['cine']>) => void;
  setSync: (patch: Partial<Store['sync']>) => void;
  setSettings: (patch: Partial<Settings>) => void;
  openDialog: (d: DialogId, payload?: string) => void;
  updateIdentity: (studyUid: string, patch: IdentityPatch) => { ok: boolean; notes: string[] };
  togglePanel: () => void;
  toast: (text: string, kind?: 'info' | 'error' | 'success') => void;
  setBusy: (b: { text: string; progress: number } | null) => void;
  setTextDialog: (t: { key: string; x: number; y: number } | null) => void;
  // Independent 3D workspaces share the unmodified volume. Only MPR and VRT use the bone mask.
  enterCenterline: () => Promise<void>;
  exitCenterline: () => void;
  enterMpr: () => Promise<void>;
  enterReformat: (plane: Plane) => Promise<void>;
  exitReformat: () => void;
  setReformatPlane: (plane: Plane) => void;
  setReformatIndex: (index: number) => void;
  scrollReformat: (delta: number) => void;
  enterVrt: () => Promise<void>;
  exitMpr: () => void;
  exitVrt: () => void;
  exitMprVrt: () => void; // exit whichever is open
  setMprCrosshair: (on: boolean) => void;
  setMprOblique: (on: boolean) => void;
  setMprFrames: (frames: Frames) => void;
  resetMprOblique: () => void;
  moveMprPlane: (id: string, steps: number) => void;
  setCursor: (c: Cursor) => void;
  setSlab: (patch: Partial<{ n: number; mode: SlabMode }>) => void;
  setCurvedDrawing: (on: boolean) => void;
  addCurvedMprPoint: (point: CurvedMprPoint) => void;
  removeCurvedMprPoint: () => void;
  clearCurvedMprPath: () => void;
  // smart bone segmentation
  runBone: (params?: SmartBoneParams) => Promise<void>;
  setBoneParams: (patch: Partial<SmartBoneParams>) => void;
  setBoneBrush: (mode: 'add' | 'subtract') => void;
  setBoneBrushSize: (mm: number) => void;
  /** paint a sphere at a volume coordinate into the bone mask (brush ROI) */
  brushAt: (voxel: { i: number; j: number; k: number }, radiusMm: number, mode: 'add' | 'subtract') => void;
  /** paint a continuous stroke in one mask update */
  brushStroke: (points: Array<{ i: number; j: number; k: number }>, radiusMm: number, mode: 'add' | 'subtract') => void;
  /** re-run the VRT bone cut after the mask changes */
  applyBoneToVrt: () => void;
}

const sameFoR = (a: Series, b: Series) => !!a.frameOfReference && a.frameOfReference === b.frameOfReference;

/** a placeholder BoneInfo used before the first segmentation finishes */
const stubInfo = (p: SmartBoneParams): SmartBoneInfo => ({
  threshold: p.threshold,
  lowHU: BONE_LOW_HU,
  edge: p.edge,
  boneVoxels: 0,
  percent: 0,
  boneParts: 0,
  smallKept: 0,
  grownVoxels: 0,
  step: 1,
  rimHU: 0,
  ms: 0,
});

let centerlineRequest = 0;
let reformatRequest = 0;
let boneRunToken = 0;
const newBoneState = (params: SmartBoneParams = { ...SMART_BONE_DEFAULTS }): BoneState => ({
  seriesUid: null,
  mask: null,
  grid: null,
  info: null,
  params: { ...params },
  brush: 'add',
  brushSize: 4,
  dirty: false,
  running: false,
  progress: 0,
});

export const useStore = create<Store>()((set, get) => ({
  studies: [],
  viewports: { v0: newVP('v0') },
  layout: { rows: 1, cols: 1 },
  gridIds: ['v0'],
  activeId: 'v0',
  maximized: null,
  tools: { left: 'wl', middle: 'pan', right: 'zoom', wheel: 'scroll' },
  lastMeasure: 'length',
  prevLeft: null,
  annotations: {},
  selected: null,
  drawing: null,
  settings: loadSettings(),
  cine: { playing: false, fps: 12, mode: 'loop', dir: 1 },
  sync: { scroll: 'position', wl: false, view: false },
  mpr: null,
  reformat: null,
  vrt: null,
  centerline: null,
  bone: null,
  ui: { panel: typeof window === 'undefined' || window.innerWidth >= 768, dialog: null, dialogPayload: null, busy: null, toast: null, textDialog: null },

  ingest: (insts) => {
    const s = get();
    const r = addInstances(s.studies, insts);
    const viewports = { ...s.viewports };
    // fill empty grid viewports with the newly discovered series
    const queue: string[] = [];
    for (const st of r.studies) for (const se of st.series) if (r.newSeries.includes(se.uid)) queue.push(se.uid);
    const opening: string[] = [];
    for (const id of s.gridIds) {
      if (!queue.length) break;
      if (!viewports[id].seriesUid) {
        const uid = queue.shift()!;
        const se = findSeries(r.studies, uid)!;
        viewports[id] = { ...newVP(id), seriesUid: uid, index: se.images.length > 4 ? Math.floor(se.images.length / 2) : 0 };
        if (se.modality.toUpperCase() === 'PT' || se.modality.toUpperCase() === 'NM') opening.push(id);
      }
    }
    set({ studies: r.studies, viewports });
    for (const id of opening) {
      const se = findSeries(r.studies, viewports[id].seriesUid);
      if (se) get().setOpeningWindow(id, se);
    }
    return { added: r.added, newSeries: r.newSeries };
  },

  clearAll: () => {
    clearFrameCache();
    clearVolumeCache();
    const viewports: Record<string, VP> = {};
    for (const id of Object.keys(get().viewports)) viewports[id] = newVP(id);
    set({ studies: [], viewports, annotations: {}, selected: null, drawing: null, mpr: null, reformat: null, vrt: null, centerline: null, bone: null, maximized: null, cine: { ...get().cine, playing: false } });
  },

  setLayout: (rows, cols) => {
    const s = get();
    const n = rows * cols;
    const viewports = { ...s.viewports };
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = `v${i}`;
      ids.push(id);
      if (!viewports[id]) viewports[id] = newVP(id);
    }
    // auto-fill new empty viewports with undisplayed series
    const shown = new Set(ids.map((id) => viewports[id].seriesUid).filter(Boolean));
    const all: Series[] = s.studies.flatMap((st) => st.series);
    for (const id of ids) {
      if (viewports[id].seriesUid) continue;
      const next = all.find((se) => !shown.has(se.uid));
      if (!next) break;
      shown.add(next.uid);
      viewports[id] = { ...newVP(id), seriesUid: next.uid, index: next.images.length > 4 ? Math.floor(next.images.length / 2) : 0 };
    }
    set({
      layout: { rows, cols },
      gridIds: ids,
      viewports,
      maximized: null,
      activeId: s.mpr ? s.activeId : ids.includes(s.activeId) ? s.activeId : ids[0],
    });
  },

  setActive: (id) => {
    if (get().activeId !== id) set({ activeId: id });
  },

  toggleMaximize: (id) => set((s) => ({ maximized: s.maximized === id ? null : id, activeId: id })),

  assignSeries: (id, uid) => {
    const se = findSeries(get().studies, uid);
    if (!se) return;
    set((s) => ({
      viewports: {
        ...s.viewports,
        [id]: { ...newVP(id), seriesUid: uid, index: se.images.length > 4 ? Math.floor(se.images.length / 2) : 0 },
      },
      activeId: id,
    }));
    // A PET/SPECT stack is unreadable in raw becquerel: open it on the SUV window
    // (or the percentile window when no factor exists) with the SUV palette + bar.
    const q = seriesQuant(se);
    if (q.info.kind) {
      useStore.getState().setOpeningWindow(id, se);
    }
  },

  setOpeningWindow: (id, se) => {
    const q = seriesQuant(se);
    const suv = q.needsSuv && q.suv ? q.suv.factor : null;
    const storedUnit = q.info.unit;
    const frame = findSeries(get().studies, se.uid)?.images[0];
    if (!frame) return;
    // decoding the first frame gives the real value range for the window
    void getFrame(frame).then((f) => {
      const wl = nuclearWindow(f, suv, storedUnit);
      set((s) => {
        const vp = s.viewports[id];
        if (!vp || vp.seriesUid !== se.uid) return s;
        return {
          viewports: {
            ...s.viewports,
            [id]: { ...vp, wl, palette: vp.palette === 'gray' ? 'suv' : vp.palette, fusionScale: true },
          },
        };
      });
    });
  },

  setTool: (button, tool) =>
    set((s) => ({
      tools: { ...s.tools, [button]: tool },
      lastMeasure: ['length', 'angle', 'cobb', 'ellipse', 'rect', 'polygon', 'pencil', 'probe', 'text', 'arrow'].includes(tool) && button === 'left' ? (tool as AnnType) : s.lastMeasure,
    })),
  setWheel: (w) => set((s) => ({ tools: { ...s.tools, wheel: w } })),

  patchView: (id, patch) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      const viewports = { ...s.viewports, [id]: { ...vp, ...patch } };
      if (s.sync.view && !vp.mprPlane && VIEW_KEYS.some((k) => k in patch)) {
        const vpatch: Partial<VP> = {};
        for (const k of VIEW_KEYS) if (k in patch) (vpatch as Record<string, unknown>)[k] = patch[k];
        for (const gid of s.gridIds) if (gid !== id && viewports[gid].seriesUid) viewports[gid] = { ...viewports[gid], ...vpatch };
      }
      return { viewports };
    }),

  setWL: (id, wl) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      const viewports = { ...s.viewports, [id]: { ...vp, wl } };
      if (vp.mprPlane) {
        for (const m of MPR_IDS) if (viewports[m]) viewports[m] = { ...viewports[m], wl };
      } else if (s.sync.wl) {
        for (const gid of s.gridIds) if (viewports[gid].seriesUid) viewports[gid] = { ...viewports[gid], wl };
      }
      // A fused viewport shows the PET series through its own overlay window, so
      // windowing the PET stack would otherwise leave the fusion stale. Mirror the
      // change onto every viewport that fuses THIS series (unless it opted out).
      const petUid = vp.seriesUid;
      if (petUid) {
        const pet = findSeries(s.studies, petUid);
        if (pet && isNuclearSeries(pet)) {
          const q = seriesQuant(pet);
          for (const gid of Object.keys(viewports)) {
            const t = viewports[gid];
            if (gid === id || !t?.fusion || t.fusion.seriesUid !== petUid || !t.fusionLinkWL) continue;
            // the two views use different units: the PET view in stored units (or
            // relative), the overlay in SUV once a factor exists
            const factor = q.needsSuv && q.suv ? q.suv.factor : 1;
            const base = wl ?? { wc: 0, ww: 1000 };
            viewports[gid] = {
              ...t,
              fusion: { ...t.fusion, wc: base.wc * factor, ww: Math.max(base.ww * factor, 1e-6) },
            };
          }
        }
      }
      return { viewports };
    }),

  setIndex: (id, idx) => {
    const s = get();
    const vp = s.viewports[id];
    if (!vp) return;
    if (s.reformat?.viewportId === id) {
      get().setReformatIndex(idx);
      return;
    }
    if (vp.mprPlane) {
      const m = s.mpr;
      if (!m?.volume) return;
      if (isRotated(m.frames, m.volume.zSign)) {
        // a tilted plane moves along its own normal, which is not a voxel axis any more
        get().moveMprPlane(id, idx - cursorIndex(vp.mprPlane, m.cursor));
        return;
      }
      const dims = planeDims(m.volume, vp.mprPlane);
      const v = Math.max(0, Math.min(dims.count - 1, idx));
      const c = { ...m.cursor };
      if (vp.mprPlane === 'axial') c.k = v;
      else if (vp.mprPlane === 'coronal') c.j = v;
      else c.i = v;
      set({ mpr: { ...m, cursor: c } });
      return;
    }
    const series = findSeries(s.studies, vp.seriesUid);
    if (!series) return;
    const n = series.images.length;
    const next = Math.max(0, Math.min(n - 1, idx));
    if (next === vp.index) return;
    const delta = next - vp.index;
    const viewports = { ...s.viewports, [id]: { ...vp, index: next } };

    if (s.sync.scroll !== 'off') {
      const img = series.images[next].inst;
      for (const gid of s.gridIds) {
        if (gid === id) continue;
        const o = viewports[gid];
        if (!o.seriesUid) continue;
        const os = findSeries(s.studies, o.seriesUid);
        if (!os) continue;
        if (s.sync.scroll === 'index') {
          const ni = Math.max(0, Math.min(os.images.length - 1, o.index + delta));
          viewports[gid] = { ...o, index: ni };
        } else if (sameFoR(series, os) && img.position && img.orientation) {
          const nA = norm3(cross(img.orientation[0], img.orientation[1]));
          const oi = os.images[0].inst;
          if (!oi.orientation || !oi.position) continue;
          const nB = norm3(cross(oi.orientation[0], oi.orientation[1]));
          if (Math.abs(dot(nA, nB)) < 0.98) continue;
          let best = -1;
          let bd = Infinity;
          os.images.forEach((im, i) => {
            const p = im.inst.position;
            if (!p) return;
            const d = Math.abs((p[0] - img.position![0]) * nB[0] + (p[1] - img.position![1]) * nB[1] + (p[2] - img.position![2]) * nB[2]);
            if (d < bd) {
              bd = d;
              best = i;
            }
          });
          const tol = Math.max(1, oi.sliceThickness ?? 5);
          if (best >= 0 && bd <= tol) viewports[gid] = { ...o, index: best };
        }
      }
    }
    set({ viewports });
  },

  scrollBy: (id, delta, wrap) => {
    const s = get();
    const vp = s.viewports[id];
    if (!vp) return;
    if (s.reformat?.viewportId === id) {
      get().setReformatIndex(s.reformat.index + delta);
      return;
    }
    let count = 0;
    let cur = vp.index;
    if (vp.mprPlane) {
      if (!s.mpr?.volume) return;
      count = planeDims(s.mpr.volume, vp.mprPlane).count;
      cur = cursorIndex(vp.mprPlane, s.mpr.cursor);
    } else {
      count = findSeries(s.studies, vp.seriesUid)?.images.length ?? 0;
    }
    if (!count) return;
    let idx = cur + delta;
    if (wrap) idx = ((idx % count) + count) % count;
    get().setIndex(id, idx);
  },

  rotateBy: (id, delta) => {
    const vp = get().viewports[id];
    if (!vp) return;
    const odd = vp.flipH !== vp.flipV;
    const r = (((vp.rotation + (odd ? -delta : delta)) % 360) + 360) % 360;
    get().patchView(id, { rotation: r });
  },

  toggleFlip: (id, axis) => {
    const vp = get().viewports[id];
    if (!vp) return;
    get().patchView(id, axis === 'h' ? { flipH: !vp.flipH } : { flipV: !vp.flipV });
  },

  toggleInvert: (id) => set((s) => ({ viewports: { ...s.viewports, [id]: { ...s.viewports[id], invert: !s.viewports[id].invert } } })),
  setPalette: (id, p) => set((s) => ({ viewports: { ...s.viewports, [id]: { ...s.viewports[id], palette: p } } })),

  toggleDsa: (id) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp || vp.mprPlane) return s;
      const on = !vp.dsa;
      // subtraction has a zero mean, so window around 0 when switching on
      return {
        viewports: {
          ...s.viewports,
          [id]: { ...vp, dsa: on, dsaMask: on ? vp.dsaMask ?? 0 : null, dsaShift: { x: 0, y: 0 }, wl: on ? { wc: 0, ww: 300 } : null },
        },
      };
    }),
  setDsaMask: (id, index) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      return { viewports: { ...s.viewports, [id]: { ...vp, dsa: true, dsaMask: Math.max(0, Math.round(index)), dsaShift: { x: 0, y: 0 } } } };
    }),
  setDsaShift: (id, shift) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      const c = (n: number) => Math.max(-DSA_SHIFT_MAX, Math.min(DSA_SHIFT_MAX, Math.round(n)));
      return { viewports: { ...s.viewports, [id]: { ...vp, dsaShift: { x: c(shift.x), y: c(shift.y) } } } };
    }),
  nudgeDsaShift: (id, dx, dy) => {
    const vp = get().viewports[id];
    if (!vp) return;
    const cur = vp.dsaShift ?? { x: 0, y: 0 };
    get().setDsaShift(id, { x: cur.x + dx, y: cur.y + dy });
  },
  setFusion: (id, cfg) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      // switching a PET overlay on: start its window at the clinical SUV scale
      let next = cfg;
      if (cfg && !vp.fusion) {
        const pet = findSeries(s.studies, cfg.seriesUid);
        const q = pet ? seriesQuant(pet) : null;
        if (q && q.needsSuv) next = { ...cfg, wc: 2.5, ww: 5 };
      }
      return { viewports: { ...s.viewports, [id]: { ...vp, fusion: next, subtract: cfg ? null : vp.subtract } } };
    }),

  setFusionPanels: (id, patch) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      return { viewports: { ...s.viewports, [id]: { ...vp, ...patch } } };
    }),
  setSubtract: (id, seriesUid) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      return {
        viewports: {
          ...s.viewports,
          [id]: {
            ...vp,
            subtract: seriesUid ? { seriesUid } : null,
            fusion: seriesUid ? null : vp.fusion,
            wl: seriesUid ? { wc: 0, ww: 200 } : vp.subtract ? null : vp.wl,
          },
        },
      };
    }),

  resetView: (id) =>
    set((s) => {
      const vp = s.viewports[id];
      if (!vp) return s;
      return {
        viewports: {
          ...s.viewports,
          [id]: { ...vp, zoom: 1, panX: 0, panY: 0, rotation: 0, flipH: false, flipV: false, invert: false, palette: 'gray', wl: null, dsa: false, dsaMask: null, dsaShift: { x: 0, y: 0 }, fusion: null, subtract: null, fusionScale: vp.fusionScale, fusionLinkWL: vp.fusionLinkWL },
        },
      };
    }),

  applyPreset: async (presetId) => {
    const s = get();
    const vp = s.viewports[s.activeId];
    const p = WL_PRESETS.find((x) => x.id === presetId);
    if (!vp || !p) return;
    if (p.kind === 'default') return get().setWL(vp.id, null);
    if (p.wc !== undefined && p.ww !== undefined) return get().setWL(vp.id, { wc: p.wc, ww: p.ww });
    let frame;
    if (vp.mprPlane) {
      const m = s.mpr;
      if (!m?.volume) return;
      frame = sliceFrame(m.volume, vp.mprPlane, cursorIndex(vp.mprPlane, m.cursor), m.slab);
    } else {
      const se = findSeries(s.studies, vp.seriesUid);
      if (!se) return;
      frame = await getFrame(se.images[vp.index]);
    }
    get().setWL(vp.id, p.kind === 'full' ? fullWindow(frame) : autoWindow(frame));
  },

  addAnn: (key, ann) => {
    const id = annCounter++;
    set((s) => ({ annotations: { ...s.annotations, [key]: [...(s.annotations[key] ?? []), { ...ann, id }] } }));
    return id;
  },
  updateAnn: (key, id, fn) =>
    set((s) => ({ annotations: { ...s.annotations, [key]: (s.annotations[key] ?? []).map((a) => (a.id === id ? fn(a) : a)) } })),
  removeAnn: (key, id) =>
    set((s) => ({
      annotations: { ...s.annotations, [key]: (s.annotations[key] ?? []).filter((a) => a.id !== id) },
      selected: s.selected?.id === id ? null : s.selected,
    })),
  clearAnns: (key) => set((s) => ({ annotations: { ...s.annotations, [key]: [] }, selected: s.selected?.key === key ? null : s.selected, drawing: s.drawing?.key === key ? null : s.drawing })),
  selectAnn: (sel) => set({ selected: sel }),
  setDrawing: (d) => set({ drawing: d }),

  finishDrawing: () => {
    const s = get();
    const d = s.drawing;
    if (!d) return;
    const ann = (s.annotations[d.key] ?? []).find((a) => a.id === d.id);
    if (!ann) return set({ drawing: null });
    let pts = ann.points.slice(0, -1); // remove rubber-band point
    // drop duplicates produced by double click
    pts = pts.filter((p, i) => i === 0 || Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) > 0.5);
    const min = d.type === 'polygon' ? 3 : d.type === 'angle' ? 3 : 4;
    if (pts.length < min) {
      get().removeAnn(d.key, d.id);
      return set({ drawing: null });
    }
    get().updateAnn(d.key, d.id, (a) => ({ ...a, points: pts, pending: false }));
    set({ drawing: null, selected: { key: d.key, id: d.id } });
  },
  cancelDrawing: () => {
    const d = get().drawing;
    if (!d) return;
    get().removeAnn(d.key, d.id);
    set({ drawing: null });
  },

  setCine: (patch) => set((s) => ({ cine: { ...s.cine, ...patch } })),
  setSync: (patch) => set((s) => ({ sync: { ...s.sync, ...patch } })),
  setSettings: (patch) =>
    set((s) => {
      const settings = { ...s.settings, ...patch };
      try {
        localStorage.setItem('webdicom.settings', JSON.stringify(settings));
      } catch {
        /* ignore */
      }
      return { settings };
    }),
  openDialog: (d, payload) => set((s) => ({ ui: { ...s.ui, dialog: d, dialogPayload: payload ?? null } })),

  updateIdentity: (studyUid, patch) => {
    const s = get();
    const study = s.studies.find((x) => x.uid === studyUid);
    if (!study) return { ok: false, notes: ['Study not found'] };
    const notes: string[] = [];
    let ok = false;
    const seen = new Set<Instance>();
    for (const se of study.series) {
      for (const im of se.images) {
        if (seen.has(im.inst)) continue;
        seen.add(im.inst);
        const r = applyIdentity(im.inst, patch);
        notes.push(...r.notes);
        if (r.ok) ok = true;
      }
    }
    if (ok) {
      const first = study.series[0]?.images[0]?.inst;
      if (first) {
        study.patientName = first.meta.patientName;
        study.patientId = first.meta.patientId;
        study.birthDate = first.meta.birthDate;
        study.sex = first.meta.sex;
        study.accession = first.meta.accession;
      }
      set({ studies: [...s.studies] });
    }
    return { ok, notes };
  },
  togglePanel: () => set((s) => ({ ui: { ...s.ui, panel: !s.ui.panel } })),
  toast: (text, kind = 'info') => {
    if (toastTimer) clearTimeout(toastTimer);
    set((s) => ({ ui: { ...s.ui, toast: { text, kind } } }));
    toastTimer = setTimeout(() => set((s) => ({ ui: { ...s.ui, toast: null } })), kind === 'error' ? 6000 : 3200);
  },
  setBusy: (b) => set((s) => ({ ui: { ...s.ui, busy: b } })),
  setTextDialog: (t) => set((s) => ({ ui: { ...s.ui, textDialog: t } })),

  // ──────────────────────────────────────────────────────────────────────────────
  // Centerline uses the original calibrated stack (not a display LUT, DSA,
  // fusion or VRT cut). Leave the grid viewports and tool bindings untouched.
  enterCenterline: async () => {
    const s = get();
    const workspace = s.mpr ?? s.vrt;
    if (s.centerline || s.ui.busy || workspace?.status === 'loading') return;
    const uid = workspace?.seriesUid ?? s.viewports[s.activeId]?.seriesUid;
    const series = findSeries(s.studies, uid ?? null);
    if (!series) return s.toast('Select a contrast-enhanced CT series first.', 'error');
    const error = checkCenterlineSeries(series);
    if (error) return s.toast(error, 'error');
    const activeId = workspace ? s.gridIds.find((id) => s.viewports[id].seriesUid === uid) ?? s.gridIds[0] : s.activeId;
    const first = series.images[0].inst;
    const cursor = s.mpr?.cursor ?? { i: Math.floor(first.cols / 2), j: Math.floor(first.rows / 2), k: s.viewports[activeId].index };
    if (workspace) s.exitMprVrt();
    const request = ++centerlineRequest;
    set({
      centerline: { seriesUid: series.uid, status: 'loading', volume: null, progress: 0, cursor },
      activeId, cine: { ...s.cine, playing: false }, ui: { ...s.ui, toast: null },
    });
    try {
      const volume = await getVolume(series, (progress) => {
        const current = get().centerline;
        if (!current || request !== centerlineRequest) throw new DOMException('Cancelled', 'AbortError');
        set({ centerline: { ...current, progress } });
      });
      if (get().centerline && request === centerlineRequest) {
        set({ centerline: { seriesUid: series.uid, status: 'ready', volume, progress: 1, cursor } });
      }
    } catch (e) {
      if (!get().centerline || request !== centerlineRequest) return;
      get().exitCenterline();
      get().toast(`Centerline failed: ${(e as Error).message}`, 'error');
    }
  },
  exitCenterline: () => set({ centerline: null }),

  // ── Reformat module ────────────────────────────────────────────────────────────────────
  // Independent orthogonal reformat workspace; it does not enter or mutate MPR state.
  enterReformat: async (plane) => {
    const s = get();
    if (s.centerline) return;
    const sourceUid = s.mpr?.seriesUid ?? s.vrt?.seriesUid ?? s.viewports[s.activeId]?.seriesUid ??
      s.gridIds.map((id) => s.viewports[id]?.seriesUid).find(Boolean) ?? null;
    const series = findSeries(s.studies, sourceUid);
    if (!series) return s.toast('Load a series first to use Reformat.', 'error');
    const viewportId = s.gridIds.find((id) => s.viewports[id]?.seriesUid === series.uid) ?? s.activeId;
    if (s.reformat?.seriesUid === series.uid && s.reformat.viewportId === viewportId && s.reformat.volume) {
      get().setReformatPlane(plane);
      return;
    }
    if (s.mpr) s.exitMpr();
    if (s.vrt) s.exitVrt();
    const request = ++reformatRequest;
    set({
      reformat: { seriesUid: series.uid, viewportId, status: 'loading', progress: 0, volume: null, plane, index: 0 },
      activeId: viewportId,
      cine: { ...get().cine, playing: false },
    });
    try {
      const volume = await getVolume(series, (progress) => {
        const current = get().reformat;
        if (!current || request !== reformatRequest) throw new DOMException('Cancelled', 'AbortError');
        set({ reformat: { ...current, progress } });
      });
      const current = get().reformat;
      if (!current || request !== reformatRequest) return;
      const count = planeDims(volume, plane).count;
      set({ reformat: { ...current, status: 'ready', progress: 1, volume, index: Math.floor(count / 2) } });
    } catch (error) {
      if (!get().reformat || request !== reformatRequest) return;
      set({ reformat: null });
      get().toast(`Reformat failed: ${(error as Error).message}`, 'error');
    }
  },
  exitReformat: () => {
    reformatRequest++;
    set({ reformat: null });
  },
  setReformatPlane: (plane) => set((s) => {
    if (!s.reformat?.volume) return s;
    const count = planeDims(s.reformat.volume, plane).count;
    return { reformat: { ...s.reformat, plane, index: Math.floor(count / 2) } };
  }),
  setReformatIndex: (index) => set((s) => {
    const r = s.reformat;
    if (!r?.volume) return s;
    const count = planeDims(r.volume, r.plane).count;
    return { reformat: { ...r, index: Math.max(0, Math.min(count - 1, Math.round(index))) } };
  }),
  scrollReformat: (delta) => set((s) => {
    const r = s.reformat;
    if (!r?.volume) return s;
    const count = planeDims(r.volume, r.plane).count;
    return { reformat: { ...r, index: Math.max(0, Math.min(count - 1, r.index + Math.sign(delta))) } };
  }),

  // ── MPR module ────────────────────────────────────────────────────────────────────────
  // Opens the MPR module: three orthogonal planes (axial / coronal / sagittal) in its own
  // viewport. The bone mask is segmented here and can be painted with the brush.
  enterMpr: async () => {
    const s = get();
    if (s.mpr || s.centerline) return;
    if (s.reformat) get().exitReformat();
    if (s.vrt) get().exitVrt(); // leaving VRT first so the viewports are clean
    let vp = s.viewports[s.activeId];
    if (!vp?.seriesUid) vp = s.gridIds.map((id) => s.viewports[id]).find((v) => v.seriesUid) as VP;
    const series = findSeries(s.studies, vp?.seriesUid ?? null);
    if (!series) return get().toast('Load a series first to use MPR', 'error');
    const seriesUid = series.uid;
    set({
      mpr: {
        seriesUid,
        status: 'loading',
        progress: 0,
        volume: null,
        cursor: { i: 0, j: 0, k: 0 },
        slab: { n: 1, mode: 'mip' },
        crosshair: true,
        restoreTool: false,
        frames: nativeFrames(1),
        obliqueMode: false,
        curvedPath: [],
        curvedDrawing: false,
      },
      maximized: null,
      cine: { ...s.cine, playing: false },
    });
    try {
      const vol = await getVolume(series, (p) => {
        const m = get().mpr;
        if (m && m.status === 'loading') set({ mpr: { ...m, progress: p } });
      });
      if (!get().mpr) return; // cancelled
      const cursor = { i: Math.floor(vol.cols / 2), j: Math.floor(vol.rows / 2), k: Math.floor(vol.depth / 2) };
      const viewports = { ...get().viewports };
      for (const id of MPR_IDS) viewports[id] = newVP(id, MPR_PLANES[id]);
      set((st) => ({
        viewports,
        mpr: { ...st.mpr!, status: 'ready', volume: vol, cursor, frames: nativeFrames(vol.zSign), obliqueMode: false },
        activeId: 'm-axial',
        prevLeft: st.tools.left,
        tools: { ...st.tools, left: 'crosshair' },
      }));
    } catch (e) {
      set({ mpr: null });
      get().toast(`MPR failed: ${(e as Error).message}`, 'error');
    }
  },

  exitMpr: () =>
    set((s) => ({
      mpr: null,
      maximized: null,
      activeId: s.gridIds[0],
      tools: { ...s.tools, left: s.prevLeft ?? (s.tools.left === 'crosshair' ? 'wl' : s.tools.left) },
      prevLeft: null,
      cine: { ...s.cine, playing: false },
    })),

  // ── VRT module ────────────────────────────────────────────────────────────────────────
  // Opens the VRT module: a volume-rendered 3D view in its own viewport. Bone segmentation
  // is launched explicitly from the VRT settings panel (not automatically on entry).
  enterVrt: async () => {
    const s = get();
    if (s.vrt || s.centerline) return;
    if (s.reformat) get().exitReformat();
    if (s.mpr) get().exitMpr(); // leaving MPR first so the viewports are clean
    let vp = s.viewports[s.activeId];
    if (!vp?.seriesUid) vp = s.gridIds.map((id) => s.viewports[id]).find((v) => v.seriesUid) as VP;
    const series = findSeries(s.studies, vp?.seriesUid ?? null);
    if (!series) return get().toast('Load a series first to use VRT', 'error');
    const seriesUid = series.uid;
    set({
      vrt: { seriesUid, status: 'loading', progress: 0, volume: null },
      maximized: null,
      cine: { ...s.cine, playing: false },
    });
    try {
      const vol = await getVolume(series, (p) => {
        const v = get().vrt;
        if (v && v.status === 'loading') set({ vrt: { ...v, progress: p } });
      });
      if (!get().vrt) return; // cancelled
      set((st) => ({
        vrt: { ...st.vrt!, status: 'ready', progress: 1, volume: vol },
        activeId: 'vrt',
      }));
    } catch (e) {
      set({ vrt: null });
      get().toast(`VRT failed: ${(e as Error).message}`, 'error');
    }
  },

  exitVrt: () =>
    set((s) => ({
      vrt: null,
      maximized: null,
      activeId: s.gridIds[0],
      cine: { ...s.cine, playing: false },
    })),

  // Exit whichever module is open (MPR, VRT, or both).
  exitMprVrt: () => {
    const s = get();
    if (s.mpr) return get().exitMpr();
    if (s.vrt) return get().exitVrt();
  },

  setMprCrosshair: (on) =>
    set((s) => {
      if (!s.mpr) return s;
      let tools = s.tools;
      let restoreTool = s.mpr.restoreTool;
      if (!on && s.tools.left === 'crosshair') {
        // the left button would otherwise do nothing: hand it to windowing until the crosshair returns
        tools = { ...s.tools, left: 'wl' };
        restoreTool = true;
      } else if (on && restoreTool && s.tools.left === 'wl') {
        tools = { ...s.tools, left: 'crosshair' };
        restoreTool = false;
      } else if (on) {
        restoreTool = false;
      }
      return { mpr: { ...s.mpr, crosshair: on, obliqueMode: on ? s.mpr.obliqueMode : false, restoreTool }, tools };
    }),

  // ──────────────────────────────────────────────────────────────────────────────
  // Smart bone segmentation (launched from the VRT module)
  // ──────────────────────────────────────────────────────────────────────────────
  runBone: async (overrides) => {
    const s = get();
    const vol = s.vrt?.volume ?? s.mpr?.volume ?? null;
    if (!vol || vol.unit !== 'HU') return;
    const seriesUid = s.vrt?.seriesUid ?? s.mpr?.seriesUid ?? vol.seriesUid;
    const previous = s.bone?.seriesUid === seriesUid ? s.bone : newBoneState();
    const params = { ...previous.params, ...overrides };
    const token = ++boneRunToken;

    set((st) => {
      const current = st.bone ?? newBoneState(params);
      const b = current.seriesUid === seriesUid
        ? current
        : { ...newBoneState(params), brush: current.brush, brushSize: current.brushSize };
      return { bone: { ...b, seriesUid, params, running: true, progress: 0 } };
    });

    try {
      const res = await segmentBone(
        {
          data: vol.data,
          cols: vol.cols,
          rows: vol.rows,
          depth: vol.depth,
          sx: vol.sx,
          sy: vol.sy,
          sz: vol.sz,
          min: vol.min,
          max: vol.max,
          zSign: vol.zSign,
        },
        params,
        {
          isCancelled: () => token !== boneRunToken,
          onProgress: (progress) =>
            set((st) => {
              if (token !== boneRunToken || !st.bone) return st;
              return { bone: { ...st.bone, progress } };
            }),
        }
      );
      if (token !== boneRunToken) return;
      set((st) => {
        const b = st.bone ?? newBoneState(params);
        return { bone: { ...b, seriesUid, mask: res.mask, grid: res.grid, info: res.info, params, running: false, progress: 1, dirty: true } };
      });
      get().applyBoneToVrt();
      get().toast(`Bone segmentation: ${res.info.boneParts} part${res.info.boneParts !== 1 ? 's' : ''}, ${res.info.percent.toFixed(1)} %`, 'success');
    } catch (e) {
      if (token !== boneRunToken || (e as Error).name === 'AbortError') return;
      set((st) => (st.bone ? { bone: { ...st.bone, running: false, progress: 0 } } : st));
      get().toast(`Bone segmentation failed: ${(e as Error).message}`, 'error');
    }
  },

  setBoneParams: (patch) =>
    set((s) => {
      const b = s.bone ?? newBoneState();
      return { bone: { ...b, params: { ...b.params, ...patch } } };
    }),

  setBoneBrush: (mode) =>
    set((s) => {
      const b = s.bone ?? newBoneState();
      return { bone: { ...b, brush: mode } };
    }),

  setBoneBrushSize: (mm) =>
    set((s) => {
      const b = s.bone ?? newBoneState();
      return { bone: { ...b, brushSize: mm } };
    }),

  brushAt: (voxel, radiusMm, mode) => get().brushStroke([voxel], radiusMm, mode),

  brushStroke: (points, radiusMm, mode) =>
    set((s) => {
      const b = s.bone;
      const vol = s.vrt?.volume ?? s.mpr?.volume ?? null;
      if (!b?.mask || !b.grid || !vol || (b.seriesUid && b.seriesUid !== vol.seriesUid) || points.length === 0) return s;

      // Resample the drag in physical space so a fast pointer movement still paints a
      // continuous stroke. Clone the large mask only once for the whole gesture.
      const spacing = Math.max(0.25, Math.min(radiusMm * 0.5, 2));
      const centers: Array<{ i: number; j: number; k: number }> = [points[0]];
      for (let p = 1; p < points.length; p++) {
        const a = points[p - 1];
        const z = points[p];
        const distance = Math.hypot((z.i - a.i) * vol.sx, (z.j - a.j) * vol.sy, (z.k - a.k) * vol.sz);
        const steps = Math.max(1, Math.ceil(distance / spacing));
        for (let n = 1; n <= steps; n++) {
          const t = n / steps;
          centers.push({ i: a.i + (z.i - a.i) * t, j: a.j + (z.j - a.j) * t, k: a.k + (z.k - a.k) * t });
        }
      }

      const mask = b.mask.slice();
      const boneVol = { data: vol.data, cols: vol.cols, rows: vol.rows, depth: vol.depth, sx: vol.sx, sy: vol.sy, sz: vol.sz, min: vol.min, max: vol.max, zSign: vol.zSign };
      let changed = 0;
      for (const center of centers) changed += brushMask(boneVol, mask, b.grid, center, radiusMm, mode).changed;
      if (changed === 0) return s;

      const N = vol.cols * vol.rows * vol.depth;
      const oldCount = b.info?.boneVoxels ?? b.mask.reduce((sum, value) => sum + value, 0);
      const count = Math.max(0, Math.min(N, oldCount + (mode === 'add' ? changed : -changed)));
      const info = { ...(b.info ?? stubInfo(b.params)), boneVoxels: count, percent: (100 * count) / N };
      return { bone: { ...b, mask, info, dirty: true } };
    }),

  applyBoneToVrt: () => {
    // VrtPane observes the fresh mask reference and updates the one named removal cut.
    set((s) => (s.bone ? { bone: { ...s.bone, dirty: true } } : s));
  },

  setMprOblique: (on) =>
    set((s) => {
      if (!s.mpr) return s;
      let tools = s.tools;
      const m = { ...s.mpr, obliqueMode: on };
      if (on) {
        // the handles live on the crosshair lines, so the crosshair must be shown and be the left tool
        m.crosshair = true;
        m.restoreTool = false;
        if (s.tools.left !== 'crosshair') tools = { ...s.tools, left: 'crosshair' };
      }
      return { mpr: m, tools };
    }),
  setMprFrames: (frames) => set((s) => (s.mpr ? { mpr: { ...s.mpr, frames } } : s)),
  resetMprOblique: () =>
    set((s) => {
      const m = s.mpr;
      if (!m?.volume) return s;
      const v = m.volume;
      const cl = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)));
      return {
        mpr: {
          ...m,
          frames: nativeFrames(v.zSign),
          cursor: { i: cl(m.cursor.i, v.cols - 1), j: cl(m.cursor.j, v.rows - 1), k: cl(m.cursor.k, v.depth - 1) },
        },
      };
    }),
  moveMprPlane: (id, steps) =>
    set((s) => {
      const vp = s.viewports[id];
      const m = s.mpr;
      if (!vp?.mprPlane || !m?.volume) return s;
      return { mpr: { ...m, cursor: moveAlongNormal(m.volume, vp.mprPlane, m.frames, m.cursor, steps) } };
    }),

  setCursor: (c) => set((s) => (s.mpr ? { mpr: { ...s.mpr, cursor: c } } : s)),
  setSlab: (patch) => set((s) => (s.mpr ? { mpr: { ...s.mpr, slab: { ...s.mpr.slab, ...patch } } } : s)),
  setCurvedDrawing: (on) => set((s) => (s.mpr ? { mpr: { ...s.mpr, curvedDrawing: on } } : s)),
  addCurvedMprPoint: (point) =>
    set((s) => {
      const m = s.mpr;
      if (!m?.volume) return s;
      const p = { i: Math.max(0, Math.min(m.volume.cols - 1, point.i)), j: Math.max(0, Math.min(m.volume.rows - 1, point.j)) };
      const last = m.curvedPath[m.curvedPath.length - 1];
      if (last && Math.hypot((p.i - last.i) * m.volume.sx, (p.j - last.j) * m.volume.sy) < 0.75) return s;
      return { mpr: { ...m, curvedPath: [...m.curvedPath, p] } };
    }),
  removeCurvedMprPoint: () => set((s) => (s.mpr ? { mpr: { ...s.mpr, curvedPath: s.mpr.curvedPath.slice(0, -1) } } : s)),
  clearCurvedMprPath: () => set((s) => (s.mpr ? { mpr: { ...s.mpr, curvedPath: [], curvedDrawing: false } } : s)),
}));

export function activeSeries(): Series | null {
  const s = useStore.getState();
  const vp = s.viewports[s.activeId];
  return findSeries(s.studies, vp?.seriesUid ?? null);
}

// Console debugging: append ?debug to the URL to expose window.__store / window.__getFrame.
if (typeof window !== 'undefined' && /[?&]debug\b/.test(window.location.search)) {
  (window as unknown as { __store: typeof useStore }).__store = useStore;
  (window as unknown as { __getFrame: typeof getFrame }).__getFrame = getFrame;
  (window as unknown as { __fusion: unknown }).__fusion = { resampleHU, matchSlice, getOverlayWL };
  (window as unknown as { __nuclear: unknown }).__nuclear = { detectNuclear, seriesQuant, quantUnit };
  (window as unknown as { __bone: unknown }).__bone = { computeBoneMask, autoBoneThreshold, segmentBone, brushMask };
  (window as unknown as { __mpr: unknown }).__mpr = { nativeFrames, rotateFrames, obliqueFrame, sliceFrame, mprLines, shiftImage };
}

