/**
 * Automatic centreline detection.
 *
 *  - The distance transform of the segmented lumen peaks on the medial axis, so the
 *    ridge of the EDT *is* the centreline of a vessel; the route search below picks
 *    that ridge between two points with a cost that prefers large EDT values
 *    (inside the vessel), forbids leaving the lumen, and limits the direction change
 *    per step. A Dijkstra search on a 26-neighbourhood finds the global optimum.
 *  - Points are then snapped onto the local EDT maximum, re-fitted, evenly resampled
 *    by arc-length, tangents are smoothed and an orthonormal cross-section frame is
 *    computed for every point (used for diameters, clock positions, branches).
 *
 * Seeds: automatic (highest / lowest point of the segmented tree, extended a few mm
 * along the tapering tip) or any two voxels clicked by the user.
 */
import type { Centerline, CenterlinePoint, Segmentation, VVol, V3, Dims } from './types';
import { angleDeg, clamp, idx, mmToVox, orientBasis, projectUnit, sectionBasis, snapToMax, vadd, vcross, vlen, vmul, vnorm, vsub } from './geometry';

// --------------------------------------------------------------------------- cost grid

interface CostGrid {
  cost: Float32Array; // step cost multiplier (1 = ideal)
  passable: Uint8Array; // 1 if the voxel is inside the (dilated) mask
}

function neighbourOffsets(): Array<[number, number, number, number]> {
  const out: Array<[number, number, number, number]> = [];
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy && !dz) continue;
        out.push([dx, dy, dz, Math.sqrt(dx * dx + dy * dy + dz * dz)]);
      }
  return out;
}
const NB26 = neighbourOffsets();

/**
 * Build the search grid. `needle` (optional) adds points along the vessel axis, so a
 * dilated tube around the line is passable even where the lumen is interrupted.
 */
function buildCost(seg: Segmentation, ext: 'both' | 'low' | 'high' | 'none'): CostGrid {
  const d = seg.dims;
  const n = d.cols * d.rows * d.depth;
  const cost = new Float32Array(n);
  const passable = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    if (seg.lumen[p]) {
      // inside the lumen every voxel is equally valid: a radius-weighted cost would
      // drag the line to whichever end happens to be wider (aneurysm, aortic root)
      passable[p] = 1;
      cost[p] = 1;
    } else if (seg.fg[p]) {
      // wall ring is passable but expensive → only used when the lumen pinches
      passable[p] = 1;
      cost[p] = 6;
    } else {
      passable[p] = 0;
      cost[p] = 1e6;
    }
  }
  // small dilation so a centreline is never forced through a one-voxel gap
  const { cols, rows, depth } = d;
  if (ext !== 'none') {
    for (let k = 0; k < depth; k++)
      for (let j = 0; j < rows; j++) {
        let p = cols * (j + rows * k);
        for (let i = 0; i < cols; i++, p++) {
          if (passable[p]) continue;
          const nb = (i > 0 && passable[p - 1]) || (i < cols - 1 && passable[p + 1]) || (j > 0 && passable[p - cols]) || (j < rows - 1 && passable[p + cols]) || (k > 0 && passable[p - cols * rows]) || (k < depth - 1 && passable[p + cols * rows]);
          if (nb) {
            passable[p] = 2;
            cost[p] = 30;
          }
        }
      }
  }
  return { cost, passable };
}

// --------------------------------------------------------------------------- Dijkstra

/**
 * Shortest path from `start` to every reachable voxel. `target` can stop the search
 * early (used for the route). Returns cost and parent arrays.
 */
