/**
 * PET / SPECT colour-scale ruler, drawn into the viewport canvas.
 *
 * It is painted right after the image and *before* the crosshair lines, the
 * annotations and the corner text, and it is sized to exactly the same box as the
 * millimetre ruler at the right edge — so it can never cover a label, a measurement
 * or the anatomy's corner annotations.
 */
import { getPaletteRGB } from './palettes';
import type { OverlayWL } from './fusion';
import { fmtScale, niceTicks } from '../dicom/pet';

/** left gutter kept free for the bar; the ticks/labels sit to its right */
const BAR_X = 5;
const BAR_W = 11;
/** vertical padding the ticks and unit text need inside the box */
const PAD_TOP = 9;
const PAD_BOT = 20;

export interface ScaleBox {
  /** top of the ramp in CSS px */
  y: number;
  /** height of the ramp in CSS px */
  h: number;
  /** full clickable box, including the labels to the right */
  hit: { x: number; y: number; w: number; h: number };
}

/**
 * Where the bar goes for a given ruler box (its own top/height, so the two scales
 * line up exactly). The ramp is inset by the room the tick labels need.
 */
export function petScaleBox(ruler: { top: number; height: number }, w: number): ScaleBox {
  const inner = Math.max(0, ruler.height - PAD_TOP - PAD_BOT);
  const y = ruler.top + PAD_TOP;
  return {
    y,
    h: inner,
    hit: { x: BAR_X - 3, y: ruler.top, w: Math.min(w - BAR_X, 64), h: ruler.height },
  };
}

export interface ScaleStyle {
  fontSize: number;
  /** 'PET' | 'SPECT', printed under the bar */
  kind: string;
  /** flip the labels to the left of the bar (right-edge placement) */
  side?: 'left' | 'right';
}

/** Draw the ramp, the ticks and the unit badge. Returns the ramp rect for hit testing. */
export function drawPetScale(
  ctx: CanvasRenderingContext2D,
  w: number,
  ruler: { top: number; height: number },
  ov: OverlayWL | null,
  style: ScaleStyle
): ScaleBox | null {
  const box = petScaleBox(ruler, w);
  if (!ov || box.h < 24) return null;
  const fs = style.fontSize;
  const right = style.side !== 'right';
  const x0 = right ? BAR_X : w - BAR_X - BAR_W;
  const barW = BAR_W;

  // ramp: the palette the overlay was blended with, top = high
  const pal = getPaletteRGB(ov.palette);
  const rows = Math.round(box.h);
  for (let i = 0; i < rows; i++) {
    const t = 1 - i / Math.max(1, rows - 1);
    const j = Math.max(0, Math.min(255, Math.round(t * 255)));
    ctx.fillStyle = `rgb(${pal[j * 3]}, ${pal[j * 3 + 1]}, ${pal[j * 3 + 2]})`;
    ctx.fillRect(x0, box.y + i, barW, 1);
  }
  // frame
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.lineWidth = 3;
  ctx.strokeRect(x0 - 1.5, box.y - 1.5, barW + 3, box.h + 3);
  ctx.strokeStyle = 'rgba(235,235,235,0.85)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 - 0.5, box.y - 0.5, barW + 1, box.h + 1);

  // ticks + labels
  const span = ov.hi - ov.lo;
  const tickCol = '#f4eab4';
  ctx.textBaseline = 'middle';
  ctx.textAlign = right ? 'left' : 'right';
  ctx.font = `${Math.max(9, fs - 2)}px Arial, Helvetica, sans-serif`;
  const want = Math.max(2, Math.min(7, Math.round(box.h / (fs + 20))));
  const labelX = right ? x0 + barW + 6 : x0 - 6;
  const tickIn = right ? 1 : -1;
  for (const v of niceTicks(ov.lo, ov.hi, want)) {
    const t = (v - ov.lo) / span;
    const y = Math.round(box.y + (1 - t) * box.h) + 0.5;
    ctx.beginPath();
    ctx.moveTo(x0 + (right ? barW : 0), y);
    ctx.lineTo(x0 + (right ? barW + 4 : -4), y);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.stroke();
    ctx.strokeStyle = tickCol;
    ctx.lineWidth = 1;
    ctx.stroke();
    void tickIn;
    const label = fmtScale(v);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText(label, labelX, y);
    ctx.fillStyle = tickCol;
    ctx.fillText(label, labelX, y);
  }

  // window-centre marker
  const yc = box.y + box.h / 2;
  ctx.beginPath();
  if (right) {
    ctx.moveTo(x0 + barW + 1, yc);
    ctx.lineTo(x0 + barW + 5, yc - 3.5);
    ctx.lineTo(x0 + barW + 5, yc + 3.5);
  } else {
    ctx.moveTo(x0 - 1, yc);
    ctx.lineTo(x0 - 5, yc - 3.5);
    ctx.lineTo(x0 - 5, yc + 3.5);
  }
  ctx.closePath();
  ctx.fillStyle = '#ffd633';
  ctx.fill();

  // modality + unit, under the ramp (inside the reserved padding)
  ctx.textAlign = right ? 'left' : 'right';
  ctx.textBaseline = 'top';
  const unit = ov.unit || (ov.absolute ? 'Bq/ml' : 'rel.');
  ctx.font = `bold ${Math.max(9, fs - 2)}px Arial, Helvetica, sans-serif`;
  let yy = box.y + box.h + 4;
  for (const ln of [style.kind, unit]) {
    if (!ln) continue;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText(ln, right ? x0 : x0 + barW, yy);
    ctx.fillStyle = ln === style.kind ? '#cfe3ff' : '#f4eab4';
    ctx.fillText(ln, right ? x0 : x0 + barW, yy);
    yy += fs;
  }
  return box;
}
