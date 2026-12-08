/**
 * Report panel — preview, print-ready HTML export, JSON export, STL export.
 */
import { useMemo } from 'react';
import { AlertTriangle, Download, FileJson, FileText, Printer } from 'lucide-react';
import { useVessel } from '../session';
import { VESSEL_DISCLAIMER } from '../types';
import { clockLabel } from '../geometry';
import { cardCls, label } from '../ui';
import { Row, Grade } from './bits';

export default function ReportPanel({ onExport, onStl }: { onExport: (mode: 'html' | 'json') => void; onStl: (surface: 'lumen' | 'outer') => void }) {
  const S = useVessel();
  const cl = S.cl;
  const a = S.analysis;
  const plan = S.analysis?.plan ?? null;
  const patient = S.patient ?? S.vol?.patient ?? null;
  const series = S.vol;
  const ready = !!(cl && a);

  const shortSummary = useMemo(() => {
    if (!a || !cl) return null;
    return [
      ['Centerline', `${cl.length.toFixed(0)} mm`],
      ['Maximum diameter', `${a.maxDiameter.d.toFixed(1)} mm at ${a.maxDiameter.arc.toFixed(0)} mm`],
      ['Tortuosity', a.tortuosity.toFixed(3)],
      ['Bifurcation angle', `${a.bifurcationAngle.toFixed(0)}°`],
      ['Proximal device', plan?.proximal ? `Ø${plan.proximal.diameter} × ${plan.proximal.length} mm` : '—'],
      ['Limbs', plan?.limbs.map((l) => (l.device ? `${l.side} Ø${l.device.diameter}×${l.device.length}` : `${l.side} —`)).join(' · ') ?? '—'],
    ] as Array<[string, string]>;
  }, [a, cl, plan]);

  return (
    <div className="p-3">
      <div className="flex items-center justify-between">
        <span className={label}>report</span>
        <span className="text-[10.5px] text-gray-500">{S.mode.toUpperCase()} · {ready ? 'ready' : 'incomplete'}</span>
      </div>

      {!ready && (
        <div className="mt-2 rounded-sm border border-[#3d4a5a] bg-[#1e2833] px-2 py-1.5 text-[11.5px] leading-4 text-[#a8c7e8]">
          Trace a centreline to populate the report. The export is a self-contained HTML document with the diagrams embedded
          as inline SVG — printable and shareable.
        </div>
      )}

      <div className={`${cardCls} mt-2 p-2.5`}>
        <div className={label}>patient / series</div>
        <div className="mt-1">
          <Row k="name" v={patient?.name || '—'} />
          <Row k="ID" v={patient?.id || '—'} />
          <Row k="study" v={patient?.studyDesc || patient?.studyDate || '—'} />
          <Row k="series" v={series?.description || '—'} />
          <Row k="modality" v={series?.modality || '—'} />
          <Row k="spacing" v={series ? `${series.sx.toFixed(2)} × ${series.sy.toFixed(2)} × ${series.sz.toFixed(2)} mm` : '—'} />
          <Row k="source" v={series?.source === 'demo' ? 'synthetic CTA (demonstration)' : 'DICOM series'} />
        </div>
      </div>

      {shortSummary && (
        <div className={`${cardCls} mt-2 p-2.5`}>
          <div className={label}>findings</div>
          <div className="mt-1">
            {shortSummary.map(([k, v]) => (
              <Row key={k} k={k} v={v} />
            ))}
          </div>
        </div>
      )}

      {a && (
        <div className={`${cardCls} mt-2 p-2.5`}>
          <div className={label}>landing zones</div>
          <div className="mt-1 space-y-1">
            {a.zones.map((z) => (
              <div key={z.key} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate text-gray-300">{z.label}</span>
                <span className="shrink-0 tabular-nums text-gray-100">{z.dMin.toFixed(1)}–{z.dMax.toFixed(1)} mm</span>
                <Grade grade={z.calcGrade} pct={z.calcPct} kind="calc" />
                <Grade grade={z.softGrade} pct={z.softPct} kind="soft" />
              </div>
            ))}
          </div>
        </div>
      )}

      {S.branches.length > 0 && (
        <div className={`${cardCls} mt-2 p-2.5`}>
          <div className={label}>branches</div>
          <div className="mt-1 flex flex-wrap gap-1">
            {S.branches.map((b) => (
              <span key={b.id} className="rounded-full border border-[#3a414c] bg-[#232a33] px-1.5 py-[1px] text-[10.5px] text-gray-300">
                {b.name} · {clockLabel(b.clock)} h · Ø{b.diameter.toFixed(1)}
              </span>
            ))}
          </div>
        </div>
      )}

      {plan && plan.warnings.length > 0 && (
        <div className="mt-2 space-y-1">
          {plan.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-1.5 rounded-sm border border-[#5a4a1a] bg-[#332b16] px-2 py-1 text-[11px] leading-4 text-[#ffe08a]">
              <AlertTriangle size={12} className="mt-[1px] shrink-0" />
              {w}
            </div>
          ))}
        </div>
      )}

      <div className="mt-3 grid grid-cols-2 gap-1.5">
        <button
          onClick={() => onExport('html')}
          disabled={!ready}
          className="col-span-2 flex items-center justify-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12.5px] text-white hover:bg-[#5a9dff] disabled:opacity-40"
          data-vessel-export-report
        >
          <FileText size={13} /> Export interactive HTML report
        </button>
        <button onClick={() => onExport('json')} disabled={!ready} className="flex items-center justify-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1.5 text-[11.5px] hover:bg-[#4a5260] disabled:opacity-40">
          <FileJson size={12} /> JSON
        </button>
        <button onClick={() => window.print()} disabled={!ready} className="flex items-center justify-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1.5 text-[11.5px] hover:bg-[#4a5260] disabled:opacity-40">
          <Printer size={12} /> Print
        </button>
        <button
          onClick={() => onStl('outer')}
          disabled={!S.seg}
          className="flex items-center justify-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1.5 text-[11.5px] hover:bg-[#4a5260] disabled:opacity-40"
          data-vessel-stl
        >
          <Download size={12} /> STL outer
        </button>
        <button onClick={() => onStl('lumen')} disabled={!S.seg} className="flex items-center justify-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1.5 text-[11.5px] hover:bg-[#4a5260] disabled:opacity-40">
          <Download size={12} /> STL lumen
        </button>
      </div>

      <p className="mt-2.5 text-[10px] leading-4 text-gray-500">{VESSEL_DISCLAIMER}</p>
    </div>
  );
}
