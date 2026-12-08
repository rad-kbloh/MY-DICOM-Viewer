/**
 * Geometry helpers for the vessel module: voxel ↔ patient conversions, trilinear
 * sampling, orthonormal frames and clock positions. Pure functions, no DOM.
 */
import type { Dims, V3, VVol } from './types';

export type { V3 };

export const vadd = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const vsub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const vmul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const vdot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const vcross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const vlen = (a: V3) => Math.sqrt(vdot(a, a));
export function vnorm(a: V3): V3 {
  const l = vlen(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}
export const vlerp = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export const idx = (d: Dims, i: number, j: number, k: number) => i + d.cols * (j + d.rows * k);
export const inside = (d: Dims, i: number, j: number, k: number) => i >= 0 && j >= 0 && k >= 0 && i < d.cols && j < d.rows && k < d.depth;

/** patient mm of a voxel centre */
export function voxToMm(v: VVol | Dims, origin: V3, rowCos: V3, colCos: V3, normal: V3, i: number, j: number, k: number): V3 {
  return [
    origin[0] + rowCos[0] * i * v.sx + colCos[0] * j * v.sy + normal[0] * k * v.sz,
    origin[1] + rowCos[1] * i * v.sx + colCos[1] * j * v.sy + normal[1] * k * v.sz,
    origin[2] + rowCos[2] * i * v.sx + colCos[2] * j * v.sy + normal[2] * k * v.sz,
  ];
}

/** continuous voxel coordinates of a patient mm position */
export function mmToVox(v: VVol | Dims, origin: V3, rowCos: V3, colCos: V3, normal: V3, p: V3): [number, number, number] {
  const d = vsub(p, origin);
  return [vdot(d, rowCos) / v.sx, vdot(d, colCos) / v.sy, vdot(d, normal) / v.sz];
}

/** voxel step (in index units) for a 1 mm patient-space unit direction */
export function mmDirToVoxStep(v: VVol | Dims, rowCos: V3, colCos: V3, normal: V3, dir: V3): V3 {
  return [vdot(dir, rowCos) / v.sx, vdot(dir, colCos) / v.sy, vdot(dir, normal) / v.sz];
}

function clampIdx(x: number, n: number) {
  return x < 0 ? 0 : x > n - 1 ? n - 1 : x;
}

/** trilinear sample of a scalar volume at continuous voxel coordinates */
export function sampleTrilinear(data: Int16Array | Float32Array | Float64Array, d: Dims, x: number, y: number, z: number): number {
  const { cols, rows, depth } = d;
  if (!(x >= -1 && y >= -1 && z >= -1 && x <= cols && y <= rows && z <= depth)) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const xa = clampIdx(x0, cols);
  const xb = clampIdx(x0 + 1, cols);
  const ya = clampIdx(y0, rows);
  const yb = clampIdx(y0 + 1, rows);
  const za = clampIdx(z0, depth);
  const zb = clampIdx(z0 + 1, depth);
  const o000 = xa + cols * (ya + rows * za);
  const o100 = xb + cols * (ya + rows * za);
  const o010 = xa + cols * (yb + rows * za);
  const o110 = xb + cols * (yb + rows * za);
  const o001 = xa + cols * (ya + rows * zb);
  const o101 = xb + cols * (ya + rows * zb);
  const o011 = xa + cols * (yb + rows * zb);
  const o111 = xb + cols * (yb + rows * zb);
  const c00 = data[o000] * (1 - fx) + data[o100] * fx;
  const c10 = data[o010] * (1 - fx) + data[o110] * fx;
  const c01 = data[o001] * (1 - fx) + data[o101] * fx;
  const c11 = data[o011] * (1 - fx) + data[o111] * fx;
  const c0 = c00 * (1 - fy) + c10 * fy;
  const c1 = c01 * (1 - fy) + c11 * fy;
  return c0 * (1 - fz) + c1 * fz;
}

/** bilinear-ish sample of a mask (0/1) at continuous voxel coordinates, 0 outside */
export function sampleMask(mask: Uint8Array, d: Dims, x: number, y: number, z: number): number {
  const { cols, rows, depth } = d;
  if (!(x >= 0 && y >= 0 && z >= 0 && x <= cols - 1 && y <= rows - 1 && z <= depth - 1)) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fy = y - y0;
  const fz = z - z0;
  const xb = Math.min(x0 + 1, cols - 1);
  const yb = Math.min(y0 + 1, rows - 1);
  const zb = Math.min(z0 + 1, depth - 1);
  const o000 = x0 + cols * (y0 + rows * z0);
  const o100 = xb + cols * (y0 + rows * z0);
  const o010 = x0 + cols * (yb + rows * z0);
  const o110 = xb + cols * (yb + rows * z0);
  const o001 = x0 + cols * (y0 + rows * zb);
  const o101 = xb + cols * (y0 + rows * zb);
  const o011 = x0 + cols * (yb + rows * zb);
  const o111 = xb + cols * (yb + rows * zb);
  const c00 = mask[o000] * (1 - fx) + mask[o100] * fx;
  const c10 = mask[o010] * (1 - fx) + mask[o110] * fx;
  const c01 = mask[o001] * (1 - fx) + mask[o101] * fx;
  const c11 = mask[o011] * (1 - fx) + mask[o111] * fx;
  const c0 = c00 * (1 - fy) + c10 * fy;
  const c1 = c01 * (1 - fy) + c11 * fy;
  return c0 * (1 - fz) + c1 * fz;
}

const LEFT: V3 = [1, 0, 0];
const ANT: V3 = [0, -1, 0];

/** project a vector onto the plane perpendicular to `t`, normalised; fallback if degenerate */
export function projectUnit(v: V3, t: V3, fallback: V3): V3 {
  const p = vsub(v, vmul(t, vdot(v, t)));
  const l = vlen(p);
  return l > 1e-4 ? vmul(p, 1 / l) : fallback;
}

/**
 * Orthonormal frame of a cross-section perpendicular to `tangent` (patient mm).
 * u points to the patient's left as seen on the section, v points anterior.
 */
export function sectionBasis(tangent: V3): { u: V3; v: V3 } {
  const t = vnorm(tangent);
  const u = projectUnit(LEFT, t, projectUnit([0, 0, 1], t, [0, 1, 0]));
  const v = vnorm(vcross(t, u)); // right-handed: u × v = t
  // make v point roughly anterior (negative LPS y) when the vessel is vertical
  if (vdot(v, ANT) < 0 && Math.abs(vdot(t, [0, 0, 1])) > 0.5) {
    return { u: vmul(u, -1), v: vmul(v, -1) };
  }
  return { u, v };
}

/** make the U axis point to the patient's left (positive LPS x) where possible */
export function orientBasis(b: { u: V3; v: V3 }, tangent: V3): { u: V3; v: V3 } {
  if (vdot(b.u, LEFT) < 0) return { u: vmul(b.u, -1), v: vmul(b.v, -1) };
  void tangent;
  return b;
}

/**
 * Clock position (hours) of a direction on a cross-section, in the radiological
 * convention seen from the feet: 12 = anterior, 3 = patient's left, 6 = posterior,
 * 9 = patient's right. Works for any tangent because the anterior and left
 * directions are projected into the section plane.
 */
export function clockOf(dir: V3, tangent: V3): number {
  const t = vnorm(tangent);
  const left = projectUnit(LEFT, t, projectUnit([0, 0, 1], t, [0, 1, 0]));
  const ant = projectUnit(ANT, t, projectUnit([0, 1, 0], t, [0, 0, 1]));
  const x = vdot(dir, left);
  const y = vdot(dir, ant);
  let a = Math.atan2(x, y); // 0 = anterior, +90° = left
  if (a < 0) a += Math.PI * 2;
  const h = (a / (Math.PI * 2)) * 12;
  return h < 0.05 || h > 11.95 ? 12 : Math.round(h * 10) / 10;
}

/** human readable clock: 12, 1.5, 3 … */
export const clockLabel = (h: number) => (Math.abs(h - 12) < 0.05 ? '12' : h.toFixed(1).replace(/\.0$/, ''));

/** angle between two vectors in degrees */
export const angleDeg = (a: V3, b: V3) => (Math.acos(clamp(vdot(vnorm(a), vnorm(b)), -1, 1)) * 180) / Math.PI;

/** marching-squares iso-contours of a 2-D field. Returns flat [x1,y1,x2,y2] segments in grid units. */
export function marchingSquares(field: Float32Array, w: number, h: number, iso = 0.5): number[] {
  const out: number[] = [];
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? field[(clamp(y, 0, h - 1) | 0) * w + (clamp(x, 0, w - 1) | 0)] : field[y * w + x]);
  const lerp = (a: number, b: number) => clamp((iso - a) / (b - a || 1e-9), 0, 1);
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const a = at(x, y);
      const b = at(x + 1, y);
      const c = at(x + 1, y + 1);
      const d = at(x, y + 1);
      let code = 0;
      if (a > iso) code |= 8;
      if (b > iso) code |= 4;
      if (c > iso) code |= 2;
      if (d > iso) code |= 1;
      if (code === 0 || code === 15) continue;
      const top: [number, number] = [x + lerp(a, b), y];
      const right: [number, number] = [x + 1, y + lerp(b, c)];
      const bottom: [number, number] = [x + lerp(d, c), y + 1];
      const left: [number, number] = [x, y + lerp(a, d)];
      const seg = (p: [number, number], q: [number, number]) => out.push(p[0], p[1], q[0], q[1]);
      switch (code) {
        case 1:
        case 14:
          seg(left, bottom);
          break;
        case 2:
        case 13:
          seg(bottom, right);
          break;
        case 3:
        case 12:
          seg(left, right);
          break;
        case 4:
        case 11:
          seg(top, right);
          break;
        case 6:
        case 9:
          seg(top, bottom);
          break;
        case 7:
        case 8:
          seg(left, top);
          break;
        case 5:
          seg(left, top);
          seg(bottom, right);
          break;
        case 10:
          seg(left, bottom);
          seg(top, right);
          break;
        default:
          break;
      }
    }
  }
  return out;
}

