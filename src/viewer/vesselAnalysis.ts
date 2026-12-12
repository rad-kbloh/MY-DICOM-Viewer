/**
 * Vessel analysis data model and helpers.
 *
 * Supports two modes:
 *  - a bundled demo dataset (synthetic CTA phantom, like the reference module)
 *  - a traced centerline sampled from a real loaded volume
 *
 * The demo data is deterministic and contains no patient information.
 */
import type { Volume } from './volume';
import type { CurvedMprPoint, CurvedMprResult } from './curvedMpr';
import { buildCurvedMpr } from './curvedMpr';

export type Calcification = 'None' | 'Mild' | 'Moderate' | 'Heavy';
export type Severity = 'normal' | 'mild' | 'moderate' | 'significant';

export interface VesselNode {
  id: string;
  name: string;
  short: string;
  group: string;
  depth: number;
  parent: string | null;
  lengthMm: number;
  dMin: number;
  dMax: number;
  stenosisPct: number;
  calcification: Calcification;
  location: string;
  /** nominal reference diameter used for % stenosis display */
  refDiameter: number;
}

export interface VesselFinding {
  vesselId: string;
  severity: 'moderate' | 'severe';
  level: string;
  title: string;
  detail: string;
  location: string;
  stenosisPct: number;
  dMin: number;
  refDiameter: number;
}

export interface VesselProfilePoint {
  t: number;      // 0..1 along centerline
  mm: number;     // distance from proximal end
  d: number;      // lumen diameter (mm)
  hu?: number;    // sampled attenuation (real trace mode)
}

export interface VesselProfile {
  points: VesselProfilePoint[];
  min: number;
  max: number;
  stenosisPos: number; // 0..1
  nominal: VesselProfilePoint[];
  refDiameter: number;
}

export interface StentPlan {
  vesselId: string;
  lengthMm: number;
  diameterMm: number;
  oversizingPct: number;
  proximalLandingMm: number;
  distalLandingMm: number;
  proximalDiameterMm: number;
  distalDiameterMm: number;
  note: string;
}

export interface VesselAnalysisModel {
  source: 'demo' | 'trace';
  studyLabel: string;
  patientLabel: string;
  seriesLabel: string;
  vessels: VesselNode[];
  findings: VesselFinding[];
  stentPlans: Record<string, StentPlan>;
  /** for real trace mode: the traced path and its CPR */
  tracedPath?: CurvedMprPoint[];
  tracedCpr?: CurvedMprResult | null;
  tracedSliceK?: number;
}

export function severityOf(v: Pick<VesselNode, 'stenosisPct'>): Severity {
  if (v.stenosisPct >= 50) return 'significant';
  if (v.stenosisPct >= 25) return 'moderate';
  if (v.stenosisPct >= 15) return 'mild';
  return 'normal';
}

export function severityLabel(v: Pick<VesselNode, 'stenosisPct'>): string {
  const s = severityOf(v);
  if (s === 'significant') return 'Significant';
  if (s === 'moderate') return 'Moderate';
  if (s === 'mild') return 'Mild';
  return 'Normal';
}

export function severityTone(v: Pick<VesselNode, 'stenosisPct'>): 'danger' | 'warn' | 'ok' {
  if (v.stenosisPct >= 50) return 'danger';
  if (v.stenosisPct >= 20) return 'warn';
  return 'ok';
}

export function clamp(v: number, a: number, b: number) { return Math.min(b, Math.max(a, v)); }
export function fmt(n: number, d = 1) { return Number(n).toFixed(d); }

/* ---------------- demo dataset (synthetic phantom) ---------------- */

