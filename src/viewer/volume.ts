import type { Frame, Series, V3 } from '../dicom/types';
import { getFrame } from '../dicom/decode';
import { add, cross, dot, mulS, norm3, sub } from './math';
import type { PlaneGeom } from './math';

export type Plane = 'axial' | 'coronal' | 'sagittal';
export type SlabMode = 'avg' | 'mip' | 'minip';

export interface Volume {
  seriesUid: string;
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
  rowCos: V3;
  colCos: V3;
  normal: V3;
  origin: V3;
  /** +1: row index of coronal/sagittal images increases with slice index; -1: reversed */
  zSign: 1 | -1;
  frameOfRef: string;
  unit: string;
  wc: number;
  ww: number;
  description: string;
}

export async function buildVolume(series: Series, onProgress: (p: number) => void): Promise<Volume> {
  const imgs = series.images;
  if (imgs.length < 3) throw new Error('At least 3 slices are required for MPR');
  const f0 = imgs[0].inst;
  if (!f0.orientation || !f0.position) throw new Error('Series has no image position/orientation information');
  const { rows, cols } = f0;
  for (const im of imgs) {
    if (im.inst.rows !== rows || im.inst.cols !== cols) throw new Error('Slices have different dimensions');
    if (!im.inst.position) throw new Error('Slice without image position');
    if (im.inst.samples !== 1) throw new Error('MPR is only available for grayscale series');
  }
  const rowCos = f0.orientation[0];
  const colCos = f0.orientation[1];
  const normal = norm3(cross(rowCos, colCos));
  const p0 = imgs[0].inst.position!;
  const pN = imgs[imgs.length - 1].inst.position!;
  const total = dot(sub(pN, p0), normal);
  if (Math.abs(total) < 1e-3) throw new Error('Slices do not have distinct positions');
  const sz = Math.abs(total) / (imgs.length - 1);

  // Start a small decode batch concurrently: encapsulated JPEG/JPEG-LS/J2K decoders
  // can do asynchronous work, while a bounded batch prevents a whole-series memory spike.
  const frames: Frame[] = new Array(imgs.length);
  const decodeBatchSize = 4;
  for (let start = 0; start < imgs.length; start += decodeBatchSize) {
    const end = Math.min(imgs.length, start + decodeBatchSize);
    const decoded = await Promise.all(imgs.slice(start, end).map((image) => getFrame(image)));
    for (let offset = 0; offset < decoded.length; offset++) frames[start + offset] = decoded[offset];
    onProgress(end / imgs.length);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  let lo = Infinity;
  let hi = -Infinity;
  let integral = true;
  for (const f of frames) {
    const a = f.min * f.slope + f.intercept;
    const b = f.max * f.slope + f.intercept;
    lo = Math.min(lo, a, b);
    hi = Math.max(hi, a, b);
    if (!Number.isInteger(f.slope) || !Number.isInteger(f.intercept)) integral = false;
    if (f.data instanceof Float32Array || f.data instanceof Float64Array) integral = false;
  }
  const useInt16 = integral && lo >= -32768 && hi <= 32767;
  const n = rows * cols;
  const data: Int16Array | Float32Array = useInt16 ? new Int16Array(n * frames.length) : new Float32Array(n * frames.length);
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k];
    const o = k * n;
    const s = f.slope;
    const b = f.intercept;
    for (let i = 0; i < n; i++) data[o + i] = f.data[i] * s + b;
  }
  const win = f0.windows[0];
  const sp = f0.pixelSpacing ?? [1, 1];
  return {
    seriesUid: series.uid,
    cols,
    rows,
    depth: frames.length,
    sx: sp[1],
    sy: sp[0],
    sz,
    data,
    min: lo,
    max: hi,
    rowCos,
    colCos,
    normal,
    origin: p0,
    zSign: normal[2] > 0.0 ? -1 : 1,
    frameOfRef: series.frameOfReference,
    unit: f0.unit,
    wc: win ? win.wc : (lo + hi) / 2,
    ww: win ? win.ww : Math.max(hi - lo, 1),
    description: series.description,
  };
}

