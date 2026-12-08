import type { Frame } from '../dicom/types';
import { apply } from './math';
import type { Mat } from './math';
import { isColor } from './render';

export type AnnType = 'length' | 'angle' | 'cobb' | 'ellipse' | 'rect' | 'polygon' | 'pencil' | 'probe' | 'text' | 'arrow';

export interface Pt {
  x: number;
  y: number;
}

export interface Ann {
  id: number;
  type: AnnType;
  points: Pt[];
  text?: string;
  /** still being drawn (click based tools) */
  pending?: boolean;
}

/** PET / SPECT quantification of the series being measured */
export interface PetQuantCtx {
  /** absolute = false → no SUV factor, report relative uptake */
  absolute: boolean;
  /** display unit, e.g. 'SUVbw' */
  unit: string;
  /** stored → display conversion of a modality value */
  toDisplay: (modalityValue: number) => number;
  /** modality of the fused series (for labels) */
  kind: string;
  /** secondary (fused) layer, sampled in the same pixels when present */
  overlay?: {
    /** modality units, NaN outside the overlay */
    data: Float32Array;
    toDisplay: (modalityValue: number) => number;
    absolute: boolean;
    unit: string;
    /** 'PT' | 'NM' */
    kind: string;
  };
}

export interface MeasureCtx {
  sx: number;
  sy: number;
  calibrated: boolean;
  frame: Frame | null;
  unit: string;
  /** set when the image is (or is fused with) a PET / SPECT series */
  pet?: PetQuantCtx;
}

export const MEASURE_TOOLS: AnnType[] = ['length', 'angle', 'cobb', 'ellipse', 'rect', 'polygon', 'pencil', 'probe', 'text', 'arrow'];
export const isMeasureTool = (t: string): t is AnnType => (MEASURE_TOOLS as string[]).includes(t);

const COLOR = '#ffd633';
const COLOR_SEL = '#37d7ff';

type P2 = [number, number];

// ---------------------------------------------------------------------------
// Measurements
// ---------------------------------------------------------------------------

const phys = (a: Pt, b: Pt, mc: MeasureCtx) => Math.hypot((a.x - b.x) * mc.sx, (a.y - b.y) * mc.sy);

export function lengthOf(a: Pt, b: Pt, mc: MeasureCtx) {
  return phys(a, b, mc);
}

export function angleAt(a: Pt, v: Pt, b: Pt, mc: MeasureCtx): number {
  const ax = (a.x - v.x) * mc.sx;
  const ay = (a.y - v.y) * mc.sy;
  const bx = (b.x - v.x) * mc.sx;
  const by = (b.y - v.y) * mc.sy;
  const d = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (d < 1e-9) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / d))) * 180) / Math.PI;
}

export function cobbAngle(p: Pt[], mc: MeasureCtx): number {
  if (p.length < 4) return 0;
  const ax = (p[1].x - p[0].x) * mc.sx;
  const ay = (p[1].y - p[0].y) * mc.sy;
  const bx = (p[3].x - p[2].x) * mc.sx;
  const by = (p[3].y - p[2].y) * mc.sy;
  const d = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (d < 1e-9) return 0;
  return (Math.acos(Math.min(1, Math.abs(ax * bx + ay * by) / d)) * 180) / Math.PI;
}

export interface RoiStats {
  areaMm2: number;
  n: number;
  mean?: number;
  sd?: number;
  min?: number;
  max?: number;
  /** PET: peak SUV (mean of the hottest 1 cm³ sphere, as on a workstation) */
  suvPeak?: number;
  /** PET: mean of the hottest 1 cm² on this slice — used when the volume is unknown */
  suvPeak2d?: number;
  /** PET: how many pixels were averaged for the peak */
  suvPeakN?: number;
  /** PET: mean of the fused overlay inside the ROI */
  overlayMean?: number;
}