export const DEMO_VESSELS: VesselNode[] = [
  { id: 'aorta',   name: 'Aorta',               short: 'AORTA', group: 'Aorta & branches',  depth: 0, parent: null,          lengthMm: 235, dMin: 21.4, dMax: 27.8, stenosisPct: 0,  calcification: 'Heavy',    location: 'Infrarenal aorta',          refDiameter: 26.2 },
  { id: 'bifurcation', name: 'Aortic bifurcation', short: 'BIF', group: 'Aorta & branches',  depth: 1, parent: 'aorta',       lengthMm: 18,  dMin: 17.2, dMax: 19.4, stenosisPct: 8,  calcification: 'Moderate', location: 'Aortic bifurcation',        refDiameter: 18.8 },
  { id: 'celiac',  name: 'Celiac trunk',         short: 'CT',   group: 'Aorta & branches',  depth: 1, parent: 'aorta',       lengthMm: 32,  dMin: 7.2,  dMax: 8.4,  stenosisPct: 0,  calcification: 'Mild',     location: 'Celiac trunk',              refDiameter: 8.1 },
  { id: 'sma',     name: 'Superior mesenteric',  short: 'SMA',  group: 'Aorta & branches',  depth: 1, parent: 'aorta',       lengthMm: 41,  dMin: 7.8,  dMax: 8.6,  stenosisPct: 12, calcification: 'Mild',     location: 'SMA proximal',              refDiameter: 8.4 },
  { id: 'renalL',  name: 'Left renal artery',    short: 'L RA', group: 'Aorta & branches',  depth: 1, parent: 'aorta',       lengthMm: 48,  dMin: 5.9,  dMax: 6.4,  stenosisPct: 0,  calcification: 'Mild',     location: 'Left renal artery',         refDiameter: 6.3 },
  { id: 'renalR',  name: 'Right renal artery',   short: 'R RA', group: 'Aorta & branches',  depth: 1, parent: 'aorta',       lengthMm: 46,  dMin: 4.1,  dMax: 5.9,  stenosisPct: 38, calcification: 'Moderate', location: 'Right renal artery ostium', refDiameter: 5.7 },
  { id: 'rcia',    name: 'Right common iliac',   short: 'R CIA',group: 'Right iliofemoral', depth: 0, parent: 'bifurcation', lengthMm: 62,  dMin: 6.4,  dMax: 9.6,  stenosisPct: 18, calcification: 'Moderate', location: 'Right common iliac artery', refDiameter: 9.0 },
  { id: 'rext',    name: 'Right external iliac', short: 'R EIA',group: 'Right iliofemoral', depth: 1, parent: 'rcia',        lengthMm: 118, dMin: 3.2,  dMax: 7.4,  stenosisPct: 54, calcification: 'Moderate', location: 'Right external iliac artery',refDiameter: 6.9 },
  { id: 'rint',    name: 'Right internal iliac', short: 'R IIA',group: 'Right iliofemoral', depth: 1, parent: 'rcia',        lengthMm: 36,  dMin: 5.2,  dMax: 6.1,  stenosisPct: 0,  calcification: 'Mild',     location: 'Right internal iliac artery',refDiameter: 5.9 },
  { id: 'rfem',    name: 'Right common femoral', short: 'R CFA',group: 'Right iliofemoral', depth: 1, parent: 'rext',        lengthMm: 74,  dMin: 5.9,  dMax: 7.0,  stenosisPct: 12, calcification: 'Mild',     location: 'Right common femoral artery',refDiameter: 6.8 },
  { id: 'lcia',    name: 'Left common iliac',    short: 'L CIA',group: 'Left iliofemoral',  depth: 0, parent: 'bifurcation', lengthMm: 60,  dMin: 7.8,  dMax: 9.8,  stenosisPct: 14, calcification: 'Mild',     location: 'Left common iliac artery',  refDiameter: 9.2 },
  { id: 'lext',    name: 'Left external iliac',  short: 'L EIA',group: 'Left iliofemoral',  depth: 1, parent: 'lcia',        lengthMm: 112, dMin: 4.4,  dMax: 7.6,  stenosisPct: 58, calcification: 'Heavy',    location: 'Left external iliac artery', refDiameter: 7.1 },
  { id: 'lint',    name: 'Left internal iliac',  short: 'L IIA',group: 'Left iliofemoral',  depth: 1, parent: 'lcia',        lengthMm: 34,  dMin: 4.9,  dMax: 6.0,  stenosisPct: 0,  calcification: 'Mild',     location: 'Left internal iliac artery', refDiameter: 5.8 },
  { id: 'lfem',    name: 'Left common femoral',  short: 'L CFA',group: 'Left iliofemoral',  depth: 1, parent: 'lext',        lengthMm: 70,  dMin: 6.2,  dMax: 7.2,  stenosisPct: 9,  calcification: 'Mild',     location: 'Left common femoral artery', refDiameter: 7.0 },
];

