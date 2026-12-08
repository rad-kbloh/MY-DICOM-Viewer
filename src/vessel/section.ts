/**
 * Cross-section measurement and curved-planar reconstruction (CPR).
 *
 * Every centreline point carries an orthonormal in-plane frame (u, v). The section
 * renderer walks the volume along those axes (trilinear) and produces
 *
 *   • the CT reformat image (HU) for the stretch / cross-section / MIP views,
 *   • a soft mask image of the lumen for the overlay,
 *   • mask boundary polylines,
 *   • diameters: iso-area equivalent, min / max through the centroid and the outline.
 *
 * These are exactly the measurements 3mensio-style planning reports: diameter at
 * any position along the vessel, min/max along a landing zone, length along the
 * curve, clock position of every side branch.
 */
import type { CenterlinePoint, Segmentation, SectionMeasurement, VVol, V3 } from './types';
import { clamp, marchingSquares, sampleMask, sampleTrilinear, vadd, vdot, vlen, vmul, vnorm, vsub } from './geometry';

export interface SectionImage {
  /** number of samples across */
  n: number;
  /** number of samples along */
  m: number;
  /** CT values */
  hu: Float32Array;
  /** lumen coverage 0..1 */
  lumen: Float32Array;
  /** wall coverage 0..1 */
  wall: Float32Array;
  /** mm per sample */
  mmPerPx: number;
  vMin: number;
  vMax: number;
  /** mask boundary segments in (x, y) sample coordinates */
  segments: number[];
  measurement: SectionMeasurement | null;
  /** HU along the surface (centreline) row */
  axisHU: Float32Array;
}

export interface SectionOptions {
  /** cross-section size (mm) — 0 = automatic from the local radius */
  sizeMm?: number;
  /** true: u = left / v = anterior; false: u = in-plane left, v = 'up' (TV view) */
  anatomic?: boolean;
  /** maximum samples per side */
  maxSamples?: number;
}

const DEFAULT_MAX = 260;

/** image sample coordinates of the section grid (before aspect correction) */
export function sectionAxes(p: CenterlinePoint, anatomic: boolean): { a: V3; b: V3 } {
  if (anatomic) return { a: p.u, b: p.v };
  // CPR / TV view: a is 'left' on screen, b 'up' — identical to the anatomic frame,
  // but kept separate so the UI can flip it if needed
  return { a: p.u, b: p.v };
}

// ---------------------------------------------------------------------------------- helpers

function sectionSampleBounds(p: CenterlinePoint, sizeMm: number): number {
  return sizeMm > 0 ? sizeMm : Math.max(10, Math.min(90, p.radius * 4 + 12));
}

/**
 * Sample a slice perpendicular to the centreline at `p`.
 */
