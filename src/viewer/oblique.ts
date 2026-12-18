/**
 * Oblique MPR.
 *
 * Each of the three MPR planes is described by an orthonormal in-plane frame (u = image x axis,
 * v = image y axis) expressed in *volume millimetres* (x along columns, y along rows, z along
 * slices). The planes always stay mutually perpendicular and all pass through the crosshair
 * (`Cursor`, in continuous voxel-index coordinates — voxel centres are integers).
 *
 * Dragging a plane's crosshair line rotates the *other two* planes about this plane's normal
 * (`rotateFrames`), so the dragged plane's own image never turns while the others tilt.
 * With the native frames this reproduces the usual axial / coronal / sagittal slices exactly.
 */
import type { Frame, V3 } from '../dicom/types';
import { cursorInPlane, planeDims } from './volume';
import type { Cursor, Plane, Slab, Volume } from './volume';

export interface PlaneFrame {
  u: V3;
  v: V3;
}
export type Frames = Record<Plane, PlaneFrame>;
export const PLANES: Plane[] = ['axial', 'coronal', 'sagittal'];

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The orthogonal planes as shown before any rotation. `zSign` is the volume's slice direction (see volume.ts). */
export function nativeFrames(zSign: 1 | -1): Frames {
  return {
    axial: { u: [1, 0, 0], v: [0, 1, 0] },
    coronal: { u: [1, 0, 0], v: [0, 0, zSign] },
    sagittal: { u: [0, 1, 0], v: [0, 0, zSign] },
  };
}

export const planeNormal = (f: PlaneFrame): V3 => cross(f.u, f.v);

export function isRotated(frames: Frames, zSign: 1 | -1): boolean {
  const n = nativeFrames(zSign);
  for (const p of PLANES)
    for (const k of ['u', 'v'] as const)
      for (let i = 0; i < 3; i++) if (Math.abs(frames[p][k][i] - n[p][k][i]) > 1e-6) return true;
  return false;
}

function rodrigues(a: V3, n: V3, t: number): V3 {
  const c = Math.cos(t);
  const s = Math.sin(t);
  const d = dot(n, a) * (1 - c);
  const x = cross(n, a);
  return [a[0] * c + x[0] * s + n[0] * d, a[1] * c + x[1] * s + n[1] * d, a[2] * c + x[2] * s + n[2] * d];
}

function orthonormal(f: PlaneFrame): PlaneFrame {
  const u = norm(f.u);
  const d = dot(f.v, u);
  return { u, v: norm([f.v[0] - u[0] * d, f.v[1] - u[1] * d, f.v[2] - u[2] * d]) };
}

/** Rotate the two planes other than `about` around the normal of `about` (right-handed, radians). */
export function rotateFrames(frames: Frames, about: Plane, theta: number): Frames {
  const n = norm(planeNormal(frames[about]));
  const out: Frames = { ...frames };
  for (const q of PLANES) {
    if (q === about) continue;
    out[q] = orthonormal({ u: rodrigues(frames[q].u, n, theta), v: rodrigues(frames[q].v, n, theta) });
  }
  return out;
}

/** Direction in which the slice index of the native stack grows, and the spacing along it. */
function slabAxis(v: Volume, plane: Plane): { sign: number; step: number } {
  if (plane === 'axial') return { sign: 1, step: v.sz };
  if (plane === 'coronal') return { sign: -v.zSign, step: v.sy };
  return { sign: v.zSign, step: v.sx };
}

/** Tilt of a plane away from its native orientation, in degrees. */
export function planeTilt(v: Volume, plane: Plane, frames: Frames): number {
  const nat = planeNormal(nativeFrames(v.zSign)[plane]);
  const cur = norm(planeNormal(frames[plane]));
  return (Math.acos(Math.min(1, Math.abs(dot(nat, cur)))) * 180) / Math.PI;
}