export const DEMO_FINDINGS: VesselFinding[] = [
  { vesselId: 'rext',  severity: 'severe',   level: 'Significant', title: 'Focal stenosis · right external iliac', detail: 'Distal third · concentric mixed plaque', location: '55% along centerline', stenosisPct: 54, dMin: 3.2, refDiameter: 6.9 },
  { vesselId: 'lext',  severity: 'severe',   level: 'Significant', title: 'Focal stenosis · left external iliac',  detail: 'Mid segment · calcified plaque',         location: '48% along centerline', stenosisPct: 58, dMin: 4.4, refDiameter: 7.1 },
  { vesselId: 'renalR',severity: 'moderate', level: 'Moderate',    title: 'Ostial narrowing · right renal artery', detail: 'Proximal ostium · non-calcified plaque', location: '24% along centerline', stenosisPct: 38, dMin: 4.1, refDiameter: 5.7 },
];

export function defaultStentPlan(v: VesselNode): StentPlan {
  const sten = v.stenosisPct >= 15;
  const oversizing = v.id === 'renalR' ? 10 : 8;
  const diameter = +(Math.max(v.dMin + 1.2, v.dMax * 0.86)).toFixed(1);
  const length = sten ? (v.lengthMm < 60 ? 40 : v.lengthMm < 100 ? 60 : 80) : Math.min(100, Math.max(40, Math.round(v.lengthMm * 0.7 / 10) * 10));
  const proxD = +(v.dMax * 0.96).toFixed(1);
  const distD = +(Math.max(v.dMin + 0.8, v.dMax * 0.84)).toFixed(1);
  return {
    vesselId: v.id,
    lengthMm: length,
    diameterMm: diameter,
    oversizingPct: oversizing,
    proximalLandingMm: Math.max(10, Math.round(v.lengthMm * 0.12)),
    distalLandingMm: Math.max(10, Math.round(v.lengthMm * 0.14)),
    proximalDiameterMm: proxD,
    distalDiameterMm: distD,
    note: sten
      ? `Suggested ${v.calcification === 'Heavy' ? 'balloon-expandable covered' : 'self-expanding covered'} stent for ${v.name.toLowerCase()}. Verify landing zones and oversizing against cross-sections before intervention.`
      : `No significant stenosis. Stent sizing shown for planning reference only.`,
  };
}

/* ---------------- deterministic diameter profile (demo) ---------------- */

const profileCache = new Map<string, VesselProfile>();

export function getDemoProfile(v: VesselNode): VesselProfile {
  const hit = profileCache.get(v.id);
  if (hit) return hit;
  const n = v.lengthMm < 50 ? 22 : Math.max(28, Math.round(v.lengthMm / 3.8));
  const pts: VesselProfilePoint[] = [];
  // seeded pseudo-random for stable rendering
  let seed = v.id.split('').reduce((a, c) => a + c.charCodeAt(0), 0) + 17;
  const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const hasStenosis = v.stenosisPct >= 15;
  const stPos = v.id === 'renalR' ? 0.24 : (v.id === 'lext' ? 0.47 : 0.55);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const distalFloor = hasStenosis ? Math.max(v.dMin + 1.2, v.dMax * 0.74) : v.dMin;
    let base = v.dMax - (v.dMax - distalFloor) * Math.pow(t, 0.78);
    base += Math.sin(t * Math.PI * 2.2 + (seed % 5)) * (v.dMax - v.dMin) * 0.035;
    if (hasStenosis) {
      const sigma = 0.052 + (v.id === 'renalR' ? 0.03 : 0);
      const g = Math.exp(-Math.pow(t - stPos, 2) / (2 * sigma * sigma));
      base -= (base - v.dMin) * g;
    } else {
      const g = Math.exp(-Math.pow(t - 0.93, 2) / (2 * 0.08 * 0.08));
      base -= (base - v.dMin) * g * 0.9;
    }
    base += (rand() - 0.5) * 0.13;
    base = clamp(base, v.dMin, v.dMax);
    pts.push({ t, d: +base.toFixed(2), mm: +(t * v.lengthMm).toFixed(1) });
  }
  pts[0].d = v.dMax;
  if (hasStenosis) {
    const minPt = pts.reduce((a, b) => b.d < a.d ? b : a, pts[0]);
    minPt.d = v.dMin;
    const idx = Math.round(stPos * (n - 1));
    if (pts[idx]) pts[idx].d = v.dMin;
  }
  const min = Math.min(...pts.map((p) => p.d));
  const max = Math.max(...pts.map((p) => p.d));
  const nominal = pts.map((p) => ({
    t: p.t,
    mm: p.mm,
    d: +Math.max(v.dMin, v.dMax - (v.dMax - v.dMin) * Math.pow(p.t, 0.8) * (hasStenosis ? 0.32 : 0.72)).toFixed(2),
  }));
  const res: VesselProfile = { points: pts, min, max, stenosisPos: hasStenosis ? stPos : 0.94, nominal, refDiameter: v.refDiameter };
  profileCache.set(v.id, res);
  return res;
}