export function sectionImage(seg: Segmentation, vvol: VVol, p: CenterlinePoint, opts: SectionOptions = {}): SectionImage {
  const decim = seg.decim;
  const d = seg.dims;
  const sizeMm = sectionSampleBounds(p, opts.sizeMm ?? 0);
  const maxSamples = opts.maxSamples ?? DEFAULT_MAX;
  // sample step: aim for ~0.5 mm, never finer than 60 % of the smallest voxel
  const step = Math.max(Math.min(d.sx, d.sy, d.sz) * 0.6, Math.min(0.6, sizeMm / maxSamples));
  const n = clamp(Math.round(sizeMm / step) | 0, 16, maxSamples);
  const mmPerPx = sizeMm / n;
  const { a, b } = sectionAxes(p, opts.anatomic !== false);
  const hu = new Float32Array(n * n);
  const lumen = new Float32Array(n * n);
  const wall = new Float32Array(n * n);
  const c = (n - 1) / 2;
  let vMin = Infinity;
  let vMax = -Infinity;
  for (let r = 0; r < n; r++) {
    const off = (r - c) * mmPerPx;
    for (let q = 0; q < n; q++) {
      const off2 = (q - c) * mmPerPx;
      const world: V3 = [p.mm[0] + a[0] * off2 + b[0] * off, p.mm[1] + a[1] * off2 + b[1] * off, p.mm[2] + a[2] * off2 + b[2] * off];
      const src = mmToSrc(vvol, world);
      const v = sampleTrilinear(vvol.data, { cols: vvol.cols, rows: vvol.rows, depth: vvol.depth, sx: vvol.sx, sy: vvol.sy, sz: vvol.sz }, src[0], src[1], src[2]);
      hu[r * n + q] = v;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
      const sx = src[0] / decim;
      const sy = src[1] / decim;
      const sz = src[2] / decim;
      lumen[r * n + q] = sampleMask(seg.lumen, d, sx, sy, sz);
      wall[r * n + q] = sampleMask(seg.wall, d, sx, sy, sz);
    }
  }
  // boundary of the lumen mask
  const field = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) field[i] = Math.min(1, lumen[i]) - (wall[i] > 0.4 ? 0.02 : 0);
  const segments = marchingSquares(field, n, n, 0.5);
  const measurement = measureFromMask(field, n, mmPerPx, c);
  // HU along the section centre row (the vessel axis)
  const axisHU = new Float32Array(n);
  for (let q = 0; q < n; q++) axisHU[q] = hu[Math.round(c) * n + q];
  return {
    n,
    m: n,
    hu,
    lumen,
    wall,
    mmPerPx,
    vMin: Number.isFinite(vMin) ? vMin : 0,
    vMax: Number.isFinite(vMax) ? vMax : 1,
    segments,
    measurement,
    axisHU,
  };
}

function mmToSrc(vvol: VVol, p: V3): [number, number, number] {
  const d = vsub(p, vvol.origin);
  return [vdot(d, vvol.rowCos) / vvol.sx, vdot(d, vvol.colCos) / vvol.sy, vdot(d, vvol.normal) / vvol.sz];
}

/**
 * Diameters from a (soft) mask on a square grid. Centroid + area give the iso-area
 * diameter; rays through the centroid give min / max and the outline.
 */
export function measureFromMask(field: Float32Array, n: number, mmPerPx: number, centre: number): SectionMeasurement | null {
  let area = 0;
  let sx = 0;
  let sy = 0;
  for (let r = 0; r < n; r++)
    for (let q = 0; q < n; q++) {
      const v = field[r * n + q];
      if (v > 0.5) {
        area += v;
        sx += q * v;
        sy += r * v;
      }
    }
  const areaPx = area;
  if (areaPx < 6) return null;
  const cx = sx / areaPx;
  const cy = sy / areaPx;
  const areaMm2 = areaPx * mmPerPx * mmPerPx;
  const dEq = 2 * Math.sqrt(areaMm2 / Math.PI);
  const sample = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= n - 1 || y >= n - 1) return 0;
    const x0 = x | 0;
    const y0 = y | 0;
    const fx = x - x0;
    const fy = y - y0;
    const a = field[y0 * n + x0] * (1 - fx) + field[y0 * n + x0 + 1] * fx;
    const b = field[(y0 + 1) * n + x0] * (1 - fx) + field[(y0 + 1) * n + x0 + 1] * fx;
    return a * (1 - fy) + b * fy;
  };
  const rays = 120;
  const radii: number[] = [];
  const outline: Array<[number, number]> = [];
  const step = 0.5;
  let dMin = Infinity;
  let dMax = 0;
  for (let k = 0; k < rays; k++) {
    const th = (k / rays) * Math.PI * 2;
    const dx = Math.cos(th);
    const dy = Math.sin(th);
    let t = 0.75;
    let last = 0.75;
    while (t < n / 2) {
      const v = sample(cx + dx * t, cy + dy * t);
      if (v < 0.5) {
        // refine by bisection between last and t
        let lo = last;
        let hi = t;
        for (let it = 0; it < 8; it++) {
          const mid = (lo + hi) / 2;
          if (sample(cx + dx * mid, cy + dy * mid) >= 0.5) lo = mid;
          else hi = mid;
        }
        t = (lo + hi) / 2;
        break;
      }
      last = t;
      t += step;
    }
    const rr = t * mmPerPx;
    radii.push(rr);
    outline.push([(cx + dx * t - centre) * mmPerPx, (cy + dy * t - centre) * mmPerPx]);
  }
  // diameters: pairs of opposite rays (perpendicular pairs are also checked)
  for (let k = 0; k < rays / 2; k++) {
    const dd = radii[k] + radii[k + rays / 2];
    if (dd > dMax) dMax = dd;
    if (dd < dMin) dMin = dd;
  }
  if (!Number.isFinite(dMin)) dMin = dEq;
  return { dEq, dMin, dMax, areaMm2, radii, outline };
}

