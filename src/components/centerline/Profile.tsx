import { useRef, type PointerEvent } from 'react';
import { clamp } from '../../viewer/math';
import type { Finding, Point } from '../../viewer/centerline/analysis';
import { dot, label, line, tickSpacing, useCanvas, xy } from './canvas';
import type { Workspace } from './useCenterline';

export const findingColor = (f: Finding) => f.kind === 'Stenosis' ? '#ff827b' : '#ffbe50';
export const findingValue = (f: Finding) => f.kind === 'Stenosis' ? `${Math.round((1 - f.ratio) * 100)}%` : `${f.ratio.toFixed(1)}×`;

export default function Profile({ ws }: { ws: Workspace }) {
  const b = ws.active!, point = ws.point!;
  const { length, max } = b.stats;
  const left = 39;
  const px = useRef(1);
  const ref = useCanvas((g, w, h) => {
    const bottom = h - 23, top = 12, right = w - 14;
    const xt = tickSpacing(length, (right - left) / 55);
    const yt = tickSpacing(max, (bottom - top) / 32);
    const ceiling = Math.ceil(1.12 * max / yt) * yt;
    px.current = (right - left) / length;
    const x = (mm: number) => left + mm * px.current;
    const y = (d: number) => bottom - (bottom - top) * d / ceiling;

    for (const f of b.findings) {
      g.fillStyle = findingColor(f) + '29';
      g.fillRect(x(f.start), top, Math.max(3, x(f.end) - x(f.start)), bottom - top);
    }
    for (let i = 0; i * xt <= length; i++) {
      line(g, x(i * xt), top, x(i * xt), bottom, '#ffffff25');
      label(g, `${+(i * xt).toFixed(1)}`, x(i * xt), bottom + 14, '#afb8c6', 'center', 9);
    }
    for (let i = 0; i * yt <= ceiling; i++) {
      line(g, left, y(i * yt), right, y(i * yt), '#ffffff25');
      label(g, `${+(i * yt).toFixed(1)}`, left - 5, y(i * yt) + 3, '#afb8c6', 'right', 9);
    }
    g.save();
    g.translate(11, (bottom + top) / 2);
    g.rotate(-Math.PI / 2);
    label(g, 'Ø mm', 0, 0, '#b5bfcc', 'center', 9);
    g.restore();
    label(g, 'mm along centerline', right, bottom + 2, '#c5ccd6', 'right', 9);

    // Min–max diameter envelope. Split at every unavailable section.
    g.save();
    g.beginPath();
    g.rect(left, top, right - left, bottom - top);
    g.clip();
    g.fillStyle = b.color + '23';
    for (let first = 0; first < b.points.length; first++) {
      if (!b.points[first].lumen) continue;
      let end = first;
      g.beginPath();
      while (end < b.points.length && b.points[end].lumen) {
        const pt = b.points[end++];
        g.lineTo(x(pt.s), y(pt.lumen!.max));
      }
      for (let i = end - 1; i >= first; i--) g.lineTo(x(b.points[i].s), y(b.points[i].lumen!.min));
      g.fill();
      first = end;
    }
    const trace = (value: (p: Point) => number | null, color: string, width: number) => {
      let drawing = false;
      g.beginPath();
      for (const pt of b.points) {
        const d = value(pt);
        if (d === null) { drawing = false; continue; }
        if (drawing) g.lineTo(x(pt.s), y(d)); else g.moveTo(x(pt.s), y(d));
        drawing = true;
      }
      g.strokeStyle = color;
      g.lineWidth = width;
      g.stroke();
    };
    g.setLineDash([4, 3]);
    trace((pt) => pt.reference, '#c3cbd6b5', 1);
    g.setLineDash([]);
    trace((pt) => pt.lumen?.diameter ?? null, b.color, 1.8);
    g.restore();

    let lastX = -Infinity;
    for (const f of b.findings) {
      const pt = b.points[f.index], fx = x(pt.s), fy = y(pt.lumen!.diameter);
      const c = findingColor(f), low = f.kind === 'Stenosis';
      dot(g, fx, fy, 3.4, c);
      if (fx - lastX < 35) continue;
      label(g, `${findingValue(f)} ${low ? '↓' : '↑'}`, clamp(fx + 5, left, right - 32), clamp(fy + (low ? 15 : -7), 12, bottom - 2), c);
      lastX = fx;
    }
    const marker = x(point.s);
    line(g, marker, top, marker, bottom, '#fff', 1.2);
    if (point.lumen) dot(g, marker, y(point.lumen.diameter), 3, '#fff', true);
    const text = `${point.s.toFixed(1)} mm  ·  ${point.lumen ? `Ø ${point.lumen.diameter.toFixed(1)} mm` : 'Not measurable'}`;
    label(g, text, marker > right - 160 ? marker - 6 : marker + 6, top + 10, '#fff', marker > right - 160 ? 'right' : 'left');
  }, (e) => ws.advance(Math.sign(e.deltaY) * (e.shiftKey ? 10 : 1)));
  function seek(e: PointerEvent<HTMLCanvasElement>) {
    ws.seek((xy(e)[0] - left) / px.current);
  }
  return (
    <canvas ref={ref} data-centerline-profile aria-label="Diameter along centerline"
      title="Click or drag to navigate · solid: equivalent diameter · shaded: min–max · dashed: local reference"
      className="block h-[22%] max-h-[210px] min-h-[92px] w-full shrink-0 cursor-ew-resize touch-none border-t border-[#30353c] bg-[#0c0f14]"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }}
      onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) seek(e); }} />
  );
}
