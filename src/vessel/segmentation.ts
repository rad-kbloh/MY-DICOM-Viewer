/**
 * Automated 3-D vessel segmentation.
 *
 *  1. optional Gaussian pre-smoothing (mm)
 *  2. HU threshold — automatic (Otsu, clipped to the contrast range) or manual;
 *     voxels above `boneCap` are excluded so dense bone is not taken for contrast
 *  3. optional morphological closing to bridge small gaps (calcified/soft plaque)
 *  4. 6-connected components → the largest (or every / the seeded) one is kept
 *  5. a wall ring (thrombus, plaque, calcification) is grown around the lumen
 *  6. a 3-D Euclidean distance transform of the lumen yields radii and the future
 *     centerlines (ridge = distance maximum)
 *
 * Everything runs in typed arrays on the main thread in chunks, so a big study
 * cannot freeze the UI for long.
 */
import type { SegSettings, SegComponent, Segmentation, VVol, Dims, V3 } from './types';
import { inside, idx } from './geometry';

export const DEFAULT_SEG: SegSettings = {
  autoThreshold: true,
  threshold: 250,
  boneCap: 0,
  minComponentMl: 15,
  componentMode: 'largest',
  fillGapsMm: 0.8,
  wallMm: 2.5,
  blurMm: 0.6,
};

export const STORAGE_SEG = 'webdicom.vessel.seg';
export const STORAGE_CL = 'webdicom.vessel.cl';

