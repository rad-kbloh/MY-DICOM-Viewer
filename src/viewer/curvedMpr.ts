/**
 * Curved multiplanar reformatting (CPR) along a traced path in an axial slice.
 *
 * The trace defines the horizontal axis; the slice-stack direction is the vertical axis.
 * Each sample is bilinearly interpolated in the axial plane, so the result remains smooth
 * even when the trace bends between voxel centres.
 */
import type { Frame } from '../dicom/types';
import type { Volume } from './volume';

export interface CurvedMprPoint {
  i: number;
  j: number;
}

export interface CurvedMprResult {
  frame: Frame;
  lengthMm: number;
  spacingX: number;
  spacingY: number;
}

type P2 = { x: number; y: number };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function catmullRom(p0: P2, p1: P2, p2: P2, p3: P2, t: number): P2 {
  const t2 = t * t;
  const t3 = t2 * t;
  return {
    x: 0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    y: 0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
  };
}

function sampleBilinear(vol: Volume, x: number, y: number, k: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(vol.cols - 1, x0 + 1);
  const y1 = Math.min(vol.rows - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const base = k * vol.rows * vol.cols;
  const a = vol.data[base + y0 * vol.cols + x0] * (1 - fx) + vol.data[base + y0 * vol.cols + x1] * fx;
  const b = vol.data[base + y1 * vol.cols + x0] * (1 - fx) + vol.data[base + y1 * vol.cols + x1] * fx;
  return a * (1 - fy) + b * fy;
}

/**
 * Build a curved coronal reformat from axial control points. Returns null until the user
 * has placed at least two distinct points. The path is smoothed and resampled at the
 * in-plane voxel pitch; the output's vertical dimension spans the full slice stack.
 */
export function buildCurvedMpr(vol: Volume, path: readonly CurvedMprPoint[]): CurvedMprResult | null {
  const controls = path
    .map((p) => ({ x: clamp(p.i, 0, vol.cols - 1), y: clamp(p.j, 0, vol.rows - 1) }))
    .filter((p, i, a) => i === 0 || Math.hypot((p.x - a[i - 1].x) * vol.sx, (p.y - a[i - 1].y) * vol.sy) >= 0.5);
  if (controls.length < 2) return null;

  // Sample each Catmull–Rom segment densely, then resample it at a uniform physical pitch.
  const dense: P2[] = [];
  for (let i = 0; i < controls.length - 1; i++) {
    const p0 = controls[Math.max(0, i - 1)];
    const p1 = controls[i];
    const p2 = controls[i + 1];
    const p3 = controls[Math.min(controls.length - 1, i + 2)];
    const segmentMm = Math.hypot((p2.x - p1.x) * vol.sx, (p2.y - p1.y) * vol.sy);
    const steps = Math.max(8, Math.ceil(segmentMm / Math.max(0.5, Math.min(vol.sx, vol.sy)) * 2));
    for (let s = 0; s < steps; s++) {
      const p = catmullRom(p0, p1, p2, p3, s / steps);
      dense.push({ x: clamp(p.x, 0, vol.cols - 1), y: clamp(p.y, 0, vol.rows - 1) });
    }
  }
  dense.push(controls[controls.length - 1]);

  const cumulative = new Float64Array(dense.length);
  for (let i = 1; i < dense.length; i++) {
    cumulative[i] = cumulative[i - 1] + Math.hypot((dense[i].x - dense[i - 1].x) * vol.sx, (dense[i].y - dense[i - 1].y) * vol.sy);
  }
  const lengthMm = cumulative[cumulative.length - 1];
  if (!(lengthMm >= 1)) return null;

  const spacingX = Math.max(0.25, Math.min(1.5, vol.sx, vol.sy));
  const cols = Math.max(2, Math.min(8192, Math.ceil(lengthMm / spacingX) + 1));
  const rows = Math.max(1, vol.depth);
  const centers: P2[] = new Array(cols);
  let seg = 0;
  for (let x = 0; x < cols; x++) {
    const distance = (lengthMm * x) / (cols - 1);
    while (seg < cumulative.length - 2 && cumulative[seg + 1] < distance) seg++;
    const span = cumulative[seg + 1] - cumulative[seg];
    const t = span > 1e-9 ? (distance - cumulative[seg]) / span : 0;
    centers[x] = {
      x: dense[seg].x + (dense[seg + 1].x - dense[seg].x) * t,
      y: dense[seg].y + (dense[seg + 1].y - dense[seg].y) * t,
    };
  }

  const data = new Float32Array(cols * rows);
  let min = Infinity;
  let max = -Infinity;
  for (let y = 0; y < rows; y++) {
    // Match the superior/inferior direction used by the native coronal MPR pane.
    const k = vol.zSign === 1 ? y : vol.depth - 1 - y;
    const row = y * cols;
    for (let x = 0; x < cols; x++) {
      const c = centers[x];
      const value = sampleBilinear(vol, c.x, c.y, k);
      data[row + x] = value;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }

  return {
    frame: { rows, cols, samples: 1, data, min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0, slope: 1, intercept: 0, invert: false },
    lengthMm,
    spacingX,
    spacingY: vol.sz,
  };
}
