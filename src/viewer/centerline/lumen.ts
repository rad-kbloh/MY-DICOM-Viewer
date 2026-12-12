import type { V3 } from '../../dicom/types';
import type { Volume } from '../volume';
import { add, clamp, cross, len3, mulS } from '../math';
import { along, perpendicular, radial, sample, type Section } from './geometry';

export interface TrackingOptions {
  minHU: number;
  maxHU: number;
  maxDiameter: number; // mm
}
export const DEFAULT_TRACKING: TrackingOptions = { minHU: 90, maxHU: 850, maxDiameter: 60 };

export interface Lumen {
  radii: number[]; // mm from the center at equally spaced angles from u towards v
  area: number;
  diameter: number;
  min: number;
  max: number;
  hu: number;
}

export function inBand(hu: number, opt: TrackingOptions) {
  return hu >= opt.minHU && hu <= opt.maxHU;
}

export function median(values: number[]) {
  values.sort((a, b) => a - b);
  const m = values.length >> 1;
  return (values[m] + values[(values.length - 1) >> 1]) / 2;
}

/** Local half-height edge relative to soft tissue (~40 HU). The lower bound
 * limits drift into background; very dense material is not counted as blood. */
export function wallThreshold(center: number, opt: TrackingOptions) {
  return Math.max(opt.minHU, (center + 40) / 2);
}

/** First crossing along a ray, interpolated between samples. Optionally sum
 * interior HU with annular weights. No crossing or leaving the scan = missing. */
function wall(vol: Volume, p: V3, dir: V3, step: number, reach: number, start: number, lo: number, hi: number,
              sum?: { hu: number; weight: number }) {
  let prev = start;
  for (let d = step; d <= reach; d += step) {
    const value = along(vol, p, dir, d);
    if (!Number.isFinite(value)) break;
    if (value < lo || value > hi) {
      const limit = value < lo ? lo : hi;
      return d - step + step * (limit - prev) / (value - prev);
    }
    if (sum) {
      const weight = d - step / 2;
      sum.hu += weight * (value + prev) / 2;
      sum.weight += weight;
    }
    prev = value;
  }
  return NaN;
}

/** Re-centre an oblique cut using the midpoints of antipodal wall pairs.
 * Robust least squares downweights atypically wide chords (side branches).
 * The local field follows the last radius, not a fixed kernel in voxels. */
export function centerAt(vol: Volume, guess: V3, t: V3, opt: TrackingOptions, prior: number, iterations = 3) {
  const u = perpendicular(t), v = cross(t, u);
  const pitch = Math.min(vol.sx, vol.sy, vol.sz);
  let p = guess, radius = prior;
  for (let pass = 0; pass < iterations; pass++) {
    const hu = sample(vol, ...p);
    if (!inBand(hu, opt)) return null;
    const lo = wallThreshold(hu, opt);
    const reach = radius ? Math.min(opt.maxDiameter, radius * 2.4 + pitch * 2) : opt.maxDiameter;
    const step = clamp(pitch * 0.6, 0.18, 0.6);
    const chords = [];
    for (let i = 0; i < 12; i++) {
      const angle = i * Math.PI / 12;
      const dir = radial(u, v, angle);
      const a = wall(vol, p, dir, step, reach, hu, lo, opt.maxHU);
      const b = wall(vol, p, mulS(dir, -1), step, reach, hu, lo, opt.maxHU);
      if (a > 0 && b > 0) chords.push({ x: Math.cos(angle), y: Math.sin(angle), r: (a + b) / 2, offset: (a - b) / 2 });
    }
    if (chords.length < 6) return null;
    radius = median(chords.map((c) => c.r));
    if (radius < Math.max(0.3, pitch * 0.55) || radius * 2 > opt.maxDiameter) return null;
    let xx = 0, xy = 0, yy = 0, dx = 0, dy = 0;
    for (const { x, y, r, offset } of chords) {
      const weight = 1 / (1 + (3 * (r / radius - 1)) ** 4);
      xx += weight * x * x;
      xy += weight * x * y;
      yy += weight * y * y;
      dx += weight * x * offset;
      dy += weight * y * offset;
    }
    const det = xx * yy - xy * xy;
    if (det < 0.5) return null;
    const move = add(mulS(u, (dx * yy - dy * xy) / det), mulS(v, (dy * xx - dx * xy) / det));
    if (len3(move) < 0.025) break;
    p = add(p, mulS(move, Math.min(1, 0.8 * radius / len3(move))));
  }
  const hu = sample(vol, ...p);
  return inBand(hu, opt) ? { p, radius, hu } : null;
}

/** Measure the actual polar contour, not a circular tube with the tracking
 * radius. Open or severely elongated contours are not used for quantification. */
export function measure(vol: Volume, { p, u, v }: Section, opt: TrackingOptions): Lumen | null {
  const center = sample(vol, ...p);
  if (!inBand(center, opt)) return null;
  const n = 48, da = 2 * Math.PI / n;
  const step = clamp(Math.min(vol.sx, vol.sy, vol.sz) * 0.4, 0.12, 0.4);
  const lo = wallThreshold(center, opt);
  const sum = { hu: 0, weight: 0 };
  const radii: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = wall(vol, p, radial(u, v, i * da), step, opt.maxDiameter, center, lo, opt.maxHU, sum);
    if (!(r > 0)) return null;
    radii.push(r);
  }
  let area = 0, min = Infinity, max = 0;
  for (let i = 0; i < n; i++) {
    area += radii[i] * radii[(i + 1) % n];
    const diameter = radii[i] + radii[(i + n / 2) % n];
    min = Math.min(min, diameter);
    max = Math.max(max, diameter);
  }
  if (max > opt.maxDiameter || max > 2.5 * min || !sum.weight) return null;
  area *= Math.sin(da) / 2;
  return { radii, area, diameter: 2 * Math.sqrt(area / Math.PI), min, max, hu: sum.hu / sum.weight };
}
