import type { Frame, Instance, PixelArray, WindowLevel } from '../dicom/types';
import { getPalette32 } from './palettes';

const ids = new WeakMap<Frame, number>();
let nextId = 1;
export const frameId = (f: Frame): number => {
  let id = ids.get(f);
  if (!id) {
    id = nextId++;
    ids.set(f, id);
  }
  return id;
};

export const isColor = (f: Frame) => f.samples === 3;

/** Modality value range of a frame */
export function modalityRange(f: Frame): [number, number] {
  const a = f.min * f.slope + f.intercept;
  const b = f.max * f.slope + f.intercept;
  return a < b ? [a, b] : [b, a];
}

/** Full-dynamic-range window */
export function fullWindow(f: Frame): WindowLevel {
  if (isColor(f)) return { wc: 128, ww: 256 };
  const [lo, hi] = modalityRange(f);
  return { wc: (lo + hi) / 2, ww: Math.max(hi - lo, 1e-3) };
}

/** Percentile based automatic window (1%..99.5%) */
export function autoWindow(f: Frame): WindowLevel {
  if (isColor(f)) return { wc: 128, ww: 256 };
  const n = f.rows * f.cols;
  const range = f.max - f.min;
  if (range <= 0) return fullWindow(f);
  const bins = 4096;
  const hist = new Uint32Array(bins);
  const step = Math.max(1, Math.floor(n / 200000));
  let count = 0;
  for (let i = 0; i < n; i += step) {
    const b = Math.min(bins - 1, Math.floor(((f.data[i] - f.min) / range) * (bins - 1)));
    hist[b]++;
    count++;
  }
  const lo = count * 0.01;
  const hi = count * 0.995;
  let acc = 0;
  let bl = 0;
  let bh = bins - 1;
  let gotLo = false;
  for (let b = 0; b < bins; b++) {
    acc += hist[b];
    if (!gotLo && acc >= lo) {
      bl = b;
      gotLo = true;
    }
    if (acc >= hi) {
      bh = b;
      break;
    }
  }
  const v0 = (f.min + (bl / (bins - 1)) * range) * f.slope + f.intercept;
  const v1 = (f.min + (bh / (bins - 1)) * range) * f.slope + f.intercept;
  const a = Math.min(v0, v1);
  const b = Math.max(v0, v1);
  return { wc: (a + b) / 2, ww: Math.max(b - a, 1e-3) };
}

/**
 * Window for a PET / SPECT series.
 *
 * Stored Bq/ml values are meaningless to a reader, so Bq/ml PET opens on the
 * clinical SUV 2.5 / 5 scale (and counts series on the 1..99.5 percentile).
 * `suvFactor` is mass/dose; when it is unknown the series is shown relative.
 * `storedUnit` is the RescaleType (BQML / SUVbw / CNTS), NOT the display unit.
 */
export function nuclearWindow(f: Frame, suvFactor: number | null, storedUnit: string): WindowLevel {
  // stored-in-SUV series: the header window is already in SUV, keep it
  if (/^SUV/i.test(storedUnit)) return defaultWindow(f);
  // activity series: always open on the clinical SUV scale, even when the vendor
  // wrote a window into the header (PET vendors do, and it is in Bq/ml)
  if (suvFactor && Number.isFinite(suvFactor) && suvFactor > 0) return { wc: 2.5 / suvFactor, ww: 5 / suvFactor };
  return autoWindow(f);
}

/** Default window: DICOM tags if present, otherwise full dynamic range. */
export function defaultWindow(f: Frame, inst?: Instance | null): WindowLevel {
  if (isColor(f)) return { wc: 128, ww: 256 };
  const w = inst?.windows[0];
  if (w && w.ww > 0) return { wc: w.wc, ww: w.ww };
  return fullWindow(f);
}

