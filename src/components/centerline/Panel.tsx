import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, Crosshair, Eye, EyeOff, Scissors, Trash2, Undo2 } from 'lucide-react';
import { sample, toMm, toPatient, toVoxel } from '../../viewer/centerline/geometry';
import { DEFAULT_TRACKING, type TrackingOptions } from '../../viewer/centerline/lumen';
import { findingColor, findingValue } from './Profile';
import type { Workspace } from './useCenterline';

function Group({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="group border-b border-[#3d444e]" open={open}>
      <summary className="flex cursor-pointer list-none items-center gap-1 py-1.5 pl-3 pr-1 text-[10.5px] font-semibold uppercase tracking-wider text-gray-400 hover:text-gray-200">
        <ChevronDown size={12} className="-rotate-90 group-open:rotate-0" />{title}
      </summary>
      <div className="px-3 pb-2.5">{children}</div>
    </details>
  );
}

function Row({ name, value }: { name: string; value: ReactNode }) {
  return (
    <div className="flex min-h-[21px] items-baseline justify-between gap-2 leading-[21px]">
      <span className="text-gray-400">{name}</span>
      <span className="text-right font-medium text-gray-100">{value ?? '—'}</span>
    </div>
  );
}
const action = 'inline-flex items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#363d47] px-1.5 py-1 text-[11px] text-gray-100 hover:bg-[#495263] disabled:opacity-40';
const small = 'shrink-0 rounded-sm p-1 text-gray-400 hover:bg-white/10 hover:text-white';
const mm = (d: number) => `${d.toFixed(1)} mm`;

function Branches({ ws }: { ws: Workspace }) {
  const { active, branches, mode } = ws;
  return (
    <Group title={`Branches (${branches.length})`}>
      <div className="space-y-1">
        {branches.map((b) => {
          const name = `Branch ${b.id}`;
          const count = b.findings.filter((f) => f.kind === 'Stenosis').length;
          return (
            <div key={b.id} className={`flex items-center rounded-sm border px-1 ${b === active ? 'border-[#3d8bfd] bg-[#3d8bfd]/15' : 'border-[#3c424b]'}`}>
              <button className="flex min-w-0 flex-1 items-center gap-2 py-1 pl-1 text-left" aria-pressed={active === b} onClick={() => ws.focus(b)}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: b.color, opacity: b.visible ? 1 : 0.3 }} />
                <span className="min-w-0">
                  <span className="block font-medium text-white">{name}</span>
                  <span className="block whitespace-nowrap text-[10.5px] text-gray-400">{mm(b.stats.length)} · Ø {mm(b.stats.mean)}{count > 0 ? ` · ${count} stenosis` : ''}</span>
                </span>
              </button>
              <button className={small} aria-label={`${b.visible ? 'Hide' : 'Show'} ${name}`} title="Toggle this path in the planes and 3D" onClick={() => ws.toggle(b)}>
                {b.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
              <button className={small} aria-label={`Delete ${name}`} title={`Delete ${name}`} onClick={() => ws.remove(b)}><Trash2 size={13} /></button>
            </div>
          );
        })}
      </div>
      {(active || ws.canUndo) && (
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[10.5px] text-gray-400">
          <span>{active?.stop}</span>
          {ws.canUndo && <button className="flex items-center gap-1 text-blue-300 hover:underline" onClick={ws.restore}><Undo2 size={11} />Undo</button>}
        </div>
      )}
      {mode !== 'navigate' || !active ? (
        <div className="mt-1 space-y-2 text-[11.5px] leading-relaxed text-gray-300">
          <p>{mode === 'end' ? 'Click the same vessel in any plane to trace from the selected seed to that point.' :
            'Use Seed to click inside a contrast-filled vessel in any plane. Tracking runs in both directions.'}</p>
          <Row name="Crosshair" value={`${Math.round(sample(ws.vol, ...toMm(ws.vol, ws.cursor)))} HU`} />
          {mode !== 'navigate' && <button className={`${action} w-full`} onClick={() => ws.pick(ws.cursor)}>
            <Crosshair size={13} /> {mode === 'seed' ? 'Seed' : 'End point'} at crosshair
          </button>}
        </div>
      ) : null}
    </Group>
  );
}

