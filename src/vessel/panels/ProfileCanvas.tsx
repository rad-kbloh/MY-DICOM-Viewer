/**
 * Diameter profile — click or drag to move the cross-section along the centreline.
 */
import { useRef } from 'react';
import { useVessel } from '../session';
import { drawProfile } from '../views';
import type { ProfileHit } from '../views';
import { useCanvas } from '../ui';

export default function ProfileCanvas({ cursorArc, setCursorArc }: { cursorArc: number; setCursorArc: (v: number) => void }) {
  const S = useVessel();
  const hit = useRef<ProfileHit | null>(null);
  const dragging = useRef(false);
  const analysis = S.analysis;
  const cl = S.cl;

  const seek = (clientX: number, target: HTMLCanvasElement) => {
    const h = hit.current;
    if (!h) return;
    const r = target.getBoundingClientRect();
    const x = clientX - r.left;
    const arc = ((x - h.x0) / Math.max(1, h.w)) * h.arcMax;
    setCursorArc(Math.max(0, Math.min(cl?.length ?? 0, arc)));
  };

  const ref = useCanvas(
    (ctx, w, h) => {
      if (!analysis || !cl) {
        ctx.fillStyle = '#151a20';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#5a6472';
        ctx.font = '11px Arial';
        ctx.textAlign = 'center';
        ctx.fillText('diameter profile appears after the centreline is traced', w / 2, h / 2);
        return;
      }
      hit.current = drawProfile(ctx, {
        profile: analysis.profile,
        w,
        h,
        dpr: Math.min(window.devicePixelRatio || 1, 2),
        cursor: cursorArc,
        zones: analysis.zones,
        branches: S.branches,
        selectedBranch: S.selectedBranch,
        mode: S.mode,
        totalLength: cl.length,
        showOuter: true,
        maxDiameter: { d: analysis.maxDiameter.d, arc: analysis.maxDiameter.arc },
      });
    },
    [analysis, cl, cursorArc, S.branches, S.selectedBranch, S.mode]
  );

  return (
    <canvas
      ref={ref}
      className="min-h-0 w-full flex-1"
      style={{ cursor: 'crosshair' }}
      data-vessel-profile
      onPointerDown={(e) => {
        dragging.current = true;
        (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
        seek(e.clientX, e.target as HTMLCanvasElement);
      }}
      onPointerMove={(e) => dragging.current && seek(e.clientX, e.target as HTMLCanvasElement)}
      onPointerUp={() => (dragging.current = false)}
    />
  );
}
