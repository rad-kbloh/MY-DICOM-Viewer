/**
 * Segmentation panel — threshold, wall, components. Everything re-runs the pipeline.
 */
import { useState } from 'react';
import { ChevronDown, Loader2, Play, Sparkles } from 'lucide-react';
import { useVessel } from '../session';
import { DEFAULT_SEG } from '../segmentation';
import type { SegSettings } from '../types';
import { cardCls, inputCls, label, clamp } from '../ui';
import { Row } from './bits';

function Slider({ text, value, min, max, step, onChange, fmt }: { text: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; fmt?: (v: number) => string }) {
  return (
    <label className="mb-2 block">
      <span className="mb-0.5 flex justify-between text-[11px] text-gray-400">
        <span>{text}</span>
        <span className="tabular-nums text-gray-100">{fmt ? fmt(value) : value}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} className="w-full accent-[#3d8bfd]" />
    </label>
  );
}

export default function SegmentationPanel({ onRun, onDemo }: { onRun: () => void; onDemo: () => void }) {
  const S = useVessel();
  const [advanced, setAdvanced] = useState(false);
  const settings = S.settings;
  const seg = S.seg;
  const patch = (p: Partial<SegSettings>) => S.setSettings(p);

  return (
    <div className="p-3">
      <div className="flex items-center gap-2">
        <button onClick={onRun} disabled={!S.vol} className="flex flex-1 items-center justify-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12.5px] text-white hover:bg-[#5a9dff] disabled:opacity-40" data-vessel-segment>
          <Sparkles size={14} /> Run automatic segmentation
        </button>
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-gray-500">
        Threshold → connected components → wall ring → distance transform. Vessels brighter than the threshold that are
        connected to the largest component are kept; the wall ring captures thrombus and calcified plaque so that the
        outer diameter can be measured.
      </p>

      <div className={`${cardCls} mt-3 p-2.5`}>
        <div className={label}>Threshold</div>
        <label className="mt-1 flex cursor-pointer items-center gap-2 text-[12px]">
          <input type="checkbox" checked={settings.autoThreshold} onChange={(e) => patch({ autoThreshold: e.target.checked })} className="accent-[#3d8bfd]" />
          Automatic (Otsu over the contrast pool)
        </label>
        {!settings.autoThreshold && (
          <div className="mt-2">
            <Slider text="HU threshold" value={settings.threshold} min={80} max={600} step={5} onChange={(v) => patch({ threshold: v })} fmt={(v) => `${v} HU`} />
          </div>
        )}
        {seg && (
          <Row k="threshold used" v={`${seg.threshold} HU`} strong />
        )}
      </div>

      <div className={`${cardCls} mt-2 p-2.5`}>
        <div className={label}>Vessel selection</div>
        <div className="mt-1.5 grid grid-cols-2 gap-1.5">
          {(
            [
              ['largest', 'Largest component'],
              ['all', 'All above minimum'],
              ['seed', 'Component at seed'],
            ] as const
          ).map(([id, text]) => (
            <button
              key={id}
              onClick={() => patch({ componentMode: id })}
              className={`rounded-sm border px-1.5 py-1 text-[11px] ${settings.componentMode === id ? 'border-[#3d8bfd] bg-[#3d8bfd]/25 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'}`}
            >
              {text}
            </button>
          ))}
        </div>
        <Slider text="Minimum component" value={settings.minComponentMl} min={0} max={120} step={1} onChange={(v) => patch({ minComponentMl: v })} fmt={(v) => `${v} mL`} />
      </div>

      <button onClick={() => setAdvanced((a) => !a)} className="mt-2 flex w-full items-center gap-1 text-[11px] text-gray-400 hover:text-white">
        <ChevronDown size={12} className={`transition-transform ${advanced ? '' : '-rotate-90'}`} /> Advanced
      </button>
      {advanced && (
        <div className={`${cardCls} mt-1 p-2.5`}>
          <Slider text="Gaussian smoothing" value={settings.blurMm} min={0} max={2} step={0.1} onChange={(v) => patch({ blurMm: v })} fmt={(v) => `${v.toFixed(1)} mm`} />
          <Slider
            text="Gap closing (plaque bridging)"
            value={settings.fillGapsMm}
            min={0}
            max={3}
            step={0.1}
            onChange={(v) => patch({ fillGapsMm: v })}
            fmt={(v) => (v === 0 ? 'off' : `${v.toFixed(1)} mm`)}
          />
          <Slider text="Wall ring (thrombus / plaque)" value={settings.wallMm} min={0} max={6} step={0.1} onChange={(v) => patch({ wallMm: v })} fmt={(v) => (v === 0 ? 'off' : `${v.toFixed(1)} mm`)} />
          <Slider
            text="Bone cap (exclude above)"
            value={settings.boneCap}
            min={0}
            max={1500}
            step={10}
            onChange={(v) => patch({ boneCap: v })}
            fmt={(v) => (v === 0 ? 'off' : `${v} HU`)}
          />
          <div className="mt-1 flex items-center justify-between text-[11px] text-gray-400">
            <span>Decimation</span>
            <span className="text-gray-200">{seg ? `×${seg.decim}` : 'auto'}</span>
          </div>
          <button onClick={() => S.setSettings({ ...DEFAULT_SEG })} className="mt-2 w-full rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11px] hover:bg-[#4a5260]">
            Reset to defaults
          </button>
        </div>
      )}

      {seg && (
        <div className={`${cardCls} mt-3 p-2.5`}>
          <div className={label}>Result</div>
          <div className="mt-1">
            <Row k="lumen volume" v={seg.stats.lumenMl.toFixed(1)} unit="mL" strong />
            <Row k="wall volume" v={seg.stats.wallMl.toFixed(1)} unit="mL" />
            <Row k="vessel components" v={`${seg.components.filter((c) => c.kept).length} kept / ${seg.components.length} total`} />
            <Row k="grid" v={`${seg.dims.cols}×${seg.dims.rows}×${seg.dims.depth}`} />
            <Row k="spacing" v={`${seg.dims.sx.toFixed(2)}×${seg.dims.sy.toFixed(2)}×${seg.dims.sz.toFixed(2)}`} unit="mm" />
            <Row k="computation" v={`${seg.stats.ms} ms`} />
          </div>
          {seg.components.length > 1 && (
            <div className="mt-2 max-h-[150px] overflow-y-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-gray-500">
                    <th className="text-left font-normal">#</th>
                    <th className="text-right font-normal">volume</th>
                    <th className="text-right font-normal">kept</th>
                  </tr>
                </thead>
                <tbody>
                  {seg.components.slice(0, 12).map((c, i) => (
                    <tr key={c.label} className={c.kept ? 'text-white' : 'text-gray-500'}>
                      <td>{i + 1}</td>
                      <td className="text-right tabular-nums">{c.ml.toFixed(1)} mL</td>
                      <td className="text-right">{c.kept ? '✓' : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {!S.vol && (
        <button onClick={onDemo} className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-3 py-1.5 text-[12.5px] hover:bg-[#4a5260]">
          <Play size={13} /> Load the synthetic CTA to try it
        </button>
      )}
      {S.segStale && (
        <div className="mt-2 flex items-center gap-1.5 rounded-sm border border-[#5a4a1a] bg-[#3a3118] px-2 py-1 text-[11px] text-[#ffe08a]">
          <Loader2 size={11} /> Settings changed — segment again to apply.
        </div>
      )}
    </div>
  );
}

export { Slider, clamp, inputCls };
