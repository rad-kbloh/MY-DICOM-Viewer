/**
 * Fusion (PET/CT) and series subtraction (pre- vs post-contrast).
 *
 * Both need a second series mapped onto the pixel grid of the image being displayed.
 * That is done in patient space, so any combination of matrix size, spacing, slice
 * thickness and orientation works — the only assumption is that the two series cover
 * the same anatomy (they are registered in the usual way for PET-CT and for
 * non-contrast / contrast-enhanced pairs).
 *
 * Values are returned in modality units (HU for CT, SUV-like units for PET) so that
 * windowing and subtraction behave identically to the single-series path.
 */
import type { Frame, PixelArray } from '../dicom/types';
import type { PlaneGeom } from './math';
import { cross, dot, norm3, sub } from './math';
import { getPalette32 } from './palettes';

export interface Resampled {
  /** modality units, NaN outside the source image */
  data: Float32Array;
  min: number;
  max: number;
  cols: number;
  rows: number;
}

const cache = new Map<string, Resampled>();
const MAX_CACHE = 6;

function cached(key: string, make: () => Resampled): Resampled {
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const v = make();
  cache.set(key, v);
  while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value as string);
  return v;
}

/** Index of the source image whose plane passes closest to the centre of the destination image. */
export function matchSlice(
  geoms: ({ key: string } & PlaneGeom)[],
  dst: PlaneGeom
): { key: string; index: number } | null {
  if (!geoms.length) return null;
  // centre of the destination image, in patient space
  const cx = dst.O[0] + (dst.cols / 2) * dst.sx * dst.r[0] + (dst.rows / 2) * dst.sy * dst.c[0];
  const cy = dst.O[1] + (dst.cols / 2) * dst.sx * dst.r[1] + (dst.rows / 2) * dst.sy * dst.c[1];
  const cz = dst.O[2] + (dst.cols / 2) * dst.sx * dst.r[2] + (dst.rows / 2) * dst.sy * dst.c[2];
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i];
    // distance must be measured along the SOURCE slice's own normal: with an axial
    // destination and coronal sources every source shares the destination normal, which
    // would make all distances equal (and pick an arbitrary slice).
    const n = norm3(cross(g.r, g.c));
    const d = Math.abs((cx - g.O[0]) * n[0] + (cy - g.O[1]) * n[1] + (cz - g.O[2]) * n[2]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (best < 0) return null;
  return { key: geoms[best].key, index: best, distance: bestD } as { key: string; index: number };
}

/** Resample a source frame (with its own geometry) onto the destination grid, in modality units. */
export function resampleHU(src: Frame, srcGeom: PlaneGeom, dst: PlaneGeom, key: string): Resampled {
  return cached(key, () => {
    const { O: so, r: sr, c: sc, sx: ssx, sy: ssy, cols: sw, rows: sh } = srcGeom;
    const { O: to, r: tr, c: tc, sx: tsx, sy: tsy, cols: dw, rows: dh } = dst;
    const out = new Float32Array(dw * dh);
    let mn = Infinity;
    let mx = -Infinity;
    const data = src.data as PixelArray;
    const slope = src.slope;
    const icept = src.intercept;
    // The projection onto the source plane is well defined for any relative
    // orientation (axial↔coronal works too): each destination point is looked up at
    // its in-plane coordinates on the source slice chosen by matchSlice().
    for (let y = 0; y < dh; y++) {
      const dpx = to[0] + y * tsy * tc[0];
      const dpy = to[1] + y * tsy * tc[1];
      const dpz = to[2] + y * tsy * tc[2];
      for (let x = 0; x < dw; x++) {
        const px = dpx + x * tsx * tr[0];
        const py = dpy + x * tsx * tr[1];
        const pz = dpz + x * tsx * tr[2];
        const dx = px - so[0];
        const dy = py - so[1];
        const dz = pz - so[2];
        const u = (dx * sr[0] + dy * sr[1] + dz * sr[2]) / ssx;
        const v = (dx * sc[0] + dy * sc[1] + dz * sc[2]) / ssy;
        const i = y * dw + x;
        if (u < 0 || v < 0 || u > sw - 1 || v > sh - 1) {
          out[i] = NaN;
          continue;
        }
        const x0 = u | 0;
        const y0 = v | 0;
        const x1 = x0 + 1 < sw ? x0 + 1 : sw - 1;
        const y1 = y0 + 1 < sh ? y0 + 1 : sh - 1;
        const fx = u - x0;
        const fy = v - y0;
        const r0 = data[y0 * sw + x0] * (1 - fx) + data[y0 * sw + x1] * fx;
        const r1 = data[y1 * sw + x0] * (1 - fx) + data[y1 * sw + x1] * fx;
        const val = r0 * (1 - fy) + r1 * fy;
        const hu = val * slope + icept;
        out[i] = hu;
        if (hu < mn) mn = hu;
        if (hu > mx) mx = hu;
      }
    }
    if (!Number.isFinite(mn)) {
      mn = 0;
      mx = 0;
    }
    return { data: out, min: mn, max: mx, cols: dw, rows: dh };
  });
}