export function dijkstra(
  seg: Segmentation,
  start: [number, number, number],
  opts: { target?: [number, number, number]; limit?: number; maxStepDeg?: number; grid?: CostGrid } = {}
): { dist: Float32Array; parent: Int32Array; reached: boolean } {
  const d = seg.dims;
  const n = d.cols * d.rows * d.depth;
  const grid = opts.grid ?? buildCost(seg, 'both');
  const dist = new Float32Array(n).fill(Infinity);
  const parent = new Int32Array(n).fill(-1);
  const done = new Uint8Array(n);
  const maxStep = opts.maxStepDeg ?? 70;
  const cosLimit = Math.cos((maxStep * Math.PI) / 180);

  const sIdx = idx(d, clamp(Math.round(start[0]), 0, d.cols - 1), clamp(Math.round(start[1]), 0, d.rows - 1), clamp(Math.round(start[2]), 0, d.depth - 1));
  dist[sIdx] = 0;
  const heap = new MinHeap(Math.min(n, 1 << 22));
  heap.push(sIdx, 0);
  const limit = opts.limit ?? Infinity;
  let targetIdx = -1;
  if (opts.target) {
    const [ti, tj, tk] = opts.target;
    targetIdx = idx(d, clamp(Math.round(ti), 0, d.cols - 1), clamp(Math.round(tj), 0, d.rows - 1), clamp(Math.round(tk), 0, d.depth - 1));
  }
  const size = [d.cols, d.rows, d.depth];
  let visited = 0;
  while (heap.size > 0) {
    const p = heap.pop();
    if (done[p]) continue;
    done[p] = 1;
    if (++visited > 6_000_000) break;
    if (p === targetIdx) break;
    const dv = dist[p];
    if (dv > limit) break;
    const i = p % d.cols;
    const j = ((p / d.cols) | 0) % d.rows;
    const k = (p / (d.cols * d.rows)) | 0;
    // direction we came from (for the turn limit)
    let px = 0;
    let py = 0;
    let pz = 0;
    if (parent[p] >= 0) {
      const q = parent[p];
      px = i - (q % d.cols);
      py = j - (((q / d.cols) | 0) % d.rows);
      pz = k - ((q / (d.cols * d.rows)) | 0);
    }
    for (let q = 0; q < NB26.length; q++) {
      const [dx, dy, dz, step] = NB26[q];
      const ni = i + dx;
      const nj = j + dy;
      const nk = k + dz;
      if (ni < 0 || nj < 0 || nk < 0 || ni >= size[0] || nj >= size[1] || nk >= size[2]) continue;
      const np = ni + d.cols * (nj + d.rows * nk);
      if (done[np] || !grid.passable[np]) continue;
      if (px || py || pz) {
        const dot = (dx * px + dy * py + dz * pz) / (step * Math.sqrt(px * px + py * py + pz * pz));
        if (dot < cosLimit) continue;
      }
      const nd = dv + step * grid.cost[np];
      if (nd < dist[np]) {
        dist[np] = nd;
        parent[np] = p;
        heap.push(np, nd);
      }
    }
  }
  return { dist, parent, reached: targetIdx < 0 || dist[targetIdx] < Infinity };
}

