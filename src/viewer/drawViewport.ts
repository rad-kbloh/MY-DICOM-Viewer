import { drawAnnotations, drawLabel } from './annotations';
import type { Ann, MeasureCtx } from './annotations';
import { apply, viewMatrix } from './math';
import { drawPetScale } from './petScale';
import type { OverlayWL } from './fusion';
import type { Geom, Mat, ViewParams } from './math';
import type { Instance, Meta, WindowLevel } from '../dicom/types';

export interface OverlayText {
  tl: string[];
  tr: string[];
  bl: string[];
  br: string[];
}

export interface RefLine {
  a: [number, number];
  b: [number, number];
  color: string;
  width?: number;
  dashed?: boolean;
  /** draw grab handles at both ends (oblique MPR) */
  handles?: boolean;
}

export interface DrawParams {
  w: number;
  h: number;
  dpr: number;
  img: HTMLCanvasElement | null;
  geom: Geom | null;
  view: ViewParams;
  smooth: boolean;
  overlay: OverlayText | null;
  fontSize: number;
  showRuler: boolean;
  orient: { left: string; right: string; top: string; bottom: string } | null;
  anns: Ann[];
  selectedId: number | null;
  mc: MeasureCtx;
  showAnns: boolean;
  lines: RefLine[];
  magnifier: { x: number; y: number } | null;
  message: string | null;
  hint: string | null;
  accent: string | null;
  /** PET / SPECT colour scale: null when the overlay is off or has no measurement */
  petScale: { ov: OverlayWL; kind: string } | null;
  /** bone segmentation mask rendered as a translucent colour overlay (MPR panes) */
  boneOverlay: HTMLCanvasElement | null;
  /** colour used for the bone overlay */
  boneColor: string;
  /** user-defined curved-MPR centreline, drawn in axial image coordinates */
  curvePath: { points: [number, number][]; color: string } | null;
}

const TEXT = '#f4eab4';