/** Apply window/level + palette + inversion and write RGBA into `img`. */
export function renderFrame(
  frame: Frame,
  img: ImageData,
  wl: WindowLevel,
  invert: boolean,
  palette: string,
  /** DSA mask: subtract this frame's stored values from the displayed frame */
  diff?: { data: PixelArray; min: number; max: number } | null
): void {
  const n = frame.rows * frame.cols;
  const out = new Uint32Array(img.data.buffer);
  if (isColor(frame)) {
    const src = frame.data as Uint8Array;
    const ww = Math.max(wl.ww, 1e-3);
    const lo = wl.wc - ww / 2;
    const identity = Math.abs(wl.wc - 128) < 1e-6 && Math.abs(wl.ww - 256) < 1e-6;
    if (identity && !invert) {
      for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = (255 << 24) | (src[j + 2] << 16) | (src[j + 1] << 8) | src[j];
      return;
    }
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      let g = ((v - lo) / ww) * 255;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      lut[v] = invert ? 255 - g : g;
    }
    for (let i = 0, j = 0; i < n; i++, j += 3) out[i] = (255 << 24) | (lut[src[j + 2]] << 16) | (lut[src[j + 1]] << 8) | lut[src[j]];
    return;
  }

  const pal = getPalette32(palette, frame.invert !== invert);
  const data = frame.data;
  const { slope, intercept } = frame;
  const mask = diff && diff.data.length >= n ? diff : null;
  const ww = Math.max(wl.ww, 1e-6);
  const lo = wl.wc - ww / 2;
  const scale = 255 / ww;
  const baseFloat = data instanceof Float32Array || data instanceof Float64Array;

  if (!mask) {
    // plain window/level over stored values
    const range = frame.max - frame.min + 1;
    if (!baseFloat && range > 0 && range <= 262144) {
      const lut = new Uint32Array(range);
      for (let i = 0; i < range; i++) {
        const hu = (frame.min + i) * slope + intercept;
        let g = (hu - lo) * scale;
        g = g < 0 ? 0 : g > 255 ? 255 : g;
        lut[i] = pal[(g + 0.5) | 0];
      }
      for (let i = 0; i < n; i++) {
        const idx = data[i] - frame.min;
        out[i] = idx >= 0 && idx < range ? lut[idx] : lut[0];
      }
    } else {
      for (let i = 0; i < n; i++) {
        const hu = data[i] * slope + intercept;
        let g = (hu - lo) * scale;
        g = g < 0 ? 0 : g > 255 ? 255 : g;
        out[i] = pal[(g + 0.5) | 0];
      }
    }
    return;
  }

  // Subtraction: `diff` holds values in modality units (HU), so two series with
  // different rescale slope/intercept still subtract correctly.
  const md = mask.data;
  const baseMin = frame.min * slope + intercept;
  const baseMax = frame.max * slope + intercept;
  const vMin = baseMin - mask.max;
  const vMax = baseMax - mask.min;
  const steps = Math.round(vMax - vMin) + 1;
  const maskFloat = mask.data instanceof Float32Array || mask.data instanceof Float64Array;
  if (!baseFloat && !maskFloat && steps > 0 && steps <= 262144) {
    const lut = new Uint32Array(steps);
    for (let i = 0; i < steps; i++) {
      const hu = vMin + i;
      let g = (hu - lo) * scale;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      lut[i] = pal[(g + 0.5) | 0];
    }
    const base = Math.round(vMin);
    for (let i = 0; i < n; i++) {
      const hu = data[i] * slope + intercept - md[i];
      const idx = Math.round(hu) - base;
      out[i] = idx < 0 ? lut[0] : idx >= steps ? lut[steps - 1] : lut[idx];
    }
  } else {
    for (let i = 0; i < n; i++) {
      const hu = data[i] * slope + intercept - md[i];
      let g = (hu - lo) * scale;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      out[i] = pal[(g + 0.5) | 0];
    }
  }
}

/** Value at pixel in modality units (grayscale) or [r,g,b] for colour frames. */
export function pixelValue(f: Frame, x: number, y: number): number | [number, number, number] | null {
  if (x < 0 || y < 0 || x >= f.cols || y >= f.rows) return null;
  const i = y * f.cols + x;
  if (isColor(f)) {
    const d = f.data as Uint8Array;
    return [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]];
  }
  return f.data[i] * f.slope + f.intercept;
}

/** Render a small thumbnail canvas. */
export function renderThumbnail(frame: Frame, wl: WindowLevel, size: number): HTMLCanvasElement {
  const src = document.createElement('canvas');
  src.width = frame.cols;
  src.height = frame.rows;
  const sctx = src.getContext('2d')!;
  const img = sctx.createImageData(frame.cols, frame.rows);
  renderFrame(frame, img, wl, false, 'gray');
  sctx.putImageData(img, 0, 0);
  const out = document.createElement('canvas');
  out.width = size;
  out.height = size;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  const s = Math.min(size / frame.cols, size / frame.rows);
  const w = frame.cols * s;
  const h = frame.rows * s;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, (size - w) / 2, (size - h) / 2, w, h);
  return out;
}