export function diameterAt(v: VesselNode, t: number): number {
  const p = getDemoProfile(v);
  const i = clamp(Math.round(t * (p.points.length - 1)), 0, p.points.length - 1);
  return p.points[i].d;
}

export function stenosisAt(v: VesselNode, t: number): number {
  const d = diameterAt(v, t);
  const ref = Math.max(v.refDiameter - (v.dMax - v.dMin) * 0.12 * t, v.dMin + 0.4);
  return Math.max(0, Math.round((1 - d / ref) * 100));
}

/* ---------------- real volume sampling (traced centerline) ---------------- */

export interface TraceSampleOptions {
  /** slice index (k) to sample; defaults to middle slice */
  sliceK?: number;
  /** HU threshold considered "lumen" when scanning outward from centerline (default 120) */
  lumenThresholdHU?: number;
  /** max radius to scan in mm (default 25) */
  maxRadiusMm?: number;
}

export interface TracedVesselResult {
  vessel: VesselNode;
  profile: VesselProfile;
  cpr: CurvedMprResult | null;
  path: CurvedMprPoint[];
  sliceK: number;
  meanHU: number;
}

function bilinearHU(vol: Volume, x: number, y: number, k: number): number {
  const x0 = Math.floor(clamp(x, 0, vol.cols - 1));
  const y0 = Math.floor(clamp(y, 0, vol.rows - 1));
  const x1 = Math.min(vol.cols - 1, x0 + 1);
  const y1 = Math.min(vol.rows - 1, y0 + 1);
  const fx = clamp(x - x0, 0, 1);
  const fy = clamp(y - y0, 0, 1);
  const base = clamp(Math.round(k), 0, vol.depth - 1) * vol.rows * vol.cols;
  const a = vol.data[base + y0 * vol.cols + x0] * (1 - fx) + vol.data[base + y0 * vol.cols + x1] * fx;
  const b = vol.data[base + y1 * vol.cols + x0] * (1 - fx) + vol.data[base + y1 * vol.cols + x1] * fx;
  return a * (1 - fy) + b * fy;
}

/**
 * Walk perpendicular to the local path direction at (x,y) and measure the lumen
 * diameter as the full width where HU stays above `threshold`. Returns diameter in mm.
 */