function Station({ ws }: { ws: Workspace }) {
  const { vol, free } = ws;
  const b = ws.active!, pt = ws.point!, m = pt.lumen;
  const voxel = toVoxel(vol, pt.p);
  const lps = toPatient(vol, pt.p);
  return (
    <Group title={free ? 'Selected vessel station' : 'At the crosshair on the vessel'}>
      {free && (
        <button onClick={() => ws.seek(pt.s)} className={`${action} mb-1 w-full`}>
          <Crosshair size={12} /> Return crosshair to branch
        </button>
      )}
      <Row name="Position" value={`${pt.s.toFixed(1)} / ${mm(b.stats.length)}`} />
      <Row name="Diameter (equiv.)" value={m ? mm(m.diameter) : 'Not measurable'} />
      <Row name="Min × max diameter" value={m && `${m.min.toFixed(1)} × ${mm(m.max)}`} />
      <Row name="Lumen area" value={m && `${Math.round(m.area)} mm²`} />
      <Row name="Reference Ø (local)" value={pt.reference && mm(pt.reference)} />
      <Row name="Mean HU" value={m && Math.round(m.hu)} />
      <Row name="Bend radius" value={pt.curvature > 1e-5 ? mm(1 / pt.curvature) : 'Straight'} />
      <Row name="Voxel" value={[voxel.i, voxel.j, voxel.k].map(Math.round).join(', ')} />
      <Row name="Patient (LPS)" value={lps.map((x) => x.toFixed(1)).join(', ')} />
      <input aria-label="Position along centerline" type="range" className="mt-1.5 block w-full cursor-pointer accent-[#3d8bfd]" min={0} max={b.stats.length}
        step="any" value={pt.s} onChange={(e) => ws.seek(+e.target.value)} />
      <div className="mt-1 flex items-center text-[10.5px] text-gray-400"><ArrowLeft size={11} /><ArrowRight size={11} className="mr-1" />keys move 1 mm (Shift 10 mm)</div>
      <div className="mt-1.5 flex gap-1.5">
        <button className={`${action} flex-1`} disabled={pt.s === 0 || b.stats.length - pt.s < 3} onClick={() => ws.trim('before')}><Scissors size={12} /> Trim before</button>
        <button className={`${action} flex-1`} disabled={pt.s === b.stats.length || pt.s < 3} onClick={() => ws.trim('after')}>Trim after <Scissors size={12} /></button>
      </div>
    </Group>
  );
}

function Measurements({ ws }: { ws: Workspace }) {
  const { stats: a, findings, points } = ws.active!;
  return (
    <>
      <Group title="Measurements — whole branch">
        <Row name="Length" value={mm(a.length)} />
        <Row name="Straight distance" value={mm(a.straight)} />
        <Row name="Tortuosity (length / distance)" value={a.tortuosity?.toFixed(2)} />
        <Row name="Mean / max curvature" value={`${a.meanCurvature.toFixed(3)} / ${a.maxCurvature.toFixed(3)} mm⁻¹`} />
        <Row name="Ø mean" value={mm(a.mean)} />
        <Row name="Ø minimum" value={<button className="hover:underline" onClick={() => ws.seek(a.minAt)}>{mm(a.min)} @ {a.minAt.toFixed(1)}</button>} />
        <Row name="Ø maximum" value={<button className="hover:underline" onClick={() => ws.seek(a.maxAt)}>{mm(a.max)} @ {a.maxAt.toFixed(1)}</button>} />
        <Row name="Smallest lumen area" value={`${Math.round(a.minArea)} mm²`} />
        <Row name="Lumen volume" value={`${a.volumeMl.toFixed(2)} mL`} />
        <Row name="Mean HU in lumen" value={Math.round(a.meanHU)} />
        <Row name="Not measurable" value={mm(a.missing)} />
      </Group>
      <Group title={`Findings (${findings.length})`}>
        <div className="space-y-1">
          {findings.map((f) => {
            const pt = points[f.index];
            return (
              <button className="block w-full rounded-sm border border-[#3c424b] px-2 py-1 text-left hover:bg-white/5" key={f.index} onClick={() => ws.seek(pt.s)}>
                <span className="float-right text-gray-400">@ {mm(pt.s)}</span>
                <span className="font-semibold" style={{ color: findingColor(f) }}>{f.kind} {findingValue(f)}</span>
                <span className="block text-[11px] text-gray-400">Ø {mm(pt.lumen!.diameter)} · reference {mm(pt.reference!)}</span>
              </button>
            );
          })}
        </div>
        {!findings.length && <p className="text-gray-300">No diameter changes flagged.</p>}
        <p className="mt-1 text-[10.5px] text-gray-400">Estimated changes vs. the local median: ≥30% narrowing or ≥1.5× dilation. Verify against the source images.</p>
      </Group>
    </>
  );
}

