/**
 * Stent plan panel — device table, manual overrides, plan diagram, warnings.
 */
import { useMemo } from 'react';
import { AlertTriangle, Download, RotateCcw } from 'lucide-react';
import { useVessel } from '../session';
import type { DeviceChoice, LandingZone, StentPlan } from '../types';
import { cardCls, label } from '../ui';
import { Row, Num } from './bits';

export default function StentPanel() {
  const S = useVessel();
  const analysis = S.analysis;
  const plan = S.getPlan();

  if (!analysis || !plan || !S.cl) {
    return (
      <div className="p-3 text-[11.5px] leading-5 text-gray-500">
        A stent plan needs a centreline and landing zones. Trace the centreline first — the plan is then generated
        automatically from the measured diameters (outer wall), the zone lengths and the branch positions.
      </div>
    );
  }

  return (
    <div className="p-3">
      <div className="flex items-center justify-between">
        <span className={label}>device plan</span>
        <span className="text-[10.5px] text-gray-500">{plan.notes[0] ?? ''}</span>
      </div>

      <div className={`${cardCls} mt-1 overflow-hidden`}>
        <table className="w-full text-[11.5px]">
          <thead className="bg-[#20262e] text-[10px] uppercase tracking-wide text-gray-500">
            <tr>
              <th className="px-2 py-1 text-left font-medium">position</th>
              <th className="px-2 py-1 text-right font-medium">measured Ø</th>
              <th className="px-2 py-1 text-right font-medium">need Ø</th>
              <th className="px-2 py-1 text-right font-medium">length</th>
              <th className="px-2 py-1 text-right font-medium">device</th>
            </tr>
          </thead>
          <tbody>
            <PlanRow text="Proximal" dev={plan.proximal} zone={analysis.zones.find((z) => z.key === 'proximal')} override={S.planOverride.proximal} onOverride={(o) => S.setPlanOverride('proximal', o)} />
            <PlanRow text="Distal" dev={plan.distal} zone={analysis.zones.find((z) => z.key === 'distal')} override={S.planOverride.distal} onOverride={(o) => S.setPlanOverride('distal', o)} />
            {plan.limbs.map((l) => (
              <PlanRow
                key={l.side}
                text={`${l.side} iliac limb`}
                dev={l.device}
                zone={analysis.zones.find((z) => z.key === (l.side === 'L' ? 'iliacL' : 'iliacR'))}
                override={l.side === 'L' ? S.planOverride.limbL : S.planOverride.limbR}
                onOverride={(o) => S.setPlanOverride(l.side === 'L' ? 'limbL' : 'limbR', o)}
              />
            ))}
          </tbody>
        </table>
      </div>

      <div className={`${cardCls} mt-2 p-2.5`}>
        <div className={label}>devices</div>
        <div className="mt-1">
          <Row k="proximal neck length" v={plan.neckLength.toFixed(1)} unit="mm" />
          <Row k="maximum pathology Ø" v={plan.maxDiameter.toFixed(1)} unit="mm" strong color="#ff9d8f" />
          <Row k="bifurcation angle" v={`${plan.bifurcationAngle.toFixed(0)}°`} />
          <Row k="oversizing (proximal)" v={plan.proximal ? `${plan.proximal.oversizePct.toFixed(0)} %` : '—'} />
        </div>
      </div>

      {plan.warnings.length > 0 && (
        <div className="mt-2 space-y-1">
          {plan.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5 rounded-sm border border-[#5a4a1a] bg-[#332b16] px-2 py-1 text-[11px] leading-4 text-[#ffe08a]">
              <AlertTriangle size={12} className="mt-[1px] shrink-0" />
              {w}
            </div>
          ))}
        </div>
      )}

      <div className={`${cardCls} mt-2 p-2`}>
        <div className="flex items-center justify-between">
          <span className={label}>plan diagram</span>
          <button onClick={() => S.clearPlanOverride()} className="flex items-center gap-1 text-[10px] text-gray-500 underline hover:text-white">
            <RotateCcw size={10} /> reset
          </button>
        </div>
        <PlanDiagram plan={plan} />
      </div>

      <p className="mt-2 text-[10.5px] leading-4 text-gray-500">
        Devices are chosen from a representative EVAR/TEVAR ladder (proximal 24–46 mm, limbs 10–24 mm, lengths 40–200 mm).
        The suggestion uses the outer-wall diameter with a 10–20 % oversize. Always confirm with the manufacturer's
        instructions for use — the plan is a planning aid, not an order.
      </p>
      <button onClick={() => S.setTab('report')} className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12.5px] text-white hover:bg-[#5a9dff]">
        <Download size={13} /> Build the report
      </button>
    </div>
  );
}

