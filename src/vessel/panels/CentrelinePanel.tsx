/**
 * Centreline panel — seeds, tracing, branch detection, branch table.
 */
import { CircleDot, GitBranch, GitFork, Loader2, Sparkles } from 'lucide-react';
import { useVessel } from '../session';
import { suggestSeeds, tortuosityOf } from '../centerline';
import { clockLabel } from '../geometry';
import { cardCls, label } from '../ui';
import { Row } from './bits';
import { toast } from '../bridge';

export default function CentrelinePanel({
  onRun,
  onBranches,
  progress,
  onNeedSeg,
  branchCpr,
  setBranchCpr,
}: {
  onRun: () => void;
  onBranches: () => void;
  progress: number;
  onNeedSeg: () => void;
  branchCpr: boolean;
  setBranchCpr: (v: boolean) => void;
}) {
  const S = useVessel();
  const seg = S.seg;
  const cl = S.cl;
  const tort = cl ? tortuosityOf(cl.pts) : null;

  const placeSeed = (which: 'start' | 'end') => {
    S.setPickMode(S.pickMode === which ? 'none' : which);
  };

  return (
    <div className="p-3">
      {!seg && (
        <div className={`${cardCls} mb-3 p-2.5 text-[12px] text-gray-400`}>
          Segment the vessels first — the centreline is the medial axis of the segmented lumen.
          <button onClick={onNeedSeg} className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12px] text-white hover:bg-[#5a9dff]">
            <Sparkles size={13} /> Run segmentation
          </button>
        </div>
      )}

      <div className={`${cardCls} p-2.5`}>
        <div className={label}>Seeds</div>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          <button
            onClick={() => placeSeed('start')}
            className={`flex items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-[11.5px] ${S.pickMode === 'start' ? 'border-[#4cd964] bg-[#2b3a2c] text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'}`}
            data-vessel-seed-start
          >
            <CircleDot size={12} className="text-[#4cd964]" /> Proximal seed
          </button>
          <button
            onClick={() => placeSeed('end')}
            className={`flex items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-[11.5px] ${S.pickMode === 'end' ? 'border-[#ff5a4a] bg-[#3a2a2a] text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'}`}
            data-vessel-seed-end
          >
            <CircleDot size={12} className="text-[#ff5a4a]" /> Distal seed
          </button>
        </div>
        <p className="mt-1.5 text-[10.5px] leading-4 text-gray-500">
          Click a button, then click the vessel in the 3D view. Seeds are optional — with none, the two ends of the segmented
          vessel are used automatically.
        </p>
        <button
          onClick={() => S.setPickMode(S.pickMode === 'branch' ? 'none' : 'branch')}
          disabled={!cl}
          className={`mt-1.5 flex w-full items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-[11.5px] ${S.pickMode === 'branch' ? 'border-[#ffd633] bg-[#3a3318] text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'} disabled:opacity-40`}
          data-vessel-branch-pick
          title="Trace the centreline into a branch (e.g. the other iliac) by clicking its end in the 3D view"
        >
          <GitBranch size={12} className="text-[#ffd633]" /> Trace into a branch
        </button>
        <div className="mt-1.5 flex gap-1.5">
          <button
            onClick={() => {
              if (!seg) return;
              const s = suggestSeeds(seg);
              if (s) {
                S.setSeeds({ start: s.start, end: s.end });
                toast('Automatic seeds placed at both ends of the vessel.', 'info');
              }
            }}
            disabled={!seg}
            className="flex flex-1 items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11px] hover:bg-[#4a5260] disabled:opacity-40"
          >
            <Sparkles size={11} /> Auto seeds
          </button>
          <button
            onClick={() => S.setSeeds({ start: null, end: null })}
            className="rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11px] hover:bg-[#4a5260]"
          >
            Clear
          </button>
        </div>
      </div>

      <button
        onClick={onRun}
        disabled={!seg || S.clBusy}
        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12.5px] text-white hover:bg-[#5a9dff] disabled:opacity-40"
        data-vessel-centreline
      >
        {S.clBusy ? <Loader2 size={13} className="animate-spin" /> : <GitBranch size={13} />} Detect centreline
      </button>
      {S.clBusy && progress > 0 && (
        <div className="mt-1 h-1 overflow-hidden rounded bg-[#2a2f37]">
          <div className="h-full bg-[#4cd964] transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
        </div>
      )}
      {S.clError && <div className="mt-2 rounded-sm border border-[#5a2a2a] bg-[#3a1e1e] px-2 py-1 text-[11px] text-[#ff9d8f]">{S.clError}</div>}

      {cl && (
        <div className={`${cardCls} mt-3 p-2.5`}>
          <div className={label}>Centreline</div>
          <div className="mt-1">
            <Row k="length" v={cl.length.toFixed(1)} unit="mm" strong />
            <Row k="points" v={cl.pts.length} />
            <Row k="tortuosity index" v={tort ? tort.ratio.toFixed(3) : '—'} />
            <Row k="worst local angulation" v={tort ? `${tort.maxTurn.toFixed(0)}°` : '—'} />
            <Row k="diameter range" v={`${Math.min(...cl.pts.map((p) => p.dEq)).toFixed(1)} – ${Math.max(...cl.pts.map((p) => p.dEq)).toFixed(1)}`} unit="mm" />
            <Row k="computation" v={`${cl.ms} ms`} />
            <Row k="start" v={fmtPt(cl.pts[0]?.mm)} />
            <Row k="end" v={fmtPt(cl.pts[cl.pts.length - 1]?.mm)} />
          </div>
          <p className="mt-1.5 text-[10.5px] leading-4 text-gray-500">
            Distance-transform ridge, recentred on the lumen's centre of mass and resampled every 2 mm. Tortuosity = path
            length ÷ straight distance.
          </p>
        </div>
      )}

      {cl && (
        <>
          <button
            onClick={onBranches}
            disabled={S.branchesBusy}
            className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-sm border border-[#ff8b3d] bg-[#ff8b3d]/20 px-3 py-1.5 text-[12.5px] text-[#ffcf9e] hover:bg-[#ff8b3d]/30 disabled:opacity-40"
            data-vessel-branches
          >
            {S.branchesBusy ? <Loader2 size={13} className="animate-spin" /> : <GitFork size={13} />} Detect side branches
          </button>
          {S.branches.length > 0 && (
            <div className={`${cardCls} mt-2 overflow-hidden`}>
              <div className="flex items-center justify-between border-b border-[#333a44] px-2 py-1">
                <span className={label}>branches ({S.branches.length})</span>
                <label className="flex items-center gap-1 text-[10.5px] text-gray-400">
                  <input type="checkbox" checked={branchCpr} onChange={(e) => setBranchCpr(e.target.checked)} className="accent-[#3d8bfd]" />
                  mark CPR
                </label>
              </div>
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-gray-500">
                    <th className="px-1.5 py-0.5 text-left font-normal">#</th>
                    <th className="text-left font-normal">branch</th>
                    <th className="text-right font-normal">clock</th>
                    <th className="text-right font-normal">Ø</th>
                    <th className="px-1.5 text-right font-normal">height</th>
                  </tr>
                </thead>
                <tbody>
                  {S.branches.map((b) => (
                    <tr
                      key={b.id}
                      onClick={() => {
                        S.selectBranch(S.selectedBranch === b.id ? null : b.id);
                        S.setTab('analyse');
                      }}
                      className={`cursor-pointer border-t border-[#262c35] hover:bg-[#242b34] ${S.selectedBranch === b.id ? 'bg-[#25303d]' : ''}`}
                      data-vessel-branch={b.id}
                    >
                      <td className="px-1.5 py-1 text-gray-500">{b.id}</td>
                      <td className="py-1 pr-1">
                        <input
                          value={b.name}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => S.renameBranch(b.id, e.target.value)}
                          className="w-full bg-transparent text-[11px] text-gray-200 outline-none focus:border-b focus:border-[#3d8bfd]"
                          aria-label={`Branch ${b.id} name`}
                        />
                      </td>
                      <td className="text-right tabular-nums text-gray-200">{clockLabel(b.clock)} h</td>
                      <td className="text-right tabular-nums text-gray-200">{b.diameter.toFixed(1)}</td>
                      <td className="px-1.5 text-right tabular-nums text-gray-400">{b.ostiumArc.toFixed(0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="border-t border-[#333a44] px-2 py-1 text-[10px] leading-3.5 text-gray-500">
                Clock seen from the feet: 12 = anterior, 3 = patient left, 6 = posterior. Height = arc from the proximal end.
                Names are editable — renal / SMA / coeliac / iliac detection is heuristic.
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function fmtPt(p?: [number, number, number]): string {
  if (!p) return '—';
  return p.map((v) => v.toFixed(0)).join(', ');
}
