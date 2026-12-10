import { Crosshair, Maximize2, Minimize2, Rotate3d, Bone, Paintbrush, Minus, Plus } from 'lucide-react';
import { useStore, MPR_IDS, PLANE_COLORS } from '../state/store';
import Viewport from './Viewport';
import VrtPane from './VrtPane';
import VesselWorkspace from '../vessel/VesselWorkspace';
import { useVessel } from '../vessel/session';
import { isRotated } from '../viewer/oblique';
import { SMART_BONE_DEFAULTS } from '../viewer/boneSegment';
import { Btn } from './ui';
import { findSeries } from '../dicom/library';

function MprBar() {
  const mpr = useStore((s) => s.mpr)!;
  const setSlab = useStore((s) => s.setSlab);
  const exit = useStore((s) => s.exitMprVrt);
  const setCursor = useStore((s) => s.setCursor);
  const studies = useStore((s) => s.studies);
  const setCross = useStore((s) => s.setMprCrosshair);
  const setOblique = useStore((s) => s.setMprOblique);
  const resetOblique = useStore((s) => s.resetMprOblique);
  const maximized = useStore((s) => s.maximized);
  const toggleMax = useStore((s) => s.toggleMaximize);
  const maxPlane = maximized && (MPR_IDS as readonly string[]).includes(maximized) ? maximized : null;
  const maxVrt = maximized === 'vrt';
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
      {(maxPlane || maxVrt) && (
        <Btn onClick={() => toggleMax(maxPlane ?? 'vrt')} ariaLabel="Restore layout" title="Back to the four-pane layout (double-click the plane or VRT)">
          <span className="flex items-center gap-1.5">
            <Minimize2 size={13} /> Restore layout
          </span>
        </Btn>
      )}
      {!maxPlane && !maxVrt && (
        <span className="hidden items-center gap-1 text-[11px] text-gray-500 lg:flex">
          <Maximize2 size={11} /> double-click a plane to maximise it · double-click the VRT to expand it
        </span>
      )}
      <div className="flex-1" />
      <Btn onClick={exit} primary ariaLabel="Exit MPR/VRT">
        Exit MPR/VRT
      </Btn>
    </div>
  );
}