function PlanRow({
  text,
  dev,
  zone,
  override,
  onOverride,
}: {
  text: string;
  dev: DeviceChoice | null;
  zone: LandingZone | undefined;
  override?: { diameter?: number; length?: number };
  onOverride: (o: { diameter?: number; length?: number }) => void;
}) {
  const suspect = useMemo(() => (dev ? dev.needDiameter > dev.diameter + 1.5 : false), [dev]);
  return (
    <tr className="border-t border-[#262c35]">
      <td className="px-2 py-1 text-gray-200">
        {text}
        {zone && <div className="text-[9.5px] text-gray-500">{zone.dMin.toFixed(1)}–{zone.dMax.toFixed(1)} mm outer</div>}
      </td>
      <td className="px-2 py-1 text-right tabular-nums text-gray-300">{dev ? dev.needDiameter.toFixed(1) : '—'}</td>
      <td className="px-2 py-1 text-right">
        <div className="ml-auto w-[68px]">
          <Num value={override?.diameter ?? dev?.diameter ?? 0} min={6} max={46} step={1} suffix="mm" onChange={(v) => onOverride({ diameter: v })} />
        </div>
      </td>
      <td className="px-2 py-1 text-right">
        <div className="ml-auto w-[78px]">
          <Num value={override?.length ?? dev?.length ?? 0} min={20} max={220} step={5} suffix="mm" onChange={(v) => onOverride({ length: v })} />
        </div>
      </td>
      <td className="px-2 py-1 text-right">
        {dev ? (
          <span className={suspect ? 'text-[#ffb35a]' : 'text-white'}>
            Ø{override?.diameter ?? dev.diameter} × {(override?.length ?? dev.length)} mm
          </span>
        ) : (
          <span className="text-gray-500">no device</span>
        )}
      </td>
    </tr>
  );
}

/** simple to-scale diagram: centreline as an arc, zones and devices as bands */
function PlanDiagram({ plan }: { plan: StentPlan }) {
  const W = 380;
  const H = 150;
  const items: Array<{ text: string; d: number; l: number; y: number; color: string }> = [];
  if (plan.proximal) items.push({ text: `Ø${plan.proximal.diameter} × ${plan.proximal.length}`, d: plan.proximal.diameter, l: plan.proximal.length, y: 34, color: '#ff8b3d' });
  if (plan.distal) items.push({ text: `Ø${plan.distal.diameter} × ${plan.distal.length}`, d: plan.distal.diameter, l: plan.distal.length, y: 78, color: '#ffd633' });
  const lim = plan.limbs.find((l) => l.device);
  if (lim?.device) items.push({ text: `limb Ø${lim.device.diameter} × ${lim.device.length}`, d: lim.device.diameter, l: lim.device.length, y: 116, color: '#7fe3ff' });
  const maxD = Math.max(24, ...items.map((i) => i.d));
  const maxL = Math.max(100, ...items.map((i) => i.l));
  if (items.length === 0) {
    return <div className="p-4 text-center text-[11px] text-gray-500">no device selected</div>;
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-1 w-full">
      {/* axis */}
      <line x1={10} y1={H - 12} x2={W - 10} y2={H - 12} stroke="#3a414c" strokeWidth={1} />
      {items.map((it, i) => {
        const len = (it.l / maxL) * (W - 160);
        const ht = 6 + (it.d / maxD) * 16;
        const x = 20 + i * 6;
        return (
          <g key={i}>
            <rect x={x} y={it.y - ht / 2} width={len} height={ht} rx={ht / 2} fill={it.color} fillOpacity={0.25} stroke={it.color} strokeWidth={1} />
            <text x={x + len + 6} y={it.y + 4} fill="#c8d0da" fontSize={10} fontFamily="Arial">
              {it.text}
            </text>
          </g>
        );
      })}
      <text x={10} y={12} fill="#7c8797" fontSize={9} fontFamily="Arial">diameter-to-scale, lengths relative to the longest device</text>
    </svg>
  );
}
