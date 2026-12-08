import { Crosshair, Maximize2, Minimize2, Rotate3d } from 'lucide-react';
import { useStore, MPR_IDS, PLANE_COLORS } from '../state/store';
import Viewport from './Viewport';
import VrtWorkspace from './VrtWorkspace';
import VesselWorkspace from '../vessel/VesselWorkspace';
import { useVessel } from '../vessel/session';
import { isRotated } from '../viewer/oblique';
import { Btn } from './ui';
import { findSeries } from '../dicom/library';

function MprBar() {
  const mpr = useStore((s) => s.mpr)!;
  const setSlab = useStore((s) => s.setSlab);
  const exit = useStore((s) => s.exitMpr);
  const setCursor = useStore((s) => s.setCursor);
  const studies = useStore((s) => s.studies);
  const setCross = useStore((s) => s.setMprCrosshair);
  const setOblique = useStore((s) => s.setMprOblique);
  const resetOblique = useStore((s) => s.resetMprOblique);
  const maximized = useStore((s) => s.maximized);
  const toggleMax = useStore((s) => s.toggleMaximize);
  const maxPlane = maximized && (MPR_IDS as readonly string[]).includes(maximized) ? maximized : null;
  const se = findSeries(studies, mpr.seriesUid);
  const vol = mpr.volume;
  const tilted = !!vol && isRotated(mpr.frames, vol.zSign);
  const maxSlab = vol ? Math.max(1, Math.min(60, Math.floor(vol.depth / 2))) : 1;
  return (
    <div className="touch-bar flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-black bg-[#2a2f37] px-3 py-1.5 text-[12px] text-gray-300">
      <span className="font-semibold text-white">MPR</span>
      <span className="max-w-[220px] truncate text-gray-400">{se?.description || 'Series'}</span>
      {(['axial', 'coronal', 'sagittal'] as const).map((p) => (
        <span key={p} className="flex items-center gap-1 text-[11px] capitalize">
          <span className="h-2 w-2 rounded-full" style={{ background: PLANE_COLORS[p] }} />
          {p}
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
        ).map(([m, label]) => (
          <button key={m} onClick={() => setSlab({ mode: m })} className={`px-2.5 py-0.5 text-[11.5px] ${mpr.slab.mode === m ? 'bg-[#3d8bfd] text-white' : 'bg-[#363c46] hover:bg-[#4a5260]'}`}>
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
      {maxPlane ? (
        <Btn onClick={() => toggleMax(maxPlane)} ariaLabel="Restore planes" title="Back to the three-plane layout (double-click the plane)">
          <span className="flex items-center gap-1.5">
            <Minimize2 size={13} /> Restore layout
          </span>
        </Btn>
      ) : (
        <span className="hidden items-center gap-1 text-[11px] text-gray-500 lg:flex">
          <Maximize2 size={11} /> {mpr.obliqueMode ? 'drag a crosshair line to tilt the other planes' : 'double-click a plane to maximise it'}
        </span>
      )}
      <div className="flex-1" />
      <Btn onClick={exit} primary ariaLabel="Exit MPR">
        Exit MPR
      </Btn>
    </div>
  );
}

export default function ViewportGrid() {
  const gridIds = useStore((s) => s.gridIds);
  const layout = useStore((s) => s.layout);
  const maximized = useStore((s) => s.maximized);
  const mpr = useStore((s) => s.mpr);
  const vrt = useStore((s) => s.vrt);
  // additive hook: the vessel-analysis workspace is its own module with its own store
  const vesselOpen = useVessel((s) => s.open);

  if (vesselOpen) return <VesselWorkspace />;
  if (vrt) return <VrtWorkspace />;

  const maxPlane = mpr && maximized && (MPR_IDS as readonly string[]).includes(maximized) ? maximized : null;

  if (mpr) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col">
        <MprBar />
        <div className="relative min-h-0 flex-1 bg-[#0b0d10] p-[2px]">
          {mpr.status === 'loading' ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-gray-300">
              <div className="text-sm">Building volume…</div>
              <div className="h-1.5 w-64 overflow-hidden rounded bg-[#2a2f37]">
                <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round(mpr.progress * 100)}%` }} />
              </div>
            </div>
          ) : maxPlane ? (
            <div className="grid h-full w-full" style={{ gridTemplateColumns: 'minmax(0,1fr)', gridTemplateRows: 'minmax(0,1fr)' }}>
              <Viewport key={`max-${maxPlane}`} id={maxPlane} />
            </div>
          ) : (
            <div className="grid h-full w-full gap-[2px]" style={{ gridTemplateColumns: '3fr 2fr', gridTemplateRows: 'minmax(0,1fr) minmax(0,1fr)' }}>
              <div className="row-span-2 flex min-h-0 min-w-0">
                <div className="min-h-0 min-w-0 flex-1 [&>div]:h-full [&>div]:w-full">
                  <Viewport id={MPR_IDS[0]} />
                </div>
              </div>
              <div className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
                <Viewport id={MPR_IDS[1]} />
              </div>
              <div className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
                <Viewport id={MPR_IDS[2]} />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (maximized && gridIds.includes(maximized)) {
    return (
      <div className="grid h-full w-full bg-[#0b0d10] p-[2px]" style={{ gridTemplateRows: 'minmax(0,1fr)', gridTemplateColumns: 'minmax(0,1fr)' }}>
        <Viewport key={maximized} id={maximized} />
      </div>
    );
  }

  return (
    <div
      className="grid h-full w-full gap-[2px] bg-[#0b0d10] p-[2px]"
      style={{ gridTemplateRows: `repeat(${layout.rows}, minmax(0,1fr))`, gridTemplateColumns: `repeat(${layout.cols}, minmax(0,1fr))` }}
    >
      {gridIds.map((id) => (
        <Viewport key={id} id={id} />
      ))}
    </div>
  );
}