/** In-plane axes of a frame as patient-space directions (for the orientation letters). */
export function frameOrientation(v: Volume, f: PlaneFrame): { row: V3; col: V3 } {
  const toP = (a: V3): V3 => [
    v.rowCos[0] * a[0] + v.colCos[0] * a[1] + v.normal[0] * a[2],
    v.rowCos[1] * a[0] + v.colCos[1] * a[1] + v.normal[1] * a[2],
    v.rowCos[2] * a[0] + v.colCos[2] * a[1] + v.normal[2] * a[2],
  ];
  return { row: toP(f.u), col: toP(f.v) };
}

const clampIdx = (c: number, max: number) => (c < 0 ? 0 : c > max ? max : c);

/** Move the crosshair along the normal of `plane` by `steps` slices of its native spacing (stops at the volume border). */
export function moveAlongNormal(v: Volume, plane: Plane, frames: Frames, cursor: Cursor, steps: number): Cursor {
  const f = frames[plane];
  const n = norm(planeNormal(f));
  const { sign, step } = slabAxis(v, plane);
  const d: V3 = [(sign * n[0] * step) / v.sx, (sign * n[1] * step) / v.sy, (sign * n[2] * step) / v.sz];
  const c = [cursor.i, cursor.j, cursor.k];
  const max = [v.cols - 1, v.rows - 1, v.depth - 1];
  let lo = -Infinity;
  let hi = Infinity;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) continue;
    const a = (0 - c[i]) / d[i];
    const b = (max[i] - c[i]) / d[i];
    lo = Math.max(lo, Math.min(a, b));
    hi = Math.min(hi, Math.max(a, b));
  }
  const t = Math.min(hi, Math.max(lo, steps));
  return { i: c[0] + d[0] * t, j: c[1] + d[1] * t, k: c[2] + d[2] * t };
}

/** New crosshair for a click at image position (x, y) of a rotated plane (the click point itself, in 3D). */
export function cursorFromRotatedPlane(v: Volume, plane: Plane, frames: Frames, cursor: Cursor, x: number, y: number): Cursor {
  const d = planeDims(v, plane);
  const [cx, cy] = cursorInPlane(v, plane, cursor);
  const f = frames[plane];
  const dx = (x - cx) * d.sx;
  const dy = (y - cy) * d.sy;
  return {
    i: clampIdx(cursor.i + (dx * f.u[0] + dy * f.v[0]) / v.sx, v.cols - 1),
    j: clampIdx(cursor.j + (dx * f.u[1] + dy * f.v[1]) / v.sy, v.rows - 1),
    k: clampIdx(cursor.k + (dx * f.u[2] + dy * f.v[2]) / v.sz, v.depth - 1),
  };
}

// --------------------------------------------------------------------------- crosshair lines

export interface MprLine {
  /** the plane this line represents */
  plane: Plane;
  a: [number, number];
  b: [number, number];
}