const statCache = new WeakMap<Ann, { frame: Frame | null; sx: number; sy: number; pet: PetQuantCtx | null; stats: RoiStats }>();

function pointInPoly(x: number, y: number, pts: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function roiStats(ann: Ann, mc: MeasureCtx): RoiStats {
  const cached = statCache.get(ann);
  if (cached && cached.frame === mc.frame && cached.sx === mc.sx && cached.sy === mc.sy && cached.pet === (mc.pet ?? null)) return cached.stats;
  const p = ann.points;
  let inside: (x: number, y: number) => boolean;
  let bx0: number, bx1: number, by0: number, by1: number;
  let area = 0;
  if (ann.type === 'polygon') {
    const xs = p.map((q) => q.x);
    const ys = p.map((q) => q.y);
    bx0 = Math.min(...xs);
    bx1 = Math.max(...xs);
    by0 = Math.min(...ys);
    by1 = Math.max(...ys);
    inside = (x, y) => pointInPoly(x, y, p);
    let s = 0;
    for (let i = 0; i < p.length; i++) {
      const a = p[i];
      const b = p[(i + 1) % p.length];
      s += a.x * b.y - b.x * a.y;
    }
    area = Math.abs(s / 2) * mc.sx * mc.sy;
  } else {
    bx0 = Math.min(p[0].x, p[1].x);
    bx1 = Math.max(p[0].x, p[1].x);
    by0 = Math.min(p[0].y, p[1].y);
    by1 = Math.max(p[0].y, p[1].y);
    const cx = (bx0 + bx1) / 2;
    const cy = (by0 + by1) / 2;
    const rx = (bx1 - bx0) / 2 || 1e-6;
    const ry = (by1 - by0) / 2 || 1e-6;
    if (ann.type === 'ellipse') {
      inside = (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
      area = Math.PI * rx * ry * mc.sx * mc.sy;
    } else {
      inside = () => true;
      area = (bx1 - bx0) * (by1 - by0) * mc.sx * mc.sy;
    }
  }
  const stats: RoiStats = { areaMm2: area, n: 0 };
  const f = mc.frame;
  if (f && !isColor(f)) {
    let n = 0;
    let sum = 0;
    let sum2 = 0;
    let mn = Infinity;
    let mx = -Infinity;
    const x0 = Math.max(0, Math.floor(bx0));
    const x1 = Math.min(f.cols - 1, Math.ceil(bx1));
    const y0 = Math.max(0, Math.floor(by0));
    const y1 = Math.min(f.rows - 1, Math.ceil(by1));
    // PET peak needs the hottest subsample, so keep the intensity of every pixel
    const pet = mc.pet;
    const peaks: number[] = [];
    let ovSum = 0;
    let ovN = 0;
    const ov = pet?.overlay;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (!inside(x + 0.5, y + 0.5)) continue;
        const v = f.data[y * f.cols + x] * f.slope + f.intercept;
        n++;
        sum += v;
        sum2 += v * v;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
        if (pet) {
          const d = pet.toDisplay(v);
          if (Number.isFinite(d)) peaks.push(d);
          if (ov) {
            const o = ov.data[y * f.cols + x];
            if (o === o) {
              const od = ov.toDisplay(o);
              if (Number.isFinite(od)) {
                ovSum += od;
                ovN++;
              }
            }
          }
        }
      }
    }
    if (n > 0) {
      const mean = sum / n;
      stats.n = n;
      stats.mean = mean;
      stats.sd = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      stats.min = mn;
      stats.max = mx;
    }
    if (pet && peaks.length) {
      // Peak = average of the hottest pixels that fit in a 1 cm² disc (the
      // standard ROI "peak" of nuclear medicine workstations) — a 1 cm³ sphere
      // when the slice thickness is known, which we cannot assume here.
      peaks.sort((a, b) => b - a);
      const pxArea = Math.max(mc.sx * mc.sy, 1e-6);
      const want = Math.max(1, Math.min(peaks.length, Math.round(100 / pxArea)));
      let acc = 0;
      for (let i = 0; i < want; i++) acc += peaks[i];
      stats.suvPeak2d = acc / want;
      stats.suvPeakN = want;
      // a 3-D peak cannot be known from one slice; expose the 2-D value as the peak
      stats.suvPeak = stats.suvPeak2d;
    }
    if (ov && ovN > 0) stats.overlayMean = ovSum / ovN;
  }
  statCache.set(ann, { frame: mc.frame, sx: mc.sx, sy: mc.sy, pet: mc.pet ?? null, stats });
  return stats;
}