export function resampleKey(srcKey: string, dstKey: string): string {
  return `${srcKey}>${dstKey}`;
}

/**
 * Scaling that turns the resampled modality values into the numbers shown on the
 * colour bar (PET: Bq/ml → SUV), plus what to print next to them.
 */
export interface OverlayScale {
  /** SUV / activity factor applied to the stored values (1 for CT-like overlays) */
  gain: number;
  /** unit printed on the ruler, e.g. 'SUVbw' */
  unit: string;
  /** the bar shows absolute quantities (SUV / Bq/ml) rather than relative values */
  absolute: boolean;
}

export const UNIT_GAIN: OverlayScale = { gain: 1, unit: '', absolute: false };

/**
 * Colour-blend a resampled overlay (PET/SPECT) over the rendered base image.
 * Low windowed values stay transparent so the wash only covers real uptake.
 * When `scale` is given the window is interpreted in display units (SUV), the
 * values are multiplied by its gain, and the applied scale is returned so the
 * colour bar can label the very same ramp.
 */
export function blendOverlay(
  base: ImageData,
  ov: Resampled,
  wl: { wc: number; ww: number },
  palette: string,
  alpha: number,
  invert: boolean,
  scale: OverlayScale = UNIT_GAIN
): OverlayScale {
  const pal = getPalette32(palette, invert);
  const gain = Number.isFinite(scale.gain) && scale.gain > 0 ? scale.gain : 1;
  const ww = Math.max(wl.ww, 1e-6);
  const lo = wl.wc - ww / 2;
  const scale255 = 255 / ww;
  const px = base.data;
  const n = Math.min(ov.data.length, px.length / 4);
  for (let i = 0; i < n; i++) {
    const v = ov.data[i];
    if (v !== v) continue; // NaN: outside the overlay image
    let g = (v * gain - lo) * scale255;
    g = g < 0 ? 0 : g > 255 ? 255 : g;
    const w = g * (1 / 255);
    const a = alpha * (w < 0.03 ? 0 : w > 0.25 ? 1 : (w - 0.03) / 0.22);
    if (a <= 0.003) continue;
    const c = pal[(g + 0.5) | 0];
    const cr = c & 0xff;
    const cg = (c >> 8) & 0xff;
    const cb = (c >> 16) & 0xff;
    const j = i * 4;
    const ia = 1 - a;
    px[j] = px[j] * ia + cr * a;
    px[j + 1] = px[j + 1] * ia + cg * a;
    px[j + 2] = px[j + 2] * ia + cb * a;
    px[j + 3] = 255;
  }
  return scale;
}

/**
 * Window/level of an overlay expressed in its own (last rendered) display units.
 * The colour bar is drawn from this, so the ruler always matches the pixels that
 * were actually painted — including the SUV gain and any live WC/WW changes.
 */
export interface OverlayWL {
  lo: number;
  hi: number;
  unit: string;
  absolute: boolean;
  /** palette the ramp was rendered with, for the swatch */
  palette: string;
  /** overlay opacity */
  alpha: number;
}

const wlCache = new Map<string, OverlayWL>();
let wlStamp = 0;

/** record the overlay window that was used for a viewport */
export function setOverlayWL(id: string, v: OverlayWL | null): void {
  if (v) wlCache.set(id, v);
  else wlCache.delete(id);
  wlStamp++;
}

/** latest overlay window of a viewport (null when nothing was blended) */
export function getOverlayWL(id: string): OverlayWL | null {
  return wlCache.get(id) ?? null;
}

/** monotonically growing counter, bumped whenever any overlay window changes */
export function overlayStamp(): number {
  return wlStamp;
}

/** Geometric distance (mm) between the centre of the destination plane and the closest source plane. */
export function planeDistance(src: PlaneGeom, dst: PlaneGeom): number {
  const n = norm3(cross(dst.r, dst.c));
  const cx = dst.O[0] + (dst.cols / 2) * dst.sx * dst.r[0] + (dst.rows / 2) * dst.sy * dst.c[0];
  const cy = dst.O[1] + (dst.cols / 2) * dst.sx * dst.r[1] + (dst.rows / 2) * dst.sy * dst.c[1];
  const cz = dst.O[2] + (dst.cols / 2) * dst.sx * dst.r[2] + (dst.rows / 2) * dst.sy * dst.c[2];
  return Math.abs(dot(n, sub([cx, cy, cz], src.O)));
}