/** Volumes are expensive to build, so MPR, VRT and Centerline share them. */
const volCache = new Map<string, Volume>();

export function clearVolumeCache() {
  volCache.clear();
  cache.clear();
}

export async function getVolume(series: Series, onProgress: (p: number) => void): Promise<Volume> {
  const key = `${series.uid}:${series.images.length}`;
  const hit = volCache.get(key);
  if (hit) {
    volCache.delete(key);
    volCache.set(key, hit);
    onProgress(1);
    return hit;
  }
  const v = await buildVolume(series, onProgress);
  volCache.set(key, v);
  while (volCache.size > 2) volCache.delete(volCache.keys().next().value as string);
  return v;
}

export function planeDims(v: Volume, plane: Plane): { cols: number; rows: number; sx: number; sy: number; count: number } {
  if (plane === 'axial') return { cols: v.cols, rows: v.rows, sx: v.sx, sy: v.sy, count: v.depth };
  if (plane === 'coronal') return { cols: v.cols, rows: v.depth, sx: v.sx, sy: v.sz, count: v.rows };
  return { cols: v.rows, rows: v.depth, sx: v.sy, sy: v.sz, count: v.cols };
}

const cache = new Map<string, Frame>();

export interface Slab {
  n: number;
  mode: SlabMode;
}