const fmtVal = (v: number) => (Math.abs(v) >= 100 || Number.isInteger(v) ? v.toFixed(0) : v.toFixed(1));

/** SUV is quoted with two decimals; activity / counts with a sensible magnitude */
export const fmtPet = (v: number): string => {
  const a = Math.abs(v);
  if (!Number.isFinite(v)) return '—';
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  if (a >= 1) return v.toFixed(2);
  return v.toFixed(3);
};

/**
 * SUV block of an ROI label:
 *   SUVmean / SUVpeak (1 cm² ROI peak) / SUVmax, or relative uptake with an
 *   explicit note when the header carries no SUV factor. When the display is a
 *   CT fused with PET, the PET side of the same pixels is reported instead.
 */
function petLines(s: RoiStats, pet: PetQuantCtx, ctUnit: string): string[] {
  const out: string[] = [];
  const abs = pet.absolute;
  if (pet.overlay && s.overlayMean != null) {
    const ov = pet.overlay;
    out.push(`${ov.kind === 'NM' ? 'SPECT' : 'PET'}${ov.absolute ? '' : ' (relative)'}:`);
    if (ov.absolute) {
      out.push(`  SUVmean: ${fmtPet(s.overlayMean)} ${ov.unit}`);
    } else {
      out.push(`  Mean: ${fmtPet(s.overlayMean)} ${ov.unit}`);
    }
    return out;
  }
  if (s.n <= 0) return out;
  const mean = pet.toDisplay(s.mean!);
  const mx = pet.toDisplay(s.max!);
  if (!abs || !Number.isFinite(mean)) {
    // no SUV factor: report the stored values and say that they are not SUV
    const u = ctUnit ? ` ${ctUnit}` : '';
    out.push(`Mean: ${fmtVal(s.mean!)}${u}`, `Max: ${fmtVal(s.max!)}${u}`, `SD: ${fmtVal(s.sd!)}`);
    out.push(`not SUV — no dose/weight in the header`);
    return out;
  }
  out.push(`SUVmean: ${fmtPet(mean)}`, `SUVmax: ${fmtPet(mx)}`);
  if (s.suvPeak != null && Number.isFinite(s.suvPeak)) out.push(`SUVpeak: ${fmtPet(s.suvPeak)}`);
  // SD in SUV units is tiny; SD in percent of the mean is what readers compare
  const sd = Math.abs(pet.toDisplay(s.sd ?? 0));
  if (Number.isFinite(sd) && mean !== 0) out.push(`SD: ${fmtPet(sd)} (${((sd / Math.abs(mean)) * 100).toFixed(0)}%)`);
  return out;
}

export function fmtLength(mm: number, calibrated: boolean): string {
  if (!calibrated) return `${mm.toFixed(1)} px`;
  return mm >= 100 ? `${(mm / 10).toFixed(2)} cm` : `${mm.toFixed(1)} mm`;
}

export function fmtArea(mm2: number, calibrated: boolean): string {
  if (!calibrated) return `${mm2.toFixed(0)} px²`;
  return mm2 >= 100 ? `${(mm2 / 100).toFixed(2)} cm²` : `${mm2.toFixed(1)} mm²`;
}

