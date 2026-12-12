import type { Frame } from '../../dicom/types';
import type { Volume } from '../volume';
import { clamp } from '../math';
import { along, radial, sample, type Section } from './geometry';
import type { Point } from './analysis';

function grid(vol: Volume, halfField: number, width?: number): Frame {
  const half = clamp(Math.ceil(halfField / (0.45 * Math.min(vol.sx, vol.sy, vol.sz))), 48, 160);
  const rows = 2 * half + 1, cols = width ?? rows;
  return {
    rows, cols, samples: 1, data: new Float32Array(rows * cols), slope: 1, intercept: 0,
    invert: false, min: vol.min, max: vol.max,
  };
}

/** Isotropic square perpendicular to the tangent. Its centre pixel is p. */
export function crossSection(vol: Volume, { p, u, v }: Section, halfField: number): Frame {
  const frame = grid(vol, halfField);
  const mid = (frame.rows - 1) / 2;
  for (let j = 0; j < frame.rows; j++) {
    const y = (j - mid) * halfField / mid;
    for (let i = 0; i < frame.cols; i++) {
      const x = (i - mid) * halfField / mid;
      const hu = sample(vol, p[0] + u[0] * x + v[0] * y, p[1] + u[1] * x + v[1] * y, p[2] + u[2] * x + v[2] * y);
      frame.data[j * frame.cols + i] = Number.isFinite(hu) ? hu : vol.min;
    }
  }
  return frame;
}

/** A column per station. The transported basis keeps the angle continuous
 * even when the vessel doubles back. The centre row follows the centerline. */
export function straightenedCPR(vol: Volume, points: Point[], halfField: number, degrees: number): Frame {
  const frame = grid(vol, halfField, points.length);
  const mid = (frame.rows - 1) / 2;
  for (let i = 0; i < points.length; i++) {
    const { p, u, v } = points[i];
    const dir = radial(u, v, degrees * Math.PI / 180);
    for (let j = 0; j < frame.rows; j++) {
      const hu = along(vol, p, dir, (j - mid) * halfField / mid);
      frame.data[j * frame.cols + i] = Number.isFinite(hu) ? hu : vol.min;
    }
  }
  return frame;
}

/** Intersection of the measured contour with one side of the CPR plane. */
export function contourRadius(point: Point, degrees: number) {
  if (!point.lumen) return null;
  const r = point.lumen.radii;
  const index = (degrees % 360) / 360 * r.length;
  const i = Math.floor(index);
  return r[i] + (index - i) * (r[(i + 1) % r.length] - r[i]);
}