/** heap of (index, key) pairs, min-key first — a plain array heap, fast enough for a few million pushes */
class MinHeap {
  private ids: Int32Array;
  private keys: Float32Array;
  size = 0;
  constructor(cap: number) {
    this.ids = new Int32Array(cap);
    this.keys = new Float32Array(cap);
  }
  push(id: number, key: number) {
    if (this.size >= this.ids.length) {
      const ni = new Int32Array(this.ids.length * 2);
      const nk = new Float32Array(this.keys.length * 2);
      ni.set(this.ids);
      nk.set(this.keys);
      this.ids = ni;
      this.keys = nk;
    }
    let i = this.size++;
    this.ids[i] = id;
    this.keys[i] = key;
    while (i > 0) {
      const par = (i - 1) >> 1;
      if (this.keys[par] <= this.keys[i]) break;
      this.swap(i, par);
      i = par;
    }
  }
  pop(): number {
    const top = this.ids[0];
    this.size--;
    if (this.size > 0) {
      this.ids[0] = this.ids[this.size];
      this.keys[0] = this.keys[this.size];
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.size && this.keys[l] < this.keys[m]) m = l;
        if (r < this.size && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number) {
    const ti = this.ids[a];
    this.ids[a] = this.ids[b];
    this.ids[b] = ti;
    const tk = this.keys[a];
    this.keys[a] = this.keys[b];
    this.keys[b] = tk;
  }
}

// --------------------------------------------------------------------------- seeds

export interface SeedSuggestion {
  start: [number, number, number];
  end: [number, number, number];
  span: number;
}

/**
 * Automatic seeds for the aorta workflow: the highest and lowest point of the
 * segmented lumen, each extended ~8 mm along the local vessel direction so the
 * centreline reaches the end of the segment.
 */
export function suggestSeeds(seg: Segmentation): SeedSuggestion | null {
  const d = seg.dims;
  let lowest = -1;
  let highest = -1;
  let lk = Infinity;
  let hk = -Infinity;
  const plane = d.cols * d.rows;
  for (let p = 0; p < seg.lumen.length; p++) {
    if (!seg.lumen[p]) continue;
    const k = (p / plane) | 0;
    if (k < lk) {
      lk = k;
      lowest = p;
    }
    if (k > hk) {
      hk = k;
      highest = p;
    }
  }
  if (lowest < 0) return null;
  const toVox = (p: number): [number, number, number] => [p % d.cols, ((p / d.cols) | 0) % d.rows, (p / plane) | 0];
  const extend = (p: number, dirSign: number): [number, number, number] => {
    const v = toVox(p);
    // mean of the lumen positions in the neighbouring slices → local axis
    const k = v[2];
    const kk = clamp(k + dirSign * 2, 0, d.depth - 1);
    let si = 0;
    let sj = 0;
    let c = 0;
    for (let j = 0; j < d.rows; j++)
      for (let i = 0; i < d.cols; i++) {
        const q = i + d.cols * (j + d.rows * k);
        if (seg.lumen[q]) {
          si += i;
          sj += j;
          c++;
        }
      }
    if (!c) return v;
    const ci = si / c;
    const cj = sj / c;
    const dir = vnorm([v[0] - ci, v[1] - cj, kk - k]);
    const stepMm = 8;
    const steps = [stepMm / d.sx, stepMm / d.sy, stepMm / d.sz];
    const out: [number, number, number] = [v[0] + dir[0] * steps[0], v[1] + dir[1] * steps[1], v[2] + dir[2] * steps[2]];
    return [clamp(out[0], 0, d.cols - 1), clamp(out[1], 0, d.rows - 1), clamp(out[2], 0, d.depth - 1)];
  };
  const start = extend(lowest, -1);
  const end = extend(highest, 1);
  return { start, end, span: Math.abs(hk - lk) * d.sz };
}

// --------------------------------------------------------------------------- tracing

export interface TraceOptions {
  smooth: number;
  /** target spacing between centreline points, mm */
  spacing: number;
  onProgress?: (p: number) => void;
}

/** measures the cross-section at one centreline point */
export type SectionFn = (seg: Segmentation, p: CenterlinePoint) => { dEq: number; dMin: number; dMax: number; radii: number[]; outer: { dEq: number; dMin: number; dMax: number } | null };

/** path voxels (source grid → seg grid order) from parent chain */
function chain(parent: Int32Array, target: number, d: Dims): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = [];
  let p = target;
  let guard = 0;
  while (p >= 0 && guard++ < 4_000_000) {
    out.push([p % d.cols, ((p / d.cols) | 0) % d.rows, (p / (d.cols * d.rows)) | 0]);
    p = parent[p];
  }
  return out.reverse();
}

export interface TraceResult extends Centerline {
  warnings: string[];
}

/**
 * Orient a traced centreline proximal → distal.
 *
 * Seed order carries no meaning — clicking the iliac end first would otherwise turn the
 * whole analysis upside-down (the "proximal neck" would land in the iliac). When the
 * patient geometry is available the most superior end comes first; the iliac seed of an
 * aorto-iliac centreline is always the inferior one. Without a volume, the iliac branch
 * positions decide: a path that runs into a pair of diverging branches ends distally.
 */
export function orientProximalFirst(pts: CenterlinePoint[], vvol?: VVol): CenterlinePoint[] {
  if (pts.length < 3) return pts;
  // voxel k always advances along +normal with spacing sz (DICOM slice orientation is
  // encoded in normal/origin); the sign of sz is not an extra flip
  const up: V3 = vvol ? vvol.normal : [0, 0, 1];
  const a = pts[0].mm;
  const b = pts[pts.length - 1].mm;
  const d = (b[0] - a[0]) * up[0] + (b[1] - a[1]) * up[1] + (b[2] - a[2]) * up[2];
  if (Math.abs(d) < 20) return pts; // not a vertical run (e.g. an arch) — keep the seed order
  // the *last* point is the more superior one when d > 0 — that is the proximal (aortic)
  // end, so the path is reversed to put it first
  const reversed = d > 0;
  if (!reversed) return pts;
  const out = pts.slice().reverse();
  // arc must still grow from the (new) proximal end
  let arc = 0;
  for (let i = 0; i < out.length; i++) {
    if (i) arc += vlen(vsub(out[i].mm, out[i - 1].mm));
    out[i] = { ...out[i], arc };
  }
  return out;
}