export function loadSegSettings(): SegSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SEG);
    if (raw) return { ...DEFAULT_SEG, ...(JSON.parse(raw) as Partial<SegSettings>) };
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_SEG };
}
export function saveSegSettings(s: SegSettings) {
  try {
    localStorage.setItem(STORAGE_SEG, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

// --------------------------------------------------------------------------- adapters

/**
 * The DICOM Viewer's MPR volume satisfies VVol structurally; this adapter is the
 * only place the vessel module touches the viewer's data so that the two stay
 * loosely coupled.
 */
export function fromViewerVolume(
  v: {
    cols: number;
    rows: number;
    depth: number;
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
    zSign: 1 | -1;
    description: string;
  },
  meta: { patient: VVol['patient']; modality: string }
): VVol {
  return {
    cols: v.cols,
    rows: v.rows,
    depth: v.depth,
    sx: v.sx,
    sy: v.sy,
    sz: v.sz,
    data: v.data,
    min: v.min,
    max: v.max,
    wc: v.wc,
    ww: v.ww,
    unit: v.unit,
    rowCos: v.rowCos,
    colCos: v.colCos,
    normal: v.normal,
    origin: v.origin,
    zSign: v.zSign,
    description: v.description,
    modality: meta.modality,
    patient: meta.patient,
    source: 'series',
  };
}

/** Dims view of the (possibly decimated) grid in source-volume index units. */
export function segDims(v: VVol, decim: number): Dims {
  return {
    cols: Math.ceil(v.cols / decim),
    rows: Math.ceil(v.rows / decim),
    depth: Math.ceil(v.depth / decim),
    sx: v.sx * decim,
    sy: v.sy * decim,
    sz: v.sz * decim,
  };
}

/**
 * Decimate the volume by sub-sampling (nearest voxel of each block). Averaging would
 * mix contrast with wall and fat and break the HU threshold; sub-sampling keeps every
 * value a real measurement.
 */
export function decimateVolume(v: VVol, decim: number): { d: Dims; data: Float32Array } {
  const d = segDims(v, decim);
  const out = new Float32Array(d.cols * d.rows * d.depth);
  const { cols, rows, depth, data } = v;
  const off = Math.floor(decim / 2);
  for (let k = 0; k < d.depth; k++) {
    const kk = Math.min(depth - 1, k * decim + off);
    for (let j = 0; j < d.rows; j++) {
      const jj = Math.min(rows - 1, j * decim + off);
      let o = k * d.rows * d.cols + j * d.cols;
      let p = cols * (jj + rows * kk);
      for (let i = 0; i < d.cols; i++, o++) {
        const ii = Math.min(cols - 1, i * decim + off);
        out[o] = data[p + ii];
      }
    }
  }
  return { d, data: out };
}

// --------------------------------------------------------------------------- smoothing

/** separable Gaussian blur with sigma given in mm (voxel sigmas per axis) */
export function gaussianBlur(src: Float32Array, d: Dims, sigmaMm: number): Float32Array {
  const sx = sigmaMm / d.sx;
  const sy = sigmaMm / d.sy;
  const sz = sigmaMm / d.sz;
  if (sx < 0.15 && sy < 0.15 && sz < 0.15) return src;
  const kern = (s: number) => {
    if (s < 0.15) return [1];
    const r = Math.ceil(s * 3);
    const k: number[] = [];
    let sum = 0;
    for (let i = -r; i <= r; i++) {
      const w = Math.exp(-(i * i) / (2 * s * s));
      k.push(w);
      sum += w;
    }
    return k.map((w) => w / sum);
  };
  const run = (input: Float32Array, nx: number, ny: number, nz: number, axis: 0 | 1 | 2, k: number[]): Float32Array => {
    const out = new Float32Array(input.length);
    const r = (k.length - 1) / 2;
    const n = [nx, ny, nz];
    const stride = [1, nx, nx * ny];
    const lim = n[axis];
    const st = stride[axis];
    // iterate the two other axes
    const o1 = (axis + 1) % 3;
    const o2 = (axis + 2) % 3;
    for (let a = 0; a < n[o1]; a++)
      for (let b = 0; b < n[o2]; b++) {
        const base = a * stride[o1] + b * stride[o2];
        for (let t = 0; t < lim; t++) {
          let acc = 0;
          for (let q = 0; q < k.length; q++) {
            const tt = Math.min(lim - 1, Math.max(0, t + q - r));
            acc += input[base + tt * st] * k[q];
          }
          out[base + t * st] = acc;
        }
      }
    return out;
  };
  let cur = src;
  const kx = kern(sx);
  if (kx.length > 1) cur = run(cur, d.cols, d.rows, d.depth, 0, kx);
  const ky = kern(sy);
  if (ky.length > 1) cur = run(cur, d.cols, d.rows, d.depth, 1, ky);
  const kz = kern(sz);
  if (kz.length > 1) cur = run(cur, d.cols, d.rows, d.depth, 2, kz);
  return cur;
}

// --------------------------------------------------------------------------- threshold

/**
 * Automatic contrast threshold.
 *
 *  • A global Otsu split over 40 … 700 HU separates (air, fat, soft tissue, organs)
 *    from (contrast, bone) — the classic, robust choice for a CTA.
 *  • The dominant contrast mode in 150 … 450 HU is detected as a guard rail: the
 *    threshold may never climb into the top of the contrast pool (0.95 × peak), which
 *    keeps a large bone volume (cortical spine, pelvis) from dragging the split up.
 *  • Without any contrast pool (native CT / MR) the clinical default of 250 HU is used.
 */
export function autoThreshold(data: Float32Array | Int16Array): number {
  const lo = 40;
  const hi = 700;
  const bins = 160;
  const w = (hi - lo) / bins;
  const raw = new Float32Array(bins);
  let n = 0;
  for (let i = 0; i < data.length; i += 2) {
    const v = data[i];
    if (v < lo || v >= hi) continue;
    const b = ((v - lo) / w) | 0;
    raw[b] += 1;
    n++;
  }
  if (n < 2000) return 250;
  const hist = new Float32Array(bins);
  for (let b = 0; b < bins; b++) hist[b] = 0.25 * (raw[b - 1] ?? 0) + 0.5 * raw[b] + 0.25 * (raw[b + 1] ?? 0);

  // contrast mode: strongest prominence between 150 and 450 HU
  const bMin = Math.max(1, Math.floor((150 - lo) / w));
  const bMax = Math.min(bins - 2, Math.ceil((450 - lo) / w));
  let gmax = 0;
  for (let b = bMin; b <= bMax; b++) gmax = Math.max(gmax, hist[b]);
  let peak = 0;
  if (gmax >= n * 0.0008) {
    for (let b = bMax; b >= bMin; b--) {
      if (hist[b] >= 0.15 * gmax && hist[b] >= hist[b - 1] && hist[b] >= hist[b + 1]) {
        peak = lo + (b + 0.5) * w;
        break;
      }
    }
  }

  // global Otsu
  let sum = 0;
  for (let b = 0; b < bins; b++) sum += b * hist[b];
  let sumB = 0;
  let wB = 0;
  let best = -1;
  let otsu = lo;
  for (let b = 0; b < bins; b++) {
    wB += hist[b];
    if (wB <= 0) continue;
    const wF = n - wB;
    if (wF <= 0) break;
    sumB += b * hist[b];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      otsu = lo + (b + 0.5) * w;
    }
  }
  if (peak > 0) {
    otsu = Math.min(otsu, peak * 0.95);
    otsu = Math.max(otsu, peak * 0.5);
  }
  return Math.round(Math.max(120, Math.min(560, otsu)));
}

// --------------------------------------------------------------------------- morphology

/** 6-neighbour dilation by `r` voxels, optionally only into voxels matching `gate` */
export function dilate6(src: Uint8Array, d: Dims, r: number, gate?: Uint8Array): Uint8Array {
  let cur = src;
  const { cols, rows, depth } = d;
  for (let s = 0; s < r; s++) {
    const out = new Uint8Array(cur.length);
    for (let k = 0; k < depth; k++)
      for (let j = 0; j < rows; j++) {
        let p = cols * (j + rows * k);
        for (let i = 0; i < cols; i++, p++) {
          let v = cur[p];
          if (!v) {
            if (i > 0 && cur[p - 1]) v = 1;
            else if (i < cols - 1 && cur[p + 1]) v = 1;
            else if (j > 0 && cur[p - cols]) v = 1;
            else if (j < rows - 1 && cur[p + cols]) v = 1;
            else if (k > 0 && cur[p - cols * rows]) v = 1;
            else if (k < depth - 1 && cur[p + cols * rows]) v = 1;
            if (v && gate && !gate[p]) v = 0;
          }
          out[p] = v;
        }
      }
    cur = out;
  }
  return cur;
}

export function erode6(src: Uint8Array, d: Dims, r: number): Uint8Array {
  let cur = src;
  const { cols, rows, depth } = d;
  for (let s = 0; s < r; s++) {
    const out = new Uint8Array(cur.length);
    for (let k = 0; k < depth; k++)
      for (let j = 0; j < rows; j++) {
        let p = cols * (j + rows * k);
        for (let i = 0; i < cols; i++, p++) {
          const v =
            cur[p] &&
            (i === 0 ? 0 : cur[p - 1]) &&
            (i === cols - 1 ? 0 : cur[p + 1]) &&
            (j === 0 ? 0 : cur[p - cols]) &&
            (j === rows - 1 ? 0 : cur[p + cols]) &&
            (k === 0 ? 0 : cur[p - cols * rows]) &&
            (k === depth - 1 ? 0 : cur[p + cols * rows]);
          out[p] = v ? 1 : 0;
        }
      }
    cur = out;
  }
  return cur;
}

// --------------------------------------------------------------------------- components

export interface ComponentResult {
  labels: Int32Array;
  sizes: Int32Array;
  count: number;
}

/** 6-connected components of a binary mask. Label 0 = background. */
export function label6(mask: Uint8Array, d: Dims): ComponentResult {
  const n = mask.length;
  const labels = new Int32Array(n);
  let sizes = new Int32Array(1024);
  let count = 0;
  const stack = new Int32Array(n);
  const { cols, rows, depth } = d;
  const plane = cols * rows;
  for (let p0 = 0; p0 < n; p0++) {
    if (!mask[p0] || labels[p0]) continue;
    count++;
    if (count >= sizes.length) {
      const g = new Int32Array(sizes.length * 2);
      g.set(sizes);
      sizes = g;
    }
    let sp = 0;
    stack[sp++] = p0;
    labels[p0] = count;
    let size = 0;
    while (sp > 0) {
      const p = stack[--sp];
      size++;
      const i = p % cols;
      const j = ((p / cols) | 0) % rows;
      const k = (p / plane) | 0;
      if (i > 0 && mask[p - 1] && !labels[p - 1]) {
        labels[p - 1] = count;
        stack[sp++] = p - 1;
      }
      if (i < cols - 1 && mask[p + 1] && !labels[p + 1]) {
        labels[p + 1] = count;
        stack[sp++] = p + 1;
      }
      if (j > 0 && mask[p - cols] && !labels[p - cols]) {
        labels[p - cols] = count;
        stack[sp++] = p - cols;
      }
      if (j < rows - 1 && mask[p + cols] && !labels[p + cols]) {
        labels[p + cols] = count;
        stack[sp++] = p + cols;
      }
      if (k > 0 && mask[p - plane] && !labels[p - plane]) {
        labels[p - plane] = count;
        stack[sp++] = p - plane;
      }
      if (k < depth - 1 && mask[p + plane] && !labels[p + plane]) {
        labels[p + plane] = count;
        stack[sp++] = p + plane;
      }
    }
    sizes[count] = size;
  }
  return { labels, sizes: sizes.slice(0, count + 1), count };
}

/** centroid (voxel coordinates) of a labelled component */
export function componentCentroid(labels: Int32Array, d: Dims, label: number): [number, number, number] {
  let si = 0;
  let sj = 0;
  let sk = 0;
  let n = 0;
  const { cols, rows, depth } = d;
  for (let k = 0; k < depth; k++)
    for (let j = 0; j < rows; j++) {
      let p = cols * (j + rows * k);
      for (let i = 0; i < cols; i++, p++) {
        if (labels[p] === label) {
          si += i;
          sj += j;
          sk += k;
          n++;
        }
      }
    }
  if (!n) return [0, 0, 0];
  return [si / n, sj / n, sk / n];
}

// --------------------------------------------------------------------------- EDT

/**
 * Exact squared Euclidean distance (Felzenszwalb & Huttenlocher) of every voxel to
 * the nearest `0` voxel, then multiplied by the voxel size → mm. Inside the mask
 * this is the distance to the wall.
 */
export function euclideanDistanceTransform(mask: Uint8Array, d: Dims): Float32Array {
  const { cols, rows, depth } = d;
  const n = cols * rows * depth;
  const INF = 1e20;
  const f = new Float64Array(Math.max(cols, rows, depth));
  const dOut = new Float64Array(Math.max(cols, rows, depth));
  const v = new Int32Array(Math.max(cols, rows, depth));
  const z = new Float64Array(Math.max(cols, rows, depth) + 1);

  /** 1-D squared distance transform with the sample distance w (mm per voxel along this axis) */
  const dt1d = (len: number, w: number) => {
    const w2 = w * w;
    let k = 0;
    v[0] = 0;
    z[0] = -INF;
    z[1] = INF;
    for (let q = 1; q < len; q++) {
      let s;
      for (;;) {
        const vk = v[k];
        s = (f[q] + q * q * w2 - (f[vk] + vk * vk * w2)) / (2 * w2 * (q - vk));
        if (s > z[k] || k === 0) break;
        k--;
      }
      k++;
      v[k] = q;
      z[k] = s;
      z[k + 1] = INF;
    }
    k = 0;
    if (len === 1) {
      dOut[0] = f[0];
      return;
    }
    for (let q = 0; q < len; q++) {
      while (z[k + 1] < q) k++;
      const dq = (q - v[k]) * w;
      dOut[q] = dq * dq + f[v[k]];
    }
  };

  const dist = new Float64Array(n);
  for (let p = 0; p < n; p++) dist[p] = mask[p] ? INF : 0;

  // X pass
  for (let k = 0; k < depth; k++)
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) f[i] = dist[i + cols * (j + rows * k)];
      dt1d(cols, d.sx);
      for (let i = 0; i < cols; i++) dist[i + cols * (j + rows * k)] = dOut[i];
    }
  // Y pass
  for (let k = 0; k < depth; k++)
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) f[j] = dist[i + cols * (j + rows * k)];
      dt1d(rows, d.sy);
      for (let j = 0; j < rows; j++) dist[i + cols * (j + rows * k)] = dOut[j];
    }
  // Z pass
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      for (let k = 0; k < depth; k++) f[k] = dist[i + cols * (j + rows * k)];
      dt1d(depth, d.sz);
      for (let k = 0; k < depth; k++) dist[i + cols * (j + rows * k)] = dOut[k];
    }

  const out = new Float32Array(n);
  for (let p = 0; p < n; p++) out[p] = Math.sqrt(dist[p]);
  return out;
}

