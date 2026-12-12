import { useLayoutEffect, useRef } from 'react';
import type { Frame, WindowLevel } from '../../dicom/types';
import { renderFrame } from '../../viewer/render';

export type G = CanvasRenderingContext2D;
type Draw = (g: G, w: number, h: number) => void;

/** Use CSS pixels for layout, labels, and picking; device pixels for drawing. */
function paint(canvas: HTMLCanvasElement, draw: Draw) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.round(w * dpr), height = Math.round(h * dpr);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const g = canvas.getContext('2d')!;
  g.save();
  g.scale(width / w, height / h);
  g.clearRect(0, 0, w, h);
  draw(g, w, h);
  g.restore();
}

export function useCanvas(draw: Draw, wheel?: (e: WheelEvent) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ draw, wheel });
  useLayoutEffect(() => {
    latest.current = { draw, wheel };
    if (ref.current) paint(ref.current, draw);
  });
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const observer = new ResizeObserver(() => paint(canvas, latest.current.draw));
    observer.observe(canvas);
    function scroll(e: WheelEvent) {
      e.preventDefault();
      latest.current.wheel?.(e);
    }
    canvas.addEventListener('wheel', scroll, { passive: false });
    return () => { observer.disconnect(); canvas.removeEventListener('wheel', scroll); };
  }, []);
  return ref;
}

export function image(frame: Frame, wl: WindowLevel) {
  const canvas = document.createElement('canvas');
  canvas.width = frame.cols;
  canvas.height = frame.rows;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(frame.cols, frame.rows);
  renderFrame(frame, img, wl, false, 'gray');
  ctx.putImageData(img, 0, 0);
  return canvas;
}

export function xy(e: React.PointerEvent<HTMLCanvasElement>): [number, number] {
  const box = e.currentTarget.getBoundingClientRect();
  return [e.clientX - box.left, e.clientY - box.top];
}
export function dot(g: G, x: number, y: number, r: number, color: string, ring = false) {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = color;
  g.fill();
  if (ring) {
    g.strokeStyle = '#fff';
    g.lineWidth = 1.4;
    g.stroke();
  }
}
export function line(g: G, x1: number, y1: number, x2: number, y2: number, color: string, width = 1) {
  g.beginPath();
  g.moveTo(x1, y1);
  g.lineTo(x2, y2);
  g.strokeStyle = color;
  g.lineWidth = width;
  g.stroke();
}
export function label(g: G, text: string, x: number, y: number, color = '#fff', align: CanvasTextAlign = 'left', size = 10) {
  g.save();
  g.font = `500 ${size}px "Segoe UI", system-ui, sans-serif`;
  g.fillStyle = color;
  g.shadowBlur = 3;
  g.shadowColor = 'black';
  g.textAlign = align;
  g.fillText(text, x, y);
  g.restore();
}
export function ruler(g: G, x: number, y: number, pxPerMm: number, preferred = 10) {
  const mm = [preferred, 5, 2, 1, 0.5].find((n) => n * pxPerMm <= 56) ?? 0.5;
  label(g, `${mm} mm`, x, y - 5, '#fff', 'right');
  line(g, x - mm * pxPerMm, y, x, y, '#fff', 1.6);
}
export function tickSpacing(range: number, target: number) {
  const step = range / Math.max(1, target);
  const unit = Math.pow(10, Math.floor(Math.log10(step)));
  return ([1, 2, 5].find((n) => n * unit >= step) ?? 10) * unit;
}