/**
 * Full centreline extraction between two seed voxels (segmentation grid units).
 */
export function traceCenterline(
  seg: Segmentation,
  vvol: VVol,
  start: [number, number, number],
  end: [number, number, number],
  opts: TraceOptions,
  sectionFn: SectionFn
): TraceResult {
  const t0 = performance.now();
  const d = seg.dims;
  const warnings: string[] = [];
  // snap the seeds into the lumen
  const snap = (s: [number, number, number]): [number, number, number] => {
    const ci = clamp(Math.round(s[0]), 0, d.cols - 1);
    const cj = clamp(Math.round(s[1]), 0, d.rows - 1);
    const ck = clamp(Math.round(s[2]), 0, d.depth - 1);
    if (seg.lumen[idx(d, ci, cj, ck)]) return [ci, cj, ck];
    // search outwards for the nearest lumen voxel
    for (let r = 1; r < 24; r++)
      for (let k = Math.max(0, ck - r); k <= Math.min(d.depth - 1, ck + r); k++)
        for (let j = Math.max(0, cj - r); j <= Math.min(d.rows - 1, cj + r); j++)
          for (let i = Math.max(0, ci - r); i <= Math.min(d.cols - 1, ci + r); i++) if (seg.lumen[idx(d, i, j, k)]) return [i, j, k];
    return [ci, cj, ck];
  };
  const s = snap(start);
  const e = snap(end);

  opts.onProgress?.(0.15);
  const grid = buildCost(seg, 'both');
  const { dist, parent, reached } = dijkstra(seg, s, { target: e, grid });
  const eIdx = idx(d, e[0], e[1], e[2]);
  if (!reached || !(dist[eIdx] < Infinity)) throw new Error('No vessel path found between the two points — adjust the seeds or lower the threshold.');
  opts.onProgress?.(0.55);

  let vox = chain(parent, eIdx, d);
  if (vox.length < 4) throw new Error('The two seeds are too close together — pick points further apart.');

  // ---- straighten the Dijkstra route onto the vessel axis: each point is re-centred on
  //      the centre of mass of the lumen in the plane perpendicular to the local path.
  //      This recovers the true centreline in tortuous or aneurysmal segments, where the
  //      shortest path hugs the inner curvature.
  {
    const dirs = voxDirs(vox);
    const recentred: Array<[number, number, number]> = [];
    for (let i = 0; i < vox.length; i++) recentred.push(recenter(seg, d, vox[i], dirs[i]));
    vox = smoothPath(recentred, 3, 4);
  }
  opts.onProgress?.(0.62);

  // ---- snap each point to the local EDT ridge (only where it does not lengthen the path)
  const snapped: Array<[number, number, number]> = [];
  for (let i = 0; i < vox.length; i++) {
    const v = vox[i];
    const r = Math.max(1, Math.min(4, Math.round(seg.edt[idx(d, v[0], v[1], v[2])] / Math.min(d.sx, d.sy, d.sz))));
    snapped.push(snapToMax(seg.edt, d, v, r, [d.cols, d.rows, d.depth]));
  }
  // light smoothing so the ridge snapping does not zig-zag
  vox = smoothPath(snapped, 2, 3);
  opts.onProgress?.(0.7);

  // ---- resample by arc length
  const spacing = Math.max(0.4, opts.spacing);
  const resampled = resamplePath(vox, d, spacing);
  if (resampled.length < 3) throw new Error('Centreline is too short — pick seed points further apart.');
  opts.onProgress?.(0.85);

  // ---- tangents, frames and cross-section measurements
  let pts = buildPoints(resampled, vvol, seg.decim);
  pts = orientProximalFirst(pts, vvol);
  refineTangents(pts, Math.max(0, Math.round(opts.smooth)));
  measureCenterline(pts, seg, sectionFn);
  opts.onProgress?.(0.95);
  let length = 0;
  for (let i = 1; i < pts.length; i++) length += vlen(vsub(pts[i].mm, pts[i - 1].mm));

  opts.onProgress?.(1);
  return {
    pts,
    length,
    start: s,
    end: e,
    ms: Math.round(performance.now() - t0),
    warnings,
  };
}

