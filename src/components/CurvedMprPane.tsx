import { useEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { useStore, CURVED_MPR_ID } from '../state/store';
import { buildCurvedMpr } from '../viewer/curvedMpr';
import { renderFrame } from '../viewer/render';

/** Curved coronal reformat traced from control points in the axial pane. */
export default function CurvedMprPane() {
  const mpr = useStore((s) => s.mpr);
  const maximized = useStore((s) => s.maximized === CURVED_MPR_ID);
  const toggleMaximize = useStore((s) => s.toggleMaximize);
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const volume = mpr?.status === 'ready' ? mpr.volume : null;
  const result = useMemo(() => (volume && mpr ? buildCurvedMpr(volume, mpr.curvedPath) : null), [volume, mpr?.curvedPath]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    });
    ro.observe(host);
    const r = host.getBoundingClientRect();
    setSize({ w: Math.floor(r.width), h: Math.floor(r.height) });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !result || !volume || size.w < 2 || size.h < 2) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(2, Math.round(size.w * dpr));
    const h = Math.max(2, Math.round(size.h * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);

    const image = document.createElement('canvas');
    image.width = result.frame.cols;
    image.height = result.frame.rows;
    const imageCtx = image.getContext('2d');
    if (!imageCtx) return;
    const pixels = imageCtx.createImageData(image.width, image.height);
    renderFrame(result.frame, pixels, { wc: volume.wc, ww: volume.ww }, false, 'gray');
    imageCtx.putImageData(pixels, 0, 0);

    // Fit in physical millimetres rather than pixel dimensions, just like the orthogonal MPRs.
    const physicalW = result.frame.cols * result.spacingX;
    const physicalH = result.frame.rows * result.spacingY;
    const scale = Math.min(w / Math.max(physicalW, 1e-6), h / Math.max(physicalH, 1e-6));
    const drawW = physicalW * scale;
    const drawH = physicalH * scale;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, (w - drawW) / 2, (h - drawH) / 2, drawW, drawH);
  }, [result, volume, size]);

  const onDoubleClick = () => toggleMaximize(CURVED_MPR_ID);
  const pointCount = mpr?.curvedPath.length ?? 0;

  return (
    <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden border border-[#262b33] bg-black" data-curved-mpr>
      <div className="flex h-[25px] shrink-0 items-center gap-2 border-b border-black bg-[#20242a] px-2 text-[10.5px] text-gray-300">
        <span className="font-semibold text-white">Curved MPR</span>
        <span className="text-gray-500">{result ? `${result.lengthMm.toFixed(0)} mm · ${pointCount} points` : 'Trace in axial'}</span>
        <span className="flex-1" />
        <button
          onClick={() => toggleMaximize(CURVED_MPR_ID)}
          aria-label={maximized ? 'Restore curved MPR' : 'Maximise curved MPR'}
          title={maximized ? 'Restore four-pane layout' : 'Maximise curved MPR'}
          className="rounded-sm p-1 text-gray-400 hover:bg-[#3b424d] hover:text-white"
        >
          {maximized ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
        </button>
      </div>
      <div ref={hostRef} className="relative min-h-0 min-w-0 flex-1 overflow-hidden" onDoubleClick={onDoubleClick}>
        {result ? (
          <>
            <canvas ref={canvasRef} data-curved-mpr-canvas className="block h-full w-full" />
            <div className="pointer-events-none absolute left-1.5 top-1.5 text-[9.5px] text-gray-300" style={{ textShadow: '0 1px 2px #000' }}>
              Curved reformat · axial trace × slice stack
            </div>
          </>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-5 text-center text-[11px] text-gray-500">
            <span>Trace a path in the axial pane to build a curved MPR.</span>
            <span>Choose <b className="font-medium text-gray-300">Trace curve</b>, then click at least two points along the anatomy.</span>
          </div>
        )}
      </div>
    </section>
  );
}
