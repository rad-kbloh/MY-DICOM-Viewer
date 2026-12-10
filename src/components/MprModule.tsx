import { Crosshair, Maximize2, Minimize2, Rotate3d, Trash2, Undo2 } from 'lucide-react';
import { useStore, MPR_IDS, MPR_PLANES, PLANE_COLORS, CURVED_MPR_ID } from '../state/store';
import Viewport from './Viewport';
import CurvedMprPane from './CurvedMprPane';
import { isRotated } from '../viewer/oblique';
import { Btn } from './ui';
import { findSeries } from '../dicom/library';

/** Three orthogonal MPR planes and a traced curved reformat of the shared volume. */
export default function MprModule() {
  const mpr = useStore((s) => s.mpr)!;
  const setSlab = useStore((s) => s.setSlab);
  const exit = useStore((s) => s.exitMpr);
  const setCursor = useStore((s) => s.setCursor);
  const studies = useStore((s) => s.studies);
  const setCross = useStore((s) => s.setMprCrosshair);
  const setOblique = useStore((s) => s.setMprOblique);
  const resetOblique = useStore((s) => s.resetMprOblique);
  const setCurvedDrawing = useStore((s) => s.setCurvedDrawing);
  const undoCurvePoint = useStore((s) => s.removeCurvedMprPoint);
  const clearCurve = useStore((s) => s.clearCurvedMprPath);
  const maximized = useStore((s) => s.maximized);
  const toggleMax = useStore((s) => s.toggleMaximize);

  const se = findSeries(studies, mpr.seriesUid);
  const vol = mpr.volume;
  const tilted = !!vol && isRotated(mpr.frames, vol.zSign);
  const maxId = maximized && ([...MPR_IDS, CURVED_MPR_ID] as readonly string[]).includes(maximized) ? maximized : null;
  const maxSlab = vol ? Math.max(1, Math.min(60, Math.floor(vol.depth / 2))) : 1;

  return (
    <div className="flex h-full min-h-0 w-full flex-col">
      {/* MPR toolbar */}
      <div className="touch-bar flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-black bg-[#2a2f37] px-3 py-1.5 text-[12px] text-gray-300">
        <span className="font-semibold text-white">MPR</span>
        <span className="max-w-[220px] truncate text-gray-400">{se?.description || 'Series'}</span>
        {(['axial', 'coronal', 'sagittal'] as const).map((plane) => (
          <span key={plane} className="flex items-center gap-1 text-[11px] capitalize">
            <span className="h-2 w-2 rounded-full" style={{ background: PLANE_COLORS[plane] }} />
            {plane}
          </span>
        ))}
        <div className="mx-2 h-5 w-px bg-[#3b424d]" />
        <label className="flex items-center gap-2">
          Slab thickness
          <input type="range" min={1} max={maxSlab} value={mpr.slab.n} disabled={!vol} onChange={(e) => setSlab({ n: +e.target.value })} className="w-32 accent-[#3d8bfd]" />
          <span className="w-16 tabular-nums text-gray-100">{vol ? `${+(mpr.slab.n * vol.sz).toFixed(1)} mm` : '-'}</span>
        </label>
        <div className="flex overflow-hidden rounded-sm border border-[#4a5260]">
          {(
            [
              ['avg', 'Average'],
              ['mip', 'MIP'],
              ['minip', 'MinIP'],
            ] as const
          ).map(([mode, label]) => (
            <button key={mode} onClick={() => setSlab({ mode })} className={`px-2.5 py-0.5 text-[11.5px] ${mpr.slab.mode === mode ? 'bg-[#3d8bfd] text-white' : 'bg-[#363c46] hover:bg-[#4a5260]'}`}>
              {label}
            </button>
          ))}
        </div>
        <Btn
          onClick={() => setCross(!mpr.crosshair)}
          pressed={mpr.crosshair}
          ariaLabel="Toggle crosshair"
          title="Show / hide the crosshair lines and linked positioning (C)"
          className={mpr.crosshair ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}
        >
          <span className="flex items-center gap-1.5">
            <Crosshair size={13} /> Crosshair {mpr.crosshair ? 'on' : 'off'}
          </span>
        </Btn>
        <Btn
          onClick={() => setOblique(!mpr.obliqueMode)}
          pressed={mpr.obliqueMode}
          disabled={!vol}
          ariaLabel="Toggle oblique"
          title="Oblique MPR: drag a crosshair line to tilt the other two planes (hold Shift for 5° steps)"
          className={mpr.obliqueMode ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}
        >
          <span className="flex items-center gap-1.5">
            <Rotate3d size={13} /> Oblique {mpr.obliqueMode ? 'on' : 'off'}
          </span>
        </Btn>
        <Btn onClick={resetOblique} disabled={!tilted} ariaLabel="Reset oblique" title="Back to the axial / coronal / sagittal planes">
          Reset oblique
        </Btn>
        <Btn
          onClick={() => vol && setCursor({ i: Math.floor(vol.cols / 2), j: Math.floor(vol.rows / 2), k: Math.floor(vol.depth / 2) })}
          disabled={!vol}
          ariaLabel="Center crosshair"
        >
          Center crosshair
        </Btn>
        <div className="mx-1 h-5 w-px bg-[#3b424d]" />
        <Btn
          onClick={() => setCurvedDrawing(!mpr.curvedDrawing)}
          pressed={mpr.curvedDrawing}
          disabled={!vol}
          ariaLabel="Trace curved MPR path"
          title="Click points in the axial pane to trace a curved MPR path"
          className={mpr.curvedDrawing ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}
        >
          Trace curve {mpr.curvedDrawing ? 'on' : 'off'}
        </Btn>
        <span className="tabular-nums text-[11px] text-gray-400">{mpr.curvedPath.length} point{mpr.curvedPath.length === 1 ? '' : 's'}</span>
        <Btn onClick={undoCurvePoint} disabled={!mpr.curvedPath.length} ariaLabel="Undo curved MPR point" title="Remove the last traced point">
          <Undo2 size={12} />
        </Btn>
        <Btn onClick={clearCurve} disabled={!mpr.curvedPath.length} ariaLabel="Clear curved MPR path" title="Clear the traced path">
          <Trash2 size={12} />
        </Btn>
        {mpr.curvedDrawing && <span className="text-[10.5px] text-[#8abaff]">Click the axial pane to add points</span>}
        {maxId && (
          <Btn onClick={() => toggleMax(maxId)} ariaLabel="Restore layout" title="Back to the four-pane layout">
            <span className="flex items-center gap-1.5">
              <Minimize2 size={13} /> Restore layout
            </span>
          </Btn>
        )}
        {!maxId && (
          <span className="hidden items-center gap-1 text-[11px] text-gray-500 lg:flex">
            <Maximize2 size={11} /> double-click a pane to maximise it
          </span>
        )}
        <div className="flex-1" />
        <Btn onClick={exit} primary ariaLabel="Exit MPR">
          Exit MPR
        </Btn>
      </div>

      {/* MPR and curved-MPR panes */}
      <div className="relative min-h-0 flex-1 bg-[#0b0d10] p-[2px]">
        {mpr.status === 'loading' ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-gray-300">
            <div className="text-sm">Building volume…</div>
            <div className="h-1.5 w-64 overflow-hidden rounded bg-[#2a2f37]">
              <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round(mpr.progress * 100)}%` }} />
            </div>
          </div>
        ) : maxId ? (
          <div className="grid h-full w-full" style={{ gridTemplateColumns: 'minmax(0,1fr)', gridTemplateRows: 'minmax(0,1fr)' }}>
            {maxId === CURVED_MPR_ID ? (
              <CurvedMprPane />
            ) : (
              <div data-mpr-plane={MPR_PLANES[maxId]} className="h-full min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
                <Viewport key={`max-${maxId}`} id={maxId} />
              </div>
            )}
          </div>
        ) : (
          <div className="grid h-full w-full gap-[2px]" style={{ gridTemplateColumns: '1fr 1fr', gridTemplateRows: 'minmax(0,1fr) minmax(0,1fr)' }}>
            <div data-mpr-plane="axial" className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
              <Viewport id={MPR_IDS[0]} />
            </div>
            <div data-mpr-plane="coronal" className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
              <Viewport id={MPR_IDS[1]} />
            </div>
            <div data-mpr-plane="sagittal" className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
              <Viewport id={MPR_IDS[2]} />
            </div>
            <div className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
              <CurvedMprPane />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