/** local path directions (unit, voxel space) with central differences */
function voxDirs(p: Array<[number, number, number]>): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[Math.max(0, i - 3)];
    const b = p[Math.min(p.length - 1, i + 3)];
    const v: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    out.push([v[0] / l, v[1] / l, v[2] / l]);
  }
  return out;
}

/**
 * Re-centre a path point on the lumen's centre of mass inside a thin oblique slab
 * perpendicular to the local path. Returns the recentred voxel coordinate.
 */
export function recenter(seg: Segmentation, d: Dims, pos: [number, number, number], dir: V3): [number, number, number] {
  // basis perpendicular to dir
  const ref: V3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  // both vectors are in voxel units; orthonormalise with voxel spacing
  const a: V3 = [ref[1] * dir[2] - ref[2] * dir[1], ref[2] * dir[0] - ref[0] * dir[2], ref[0] * dir[1] - ref[1] * dir[0]];
  const la = Math.hypot(a[0], a[1], a[2]) || 1;
  const ux: V3 = [a[0] / la, a[1] / la, a[2] / la];
  const vx: V3 = [dir[1] * ux[2] - dir[2] * ux[1], dir[2] * ux[0] - dir[0] * ux[2], dir[0] * ux[1] - dir[1] * ux[0]];
  // search radius from the local radius so a neighbouring vessel or bone cannot capture the line
  const rLocal = seg.edt[idx(d, clamp(Math.round(pos[0]), 0, d.cols - 1), clamp(Math.round(pos[1]), 0, d.rows - 1), clamp(Math.round(pos[2]), 0, d.depth - 1))] || 0;
  const voxMin = Math.min(d.sx, d.sy, d.sz);
  const R = clamp(Math.round((rLocal * 2.6 + 4) / voxMin), 3, 26);
  const step = 0.5;
  let wsum = 0;
  let su = 0;
  let sv = 0;
  for (let du = -R; du <= R; du += step)
    for (let dv = -R; dv <= R; dv += step) {
      const i = Math.round(pos[0] + ux[0] * du + vx[0] * dv);
      const j = Math.round(pos[1] + ux[1] * du + vx[1] * dv);
      const k = Math.round(pos[2] + ux[2] * du + vx[2] * dv);
      if (i < 0 || j < 0 || k < 0 || i >= d.cols || j >= d.rows || k >= d.depth) continue;
      const p = i + d.cols * (j + d.rows * k);
      if (!seg.lumen[p]) continue;
      const w = 1 + seg.edt[p];
      wsum += w;
      su += du * w;
      sv += dv * w;
    }
  if (wsum <= 0) return pos;
  const cu = su / wsum;
  const cv = sv / wsum;
  return [
    clamp(pos[0] + ux[0] * cu + vx[0] * cv, 0, d.cols - 1),
    clamp(pos[1] + ux[1] * cu + vx[1] * cv, 0, d.rows - 1),
    clamp(pos[2] + ux[2] * cu + vx[2] * cv, 0, d.depth - 1),
  ];
}

function smoothPath(p: Array<[number, number, number]>, radius: number, iterations: number): Array<[number, number, number]> {
  let cur = p;
  for (let it = 0; it < iterations; it++) {
    const next: Array<[number, number, number]> = cur.map((v, i) => {
      let si = 0;
      let sj = 0;
      let sk = 0;
      let c = 0;
      for (let q = -radius; q <= radius; q++) {
        const j = i + q;
        if (j < 0 || j >= cur.length) continue;
        si += cur[j][0];
        sj += cur[j][1];
        sk += cur[j][2];
        c++;
      }
      return c ? ([si / c, sj / c, sk / c] as [number, number, number]) : v;
    });
    // keep the endpoints where the user put them
    next[0] = cur[0];
    next[next.length - 1] = cur[cur.length - 1];
    cur = next;
  }
  return cur;
}