function BoneBar() {
  const bone = useStore((s) => s.bone);
  const vol = useStore((s) => s.mpr?.volume ?? null);
  const runBone = useStore((s) => s.runBone);
  const setBoneParams = useStore((s) => s.setBoneParams);
  const setBoneBrush = useStore((s) => s.setBoneBrush);
  const setBoneBrushSize = useStore((s) => s.setBoneBrushSize);
  const brush = useStore((s) => s.tools.left === 'bone-brush');
  const setTool = useStore((s) => s.setTool);
  const isCT = !!vol && vol.unit === 'HU';
  const p = bone?.params ?? SMART_BONE_DEFAULTS;
  const info = bone?.info;
  const hasMask = !!bone?.mask;
  return (
    <div className="touch-bar flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-black bg-[#1f242b] px-3 py-1.5 text-[11.5px] text-gray-300">
      <span className="flex items-center gap-1.5 font-semibold text-white">
        <Bone size={13} /> Bone
      </span>
      {!isCT ? (
        <span className="text-amber-400">Bone removal needs a CT series (Hounsfield units)</span>
      ) : (
        <>
          <button
            onClick={() => runBone()}
            disabled={!!bone && !bone.mask === false && false}
            className="flex items-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-2.5 py-0.5 text-[11.5px] text-gray-100 hover:bg-[#4a5260]"
            title="Auto-detect bone margins and segment the skeleton"
          >
            {hasMask ? 'Re-segment' : 'Segment bone'}
          </button>
          {info && (
            <span className="tabular-nums text-gray-400" data-bone-info>
              {info.boneParts} part{info.boneParts !== 1 ? 's' : ''} · {info.percent.toFixed(1)}% · {info.boneVoxels.toLocaleString()} vox · rim {Math.round(info.rimHU)} HU
            </span>
          )}
          <div className="mx-1 h-5 w-px bg-[#3b424d]" />
          <label className="flex items-center gap-1.5">
            Threshold
            <input type="range" min={150} max={1500} step={5} value={p.threshold} onChange={(e) => setBoneParams({ threshold: +e.target.value })} className="w-24 accent-[#3d8bfd]" />
            <span className="w-12 tabular-nums text-gray-100">{p.threshold}</span>
          </label>
          <label className="flex items-center gap-1.5">
            Edge
            <input type="range" min={0} max={1} step={0.05} value={p.edge} onChange={(e) => setBoneParams({ edge: +e.target.value })} className="w-20 accent-[#3d8bfd]" />
            <span className="w-10 tabular-nums text-gray-100">{p.edge.toFixed(2)}</span>
          </label>
          <label className="flex items-center gap-1.5">
            Margin
            <input type="range" min={0} max={8} step={0.5} value={p.margin} onChange={(e) => setBoneParams({ margin: +e.target.value })} className="w-20 accent-[#3d8bfd]" />
            <span className="w-12 tabular-nums text-gray-100">{p.margin.toFixed(1)} mm</span>
          </label>
          <label className="flex items-center gap-1.5" title="Reject bright structures this thin (contrast vessels) while keeping bone">
            Vessel
            <input type="range" min={0} max={6} step={0.5} value={p.vessel} onChange={(e) => setBoneParams({ vessel: +e.target.value })} className="w-20 accent-[#3d8bfd]" />
            <span className="w-12 tabular-nums text-gray-100">{p.vessel.toFixed(1)} mm</span>
          </label>
          <div className="mx-1 h-5 w-px bg-[#3b424d]" />
          <div className="flex overflow-hidden rounded-sm border border-[#4a5260]">
            <button
              className={`flex items-center gap-1 px-2 py-0.5 text-[11px] ${bone?.brush === 'add' ? 'bg-[#3d8bfd] text-white' : 'bg-[#2a2f37] text-gray-200 hover:bg-[#3a4150]'}`}
              onClick={() => setBoneBrush('add')}
              disabled={!hasMask}
              title="Add voxels to the bone segmentation"
            >
              <Plus size={11} /> Add
            </button>
            <button
              className={`flex items-center gap-1 px-2 py-0.5 text-[11px] ${bone?.brush === 'subtract' ? 'bg-[#e05a5a] text-white' : 'bg-[#2a2f37] text-gray-200 hover:bg-[#3a4150]'}`}
              onClick={() => setBoneBrush('subtract')}
              disabled={!hasMask}
              title="Remove voxels from the bone segmentation"
            >
              <Minus size={11} /> Subtract
            </button>
          </div>
          <label className="flex items-center gap-1.5">
            Brush
            <input type="range" min={1} max={10} step={0.5} value={bone?.brushSize ?? 4} onChange={(e) => setBoneBrushSize(+e.target.value)} className="w-20 accent-[#3d8bfd]" />
            <span className="w-12 tabular-nums text-gray-100">{(bone?.brushSize ?? 4).toFixed(1)} mm</span>
          </label>
          <Btn
            onClick={() => setTool('left', 'bone-brush')}
            pressed={brush}
            disabled={!hasMask}
            ariaLabel="Bone brush tool"
            title="Paint bone segmentation in the MPR panes (Add / Subtract mode above)"
            className={brush ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25' : ''}
          >
            <span className="flex items-center gap-1">
              <Paintbrush size={12} /> Brush
            </span>
          </Btn>
        </>
      )}
    </div>
  );
}

export default function ViewportGrid() {
  const gridIds = useStore((s) => s.gridIds);
  const layout = useStore((s) => s.layout);
  const maximized = useStore((s) => s.maximized);
  const mpr = useStore((s) => s.mpr);
  const vrt = useStore((s) => s.vrt);
  const vesselOpen = useVessel((s) => s.open);

  if (vesselOpen) return <VesselWorkspace />;

  // merged MPR/VRT workspace: 3 MPR planes + 1 VRT pane in a 2×2 grid
  if (mpr && vrt) {
    const maxPlane = maximized && (MPR_IDS as readonly string[]).includes(maximized) ? maximized : null;
    const maxVrt = maximized === 'vrt';
    return (
      <div className="flex h-full min-h-0 w-full flex-col">
        <MprBar />
        <BoneBar />
        <div className="relative min-h-0 flex-1 bg-[#0b0d10] p-[2px]">
          {mpr.status === 'loading' || vrt.status === 'loading' ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-gray-300">
              <div className="text-sm">Building volume…</div>
              <div className="h-1.5 w-64 overflow-hidden rounded bg-[#2a2f37]">
                <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round((mpr.progress + vrt.progress) / 2 * 100)}%` }} />
              </div>
            </div>
          ) : maxPlane ? (
            <div className="grid h-full w-full" style={{ gridTemplateColumns: 'minmax(0,1fr)', gridTemplateRows: 'minmax(0,1fr)' }}>
              <Viewport key={`max-${maxPlane}`} id={maxPlane} />
            </div>
          ) : maxVrt ? (
            <div className="h-full w-full">
              <VrtPane key="vrt-max" />
            </div>
          ) : (
            <div className="grid h-full w-full gap-[2px]" style={{ gridTemplateColumns: '1.25fr 1fr', gridTemplateRows: 'minmax(0,1fr) minmax(0,1fr)' }}>
              <div className="min-h-0 min-w-0 [&>div]:h-full [&>div]:w-full">
                <Viewport id={MPR_IDS[0]} />
              </div>
              <div className="min-h-0 min-w-0">
                <VrtPane key="vrt" />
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