export function sliceFrame(v: Volume, plane: Plane, index: number, slab: Slab): Frame {
  const key = `${v.seriesUid}|${v.depth}|${plane}|${index}|${slab.n}|${slab.mode}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const d = planeDims(v, plane);
  const { cols, rows, depth, data } = v;
  const W = d.cols;
  const H = d.rows;
  const out: Int16Array | Float32Array = data instanceof Int16Array ? new Int16Array(W * H) : new Float32Array(W * H);
  const n = Math.max(1, slab.n);
  let lo = index - Math.floor((n - 1) / 2);
  let hi = lo + n - 1;
  lo = Math.max(0, lo);
  hi = Math.min(d.count - 1, hi);
  const cnt = hi - lo + 1;
  const step = plane === 'axial' ? rows * cols : plane === 'coronal' ? cols : 1;
  const mode = cnt === 1 ? 'avg' : slab.mode;
  let mn = Infinity;
  let mx = -Infinity;

  // The common single-slice path avoids per-pixel plane/slab branches. Copy contiguous
  // axial and coronal rows in bulk; sagittal is strided, but still has no inner branches.
  if (cnt === 1) {
    if (plane === 'axial') {
      const start = lo * rows * cols;
      out.set(data.subarray(start, start + W * H));
      for (let i = 0; i < out.length; i++) {
        const value = out[i];
        if (value < mn) mn = value;
        if (value > mx) mx = value;
      }
    } else if (plane === 'coronal') {
      for (let py = 0; py < H; py++) {
        const zIdx = v.zSign === 1 ? py : depth - 1 - py;
        const src = zIdx * rows * cols + lo * cols;
        const dst = py * W;
        out.set(data.subarray(src, src + W), dst);
        for (let px = 0; px < W; px++) {
          const value = out[dst + px];
          if (value < mn) mn = value;
          if (value > mx) mx = value;
        }
      }
    } else {
      for (let py = 0; py < H; py++) {
        const zIdx = v.zSign === 1 ? py : depth - 1 - py;
        const src = zIdx * rows * cols + lo;
        const dst = py * W;
        for (let px = 0; px < W; px++) {
          const value = data[src + px * cols];
          out[dst + px] = value;
          if (value < mn) mn = value;
          if (value > mx) mx = value;
        }
      }
    }
  } else for (let py = 0; py < H; py++) {
    const zIdx = v.zSign === 1 ? py : depth - 1 - py;
    for (let px = 0; px < W; px++) {
      let base: number;
      if (plane === 'axial') base = py * cols + px;
      else if (plane === 'coronal') base = zIdx * rows * cols + px;
      else base = zIdx * rows * cols + px * cols;
      let val: number;
      if (cnt === 1) val = data[base + lo * step];
      else if (mode === 'mip') {
        val = -Infinity;
        for (let t = lo; t <= hi; t++) {
          const q = data[base + t * step];
          if (q > val) val = q;
        }
      } else if (mode === 'minip') {
        val = Infinity;
        for (let t = lo; t <= hi; t++) {
          const q = data[base + t * step];
          if (q < val) val = q;
        }
      } else {
        let s = 0;
        for (let t = lo; t <= hi; t++) s += data[base + t * step];
        val = s / cnt;
      }
      out[py * W + px] = val;
      if (val < mn) mn = val;
      if (val > mx) mx = val;
    }
  }
  const frame: Frame = {
    rows: H,
    cols: W,
    samples: 1,
    data: out,
    min: Number.isFinite(mn) ? mn : 0,
    max: Number.isFinite(mx) ? mx : 0,
    slope: 1,
    intercept: 0,
    invert: false,
  };
  if (cache.size > 24) cache.delete(cache.keys().next().value as string);
  cache.set(key, frame);
  return frame;
}

export function planeGeom(v: Volume, plane: Plane, index: number): PlaneGeom {
  const d = planeDims(v, plane);
  const topShift = v.zSign === 1 ? 0 : (v.depth - 1) * v.sz;
  const s = v.zSign;
  if (plane === 'axial') {
    return {
      O: add(v.origin, mulS(v.normal, index * v.sz)),
      r: v.rowCos,
      c: v.colCos,
      sx: v.sx,
      sy: v.sy,
      cols: d.cols,
      rows: d.rows,
    };
  }
  if (plane === 'coronal') {
    return {
      O: add(add(v.origin, mulS(v.colCos, index * v.sy)), mulS(v.normal, topShift)),
      r: v.rowCos,
      c: mulS(v.normal, s),
      sx: v.sx,
      sy: v.sz,
      cols: d.cols,
      rows: d.rows,
    };
  }
  return {
    O: add(add(v.origin, mulS(v.rowCos, index * v.sx)), mulS(v.normal, topShift)),
    r: v.colCos,
    c: mulS(v.normal, s),
    sx: v.sy,
    sy: v.sz,
    cols: d.cols,
    rows: d.rows,
  };
}

export interface Cursor {
  i: number;
  j: number;
  k: number;
}

/** Slice index displayed by a plane for a given cursor */
export function cursorIndex(plane: Plane, c: Cursor): number {
  return plane === 'axial' ? c.k : plane === 'coronal' ? c.j : c.i;
}

/** Cursor position (continuous image coords) within a plane image */
export function cursorInPlane(v: Volume, plane: Plane, c: Cursor): [number, number] {
  const kz = v.zSign === 1 ? c.k : v.depth - 1 - c.k;
  if (plane === 'axial') return [c.i + 0.5, c.j + 0.5];
  if (plane === 'coronal') return [c.i + 0.5, kz + 0.5];
  return [c.j + 0.5, kz + 0.5];
}

/** New cursor from a click at (x,y) in a plane image */
export function cursorFromPlane(v: Volume, plane: Plane, c: Cursor, x: number, y: number): Cursor {
  const cl = (a: number, m: number) => Math.max(0, Math.min(m - 1, Math.floor(a)));
  const zi = (py: number) => {
    const p = cl(py, v.depth);
    return v.zSign === 1 ? p : v.depth - 1 - p;
  };
  if (plane === 'axial') return { ...c, i: cl(x, v.cols), j: cl(y, v.rows) };
  if (plane === 'coronal') return { ...c, i: cl(x, v.cols), k: zi(y) };
  return { ...c, j: cl(x, v.rows), k: zi(y) };
}

export function planeOrientation(v: Volume, plane: Plane): { row: V3; col: V3 } {
  const g = planeGeom(v, plane, 0);
  return { row: g.r, col: g.c };
}