function drawText(ctx: CanvasRenderingContext2D, lines: string[], x: number, y: number, fs: number, align: 'left' | 'right', bottom: boolean) {
  if (!lines.length) return;
  const lh = fs + 3;
  const startY = bottom ? y - lines.length * lh : y;
  ctx.font = `${fs}px Arial, Helvetica, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.textAlign = align;
  ctx.lineJoin = 'round';
  lines.forEach((ln, i) => {
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.strokeText(ln, x, startY + i * lh);
    ctx.fillStyle = TEXT;
    ctx.fillText(ln, x, startY + i * lh);
  });
}

/**
 * Geometry of the scale ruler at the right edge, in CSS px.
 *
 * It is centred vertically and spans ~55 % of the viewport height at zoom 1; the
 * length is rounded down to whole major steps so the bar never exceeds that.
 * Exported so the PET colour scale can be drawn at the very same height.
 */
export function rulerBox(h: number, pxPerMm: number): { top: number; height: number } {
  if (!(pxPerMm > 0)) return { top: h / 2, height: 0 };
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  const major = steps.find((s) => s * pxPerMm >= 36) ?? 500;
  const n = Math.max(1, Math.min(10, Math.floor((h * 0.55) / (major * pxPerMm))));
  const total = n * major * pxPerMm;
  return { top: h / 2 - total / 2, height: total };
}

function drawRuler(ctx: CanvasRenderingContext2D, w: number, h: number, pxPerMm: number, fs: number) {
  if (!(pxPerMm > 0)) return;
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  const major = steps.find((s) => s * pxPerMm >= 36) ?? 500;
  const n = Math.max(1, Math.min(10, Math.floor((h * 0.55) / (major * pxPerMm))));
  const total = n * major * pxPerMm;
  const x = w - 16;
  const y0 = h / 2 - total / 2;
  const minorDiv = major === 1 ? 1 : major === 2 ? 2 : 5;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x, y0);
  ctx.lineTo(x, y0 + total);
  for (let i = 0; i <= n; i++) {
    const y = y0 + i * major * pxPerMm;
    ctx.moveTo(x - 8, y);
    ctx.lineTo(x, y);
    if (i < n && minorDiv > 1 && (major * pxPerMm) / minorDiv >= 5) {
      for (let j = 1; j < minorDiv; j++) {
        const yy = y + (j * major * pxPerMm) / minorDiv;
        ctx.moveTo(x - 4, yy);
        ctx.lineTo(x, yy);
      }
    }
  }
  ctx.lineJoin = 'round';
  ctx.strokeStyle = 'rgba(0,0,0,0.8)';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.strokeStyle = TEXT;
  ctx.lineWidth = 1;
  ctx.stroke();
  const mm = n * major;
  const label = mm >= 10 ? `${mm / 10} cm` : `${mm} mm`;
  ctx.font = `${fs - 1}px Arial`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.strokeText(label, x + 6, y0 - 4);
  ctx.fillStyle = TEXT;
  ctx.fillText(label, x + 6, y0 - 4);
  ctx.restore();
}

function drawLine(ctx: CanvasRenderingContext2D, m: Mat, l: RefLine) {
  const a = apply(m, l.a[0], l.a[1]);
  const b = apply(m, l.b[0], l.b[1]);
  ctx.beginPath();
  ctx.moveTo(a[0], a[1]);
  ctx.lineTo(b[0], b[1]);
  ctx.setLineDash(l.dashed ? [6, 4] : []);
  ctx.strokeStyle = 'rgba(0,0,0,0.6)';
  ctx.lineWidth = (l.width ?? 1.2) + 1.5;
  ctx.stroke();
  ctx.strokeStyle = l.color;
  ctx.lineWidth = l.width ?? 1.2;
  ctx.stroke();
  ctx.setLineDash([]);
  if (l.handles) {
    // inset along the line so the handles stay fully visible when the image fills the viewport
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const ins = Math.min(14, len / 3);
    const ux = len > 0 ? (b[0] - a[0]) / len : 0;
    const uy = len > 0 ? (b[1] - a[1]) / len : 0;
    for (const q of [[a[0] + ux * ins, a[1] + uy * ins], [b[0] - ux * ins, b[1] - uy * ins]]) {
      ctx.beginPath();
      ctx.arc(q[0], q[1], 5.5, 0, Math.PI * 2);
      ctx.fillStyle = l.color;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.stroke();
    }
  }
}

function drawCurvePath(ctx: CanvasRenderingContext2D, m: Mat, path: { points: [number, number][]; color: string }) {
  if (!path.points.length) return;
  const pts = path.points.map(([x, y]) => apply(m, x, y));
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (pts.length > 1) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = path.color;
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }
  pts.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p[0], p[1], i === 0 || i === pts.length - 1 ? 4.5 : 3.5, 0, Math.PI * 2);
    ctx.fillStyle = path.color;
    ctx.fill();
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = 'rgba(0,0,0,0.9)';
    ctx.stroke();
  });
  ctx.restore();
}

export function drawViewport(ctx: CanvasRenderingContext2D, p: DrawParams): { ruler: { top: number; height: number } | null; petBox: import('./petScale').ScaleBox | null } {
  const { w, h, dpr } = p;
  let ruler: { top: number; height: number } | null = null;
  let petBox: import('./petScale').ScaleBox | null = null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  const fs = p.fontSize;

  if (p.img && p.geom) {
    const { m, k } = viewMatrix(w, h, p.geom, p.view);
    ctx.save();
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.imageSmoothingEnabled = p.smooth;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(p.img, 0, 0);
    // the bone segmentation overlay sits directly on the image, under lines / annotations / ruler
    if (p.boneOverlay) {
      ctx.globalAlpha = 0.55;
      ctx.drawImage(p.boneOverlay, 0, 0);
      ctx.globalAlpha = 1;
    }
    ctx.restore();

    // the PET colour scale goes down first: annotations, the millimetre ruler and the
    // corner text are all painted on top of it, so it can never hide a label
    if (p.petScale) {
      const rb = p.showRuler && p.mc.calibrated ? rulerBox(h, k) : { top: h / 2 - Math.min(180, h * 0.28), height: Math.min(360, h * 0.55) };
      petBox = drawPetScale(ctx, w, rb, p.petScale.ov, { fontSize: fs, kind: p.petScale.kind });
    }

    for (const l of p.lines) drawLine(ctx, m, l);
    if (p.curvePath) drawCurvePath(ctx, m, p.curvePath);
    if (p.showAnns && p.anns.length) drawAnnotations(ctx, p.anns, m, p.mc, p.selectedId, fs, { w, h });

    if (p.magnifier) {
      const { x, y } = p.magnifier;
      const R = Math.min(90, Math.min(w, h) / 3);
      const Z = 3;
      ctx.save();
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.clip();
      ctx.fillStyle = '#000';
      ctx.fillRect(x - R, y - R, R * 2, R * 2);
      ctx.translate(x, y);
      ctx.scale(Z, Z);
      ctx.translate(-x, -y);
      ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
      ctx.imageSmoothingEnabled = p.smooth;
      ctx.drawImage(p.img, 0, 0);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.lineWidth = 4;
      ctx.stroke();
      ctx.strokeStyle = '#e8e8e8';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    if (p.showRuler && p.mc.calibrated) {
      ruler = rulerBox(h, k);
      drawRuler(ctx, w, h, k, fs);
    }

    if (p.orient) {
      ctx.font = `bold ${fs + 3}px Arial`;
      const o = p.orient;
      const put = (t: string, x: number, y: number, al: CanvasTextAlign, bl: CanvasTextBaseline) => {
        if (!t) return;
        ctx.textAlign = al;
        ctx.textBaseline = bl;
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.9)';
        ctx.strokeText(t, x, y);
        ctx.fillStyle = TEXT;
        ctx.fillText(t, x, y);
      };
      // the PET colour scale owns the left gutter at mid-height, so the left-hand
      // orientation letter (and its mirror on the right) sit above/below it instead
      const lx = 8;
      const lw = ctx.measureText(o.left || 'M').width;
      const clash =
        petBox &&
        lx < petBox.hit.x + petBox.hit.w &&
        lx + lw > petBox.hit.x &&
        h / 2 > petBox.hit.y &&
        h / 2 < petBox.hit.y + petBox.hit.h;
      if (clash && petBox) {
        const above = petBox.hit.y - fs - 6;
        const below = petBox.hit.y + petBox.hit.h + fs + 6;
        // prefer whichever half of the viewport has more room for a whole glyph
        const y = above > fs + 4 ? above : below < h - 4 ? below : h / 2;
        put(o.left, lx, y, 'left', 'middle');
      } else {
        put(o.left, lx, h / 2, 'left', 'middle');
      }
      put(o.right, w - 30, h / 2, 'right', 'middle');
      put(o.top, w / 2, 8, 'center', 'top');
      put(o.bottom, w / 2, h - 8, 'center', 'bottom');
    }
  }

  if (p.overlay) {
    const pad = 7;
    drawText(ctx, p.overlay.tl, pad, pad, fs, 'left', false);
    drawText(ctx, p.overlay.tr, w - pad, pad, fs, 'right', false);
    drawText(ctx, p.overlay.bl, pad, h - pad, fs, 'left', true);
    drawText(ctx, p.overlay.br, w - pad, h - pad, fs, 'right', true);
  }

  if (p.accent) {
    ctx.fillStyle = p.accent;
    ctx.fillRect(0, 0, 3, 18);
  }

  if (p.message) {
    drawLabel(ctx, [p.message], w / 2 - ctx.measureText(p.message).width / 2, h / 2 - 8, 14, '#cfd6e0');
  }
  if (p.hint) {
    ctx.font = '13px Arial';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#4a5260';
    const lines = p.hint.split('\n');
    lines.forEach((l, i) => ctx.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * 18));
  }
  return { ruler, petBox };
}

// ---------------------------------------------------------------------------
// Overlay text
// ---------------------------------------------------------------------------

export interface OverlayInput {
  level: 'full' | 'minimal' | 'none';
  meta: Meta | null;
  inst: Instance | null;
  index: number;
  count: number;
  wl: WindowLevel | null;
  color: boolean;
  zoomPct: number;
  rotation: number;
  plane?: string | null;
  slab?: string | null;
  thickness?: number | null;
  location?: number | null;
  unit?: string;
  imageSize?: string;
  compact?: boolean;
  /** DSA status line, e.g. "DSA mask Im 1 · shift +3, −2 px" */
  dsa?: string | null;
  /** PET / SPECT fusion status, e.g. "PET fusion · SUVbw" */
  fusion?: string | null;
}

const fw = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2));

export function buildOverlay(o: OverlayInput): OverlayText | null {
  if (o.level === 'none' || !o.meta) return null;
  const m = o.meta;
  const wlLine = o.wl && !o.color ? `WL: ${fw(o.wl.wc)}  WW: ${fw(o.wl.ww)}` : '';
  const imLine = `Im: ${o.index + 1}/${o.count}`;
  if (o.level === 'minimal') {
    return { tl: [], tr: [], bl: [o.plane ? `${o.plane}  ${imLine}` : imLine], br: wlLine ? [wlLine] : [] };
  }
  if (o.compact) {
    return {
      tl: [m.patientName, m.patientId ? `ID: ${m.patientId}` : ''].filter(Boolean),
      tr: [m.seriesDescription || m.studyDescription].filter(Boolean),
      bl: [o.plane ? `MPR: ${o.plane}` : '', imLine, o.plane ? '' : m.seriesNumber ? `Se: ${m.seriesNumber}` : '', o.slab ?? '', o.dsa ?? '', o.fusion ?? ''].filter(Boolean),
      br: [wlLine, `Zoom: ${Math.round(o.zoomPct)}%`].filter(Boolean),
    };
  }
  const tl = [m.patientName, m.patientId ? `ID: ${m.patientId}` : '', [m.birthDate ? `DOB: ${m.birthDate}` : '', m.sex].filter(Boolean).join('  '), m.accession ? `Acc: ${m.accession}` : ''].filter(Boolean);
  const tr = [m.institution, m.studyDescription, m.seriesDescription, [m.studyDate, m.studyTime].filter(Boolean).join('  ')].filter(Boolean);
  const bl = [
    o.plane ? `MPR: ${o.plane}` : '',
    imLine,
    o.plane ? '' : m.seriesNumber ? `Se: ${m.seriesNumber}` : '',
    o.slab ?? '',
    o.dsa ?? '',
    o.fusion ?? '',
    o.thickness ? `Thickness: ${+o.thickness.toFixed(2)} mm` : '',
    o.location != null ? `Loc: ${+o.location.toFixed(1)} mm` : '',
  ].filter(Boolean);
  const acq: string[] = [];
  if (m.kvp) acq.push(`${m.kvp} kV`);
  if (m.mA) acq.push(`${m.mA} mA`);
  if (m.tr) acq.push(`TR ${m.tr}`);
  if (m.te) acq.push(`TE ${m.te}`);
  const br = [
    wlLine,
    `Zoom: ${Math.round(o.zoomPct)}%${o.rotation % 360 ? `  Angle: ${Math.round(((o.rotation % 360) + 360) % 360)}°` : ''}`,
    o.imageSize ?? '',
    acq.join('  '),
  ].filter(Boolean);
  return { tl, tr, bl, br };
}