/** fast section measurement without sampling the CT — used for every centreline point */
export function measureSection(seg: Segmentation, p: CenterlinePoint): { dEq: number; dMin: number; dMax: number; radii: number[]; outer: { dEq: number; dMin: number; dMax: number } | null } {
  const d = seg.dims;
  const r = Math.max(p.radius, 1);
  const sizeMm = Math.max(8, Math.min(90, r * 4 + 8));
  const n = clamp(Math.round(sizeMm / Math.max(0.5, Math.min(d.sx, d.sy, d.sz) * 0.75)), 24, 96);
  const mmPerPx = sizeMm / n;
  const field = new Float32Array(n * n);
  const c = (n - 1) / 2;
  for (let row = 0; row < n; row++) {
    const off = (row - c) * mmPerPx;
    for (let q = 0; q < n; q++) {
      const off2 = (q - c) * mmPerPx;
      const i = p.vox[0] + (p.u[0] * off2 + p.v[0] * off) / d.sx;
      const j = p.vox[1] + (p.u[1] * off2 + p.v[1] * off) / d.sy;
      const k = p.vox[2] + (p.u[2] * off2 + p.v[2] * off) / d.sz;
      field[row * n + q] = sampleMask(seg.lumen, d, i, j, k);
    }
  }
  const m = measureFromMask(field, n, mmPerPx, c);
  // outer contour: lumen + wall (thrombus / plaque) at the same position
  const outerField = new Float32Array(n * n);
  for (let row = 0; row < n; row++) {
    const off = (row - c) * mmPerPx;
    for (let q = 0; q < n; q++) {
      const off2 = (q - c) * mmPerPx;
      const i = p.vox[0] + (p.u[0] * off2 + p.v[0] * off) / d.sx;
      const j = p.vox[1] + (p.u[1] * off2 + p.v[1] * off) / d.sy;
      const k = p.vox[2] + (p.u[2] * off2 + p.v[2] * off) / d.sz;
      outerField[row * n + q] = sampleMask(seg.fg, d, i, j, k);
    }
  }
  const mo = measureFromMask(outerField, n, mmPerPx, c);
  const outer = mo ? { dEq: mo.dEq, dMin: mo.dMin, dMax: mo.dMax } : null;
  if (!m) return { dEq: r * 2, dMin: r * 2, dMax: r * 2, radii: [], outer };
  return { dEq: m.dEq, dMin: m.dMin, dMax: m.dMax, radii: m.radii, outer };
}

// ---------------------------------------------------------------------------------- CPR

export interface CprImage {
  w: number;
  h: number;
  hu: Float32Array;
  lumen: Float32Array;
  wall: Float32Array;
  /** mm per column (also the vertical scale of the axis row) */
  mmPerPx: number;
  /** mm per row */
  mmPerRow: number;
  /** HU along the vessel centre */
  axis: Float32Array;
  axisLumen: Float32Array;
  /** start arc of the first column and mm per column */
  arc0: number;
  arcStep: number;
  /** distance of top row from the centre line, mm (positive = above) */
  topMm: number;
  /** arc position (mm) of landmarks, provided by the caller */
  segments: number[];
}

