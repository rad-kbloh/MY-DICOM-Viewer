/**
 * Small UI helpers shared by the vessel panels (canvas hook, fields, rows).
 */
import { useEffect, useRef } from 'react';

export const dpr = () => Math.min(window.devicePixelRatio || 1, 2);
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const label = 'text-[10px] uppercase tracking-wider text-gray-500 font-semibold';
export const inputCls = 'h-[26px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 text-[12px] text-gray-100 outline-none focus:border-[#3d8bfd]';
export const cardCls = 'rounded border border-[#333a44] bg-[#1b2028]';

/**
 * A canvas that repaints on resize and whenever `deps` change. The painter receives
 * CSS pixels and a context pre-scaled for the device pixel ratio.
 */
export function useCanvas(paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement>(null);
  const paintRef = useRef(paint);
  paintRef.current = paint;
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const draw = () => {
      const r = c.getBoundingClientRect();
      const k = dpr();
      const w = Math.max(2, Math.round(r.width * k));
      const h = Math.max(2, Math.round(r.height * k));
      if (c.width !== w) c.width = w;
      if (c.height !== h) c.height = h;
      const ctx = c.getContext('2d');
      if (ctx) {
        ctx.setTransform(k, 0, 0, k, 0, 0);
        paintRef.current(ctx, r.width, r.height);
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const r = c.getBoundingClientRect();
    if (r.width < 1) return;
    const k = dpr();
    const w = Math.round(r.width * k);
    const h = Math.round(r.height * k);
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.setTransform(k, 0, 0, k, 0, 0);
      paintRef.current(ctx, r.width, r.height);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

export function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadDataUrl(dataUrl: string, name: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = name;
  a.click();
}