export function annotationLabel(ann: Ann, mc: MeasureCtx): string[] {
  const p = ann.points;
  switch (ann.type) {
    case 'length':
      return [fmtLength(lengthOf(p[0], p[1], mc), mc.calibrated)];
    case 'angle':
      return p.length >= 3 ? [`${angleAt(p[0], p[1], p[2], mc).toFixed(1)}°`] : [];
    case 'cobb':
      return p.length >= 4 ? [`Cobb: ${cobbAngle(p, mc).toFixed(1)}°`] : [];
    case 'ellipse':
    case 'rect':
    case 'polygon': {
      if (ann.type === 'polygon' && p.length < 3) return [];
      const s = roiStats(ann, mc);
      const lines = [`Area: ${fmtArea(s.areaMm2, mc.calibrated)}`];
      const pet = mc.pet;
      if (pet) return lines.concat(petLines(s, pet, mc.unit));
      const u = mc.unit ? ` ${mc.unit}` : '';
      if (s.n > 0) {
        lines.push(`Mean: ${fmtVal(s.mean!)}${u}`, `SD: ${fmtVal(s.sd!)}`, `Min: ${fmtVal(s.min!)}${u}`, `Max: ${fmtVal(s.max!)}${u}`);
      }
      return lines;
    }
    case 'probe': {
      const x = Math.floor(p[0].x);
      const y = Math.floor(p[0].y);
      const f = mc.frame;
      const lines = [`(${x}, ${y})`];
      if (f && x >= 0 && y >= 0 && x < f.cols && y < f.rows) {
        if (isColor(f)) {
          const i = (y * f.cols + x) * 3;
          const d = f.data as Uint8Array;
          lines.push(`RGB: ${d[i]}, ${d[i + 1]}, ${d[i + 2]}`);
        } else {
          const v = f.data[y * f.cols + x] * f.slope + f.intercept;
          const pet = mc.pet;
          const own = pet ? pet.toDisplay(v) : NaN;
          if (pet && Number.isFinite(own)) lines.push(`${fmtPet(own)} ${pet.unit}`);
          else lines.push(`${fmtVal(v)}${mc.unit ? ' ' + mc.unit : ''}`);
          const ov = pet?.overlay;
          if (ov) {
            const o = ov.data[y * f.cols + x];
            if (o === o) {
              const od = ov.toDisplay(o);
              if (Number.isFinite(od)) lines.push(`${ov.kind === 'NM' ? 'SPECT' : 'PET'}: ${fmtPet(od)} ${ov.unit}`);
            }
          }
        }
      }
      return lines;
    }
    case 'text':
      return ann.text ? [ann.text] : [];
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// Geometry in screen space
// ---------------------------------------------------------------------------

interface Poly {
  pts: P2[];
  closed: boolean;
}

function screenPolys(ann: Ann, m: Mat): Poly[] {
  const sp = ann.points.map((q) => apply(m, q.x, q.y) as P2);
  switch (ann.type) {
    case 'length':
    case 'arrow':
      return [{ pts: sp.slice(0, 2), closed: false }];
    case 'angle':
    case 'pencil':
      return [{ pts: sp, closed: false }];
    case 'cobb': {
      const out: Poly[] = [];
      if (sp.length >= 2) out.push({ pts: sp.slice(0, 2), closed: false });
      if (sp.length >= 4) out.push({ pts: sp.slice(2, 4), closed: false });
      return out;
    }
    case 'polygon':
      return [{ pts: sp, closed: !ann.pending }];
    case 'rect': {
      const [a, b] = ann.points;
      if (!b) return [];
      const c: P2[] = [
        apply(m, a.x, a.y),
        apply(m, b.x, a.y),
        apply(m, b.x, b.y),
        apply(m, a.x, b.y),
      ];
      return [{ pts: c, closed: true }];
    }
    case 'ellipse': {
      const [a, b] = ann.points;
      if (!b) return [];
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const rx = Math.abs(b.x - a.x) / 2;
      const ry = Math.abs(b.y - a.y) / 2;
      const pts: P2[] = [];
      for (let i = 0; i < 72; i++) {
        const t = (i / 72) * Math.PI * 2;
        pts.push(apply(m, cx + rx * Math.cos(t), cy + ry * Math.sin(t)));
      }
      return [{ pts, closed: true }];
    }
    default:
      return [];
  }
}

function segDist(px: number, py: number, a: P2, b: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((px - a[0]) * dx + (py - a[1]) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
}

export interface Hit {
  handle: number; // -1 => body
}

export function hitTest(ann: Ann, x: number, y: number, m: Mat, handleTol = 8, lineTol = 6): Hit | null {
  if (ann.pending) return null;
  for (let i = 0; i < ann.points.length; i++) {
    const [sx, sy] = apply(m, ann.points[i].x, ann.points[i].y);
    if (ann.type === 'pencil' || ann.type === 'text') continue;
    if (ann.type === 'polygon' && ann.points.length > 12) continue;
    if (Math.hypot(sx - x, sy - y) <= handleTol) return { handle: i };
  }
  if (ann.type === 'probe') {
    const [sx, sy] = apply(m, ann.points[0].x, ann.points[0].y);
    return Math.hypot(sx - x, sy - y) <= 12 ? { handle: -1 } : null;
  }
  if (ann.type === 'text') {
    const [sx, sy] = apply(m, ann.points[0].x, ann.points[0].y);
    const w = (ann.text?.length ?? 1) * 8 + 8;
    return x >= sx - 4 && x <= sx + w && y >= sy - 18 && y <= sy + 6 ? { handle: -1 } : null;
  }
  for (const poly of screenPolys(ann, m)) {
    const n = poly.pts.length;
    const segs = poly.closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      if (segDist(x, y, poly.pts[i], poly.pts[(i + 1) % n]) <= lineTol) return { handle: -1 };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

export function drawLabel(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, fs: number, color = COLOR) {
  if (!lines.length) return;
  ctx.font = `${fs}px Arial, Helvetica, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const lh = fs + 3;
  lines.forEach((ln, i) => {
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText(ln, x, y + i * lh);
    ctx.fillStyle = color;
    ctx.fillText(ln, x, y + i * lh);
  });
}

function pathPoly(ctx: CanvasRenderingContext2D, poly: Poly) {
  ctx.beginPath();
  poly.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  if (poly.closed) ctx.closePath();
}

function strokeTwice(ctx: CanvasRenderingContext2D, color: string) {
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.lineWidth = 3.5;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.stroke();
}

function handleSquare(ctx: CanvasRenderingContext2D, x: number, y: number, color: string) {
  ctx.fillStyle = '#000';
  ctx.fillRect(x - 4, y - 4, 8, 8);
  ctx.fillStyle = color;
  ctx.fillRect(x - 3, y - 3, 6, 6);
}

export function drawAnnotations(
  ctx: CanvasRenderingContext2D,
  anns: Ann[],
  m: Mat,
  mc: MeasureCtx,
  selectedId: number | null,
  fs: number,
  bounds: { w: number; h: number }
) {
  ctx.save();
  for (const ann of anns) {
    const sel = ann.id === selectedId;
    const color = sel ? COLOR_SEL : COLOR;
    const sp = ann.points.map((q) => apply(m, q.x, q.y) as P2);
    const polys = screenPolys(ann, m);

    if (ann.type === 'arrow' && sp.length >= 2) {
      const [a, b] = sp;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      strokeTwice(ctx, color);
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const hl = 14;
      ctx.beginPath();
      ctx.moveTo(b[0], b[1]);
      ctx.lineTo(b[0] - hl * Math.cos(ang - 0.4), b[1] - hl * Math.sin(ang - 0.4));
      ctx.lineTo(b[0] - hl * Math.cos(ang + 0.4), b[1] - hl * Math.sin(ang + 0.4));
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    } else if (ann.type === 'probe') {
      const [x, y] = sp[0];
      ctx.beginPath();
      ctx.moveTo(x - 8, y);
      ctx.lineTo(x + 8, y);
      ctx.moveTo(x, y - 8);
      ctx.lineTo(x, y + 8);
      strokeTwice(ctx, color);
    } else if (ann.type === 'text') {
      const [x, y] = sp[0];
      if (ann.text) {
        ctx.font = `${fs + 1}px Arial, Helvetica, sans-serif`;
        const w = ctx.measureText(ann.text).width;
        if (sel) {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(x - 3, y - 3, w + 6, fs + 8);
          ctx.setLineDash([]);
        }
        drawLabel(ctx, [ann.text], x, y, fs + 1, color);
      }
    } else {
      for (const poly of polys) {
        pathPoly(ctx, poly);
        strokeTwice(ctx, color);
      }
      if (ann.type === 'cobb' && sp.length >= 4) {
        // dashed connector between line midpoints
        const m1: P2 = [(sp[0][0] + sp[1][0]) / 2, (sp[0][1] + sp[1][1]) / 2];
        const m2: P2 = [(sp[2][0] + sp[3][0]) / 2, (sp[2][1] + sp[3][1]) / 2];
        ctx.beginPath();
        ctx.setLineDash([4, 4]);
        ctx.moveTo(m1[0], m1[1]);
        ctx.lineTo(m2[0], m2[1]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // handles
    const showHandles = sel || ann.pending;
    if (showHandles && ann.type !== 'pencil' && ann.type !== 'text') {
      sp.forEach((p, i) => {
        if (ann.pending && i === sp.length - 1) return;
        handleSquare(ctx, p[0], p[1], color);
      });
    } else if (!showHandles && (ann.type === 'length' || ann.type === 'angle' || ann.type === 'cobb')) {
      sp.forEach((p) => {
        ctx.beginPath();
        ctx.arc(p[0], p[1], 2.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      });
    }

    // label
    if (!ann.pending && ann.type !== 'text') {
      const lines = annotationLabel(ann, mc);
      if (lines.length) {
        let ax = 0;
        let ay = 0;
        if (ann.type === 'length') {
          ax = (sp[0][0] + sp[1][0]) / 2 + 10;
          ay = (sp[0][1] + sp[1][1]) / 2 - fs - 8;
        } else if (ann.type === 'angle') {
          ax = sp[1][0] + 12;
          ay = sp[1][1] - fs / 2;
        } else if (ann.type === 'cobb') {
          ax = (sp[0][0] + sp[1][0] + sp[2][0] + sp[3][0]) / 4 + 10;
          ay = (sp[0][1] + sp[1][1] + sp[2][1] + sp[3][1]) / 4 - fs / 2;
        } else if (ann.type === 'probe') {
          ax = sp[0][0] + 12;
          ay = sp[0][1] - fs;
        } else {
          let maxX = -Infinity;
          let maxY = -Infinity;
          let minY = Infinity;
          for (const poly of polys) for (const p of poly.pts) {
            maxX = Math.max(maxX, p[0]);
            maxY = Math.max(maxY, p[1]);
            minY = Math.min(minY, p[1]);
          }
          ax = maxX + 8;
          ay = Math.min(maxY, (minY + maxY) / 2 + 20) - (lines.length * (fs + 3)) / 2;
        }
        ctx.font = `${fs}px Arial`;
        const lw = Math.max(...lines.map((l) => ctx.measureText(l).width));
        ax = Math.max(4, Math.min(bounds.w - lw - 6, ax));
        ay = Math.max(4, Math.min(bounds.h - lines.length * (fs + 3) - 4, ay));
        drawLabel(ctx, lines, ax, ay, fs, color);
      }
    }
  }
  ctx.restore();
}
