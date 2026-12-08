/**
 * Vessel analysis module — shared types.
 *
 * Coordinate conventions (used by every file in src/vessel):
 *   voxel index (i, j, k)  = column, row, slice
 *   patient mm  P(i,j,k)   = origin + rowCos·i·sx + colCos·j·sy + normal·k·sz
 *   patient axes           = DICOM LPS: +x left, +y posterior, +z superior
 *   clock positions        = cross-section seen from the feet (radiology axial):
 *                            12 = anterior, 3 = patient's left, 6 = posterior, 9 = right
 */
import type { V3 } from '../dicom/types';

export type { V3 };

export interface PatientMeta {
  name: string;
  id: string;
  birthDate?: string;
  sex?: string;
  studyDate?: string;
  accession?: string;
  studyDesc?: string;
  seriesDesc?: string;
  institution?: string;
}

/** A CT/MR volume in the shape the vessel module needs (adapter or demo). */
export interface VVol {
  cols: number;
  rows: number;
  depth: number;
  /** mm between columns / rows / slices */
  sx: number;
  sy: number;
  sz: number;
  data: Int16Array | Float32Array;
  min: number;
  max: number;
  wc: number;
  ww: number;
  unit: string;
  rowCos: V3;
  colCos: V3;
  normal: V3;
  origin: V3;
  /** +1: slice index increases toward the top of coronal images (reversed normal) */
  zSign: 1 | -1;
  description: string;
  modality: string;
  patient: PatientMeta;
  source: 'series' | 'demo';
}

/** Grid geometry of a (possibly decimated) mask. */
export interface Dims {
  cols: number;
  rows: number;
  depth: number;
  sx: number;
  sy: number;
  sz: number;
}

export interface SegSettings {
  /** auto (Otsu on the contrast histogram) or a manual value */
  autoThreshold: boolean;
  threshold: number;
  /** exclude voxels above this HU from the lumen (bone, very dense calcium); 0 = keep everything */
  boneCap: number;
  /** keep only components at least this big (mL) */
  minComponentMl: number;
  /** 'largest' = biggest component, 'all' = every component above minComponentMl, 'seed' = component at the seed */
  componentMode: 'largest' | 'all' | 'seed';
  /** morphological closing radius in mm to bridge small gaps (0 = off) */
  fillGapsMm: number;
  /** wall ring thickness around the lumen in mm */
  wallMm: number;
  /** Gaussian smoothing before thresholding, in mm (0 = off) */
  blurMm: number;
}

export interface SegComponent {
  label: number;
  voxels: number;
  ml: number;
  seed: [number, number, number];
  kept: boolean;
}

export interface Segmentation {
  /** mask grid (decimated when the source volume is very large) */
  dims: Dims;
  /** decimation factor applied to the source volume (1 = none) */
  decim: number;
  /** 1 = contrast-filled lumen */
  lumen: Uint8Array;
  /** 1 = vessel wall / thrombus / calcium around the kept lumen */
  wall: Uint8Array;
  /** lumen ∪ wall — the surface that is rendered and exported */
  fg: Uint8Array;
  /** every thresholded contrast voxel (also branches not connected to the main vessel) */
  contrast: Uint8Array;
  /** distance from each lumen voxel to the nearest non-lumen voxel, mm */
  edt: Float32Array;
  components: SegComponent[];
  threshold: number;
  boneCap: number;
  stats: {
    lumenMl: number;
    wallMl: number;
    voxels: number;
    totalVoxels: number;
    ms: number;
  };
}

export interface SectionMeasurement {
  /** iso area diameter, mm */
  dEq: number;
  /** minimum diameter through the centroid, mm */
  dMin: number;
  /** maximum diameter, mm */
  dMax: number;
  areaMm2: number;
  /** boundary radii, mm, one per ray */
  radii: number[];
  /** boundary points in local (u, v) mm coordinates, [u,v] pairs */
  outline: Array<[number, number]>;
}

export interface CenterlinePoint {
  /** patient mm position */
  mm: V3;
  /** continuous voxel coordinates in the segmentation grid */
  vox: [number, number, number];
  /** distance from the first point along the centerline, mm */
  arc: number;
  /** unit tangent in patient mm */
  tangent: V3;
  /** in-plane left-ish and anterior-ish unit axes (patient mm) */
  u: V3;
  v: V3;
  /** local lumen radius from the distance transform, mm */
  radius: number;
  /** cross-section diameters of the contrast lumen */
  dEq: number;
  dMin: number;
  dMax: number;
  /** diameters of lumen + vessel wall (thrombus included), when measured */
  outerEq?: number;
  outerMin?: number;
  outerMax?: number;
  /** local curvature, 1/mm */
  curvature: number;
  /** point cloud id (0 = main centreline, 1.. = branches) */
  part: number;
}

