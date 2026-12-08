/**
 * Colour-scale ruler for a fused PET/SPECT overlay.
 *
 * Draws the exact 256-entry ramp that was used to render the overlay, a "hot"
 * marker at the window centre, and tick values in display units (SUV when a factor
 * exists, otherwise relative). It reads the window that was actually blended into
 * the pixels (`getOverlayWL`), so it can never drift from the image.
 *
 * Pointer interaction: dragging vertically moves the window (WC), dragging at the
 * top / bottom edge widens or narrows it (WW).
 */
import { useEffect, useRef, useState } from 'react';
import { getPaletteRGB } from '../viewer/palettes';
import { getOverlayWL, overlayStamp } from '../viewer/fusion';
import type { OverlayWL } from '../viewer/fusion';
import { fmtScale, niceTicks } from '../dicom/pet';

const fmt = (v: number, unit: string) => (unit && unit !== 'HU' ? `${fmtScale(v)}` : fmtScale(v));

export interface ScaleProps {
  vpId: string;
  /** width of the gutter inside the viewport, in CSS px */
  width?: number;
  fontSize?: number;
  /** model, for the badge ("PET" / "SPECT") */
  kind?: string;
  /** called while dragging the bar */
  onWindow?: (wc: number, ww: number) => void;
  /** which side of the viewport the bar hugs */
  side?: 'left' | 'right';
}

export default function PetScaleBar({ vpId, width = 66, fontSize = 12, kind = 'PET', onWindow, side = 'left' }: ScaleProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ y0: number; wc0: number; ww0: number; mode: 'move' | 'wide' } | null>(null);
  // mirrored in state so the element's data attributes always describe what is drawn
  const [live, setLive] = useState<OverlayWL | null>(() => getOverlayWL(vpId));
  // the FIRST paint may precede the viewport's publish, so mirror the model on mount
  useEffect(() => setLive(getOverlayWL(vpId)), [vpId]);

  useEffect(() => {
    let alive = true;
    const paint = () => {
      const c = ref.current;
      const el = c?.parentElement;
      if (!c || !el) return;
      const dpr = window.devicePixelRatio || 1;
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w < 8 || h < 40) return;
      if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
      }
      const ctx = c.getContext('2d');
      if (!ctx) return;
      draw(ctx, w, h, dpr, getOverlayWL(vpId), { fontSize, kind });
    };
    paint();
    // the overlay window changes with every blend (window/level, SUV factor, opacity)
    let stamp = overlayStamp();
    const timer = window.setInterval(() => {
      const s = overlayStamp();
      if (s !== stamp) {
        stamp = s;
        setLive(getOverlayWL(vpId));
        paint();
      }
    }, 120);
    const ro = new ResizeObserver(() => paint());
    if (ref.current?.parentElement) ro.observe(ref.current.parentElement);
    window.addEventListener('resize', paint);
    return () => {
      alive = false;
      void alive;
      window.clearInterval(timer);
      ro.disconnect();
      window.removeEventListener('resize', paint);
    };
  }, [vpId, fontSize, kind]);

  const local = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, h: r.height };
  };

  return (
    <div
      data-pet-scale="1"
      data-pet-scale-vp={vpId}
      data-pet-scale-unit={live?.unit ?? ''}
      data-pet-scale-lo={live ? live.lo.toFixed(3) : ''}
      data-pet-scale-hi={live ? live.hi.toFixed(3) : ''}
      className="absolute top-0 z-20 h-full select-none"
      style={{ [side]: 0, width } as React.CSSProperties}
      onPointerDown={(e) => {
        const ov = getOverlayWL(vpId);
        if (!ov || !onWindow) return;
        const { y, h } = local(e);
        e.currentTarget.setPointerCapture(e.pointerId);
        e.stopPropagation();
        drag.current = {
          y0: y,
          wc0: ov.lo + (ov.hi - ov.lo) / 2,
          ww0: ov.hi - ov.lo,
          mode: y < h * 0.08 || y > h * 0.92 ? 'wide' : 'move',
        };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        const ov = getOverlayWL(vpId);
        if (!d || !ov || !onWindow) return;
        const { y, h } = local(e);
        const span = ov.hi - ov.lo;
        // the bar covers the whole window, so 1 px = span / height in display units
        const k = span / Math.max(1, h);
        if (d.mode === 'move') onWindow(d.wc0 - (y - d.y0) * k, Math.max(d.ww0, 1e-6));
        else onWindow(d.wc0, Math.max(Math.abs(d.ww0 + (y - d.y0) * k * 2), Math.max(span * 0.02, 1e-6)));
      }}
      onPointerUp={(e) => {
        drag.current = null;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          /* already released */
        }
      }}
      onPointerCancel={() => (drag.current = null)}
      title="PET colour scale — drag to move the window, drag the ends to widen / narrow it"
    >
      <canvas ref={ref} className="block h-full w-full" />
    </div>
  );
}