function measureDiameterAt(
  vol: Volume,
  x: number,
  y: number,
  k: number,
  dx: number,
  dy: number,
  threshold: number,
  maxRadiusMm: number,
): number {
  // perpendicular in axial plane
  let nx = -dy;
  let ny = dx;
  const len = Math.hypot(nx, ny) || 1;
  nx /= len; ny /= len;
  // step in voxel units along normal direction (use average in-plane spacing)
  const stepMm = Math.max(0.25, Math.min(vol.sx, vol.sy) * 0.5);
  const stepX = (nx * stepMm) / vol.sx;
  const stepY = (ny * stepMm) / vol.sy;
  const maxSteps = Math.max(4, Math.ceil(maxRadiusMm / stepMm));

  const scan = (sign: 1 | -1): number => {
    let lastInside = 0;
    for (let s = 1; s <= maxSteps; s++) {
      const sx = x + sign * stepX * s;
      const sy = y + sign * stepY * s;
      if (sx < 0 || sy < 0 || sx > vol.cols - 1 || sy > vol.rows - 1) break;
      const hu = bilinearHU(vol, sx, sy, k);
      if (hu >= threshold) lastInside = s;
      else {
        // allow a small gap (1 step) for noise / calcification
        const sx2 = x + sign * stepX * (s + 1);
        const sy2 = y + sign * stepY * (s + 1);
        if (s + 1 <= maxSteps && sx2 >= 0 && sy2 >= 0 && sx2 <= vol.cols - 1 && sy2 <= vol.rows - 1) {
          const hu2 = bilinearHU(vol, sx2, sy2, k);
          if (hu2 >= threshold) { lastInside = s + 1; continue; }
        }
        break;
      }
    }
    return lastInside * stepMm;
  };

  const r1 = scan(1);
  const r2 = scan(-1);
  // minimum plausible diameter
  return Math.max(stepMm * 2, r1 + r2);
}

function smoothValues(values: number[], window = 2): number[] {
  if (values.length < 3) return values.slice();
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - window); j <= Math.min(values.length - 1, i + window); j++) {
      sum += values[j]; n++;
    }
    out.push(sum / Math.max(1, n));
  }
  return out;
}

/**
 * Compute a diameter/attenuation profile by sampling a real volume along a traced path.
 * The path is the same 2D axial polyline used by curved MPR (i,j in voxels).
 */
export function sampleTracedProfile(
  vol: Volume,
  path: CurvedMprPoint[],
  opts: TraceSampleOptions = {},
): { profile: VesselProfile; lengthMm: number; meanHU: number; minD: number; maxD: number; minIndex: number } | null {
  if (path.length < 2) return null;
  const sliceK = clamp(Math.round(opts.sliceK ?? Math.floor(vol.depth / 2)), 0, vol.depth - 1);
  const threshold = opts.lumenThresholdHU ?? 120;
  const maxR = opts.maxRadiusMm ?? 25;

  // resample path at ~1mm spacing
  const dense: { x: number; y: number }[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const a = path[i];
    const b = path[i + 1];
    const segMm = Math.hypot((b.i - a.i) * vol.sx, (b.j - a.j) * vol.sy);
    const steps = Math.max(4, Math.ceil(segMm / 1.0));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      dense.push({ x: a.i + (b.i - a.i) * t, y: a.j + (b.j - a.j) * t });
    }
  }
  dense.push({ x: path[path.length - 1].i, y: path[path.length - 1].j });

  // cumulative length
  const cum: number[] = [0];
  for (let i = 1; i < dense.length; i++) {
    cum.push(cum[i - 1] + Math.hypot((dense[i].x - dense[i - 1].x) * vol.sx, (dense[i].y - dense[i - 1].y) * vol.sy));
  }
  const lengthMm = cum[cum.length - 1];
  if (lengthMm < 2) return null;

  // sample every ~1.5mm
  const sampleSpacing = 1.5;
  const n = Math.max(12, Math.ceil(lengthMm / sampleSpacing) + 1);
  const rawD: number[] = [];
  const rawHU: number[] = [];
  const pts: VesselProfilePoint[] = [];
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const dist = (lengthMm * i) / (n - 1);
    while (seg < cum.length - 2 && cum[seg + 1] < dist) seg++;
    const span = cum[seg + 1] - cum[seg];
    const tt = span > 1e-9 ? (dist - cum[seg]) / span : 0;
    const x = dense[seg].x + (dense[seg + 1].x - dense[seg].x) * tt;
    const y = dense[seg].y + (dense[seg + 1].y - dense[seg].y) * tt;
    // tangent
    const prev = dense[Math.max(0, seg - 1)];
    const next = dense[Math.min(dense.length - 1, seg + 2)];
    const dx = (next.x - prev.x) * vol.sx;
    const dy = (next.y - prev.y) * vol.sy;

    const hu = bilinearHU(vol, x, y, sliceK);
    const d = measureDiameterAt(vol, x, y, sliceK, dx, dy, threshold, maxR);
    rawD.push(d);
    rawHU.push(hu);
    pts.push({ t: i / (n - 1), mm: +dist.toFixed(1), d: +d.toFixed(2), hu: +hu.toFixed(0) });
  }

  const smD = smoothValues(rawD, 2);
  const smHU = smoothValues(rawHU, 2);
  for (let i = 0; i < pts.length; i++) { pts[i].d = +smD[i].toFixed(2); pts[i].hu = +smHU[i].toFixed(0); }

  let minD = Infinity; let maxD = -Infinity; let minIndex = 0;
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].d < minD) { minD = pts[i].d; minIndex = i; }
    if (pts[i].d > maxD) maxD = pts[i].d;
  }
  // reference diameter: median of top 40% diameters (approx "healthy" lumen)
  const sorted = pts.map((p) => p.d).slice().sort((a, b) => a - b);
  const refD = sorted[Math.floor(sorted.length * 0.75)] ?? maxD;
  const nominal = pts.map((p) => ({ t: p.t, mm: p.mm, d: +refD.toFixed(2) }));

  const profile: VesselProfile = {
    points: pts,
    min: +minD.toFixed(2),
    max: +maxD.toFixed(2),
    stenosisPos: pts[minIndex]?.t ?? 0.5,
    nominal,
    refDiameter: +refD.toFixed(2),
  };
  const meanHU = rawHU.reduce((a, b) => a + b, 0) / rawHU.length;
  return { profile, lengthMm, meanHU, minD: profile.min, maxD: profile.max, minIndex };
}

