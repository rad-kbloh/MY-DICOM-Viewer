/** All tracking geometry is in millimetres along the volume axes, with the
 * origin at the *centre* of voxel (0,0,0). zSign is only a display convention. */
import type { Series, V3 } from '../../dicom/types';
import type { Cursor, Volume } from '../volume';
import { add, cross, dot, len3, mulS, norm3, sub } from '../math';

/** Do not turn a missing calibration, a time series or a sheared stack into mm measurements. */
export function checkCenterlineSeries(series: Series): string | null {
  const images = series.images;
  if (series.modality.toUpperCase() !== 'CT' || images.length < 3 || images.some(({ inst }) => inst.samples !== 1)) {
    return 'Select a contrast-enhanced CT stack with at least 3 grayscale slices.';
  }
  const { pixelSpacing, orientation, position } = images[0].inst;
  if (!pixelSpacing || !orientation || !position || !pixelSpacing.every((x) => x > 0)) {
    return 'Centerline requires DICOM pixel spacing, orientation and slice positions.';
  }
  const [row, col] = orientation;
  const normal = norm3(cross(row, col));
  if (Math.abs(len3(row) - 1) > 0.001 || Math.abs(len3(col) - 1) > 0.001 || Math.abs(dot(row, col)) > 0.001) {
    return 'Invalid CT image orientation.';
  }
  const last = images[images.length - 1].inst.position;
  const step = last ? dot(sub(last, position), normal) / (images.length - 1) : 0;
  for (let k = 0; k < images.length; k++) {
    const im = images[k].inst;
    if (!im.pixelSpacing || !im.orientation || !im.position || step <= 0 ||
        im.pixelSpacing.some((x, i) => Math.abs(x - pixelSpacing[i]) > 0.001) ||
        im.orientation.some((a, i) => len3(sub(a, orientation[i])) > 0.001) ||
        len3(sub(sub(im.position, position), mulS(normal, step * k))) > Math.max(0.05, step * 0.1)) {
      return 'Centerline needs a uniformly spaced, parallel CT stack without missing or repeated slices.';
    }
  }
  return null;
}

export function toMm(vol: Volume, c: Cursor): V3 {
  return [c.i * vol.sx, c.j * vol.sy, c.k * vol.sz];
}
export function toVoxel(vol: Volume, p: V3): Cursor {
  return { i: p[0] / vol.sx, j: p[1] / vol.sy, k: p[2] / vol.sz };
}
export function toPatient(vol: Volume, p: V3): V3 {
  return add(vol.origin, add(mulS(vol.rowCos, p[0]), add(mulS(vol.colCos, p[1]), mulS(vol.normal, p[2]))));
}

/** Trilinear HU sample. Missing data must not be mistaken for a lumen wall. */
export function sample(vol: Volume, x: number, y: number, z: number): number {
  x /= vol.sx;
  y /= vol.sy;
  z /= vol.sz;
  const { cols, rows, depth, data } = vol;
  if (x < -1e-6 || y < -1e-6 || z < -1e-6 || x > cols - 1 + 1e-6 || y > rows - 1 + 1e-6 || z > depth - 1 + 1e-6) return NaN;
  const i = x | 0, j = y | 0, k = z | 0;
  const a = (k * rows + j) * cols + i;
  const dx = i + 1 < cols ? 1 : 0;
  const b = a + (j + 1 < rows ? cols : 0);
  const c = a + (k + 1 < depth ? cols * rows : 0);
  const d = c + b - a;
  x -= i;
  y -= j;
  z -= k;
  return ((data[a] * (1 - x) + data[a + dx] * x) * (1 - y) + (data[b] * (1 - x) + data[b + dx] * x) * y) * (1 - z)
       + ((data[c] * (1 - x) + data[c + dx] * x) * (1 - y) + (data[d] * (1 - x) + data[d + dx] * x) * y) * z;
}

export function along(vol: Volume, p: V3, dir: V3, r: number) {
  return sample(vol, p[0] + dir[0] * r, p[1] + dir[1] * r, p[2] + dir[2] * r);
}
export const distance = (a: V3, b: V3) => len3(sub(a, b));
export const mix = (a: V3, b: V3, t: number) => add(a, mulS(sub(b, a), t));

export interface Section {
  p: V3;
  t: V3;
  u: V3;
  v: V3;
  s: number; // arc length from the start
}

export function perpendicular(t: V3): V3 {
  const axis: V3 = Math.abs(t[0]) < 0.85 ? [1, 0, 0] : [0, 1, 0];
  return norm3(sub(axis, mulS(t, dot(axis, t))));
}

export function radial(u: V3, v: V3, angle: number) {
  return add(mulS(u, Math.cos(angle)), mulS(v, Math.sin(angle)));
}

/** Arc-length resampling includes both endpoints, even when pitch doesn't divide length. */
export function resample(path: V3[], pitch: number): V3[] {
  const s = new Float64Array(path.length);
  for (let i = 1; i < path.length; i++) s[i] = s[i - 1] + distance(path[i], path[i - 1]);
  const length = s[path.length - 1];
  if (!(length > 0)) throw Error('The path has no length. Choose points farther apart.');
  const n = Math.min(8000, Math.max(2, Math.ceil(length / pitch)));
  let j = 1;
  return Array.from({ length: n + 1 }, (_, i) => {
    const d = length * i / n;
    while (j < s.length - 1 && s[j] < d) j++;
    return mix(path[j - 1], path[j], (d - s[j - 1]) / (s[j] - s[j - 1] || 1));
  });
}

/** Symmetric triangular filter. Shorten the kernel at the ends rather than moving them. */
export function smooth(path: V3[], halfWidth: number) {
  return path.map((p, i) => {
    const w = Math.min(i, path.length - 1 - i, halfWidth);
    let sum = mulS(p, w + 1);
    for (let j = 1; j <= w; j++) sum = add(sum, mulS(add(path[i - j], path[i + j]), w + 1 - j));
    return mulS(sum, 1 / ((w + 1) ** 2));
  });
}

/** Parallel-transport a right-handed cross section down the path. Unlike a
 * Frenet frame this doesn't spin/flip in straight segments or at inflections. */
export function sections(path: V3[], halfWidth: number): Section[] {
  const out: Section[] = [];
  for (let i = 0; i < path.length; i++) {
    const p = path[i];
    const t = norm3(sub(path[Math.min(path.length - 1, i + halfWidth)], path[Math.max(0, i - halfWidth)]));
    const prev = out[i - 1];
    const cos = prev && dot(prev.t, t);
    const u = prev && cos > -0.9999
      ? norm3(sub(prev.u, mulS(add(prev.t, t), dot(prev.u, t) / (1 + cos))))
      : perpendicular(t);
    out.push({ p, t, u, v: cross(t, u), s: prev ? prev.s + distance(p, prev.p) : 0 });
  }
  return out;
}

/** Index nearest the requested physical station (clamped at either end). */
export function station(points: Section[], s: number): number {
  let a = 0, b = points.length - 1;
  while (b - a > 1) {
    const m = (a + b) >> 1;
    if (points[m].s < s) a = m;
    else b = m;
  }
  return s - points[a].s < points[b].s - s ? a : b;
}