function resamplePath(vox: Array<[number, number, number]>, d: Dims, spacing: number): Array<{ v: [number, number, number]; arc: number }> {
  const segLen: number[] = [0];
  for (let i = 1; i < vox.length; i++) {
    const a = vox[i - 1];
    const b = vox[i];
    segLen.push(segLen[i - 1] + vlen([(b[0] - a[0]) * d.sx, (b[1] - a[1]) * d.sy, (b[2] - a[2]) * d.sz]));
  }
  const total = segLen[segLen.length - 1];
  if (total < 1e-3) throw new Error('Centreline is too short.');
  const nOut = Math.max(3, Math.round(total / spacing) + 1);
  const out: Array<{ v: [number, number, number]; arc: number }> = [];
  let j = 0;
  for (let q = 0; q < nOut; q++) {
    const target = (q / (nOut - 1)) * total;
    while (j < segLen.length - 2 && segLen[j + 1] < target) j++;
    const a = vox[j];
    const b = vox[j + 1] ?? vox[j];
    const seg0 = segLen[j];
    const seg1 = segLen[j + 1] ?? segLen[j] + 1e-6;
    const t = clamp((target - seg0) / (seg1 - seg0 || 1e-6), 0, 1);
    out.push({ v: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t], arc: target });
  }
  return out;
}

/** convert resampled voxels into centreline points (mm position, frames, placeholders) */
export function buildPoints(resampled: Array<{ v: [number, number, number]; arc: number }>, vvol: VVol, decim: number): CenterlinePoint[] {
  const pts: CenterlinePoint[] = [];
  for (let q = 0; q < resampled.length; q++) {
    const { v, arc } = resampled[q];
    const si = v[0] * decim;
    const sj = v[1] * decim;
    const sk = v[2] * decim;
    const mm: V3 = [
      vvol.origin[0] + vvol.rowCos[0] * si * vvol.sx + vvol.colCos[0] * sj * vvol.sy + vvol.normal[0] * sk * vvol.sz,
      vvol.origin[1] + vvol.rowCos[1] * si * vvol.sx + vvol.colCos[1] * sj * vvol.sy + vvol.normal[1] * sk * vvol.sz,
      vvol.origin[2] + vvol.rowCos[2] * si * vvol.sx + vvol.colCos[2] * sj * vvol.sy + vvol.normal[2] * sk * vvol.sz,
    ];
    pts.push({ mm, vox: v, arc, tangent: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0], radius: 0, dEq: 0, dMin: 0, dMax: 0, curvature: 0, part: 0 });
  }
  // initial tangents from the curve
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 2)];
    const b = pts[Math.min(pts.length - 1, i + 2)];
    pts[i].tangent = vnorm(vsub(b.mm, a.mm));
  }
  return pts;
}

// --------------------------------------------------------------------------- measurement

/** Fill `radius`, `dEq`, `dMin`, `dMax` and `curvature` in place (mm already set). */
export function measureCenterline(pts: CenterlinePoint[], seg: Segmentation, sectionFn: SectionFn): void {
  const d = seg.dims;
  for (const p of pts) {
    const ci = clamp(Math.round(p.vox[0]), 0, d.cols - 1);
    const cj = clamp(Math.round(p.vox[1]), 0, d.rows - 1);
    const ck = clamp(Math.round(p.vox[2]), 0, d.depth - 1);
    p.radius = seg.edt[idx(d, ci, cj, ck)] || 0;
  }
  for (const p of pts) {
    const m = sectionFn(seg, p);
    p.dEq = m.dEq;
    p.dMin = m.dMin;
    p.dMax = m.dMax;
    if (m.outer) {
      p.outerEq = m.outer.dEq;
      p.outerMin = m.outer.dMin;
      p.outerMax = m.outer.dMax;
    }
  }
  const n = pts.length;
  for (let i = 1; i < n - 1; i++) {
    const d1 = vlen(vsub(pts[i].mm, pts[i - 1].mm)) || 1e-6;
    const d2 = vlen(vsub(pts[i + 1].mm, pts[i].mm)) || 1e-6;
    const ang = (angleDeg(pts[i].tangent, pts[i - 1].tangent) * Math.PI) / 180 + (angleDeg(pts[i + 1].tangent, pts[i].tangent) * Math.PI) / 180;
    pts[i].curvature = ang / (d1 + d2);
  }
  if (n > 1) {
    pts[0].curvature = pts[1].curvature;
    pts[n - 1].curvature = pts[n - 2].curvature;
  }
}