export function buildTracedVessel(
  vol: Volume,
  path: CurvedMprPoint[],
  opts: TraceSampleOptions = {},
): TracedVesselResult | null {
  const sampled = sampleTracedProfile(vol, path, opts);
  if (!sampled) return null;
  const cpr = buildCurvedMpr(vol, path);
  const { profile, lengthMm, meanHU, minD, maxD } = sampled;
  const refD = profile.refDiameter;
  const stenosisPct = refD > 0 ? Math.max(0, Math.round((1 - minD / refD) * 100)) : 0;
  const calcification: Calcification = meanHU > 450 ? 'Heavy' : meanHU > 280 ? 'Moderate' : meanHU > 160 ? 'Mild' : 'None';
  const vessel: VesselNode = {
    id: 'trace-1',
    name: 'Traced vessel',
    short: 'TRACE',
    group: 'Traced centerline',
    depth: 0,
    parent: null,
    lengthMm: +lengthMm.toFixed(1),
    dMin: +minD.toFixed(2),
    dMax: +maxD.toFixed(2),
    stenosisPct,
    calcification,
    location: 'User-traced centerline',
    refDiameter: +refD.toFixed(2),
  };
  const findings: VesselFinding[] = [];
  if (stenosisPct >= 15) {
    findings.push({
      vesselId: vessel.id,
      severity: stenosisPct >= 50 ? 'severe' : 'moderate',
      level: severityLabel(vessel),
      title: `${severityLabel(vessel)} narrowing · traced vessel`,
      detail: `Minimum diameter ${fmt(minD)} mm (ref ${fmt(refD)} mm)`,
      location: `${Math.round(profile.stenosisPos * 100)}% along centerline`,
      stenosisPct,
      dMin: minD,
      refDiameter: refD,
    });
  }
  // attach for convenience via the model
  void findings;
  return { vessel, profile, cpr, path: path.slice(), sliceK: clamp(Math.round(opts.sliceK ?? Math.floor(vol.depth / 2)), 0, vol.depth - 1), meanHU };
}

export function buildDemoModel(seriesLabel = 'CTA Aorta & Run-off (demo)'): VesselAnalysisModel {
  const stentPlans: Record<string, StentPlan> = {};
  for (const v of DEMO_VESSELS) stentPlans[v.id] = defaultStentPlan(v);
  return {
    source: 'demo',
    studyLabel: 'CTA Aorta / Lower Limb Run-off',
    patientLabel: 'DEMO^VASCULAR · VSC-2026-0142',
    seriesLabel,
    vessels: DEMO_VESSELS,
    findings: DEMO_FINDINGS,
    stentPlans,
  };
}