/** snap a continuous voxel position to the local maximum of a scalar field (distance map) */
export function snapToMax(field: Float32Array, d: Dims, vox: [number, number, number], radius: number, maxPos: [number, number, number]): [number, number, number] {
  const ci = Math.round(vox[0]);
  const cj = Math.round(vox[1]);
  const ck = Math.round(vox[2]);
  let best = field[idx(d, clamp(ci, 0, d.cols - 1), clamp(cj, 0, d.rows - 1), clamp(ck, 0, d.depth - 1))];
  let bi = ci;
  let bj = cj;
  let bk = ck;
  const r = Math.max(1, Math.round(radius));
  for (let k = Math.max(0, ck - r); k <= Math.min(d.depth - 1, ck + r); k++)
    for (let j = Math.max(0, cj - r); j <= Math.min(d.rows - 1, cj + r); j++)
      for (let i = Math.max(0, ci - r); i <= Math.min(d.cols - 1, ci + r); i++) {
        const v = field[i + d.cols * (j + d.rows * k)];
        const dist2 = (i - ci) ** 2 + (j - cj) ** 2 + (k - ck) ** 2;
        if (v > best + 1e-6 || (Math.abs(v - best) <= 1e-6 && dist2 < (bi - ci) ** 2 + (bj - cj) ** 2 + (bk - ck) ** 2)) {
          best = v;
          bi = i;
          bj = j;
          bk = k;
        }
      }
  const lo: [number, number, number] = [vox[0] - ci, vox[1] - cj, vox[2] - ck];
  return [
    clamp(bi + lo[0], 0, maxPos[0] - 1),
    clamp(bj + lo[1], 0, maxPos[1] - 1),
    clamp(bk + lo[2], 0, maxPos[2] - 1),
  ];
}