/**
 * Curved planar reconstruction: for every centreline point a column of the volume
 * sampled along the in-plane 'up' axis. The image row through the middle is the
 * vessel axis, so lengths read horizontally and diameters vertically.
 */
export function cprImage(seg: Segmentation, vvol: VVol, pts: CenterlinePoint[], fromArc: number, toArc: number, opts: { heightMm?: number; widthMm?: number; maxCols?: number; maxRows?: number } = {}): CprImage {
  const sel = pts.filter((p) => p.arc >= fromArc - 1e-6 && p.arc <= toArc + 1e-6);
  const source = sel.length >= 2 ? sel : pts;
  const decim = seg.decim;
  const d = seg.dims;
  const step0 = Math.min(d.sx, d.sy, d.sz) * 0.6;
  const heightMm = opts.heightMm ?? Math.max(24, Math.min(96, medianRadius(source) * 5 + 24));
  const widthMm = opts.widthMm ?? Math.max(10, source[source.length - 1].arc - source[0].arc);
  const rows = clamp(Math.round(heightMm / step0), 24, opts.maxRows ?? 200);
  const cols = clamp(Math.round(widthMm / step0), 24, opts.maxCols ?? 1200);
  const mmPerPx = widthMm / cols;
  const mmPerRow = heightMm / rows;
  const hu = new Float32Array(cols * rows);
  const lumen = new Float32Array(cols * rows);
  const wall = new Float32Array(cols * rows);
  const axis = new Float32Array(cols);
  const axisLumen = new Float32Array(cols);
  const topMm = heightMm / 2;
  for (let q = 0; q < cols; q++) {
    const t = cols > 1 ? q / (cols - 1) : 0;
    const p = interpByArc(source, source[0].arc + t * (source[source.length - 1].arc - source[0].arc));
    const cRow = (rows - 1) / 2;
    for (let r = 0; r < rows; r++) {
      const off = (cRow - r) * mmPerRow;
      const world: V3 = vadd(p.mm, vmul(p.v, off));
      const src = mmToSrc(vvol, world);
      hu[r * cols + q] = sampleTrilinear(vvol.data, { cols: vvol.cols, rows: vvol.rows, depth: vvol.depth, sx: vvol.sx, sy: vvol.sy, sz: vvol.sz }, src[0], src[1], src[2]);
      const mx = src[0] / decim;
      const my = src[1] / decim;
      const mz = src[2] / decim;
      lumen[r * cols + q] = sampleMask(seg.lumen, d, mx, my, mz);
      wall[r * cols + q] = sampleMask(seg.wall, d, mx, my, mz);
      if (r === Math.round(cRow)) {
        axis[q] = hu[r * cols + q];
        axisLumen[q] = lumen[r * cols + q];
      }
    }
  }
  return {
    w: cols,
    h: rows,
    hu,
    lumen,
    wall,
    mmPerPx,
    mmPerRow,
    axis,
    axisLumen,
    arc0: source[0].arc,
    arcStep: (source[source.length - 1].arc - source[0].arc) / cols,
    topMm,
    segments: [],
  };
}

function medianRadius(pts: CenterlinePoint[]): number {
  if (!pts.length) return 2;
  const rs = pts.map((p) => p.radius).sort((a, b) => a - b);
  return rs[Math.floor(rs.length / 2)];
}