/** Where the two other planes cut `plane`, as segments in image pixel coordinates (through the crosshair). */
export function mprLines(v: Volume, plane: Plane, frames: Frames, cursor: Cursor): MprLine[] {
  const d = planeDims(v, plane);
  const [cx, cy] = cursorInPlane(v, plane, cursor);
  const fp = frames[plane];
  const np = norm(planeNormal(fp));
  const out: MprLine[] = [];
  for (const q of PLANES) {
    if (q === plane) continue;
    const nq = norm(planeNormal(frames[q]));
    const dir = cross(np, nq); // direction of the intersection, lies in plane `plane`
    const px = dot(dir, fp.u) / d.sx;
    const py = dot(dir, fp.v) / d.sy;
    let t0 = -Infinity;
    let t1 = Infinity;
    if (Math.abs(px) > 1e-9) {
      const a = (0 - cx) / px;
      const b = (d.cols - cx) / px;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (Math.abs(py) > 1e-9) {
      const a = (0 - cy) / py;
      const b = (d.rows - cy) / py;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    if (!(t1 > t0) || !Number.isFinite(t0) || !Number.isFinite(t1)) continue;
    out.push({ plane: q, a: [cx + t0 * px, cy + t0 * py], b: [cx + t1 * px, cy + t1 * py] });
  }
  return out;
}

// --------------------------------------------------------------------------- the oblique slice

const cache = new Map<string, Frame>();

/**
 * Resample the volume on a rotated plane through the crosshair (trilinear interpolation).
 * The output has the same size and pixel spacing as the native slice, and the crosshair stays at
 * the same pixel, so the viewport, zoom, rulers and measurements need no special handling.
 * Samples outside the volume are skipped for the slab; pixels with no sample at all show the minimum.
 */
export function obliqueFrame(v: Volume, plane: Plane, frames: Frames, cursor: Cursor, slab: Slab): Frame {
  const f = frames[plane];
  const nsl = Math.max(1, slab.n);
  const mode = nsl === 1 ? 'avg' : slab.mode;
  const key = `${v.seriesUid}|${plane}|${f.u.map((q) => q.toFixed(5))}|${f.v.map((q) => q.toFixed(5))}|${cursor.i.toFixed(3)},${cursor.j.toFixed(3)},${cursor.k.toFixed(3)}|${nsl}|${mode}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  const dims = planeDims(v, plane);
  const W = dims.cols;
  const H = dims.rows;
  const nrm = norm(planeNormal(f));
  const { sign, step } = slabAxis(v, plane);
  const [cx, cy] = cursorInPlane(v, plane, cursor);
  const isx = 1 / v.sx;
  const isy = 1 / v.sy;
  const isz = 1 / v.sz;
  // index-space increments per image pixel (u, v) and per slab step (w)
  const dux = dims.sx * f.u[0] * isx;
  const duy = dims.sx * f.u[1] * isy;
  const duz = dims.sx * f.u[2] * isz;
  const dvx = dims.sy * f.v[0] * isx;
  const dvy = dims.sy * f.v[1] * isy;
  const dvz = dims.sy * f.v[2] * isz;
  const dwx = step * sign * nrm[0] * isx;
  const dwy = step * sign * nrm[1] * isy;
  const dwz = step * sign * nrm[2] * isz;
  // index position of pixel (0, 0), then walk with ix / iy
  const bx = cursor.i + (0.5 - cx) * dux + (0.5 - cy) * dvx;
  const by = cursor.j + (0.5 - cx) * duy + (0.5 - cy) * dvy;
  const bz = cursor.k + (0.5 - cx) * duz + (0.5 - cy) * dvz;
  const t0 = -Math.floor((nsl - 1) / 2);

  const nx = v.cols;
  const ny = v.rows;
  const nz = v.depth;
  const nxy = nx * ny;
  const data = v.data;
  const isInt = data instanceof Int16Array;
  const out: Int16Array | Float32Array = isInt ? new Int16Array(W * H) : new Float32Array(W * H);
  const bg = v.min;
  let mn = Infinity;
  let mx = -Infinity;

  if (nsl === 1) {
    // Oblique navigation most often uses a single slice. Keep this hot path free of
    // the general slab loop, mode selection, and sample counter for every output pixel.
    for (let iy = 0; iy < H; iy++) {
      const rx = bx + iy * dvx;
      const ry = by + iy * dvy;
      const rz = bz + iy * dvz;
      const row = iy * W;
      for (let ix = 0; ix < W; ix++) {
        let x = rx + ix * dux + t0 * dwx;
        let y = ry + ix * duy + t0 * dwy;
        let z = rz + ix * duz + t0 * dwz;
        let val = bg;
        if (!(x < -0.5 || y < -0.5 || z < -0.5 || x > nx - 0.5 || y > ny - 0.5 || z > nz - 0.5)) {
          if (x < 0) x = 0;
          else if (x > nx - 1) x = nx - 1;
          if (y < 0) y = 0;
          else if (y > ny - 1) y = ny - 1;
          if (z < 0) z = 0;
          else if (z > nz - 1) z = nz - 1;
          const x0 = x | 0, y0 = y | 0, z0 = z | 0;
          const x1 = x0 + 1 < nx ? x0 + 1 : x0;
          const y1 = y0 + 1 < ny ? y0 + 1 : y0;
          const z1 = z0 + 1 < nz ? z0 + 1 : z0;
          const fx = x - x0, fy = y - y0, fz = z - z0;
          const i00 = z0 * nxy + y0 * nx;
          const i01 = z0 * nxy + y1 * nx;
          const i10 = z1 * nxy + y0 * nx;
          const i11 = z1 * nxy + y1 * nx;
          const c00 = data[i00 + x0] * (1 - fx) + data[i00 + x1] * fx;
          const c01 = data[i01 + x0] * (1 - fx) + data[i01 + x1] * fx;
          const c10 = data[i10 + x0] * (1 - fx) + data[i10 + x1] * fx;
          const c11 = data[i11 + x0] * (1 - fx) + data[i11 + x1] * fx;
          val = (c00 * (1 - fy) + c01 * fy) * (1 - fz) + (c10 * (1 - fy) + c11 * fy) * fz;
        }
        if (isInt) val = Math.round(val);
        out[row + ix] = val;
        if (val < mn) mn = val;
        if (val > mx) mx = val;
      }
    }
  } else {
    for (let iy = 0; iy < H; iy++) {
      const rx = bx + iy * dvx;
      const ry = by + iy * dvy;
      const rz = bz + iy * dvz;
      const row = iy * W;
      for (let ix = 0; ix < W; ix++) {
        const px = rx + ix * dux;
        const py = ry + ix * duy;
        const pz = rz + ix * duz;
        let acc = 0;
        let cnt = 0;
        let best = mode === 'mip' ? -Infinity : Infinity;
        for (let s = 0; s < nsl; s++) {
          const tt = t0 + s;
          let x = px + tt * dwx;
          let y = py + tt * dwy;
          let z = pz + tt * dwz;
          if (x < -0.5 || y < -0.5 || z < -0.5 || x > nx - 0.5 || y > ny - 0.5 || z > nz - 0.5) continue;
          if (x < 0) x = 0;
          else if (x > nx - 1) x = nx - 1;
          if (y < 0) y = 0;
          else if (y > ny - 1) y = ny - 1;
          if (z < 0) z = 0;
          else if (z > nz - 1) z = nz - 1;
          const x0 = x | 0;
          const y0 = y | 0;
          const z0 = z | 0;
          const x1 = x0 + 1 < nx ? x0 + 1 : x0;
          const y1 = y0 + 1 < ny ? y0 + 1 : y0;
          const z1 = z0 + 1 < nz ? z0 + 1 : z0;
          const fx = x - x0;
          const fy = y - y0;
          const fz = z - z0;
          const i00 = z0 * nxy + y0 * nx;
          const i01 = z0 * nxy + y1 * nx;
          const i10 = z1 * nxy + y0 * nx;
          const i11 = z1 * nxy + y1 * nx;
          const c00 = data[i00 + x0] * (1 - fx) + data[i00 + x1] * fx;
          const c01 = data[i01 + x0] * (1 - fx) + data[i01 + x1] * fx;
          const c10 = data[i10 + x0] * (1 - fx) + data[i10 + x1] * fx;
          const c11 = data[i11 + x0] * (1 - fx) + data[i11 + x1] * fx;
          const val = (c00 * (1 - fy) + c01 * fy) * (1 - fz) + (c10 * (1 - fy) + c11 * fy) * fz;
          cnt++;
          if (mode === 'avg') acc += val;
          else if (mode === 'mip') {
            if (val > best) best = val;
          } else if (val < best) best = val;
        }
        let val = cnt === 0 ? bg : mode === 'avg' ? acc / cnt : best;
        if (isInt) val = Math.round(val);
        out[row + ix] = val;
        if (val < mn) mn = val;
        if (val > mx) mx = val;
      }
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

/** Compact signature of a plane's orientation and position, used to key annotations on oblique slices. */
export function obliqueSignature(plane: Plane, frames: Frames, cursor: Cursor, v: Volume): string {
  const f = frames[plane];
  const n = norm(planeNormal(f));
  // distance of the plane from the volume origin along its normal, in mm
  const off = n[0] * (cursor.i + 0.5) * v.sx + n[1] * (cursor.j + 0.5) * v.sy + n[2] * (cursor.k + 0.5) * v.sz;
  return `${f.u.map((q) => q.toFixed(3))}|${f.v.map((q) => q.toFixed(3))}|${off.toFixed(1)}`;
}
