/**
 * Bottom strip: the straightened aorta (CPR) across the full width plus the diameter
 * profile. Clicking either sets the cross-section position.
 */
import { useEffect, useRef, useState } from 'react';
import { useVessel } from '../session';
import { drawCpr } from '../views';
import type { CprImage } from '../section';
import type { BranchCandidate } from '../types';
import { clamp, dpr, useCanvas } from '../ui';
import { label } from '../ui';
import ProfileCanvas from './ProfileCanvas';

export default function CprStrip({
  cursorArc,
  setCursorArc,
  win,
  showOverlay,
  cpr,
  branches,
}: {
  cursorArc: number;
  setCursorArc: (v: number) => void;
  win: { wc: number; ww: number };
  showOverlay: boolean;
  cprScale: number;
  setCprScale: (fn: (s: number) => number) => void;
  cpr: CprImage | null;
  branches: BranchCandidate[];
}) {
  const S = useVessel();
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState(0);
  const toArc = useRef<((x: number) => number) | null>(null);
  const dragging = useRef(false);
  const cl = S.cl;

  useEffect(() => {
    toArc.current = null;
  }, [cpr]);

  const ref = useCanvas(
    (ctx, w, h) => {
      if (!cpr) return;
      const v = drawCpr(ctx, {
        img: cpr,
        opts: {
          fromArc: cpr.arc0,
          toArc: cpr.arc0 + cpr.w * cpr.mmPerPx,
          cursor: cursorArc,
          window: win,
          zones: S.analysis?.zones ?? [],
          branches,
          markers: [],
          showOverlay,
        },
        w,
        h,
        dpr: dpr(),
        scale,
        panMm: pan,
      });
      toArc.current = v.toArc;
    },
    [cpr, win, cursorArc, S.analysis, branches, showOverlay, scale, pan, S.selectedBranch]
  );

  const seek = (clientX: number, target: HTMLCanvasElement) => {
    const f = toArc.current;
    if (!f) return;
    const r = target.getBoundingClientRect();
    setCursorArc(clamp(f(clientX - r.left), 0, cl?.length ?? 0));
  };

  const pickBranch = (arc: number) => {
    let best: BranchCandidate | null = null;
    let bd = 6;
    for (const b of branches) {
      const d = Math.abs(b.ostiumArc - arc);
      if (d < bd) {
        bd = d;
        best = b;
      }
    }
    if (best) S.selectBranch(best.id);
  };

  return (
    <div className="flex h-[196px] shrink-0 border-t border-black bg-[#12161b]">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 px-2 pt-1 text-[10.5px] text-gray-500">
          <span className={label}>straightened aorta (CPR)</span>
          <span className="hidden md:inline">· click to move the cross-section · wheel = zoom</span>
          <div className="ml-auto flex items-center gap-1">
            <button onClick={() => setScale((s) => clamp(s / 1.3, 0.3, 12))} className="rounded-sm border border-[#3a414c] bg-[#252b33] px-1.5 hover:bg-[#333b45]" aria-label="Zoom CPR out">−</button>
            <button onClick={() => setScale((s) => clamp(s * 1.3, 0.3, 12))} className="rounded-sm border border-[#3a414c] bg-[#252b33] px-1.5 hover:bg-[#333b45]" aria-label="Zoom CPR in">+</button>
            <button onClick={() => setPan((p) => Math.max(0, p - 50))} className="rounded-sm border border-[#3a414c] bg-[#252b33] px-1.5 hover:bg-[#333b45]" aria-label="Pan left">◀</button>
            <button onClick={() => setPan((p) => p + 50)} className="rounded-sm border border-[#3a414c] bg-[#252b33] px-1.5 hover:bg-[#333b45]" aria-label="Pan right">▶</button>
          </div>
        </div>
        <canvas
          ref={ref}
          className="min-h-0 w-full flex-1"
          style={{ cursor: 'crosshair' }}
          data-vessel-cpr
          onPointerDown={(e) => {
            dragging.current = true;
            (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
            seek(e.clientX, e.target as HTMLCanvasElement);
          }}
          onPointerMove={(e) => dragging.current && seek(e.clientX, e.target as HTMLCanvasElement)}
          onPointerUp={(e) => {
            dragging.current = false;
            const f = toArc.current;
            const cv = e.target as HTMLCanvasElement;
            if (f) {
              const r = cv.getBoundingClientRect();
              pickBranch(f(e.clientX - r.left));
            }
          }}
          onWheel={(e) => {
            e.preventDefault();
            setScale((s) => clamp(s * (e.deltaY > 0 ? 1 / 1.15 : 1.15), 0.3, 12));
          }}
        />
      </div>
      <div className="flex w-[min(46%,460px)] shrink-0 flex-col border-l border-black">
        <div className="flex items-center gap-2 px-2 pt-1 text-[10.5px] text-gray-500">
          <span className={label}>diameter profile</span>
          <span className="hidden lg:inline">· drag sets the cross-section</span>
        </div>
        <ProfileCanvas cursorArc={cursorArc} setCursorArc={setCursorArc} />
      </div>
    </div>
  );
}