function interpByArc(pts: CenterlinePoint[], arc: number): CenterlinePoint {
  if (arc <= pts[0].arc) return pts[0];
  if (arc >= pts[pts.length - 1].arc) return pts[pts.length - 1];
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].arc <= arc) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const t = (arc - a.arc) / (b.arc - a.arc || 1e-6);
  return {
    ...a,
    arc,
    mm: [a.mm[0] + (b.mm[0] - a.mm[0]) * t, a.mm[1] + (b.mm[1] - a.mm[1]) * t, a.mm[2] + (b.mm[2] - a.mm[2]) * t],
    vox: [a.vox[0] + (b.vox[0] - a.vox[0]) * t, a.vox[1] + (b.vox[1] - a.vox[1]) * t, a.vox[2] + (b.vox[2] - a.vox[2]) * t],
    tangent: vnorm([a.tangent[0] + (b.tangent[0] - a.tangent[0]) * t, a.tangent[1] + (b.tangent[1] - a.tangent[1]) * t, a.tangent[2] + (b.tangent[2] - a.tangent[2]) * t]),
    u: vnorm([a.u[0] + (b.u[0] - a.u[0]) * t, a.u[1] + (b.u[1] - a.u[1]) * t, a.u[2] + (b.u[2] - a.u[2]) * t]),
    v: vnorm([a.v[0] + (b.v[0] - a.v[0]) * t, a.v[1] + (b.v[1] - a.v[1]) * t, a.v[2] + (b.v[2] - a.v[2]) * t]),
    radius: a.radius + (b.radius - a.radius) * t,
    dEq: a.dEq + (b.dEq - a.dEq) * t,
    dMin: a.dMin + (b.dMin - a.dMin) * t,
    dMax: a.dMax + (b.dMax - a.dMax) * t,
    curvature: a.curvature + (b.curvature - a.curvature) * t,
    part: a.part,
  };
}

/** HU profile along an arbitrary stretch of the centreline (for the straight-line tool) */
export function straightLineProfile(vvol: VVol, fromMm: V3, toMm: V3, n = 160): { hu: Float32Array; mm: number } {
  const out = new Float32Array(n);
  const len = vlen(vsub(toMm, fromMm));
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const p = vadd(fromMm, vmul(vsub(toMm, fromMm), t));
    const src = mmToSrc(vvol, p);
    out[i] = sampleTrilinear(vvol.data, { cols: vvol.cols, rows: vvol.rows, depth: vvol.depth, sx: vvol.sx, sy: vvol.sy, sz: vvol.sz }, src[0], src[1], src[2]);
  }
  return { hu: out, mm: len };
}

/** the angle between the tangent at two arcs — used for tortuosity and landing zones */
export function angleAt(pts: CenterlinePoint[], a0: number, a1: number): number {
  const a = interpByArc(pts, a0);
  const b = interpByArc(pts, a1);
  return (Math.acos(clamp(vdot(a.tangent, b.tangent), -1, 1)) * 180) / Math.PI;
}

/** projected angulation: total tangent change inside a window, counted monotonically */
export function angulationBetween(pts: CenterlinePoint[], a0: number, a1: number): number {
  let total = 0;
  let prev: V3 | null = null;
  for (const p of pts) {
    if (p.arc < a0 - 1e-6 || p.arc > a1 + 1e-6) continue;
    if (prev) total += (angleBetween(prev, p.tangent) * Math.PI) / 180;
    prev = p.tangent;
  }
  return (total * 180) / Math.PI;
}

function angleBetween(a: V3, b: V3): number {
  return (Math.acos(clamp(vdot(vnorm(a), vnorm(b)), -1, 1)) * 180) / Math.PI;
}

export { interpByArc, angleBetween };

/** world-space extents of a section (for the overview map) */
export function sectionCorners(p: CenterlinePoint, sizeMm: number): V3[] {
  const h = sizeMm / 2;
  return [
    vadd(p.mm, vadd(vmul(p.u, -h), vmul(p.v, -h))),
    vadd(p.mm, vadd(vmul(p.u, h), vmul(p.v, -h))),
    vadd(p.mm, vadd(vmul(p.u, h), vmul(p.v, h))),
    vadd(p.mm, vadd(vmul(p.u, -h), vmul(p.v, h))),
  ];
}