function draw(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dpr: number,
  ov: OverlayWL | null,
  opt: { fontSize: number; kind: string }
) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!ov) return;
  const fs = opt.fontSize;
  const barW = Math.max(9, Math.min(13, w * 0.18));
  const padTop = Math.round(h * 0.06) + 10;
  const padBot = Math.round(h * 0.06) + 10;
  const barH = h - padTop - padBot;
  if (barH < 30) return;
  const x0 = 6;

  // ramp: the same palette the overlay was rendered with, top = high
  const pal = getPaletteRGB(ov.palette);
  for (let i = 0; i < barH; i++) {
    const t = 1 - i / (barH - 1);
    const j = Math.max(0, Math.min(255, Math.round(t * 255)));
    ctx.fillStyle = `rgb(${pal[j * 3]}, ${pal[j * 3 + 1]}, ${pal[j * 3 + 2]})`;
    ctx.fillRect(x0, padTop + i, barW, 1);
  }
  // frame
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.lineWidth = 3;
  ctx.strokeRect(x0 - 1.5, padTop - 1.5, barW + 3, barH + 3);
  ctx.strokeStyle = 'rgba(235,235,235,0.85)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 - 0.5, padTop - 0.5, barW + 1, barH + 1);

  // ticks + labels
  const span = ov.hi - ov.lo;
  const tickCol = '#f4eab4';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.font = `${fs - 1}px Arial, Helvetica, sans-serif`;
  // aim for a label every ~5 label-heights of bar
  const want = Math.max(2, Math.min(8, Math.round(barH / (fs + 22))));
  const ticks = niceTicks(ov.lo, ov.hi, want);
  for (const v of ticks) {
    const t = (v - ov.lo) / span;
    const y = padTop + (1 - t) * barH;
    ctx.beginPath();
    ctx.moveTo(x0 + barW, y);
    ctx.lineTo(x0 + barW + 4, y);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.stroke();
    ctx.strokeStyle = tickCol;
    ctx.lineWidth = 1;
    ctx.stroke();
    const label = fmt(v, ov.unit);
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText(label, x0 + barW + 6, y);
    ctx.fillStyle = tickCol;
    ctx.fillText(label, x0 + barW + 6, y);
  }

  // "hot" marker at the window centre
  const yc = padTop + barH / 2;
  ctx.beginPath();
  ctx.moveTo(x0 + barW + 1, yc);
  ctx.lineTo(x0 + barW + 7, yc - 4);
  ctx.lineTo(x0 + barW + 7, yc + 4);
  ctx.closePath();
  ctx.fillStyle = '#ffd633';
  ctx.fill();

  // unit + modality badges under the bar
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  const unit = ov.unit || (ov.absolute ? 'Bq/ml' : 'rel.');
  ctx.font = `bold ${fs - 1}px Arial, Helvetica, sans-serif`;
  let yy = h - padBot + 4;
  for (const ln of [opt.kind, unit]) {
    if (!ln) continue;
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText(ln, x0, yy);
    ctx.fillStyle = ln === opt.kind ? '#cfe3ff' : '#f4eab4';
    ctx.fillText(ln, x0, yy);
    yy += fs + 1;
  }
}
