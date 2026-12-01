import type { PixelArray } from '../dicom/types';

export const DSA_SHIFT_MAX = 64;

/**
 * Pixel shift for DSA: move the mask image by (dx, dy) pixels relative to the live image so that
 * patient motion between the mask and the contrast run can be registered by eye.
 *
 * out[x, y] = src[x − dx, y − dy] — a positive dx moves the mask content to the right, a positive
 * dy moves it down. Pixels that would come from outside the image repeat the nearest edge pixel,
 * so no artificial black border enters the subtraction.
 */
export function shiftImage<T extends PixelArray>(src: T, cols: number, rows: number, dx: number, dy: number): T {
  const out = new (src.constructor as { new (n: number): T })(src.length);
  const sx = Math.round(dx);
  const sy = Math.round(dy);
  for (let y = 0; y < rows; y++) {
    let ry = y - sy;
    ry = ry < 0 ? 0 : ry >= rows ? rows - 1 : ry;
    const so = ry * cols;
    const o = y * cols;
    for (let x = 0; x < cols; x++) {
      let rx = x - sx;
      rx = rx < 0 ? 0 : rx >= cols ? cols - 1 : rx;
      out[o + x] = src[so + rx];
    }
  }
  return out;
}