export interface Centerline {
  pts: CenterlinePoint[];
  length: number;
  /** the two user/auto seeds, voxel coordinates of the segmentation grid */
  start: [number, number, number];
  end: [number, number, number];
  ms: number;
}

export interface BranchCandidate {
  id: number;
  /** auto name, editable in the UI */
  name: string;
  /** arc position of the ostium on the main centerline, mm */
  ostiumArc: number;
  /** clock position in hours (1..12, one decimal) */
  clock: number;
  /** diameter of the ostium, mm */
  diameter: number;
  /** how far the branch extends away from the aorta, mm */
  length: number;
  /** unit direction in patient mm */
  dir: V3;
  /** branch centreline (points from the ostium outward), empty when the probe failed */
  path: CenterlinePoint[];
  /** 'L' / 'R' when the branch is identified as an iliac, empty otherwise */
  side: '' | 'L' | 'R';
  /** true when the user renamed it */
  custom: boolean;
  /** the probe leaves the parent vessel (used to tell branches from the bifurcation) */
  diverging?: boolean;
  /**
   * calibre of the branch a few mm past the ostium ÷ the parent's calibre. A side branch
   * is clearly narrower (<0.5); a continuation (iliac bifurcation, arch) is not.
   */
  calibreRatio?: number;
}

export interface ProfileSample {
  arc: number;
  /** contrast lumen diameters */
  dEq: number;
  dMin: number;
  dMax: number;
  /** lumen + wall diameters (present when the wall was segmented) */
  outerEq?: number;
  outerMin?: number;
  outerMax?: number;
}

export type AnalysisMode = 'evar' | 'tevar' | 'fevar';

export interface LandingZone {
  key: 'proximal' | 'distal' | 'iliacL' | 'iliacR';
  label: string;
  fromArc: number;
  toArc: number;
  length: number;
  /** outer (lumen + wall) diameters — the values stent sizing uses */
  dMin: number;
  dMax: number;
  dAvg: number;
  /** contrast lumen diameters */
  lMin: number;
  lMax: number;
  lAvg: number;
  /** largest change of tangent direction inside the zone, degrees */
  angulation: number;
  /** angle between the tangent at both ends, degrees */
  deltaAngle: number;
  /** % of wall voxels >= 300 HU */
  calcPct: number;
  /** % of wall voxels < 150 HU (thrombus / soft plaque) */
  softPct: number;
  calcGrade: 0 | 1 | 2 | 3;
  softGrade: 0 | 1 | 2 | 3;
}

export interface DeviceChoice {
  diameter: number;
  length: number;
  /** required (measured) diameter / length the choice is based on */
  needDiameter: number;
  needLength: number;
  oversizePct: number;
}

export interface StentPlan {
  proximal: DeviceChoice | null;
  distal: DeviceChoice | null;
  limbs: Array<{ side: 'L' | 'R'; device: DeviceChoice | null }>;
  /** proximal neck length (or TEVAR landing length), mm */
  neckLength: number;
  /** aneurysm / pathology max diameter, mm */
  maxDiameter: number;
  maxDiameterArc: number;
  /** bifurcation angle between the two common iliac axes, degrees */
  bifurcationAngle: number;
  warnings: string[];
  notes: string[];
}

/** the shape the report needs from the analysis result (keeps analysis.ts and report.ts decoupled) */
export interface AnalysisResultLike {
  profile: ProfileSample[];
  zones: LandingZone[];
  plan: StentPlan;
  landmarks: Array<{ label: string; arc: number; diameter: number }>;
  warnings: string[];
  notes: string[];
}

export interface VesselReport {
  patient: PatientMeta;
  series: { description: string; modality: string; source: 'series' | 'demo'; dims: string; spacing: string; threshold: number };
  mode: AnalysisMode;
  generatedAt: string;
  centerlineLength: number;
  centerlineStart: V3;
  centerlineEnd: V3;
  tortuosity: number;
  maxTortuosity: number;
  profile: ProfileSample[];
  branches: BranchCandidate[];
  landing: LandingZone[];
  plan: StentPlan;
  segmentation: Segmentation['stats'] & { threshold: number; decim: number };
  landmarks: { label: string; arc: number; diameter: number }[];
  notes: string[];
  disclaimer: string;
}

export const VESSEL_DISCLAIMER =
  'Generated by the WebDICOM Viewer vessel-analysis module for demonstration and research. ' +
  'Not a medical device. All measurements must be verified by a qualified clinician before any clinical decision.';

export const CLOCK_LABELS = ['12', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'];