/** smooth tangents and (re)compute the cross-section frames */
export function refineTangents(pts: CenterlinePoint[], iterations: number): void {
  const n = pts.length;
  for (let it = 0; it < iterations; it++) {
    const tmp = pts.map((p) => p.tangent);
    for (let i = 1; i < n - 1; i++) {
      pts[i].tangent = vnorm(vadd(vadd(tmp[i - 1], vmul(tmp[i], 2)), tmp[i + 1]));
    }
  }
  // frame propagation: the in-plane axes rotate minimally from point to point
  let prev: { u: V3; v: V3 } | null = null;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    let b: { u: V3; v: V3 };
    if (!prev) {
      b = orientBasis(sectionBasis(p.tangent), p.tangent);
    } else {
      const u = projectUnit(prev.u, p.tangent, sectionBasis(p.tangent).u);
      b = { u, v: vnorm(vcross(p.tangent, u)) };
    }
    // keep u pointing to the patient's left where the vessel is mostly vertical
    if (i === 0 || i === Math.floor(n / 2)) b = orientBasis(b, p.tangent);
    p.u = b.u;
    p.v = b.v;
    prev = b;
  }
}

/** arc length between two points (mm), linear interpolation of the centreline */
export function pointAtArc(pts: CenterlinePoint[], arc: number): CenterlinePoint | null {
  if (!pts.length) return null;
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

/** point of the centreline closest to a patient position (mm) */
export function nearestArc(pts: CenterlinePoint[], mm: V3): { arc: number; distance: number } {
  let best = Infinity;
  let arc = 0;
  for (const p of pts) {
    const dd = vlen(vsub(p.mm, mm));
    if (dd < best) {
      best = dd;
      arc = p.arc;
    }
  }
  return { arc, distance: best };
}

/** helper used by the UI: voxel (source grid) → seg-grid voxel */
export const srcToSegVox = (v: [number, number, number], decim: number): [number, number, number] => [v[0] / decim, v[1] / decim, v[2] / decim];
/** helper: seg-grid voxel → source grid */
export const segToSrcVox = (v: [number, number, number], decim: number): [number, number, number] => [v[0] * decim, v[1] * decim, v[2] * decim];
/** helper: patient mm → seg-grid voxel */
export const mmToSegVox = (vvol: VVol, seg: Segmentation, mm: V3): [number, number, number] => {
  const s = mmToVox(vvol, vvol.origin, vvol.rowCos, vvol.colCos, vvol.normal, mm);
  return [s[0] / seg.decim, s[1] / seg.decim, s[2] / seg.decim];
};
/** total angle change along a stretch of the centreline (degrees) */
export function tortuosityOf(pts: CenterlinePoint[], fromArc = 0, toArc = Infinity): { length: number; chord: number; ratio: number; maxTurn: number } {
  const sel = pts.filter((p) => p.arc >= fromArc && p.arc <= toArc);
  if (sel.length < 2) return { length: 0, chord: 0, ratio: 1, maxTurn: 0 };
  const length = sel[sel.length - 1].arc - sel[0].arc;
  // chord through the 3-D points is shorter than the arc — use the ratio of path over net
  let netLen = 0;
  for (let i = 1; i < sel.length; i++) netLen += vlen(vsub(sel[i].mm, sel[i - 1].mm));
  const chord = vlen(vsub(sel[sel.length - 1].mm, sel[0].mm));
  let maxTurn = 0;
  let prev = sel[0].tangent;
  for (let i = 1; i < sel.length; i++) {
    const a = angleDeg(prev, sel[i].tangent);
    if (a > maxTurn) maxTurn = a;
    prev = sel[i].tangent;
  }
  return { length, chord, ratio: chord > 1e-6 ? netLen / chord : 1, maxTurn };
}