function Settings({ ws }: { ws: Workspace }) {
  const { options, setOptions, active } = ws;
  const slider = (key: keyof TrackingOptions, text: string, min: number, max: number, step: number) => (
    <label className="mb-3 block">
      <Row name={text} value={`${options[key]} ${key === 'maxDiameter' ? 'mm' : 'HU'}`} />
      <input type="range" className="block w-full accent-[#3d8bfd]" aria-label={text} min={min} max={max} step={step} value={options[key]}
        onChange={(e) => setOptions({ ...options, [key]: +e.target.value })} />
    </label>
  );
  return (
    <Group title="Tracking limits" open={!active}>
      {slider('minHU', 'Minimum lumen', 50, Math.min(500, options.maxHU - 10), 5)}
      {slider('maxHU', 'Maximum lumen', Math.max(200, options.minHU + 10), 1500, 5)}
      {slider('maxDiameter', 'Maximum diameter', 4, 100, 1)}
      <p className="mb-2 text-[11px] text-gray-400">Limits apply to the next seed or Re-track. High-density bone and calcification can mislead tracking.</p>
      <div className="flex gap-2">
        <button className={action} onClick={() => setOptions(DEFAULT_TRACKING)}>Defaults</button>
        {active?.end && <button className={action} onClick={() => ws.retrack(true)}>Clear end · track both ways</button>}
      </div>
    </Group>
  );
}

export default function Panel({ ws }: { ws: Workspace }) {
  return (
    <aside aria-label="Centerline measurements" className="touch-panel z-10 w-[282px] max-w-[95vw] shrink-0 overflow-y-auto border-l border-black bg-[#23272e] text-[12px] tabular-nums max-[979px]:absolute max-[979px]:inset-y-0 max-[979px]:right-0 max-[979px]:shadow-2xl">
      <Branches ws={ws} />
      {ws.active && <><Station ws={ws} /><Measurements ws={ws} /></>}
      <Settings ws={ws} />
      <div className="space-y-2 p-3 text-[11px] leading-relaxed text-gray-400">
        <p><b className="text-gray-200">Navigate</b> · Drag the crosshair or click a path. Wheel scrolls slices, Shift+drag pans and right drag zooms. Double-click to maximise.</p>
        <p><b className="text-gray-200">Seed</b> adds a branch. <b className="text-gray-200">End point</b> replaces the selected path with a trace from its seed to your click.</p>
        <p>Scrub the diameter graph or CPR to review the branch. The graph shows the min–max range and a dashed local reference.</p>
        {ws.example && <p>Sample CT · The initial branches were traced from example clicks on the synthetic phantom.</p>}
        <p className="font-medium text-gray-300">Research only · Not for diagnostic use.</p>
      </div>
    </aside>
  );
}