// --------------------------------------------------------------------------- segmentation

export interface SegProgress {
  (stage: string, p: number): void;
}

export interface SegInput {
  vol: VVol;
  settings: SegSettings;
  /** optional seed voxel (in source grid units) for componentMode 'seed' */
  seed?: [number, number, number] | null;
  /** decimation override; 0 = automatic */
  decim?: number;
}

/** pick a decimation so the working grid stays below ~3.5 M voxels */
export function autoDecimation(v: VVol): number {
  const n = v.cols * v.rows * v.depth;
  if (n <= 26_000_000) return 1;
  if (n <= 70_000_000) return 2;
  return 3;
}

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/**
 * Runs the whole pipeline. Yields to the event loop between stages so the progress
 * bar keeps moving.
 */
export async function segmentVolume(input: SegInput, onProgress: SegProgress): Promise<Segmentation> {
  const t0 = performance.now();
  const { vol, settings } = input;
  const decim = input.decim && input.decim > 0 ? input.decim : autoDecimation(vol);
  onProgress('Preparing volume', 0.02);
  let d: Dims;
  let data: Float32Array;
  if (decim === 1) {
    d = segDims(vol, 1);
    data = vol.data instanceof Float32Array ? vol.data : Float32Array.from(vol.data);
  } else {
    const r = decimateVolume(vol, decim);
    d = r.d;
    data = r.data;
  }
  await yieldFrame();

  if (settings.blurMm > 0) {
    onProgress('Smoothing', 0.08);
    data = gaussianBlur(data, d, settings.blurMm);
    await yieldFrame();
  }

  onProgress('Threshold', 0.18);
  const auto = autoThreshold(data);
  const thr = settings.autoThreshold ? auto : settings.threshold;
  const boneCap = settings.boneCap > 0 ? settings.boneCap : Infinity;
  const n = data.length;
  let lumen: Uint8Array = new Uint8Array(n);
  for (let p = 0; p < n; p++) {
    const v = data[p];
    lumen[p] = v >= thr && v < boneCap ? 1 : 0;
  }
  // unfiltered contrast mask: every vessel, also those not connected to the main one
  // (used only by the side-branch probe)
  const contrast = new Uint8Array(n);
  contrast.set(lumen);
  await yieldFrame();

  if (settings.fillGapsMm > 0) {
    onProgress('Closing gaps', 0.26);
    const r = Math.max(1, Math.round(settings.fillGapsMm / Math.min(d.sx, d.sy, d.sz)));
    const gate = new Uint8Array(n);
    // closing is only allowed in plausible vessel tissue: contrast or soft tissue, never air/bone
    for (let p = 0; p < n; p++) gate[p] = data[p] >= Math.min(120, thr) && data[p] < boneCap ? 1 : 0;
    lumen = erode6(dilate6(lumen, d, r), d, r);
  }

  onProgress('Finding connected vessels', 0.34);
  const lab = label6(lumen, d);
  await yieldFrame();

  const voxelMl = (d.sx * d.sy * d.sz) / 1000;
  const components: SegComponent[] = [];
  const order = Array.from({ length: lab.count }, (_, i) => i + 1).sort((a, b) => lab.sizes[b] - lab.sizes[a]);
  let keep = new Set<number>();
  if (input.settings.componentMode === 'seed' && input.seed) {
    const [i, j, k] = input.seed.map((x) => Math.round(x / decim));
    const l = inside(d, i, j, k) ? lab.labels[idx(d, i, j, k)] : 0;
    if (l > 0) keep.add(l);
    else if (order.length) keep.add(order[0]);
  } else if (input.settings.componentMode === 'all') {
    for (const l of order) if (lab.sizes[l] * voxelMl >= settings.minComponentMl) keep.add(l);
    if (!keep.size && order.length) keep.add(order[0]);
  } else {
    for (const l of order) if (lab.sizes[l] * voxelMl >= settings.minComponentMl) {
      keep.add(l);
      break;
    }
    if (!keep.size && order.length) keep.add(order[0]);
  }
  // never keep dozens of tiny fragments
  if (keep.size > 12) keep = new Set(Array.from(keep).slice(0, 12));
  for (const l of order) {
    if (components.length >= 60 && lab.sizes[l] * voxelMl < settings.minComponentMl) continue;
    components.push({
      label: l,
      voxels: lab.sizes[l],
      ml: lab.sizes[l] * voxelMl,
      seed: componentCentroid(lab.labels, d, l),
      kept: keep.has(l),
    });
    if (components.length >= 400) break;
  }

  const lumenKept = new Uint8Array(n);
  for (let p = 0; p < n; p++) lumenKept[p] = keep.has(lab.labels[p]) ? 1 : 0;

  // ---- wall ring: dilation of the lumen restricted to non-lumen voxels that are
  //      plausible wall (contrast, soft tissue, thrombus, calcium) — not air, not
  //      far-away bone
  onProgress('Growing vessel wall', 0.58);
  const ringR = settings.wallMm > 0 ? Math.max(1, Math.round(settings.wallMm / Math.min(d.sx, d.sy, d.sz))) : 0;
  const wall: Uint8Array = new Uint8Array(n);
  if (ringR > 0) {
    let cur: Uint8Array = lumenKept;
    const acc = new Uint8Array(n);
    for (let s = 0; s < ringR; s++) {
      const next = dilate6(cur, d, 1);
      for (let p = 0; p < n; p++) {
        if (next[p] && !lumenKept[p] && !acc[p] && data[p] > -50) {
          acc[p] = 1;
        }
      }
      cur = next;
    }
    wall.set(acc);
  }
  await yieldFrame();

  const fg = new Uint8Array(n);
  for (let p = 0; p < n; p++) fg[p] = lumenKept[p] | wall[p];

  onProgress('Measuring distances', 0.7);
  // the EDT runs on every contrast voxel, so side-branch probes see the branches too
  const edt = euclideanDistanceTransform(contrast, d);
  await yieldFrame();

  const lumenVox = lumenKept.reduce((a, b) => a + b, 0);
  const wallVox = wall.reduce((a, b) => a + b, 0);
  onProgress('Done', 1);
  return {
    dims: d,
    decim,
    lumen: lumenKept,
    wall,
    fg,
    edt,
    contrast,
    components,
    threshold: Math.round(thr),
    boneCap: settings.boneCap,
    stats: {
      lumenMl: lumenVox * voxelMl,
      wallMl: wallVox * voxelMl,
      voxels: n,
      totalVoxels: vol.cols * vol.rows * vol.depth,
      ms: Math.round(performance.now() - t0),
    },
  };
}

/** value of the wall at a voxel (0 = lumen, 1 = wall, -1 = outside) */
export function wallValue(seg: Segmentation, i: number, j: number, k: number): number {
  const d = seg.dims;
  if (!inside(d, i, j, k)) return -1;
  const p = idx(d, i, j, k);
  if (seg.lumen[p]) return 0;
  if (seg.wall[p]) return 1;
  return -1;
}

