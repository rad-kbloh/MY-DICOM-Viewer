import { useMemo, useState } from 'react';
import { Blend, Layers, Minus, Trash2, Ruler, Wand2 } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import { PALETTE_NAMES } from '../viewer/palettes';
import { detectNuclear, seriesQuant } from '../dicom/pet';
import type { Series } from '../dicom/types';
import { Btn, Dialog, Toggle } from './ui';

type Mode = 'fusion' | 'subtract';

const isNuclear = (s: Series | null | undefined) => !!s && detectNuclear(s).kind !== '';

export default function FusionDialog() {
  const close = () => useStore.getState().openDialog(null);
  const mode: Mode = useStore((s) => (s.ui.dialogPayload === 'subtract' ? 'subtract' : 'fusion'));
  const studies = useStore((s) => s.studies);
  const vp = useStore((s) => s.viewports[s.activeId]);
  const activeId = useStore((s) => s.activeId);
  const setFusion = useStore((s) => s.setFusion);
  const setSubtract = useStore((s) => s.setSubtract);
  const setFusionPanels = useStore((s) => s.setFusionPanels);

  const all = useMemo(() => studies.flatMap((st) => st.series), [studies]);
  const current = vp?.seriesUid ?? null;
  const currentSeries = findSeries(studies, current);
  const others = all.filter((se) => se.uid !== current);
  // PET / SPECT first: that is what a PET-CT fusion needs, and it is what the
  // automatic choice picks when the series on screen is a CT.
  const nuclear = others.filter(isNuclear);
  const ordered = [...nuclear, ...others.filter((se) => !isNuclear(se))];
  const activeCfg = mode === 'fusion' ? vp?.fusion : vp?.subtract ? { seriesUid: vp.subtract.seriesUid } : null;

  const [sel, setSel] = useState<string>(activeCfg?.seriesUid ?? ordered.find((s) => isNuclear(s))?.uid ?? ordered[0]?.uid ?? '');
  const selSeries = findSeries(studies, sel);
  const selIdx = selSeries ? selSeries.images.length : 0;
  const quant = useMemo(() => (selSeries && isNuclear(selSeries) ? seriesQuant(selSeries) : null), [selSeries?.uid]);

  const [palette, setPalette] = useState(vp?.fusion?.palette ?? (quant?.needsSuv ? 'hotiron' : 'pet'));
  const [opacity, setOpacity] = useState(vp?.fusion?.opacity ?? 0.55);
  const [wc, setWc] = useState<number>(() => vp?.fusion?.wc ?? (quant?.needsSuv ? 2.5 : defaultWc(selSeries)));
  const [ww, setWw] = useState<number>(() => vp?.fusion?.ww ?? (quant?.needsSuv ? 5 : defaultWw(selSeries)));

  const clear = () => (mode === 'fusion' ? setFusion(activeId, null) : setSubtract(activeId, null));

  const label = 'text-[11.5px] text-gray-400';
  const selCls = 'mt-0.5 h-[27px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12.5px] text-gray-100 outline-none focus:border-[#3d8bfd]';
  const active = !!activeCfg;
  const unit = quant?.needsSuv && quant.suv ? quant.suv.label : quant ? quant.info.unit || 'rel.' : '';

  /** pick a series and apply its own scale (SUV for Bq/ml PET, counts otherwise) */
  const choose = (uid: string) => {
    setSel(uid);
    const se = findSeries(studies, uid);
    const q = se && isNuclear(se) ? seriesQuant(se) : null;
    // Bq/ml PET arrives in enormous stored numbers; the clinical default is SUV 2.5 / 5
    const c = q?.needsSuv ? 2.5 : defaultWc(se);
    const w = q?.needsSuv ? 5 : defaultWw(se);
    setWc(c);
    setWw(w);
    if (q?.needsSuv) setPalette((p) => (p === 'pet' ? 'hotiron' : p));
    if (mode === 'fusion') setFusion(activeId, { seriesUid: uid, palette: q?.needsSuv && palette === 'pet' ? 'hotiron' : palette, opacity, wc: c, ww: w });
    else setSubtract(activeId, uid);
  };

  return (
    <Dialog
      title={mode === 'fusion' ? 'Fusion — PET/CT overlay' : 'Subtraction — non-contrast vs contrast'}
      onClose={close}
      width={560}
      footer={
        <>
          <Btn onClick={clear} disabled={!active}>
            <span className="flex items-center gap-1.5">
              <Trash2 size={13} /> Clear
            </span>
          </Btn>
          <Btn primary onClick={close}>
            Done
          </Btn>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex gap-2">
          <button
            onClick={() => useStore.getState().openDialog('fusion')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-[12.5px] ${
              mode === 'fusion' ? 'border-[#3d8bfd] bg-[#3d8bfd]/20 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'
            }`}
          >
            <Blend size={14} /> Fusion
          </button>
          <button
            onClick={() => useStore.getState().openDialog('fusion', 'subtract')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-[12.5px] ${
              mode === 'subtract' ? 'border-[#3d8bfd] bg-[#3d8bfd]/20 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'
            }`}
          >
            <Minus size={14} /> Subtraction
          </button>
        </div>

        <p className="text-[11.5px] leading-snug text-gray-400">
          {mode === 'fusion' ? (
            <>
              The selected series is colour-washed over the image on screen. <b className="text-gray-200">PET</b> and{' '}
              <b className="text-gray-200">SPECT</b> series are detected automatically and listed first; low uptake stays transparent so the
              anatomy remains visible underneath.
            </>
          ) : (
            <>
              The displayed image minus the selected (non-contrast) series, in HU. Enhancement shows as <b className="text-gray-200">bright</b> —
              use a narrow window (e.g. WC 0 / WW 200) to expose small enhancing lesions. Both series are mapped into patient space first,
              so differing matrix sizes are handled.
            </>
          )}
        </p>

        <div>
          <div className={label}>Second series ({others.length} available{nuclear.length ? `, ${nuclear.length} PET/SPECT` : ''})</div>
          <select className={selCls} value={sel} disabled={!others.length} onChange={(e) => choose(e.target.value)}>
            {!others.length && <option value="">— load a second series first —</option>}
            {ordered.map((se) => (
              <option key={se.uid} value={se.uid}>
                {isNuclear(se) ? '◆ ' : ''}
                {se.modality || '??'} · {se.description || 'Series'} · {se.images.length} img
              </option>
            ))}
          </select>
          {selSeries && (
            <div className="mt-1 space-y-0.5 text-[10.5px] text-gray-500">
              <div>
                {selSeries.modality} — {selSeries.description || 'no description'} · {selIdx} image(s)
                {selSeries.frameOfReference && vp && findSeries(studies, vp.seriesUid ?? null)?.frameOfReference === selSeries.frameOfReference
                  ? ' · same frame of reference'
                  : ' · different frame of reference — mapped geometrically'}
              </div>
              {quant && <NuclearBadges quant={quant} />}
            </div>
          )}
        </div>

        {mode === 'fusion' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <label className={label}>
                Colour palette
                <select
                  className={selCls}
                  value={palette}
                  onChange={(e) => {
                    setPalette(e.target.value);
                    if (sel) apply2(sel, e.target.value, opacity, wc, ww);
                  }}
                >
                  {PALETTE_NAMES.filter((p) => p.id !== 'gray').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Opacity: {Math.round(opacity * 100)}%
                <input
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={opacity}
                  onChange={(e) => {
                    const v = +e.target.value;
                    setOpacity(v);
                    if (sel) apply2(sel, palette, v, wc, ww);
                  }}
                  className="mt-2 w-full accent-[#3d8bfd]"
                />
              </label>
              <label className={label}>
                Overlay WC {unit && <span className="text-[10px] text-gray-500">({unit})</span>}
                <input
                  type="number"
                  step={quant?.needsSuv ? 0.1 : 1}
                  className={selCls}
                  value={quant?.needsSuv ? +wc.toFixed(2) : wc}
                  onChange={(e) => {
                    const v = +e.target.value;
                    setWc(v);
                    if (sel) apply2(sel, palette, opacity, v, ww);
                  }}
                />
              </label>
              <label className={label}>
                Overlay WW {unit && <span className="text-[10px] text-gray-500">({unit})</span>}
                <input
                  type="number"
                  step={quant?.needsSuv ? 0.1 : 1}
                  className={selCls}
                  value={quant?.needsSuv ? +ww.toFixed(2) : ww}
                  onChange={(e) => {
                    const v = Math.max(1e-3, +e.target.value);
                    setWw(v);
                    if (sel) apply2(sel, palette, opacity, wc, v);
                  }}
                />
              </label>
            </div>

            <div className="rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-1">
              <Toggle checked={vp?.fusionScale ?? true} onChange={(v) => setFusionPanels(activeId, { fusionScale: v })} label="Show the PET colour scale (LUT bar) in the viewport" />
              <Toggle
                checked={vp?.fusionLinkWL ?? true}
                onChange={(v) => setFusionPanels(activeId, { fusionLinkWL: v })}
                label="Follow WC / WW when the PET series itself is windowed"
              />
              <div className="pb-1 text-[10.5px] leading-snug text-gray-500">
                With the follow switch on, adjusting the window on the opened PET scan updates this overlay live — in the same units.
              </div>
            </div>

            {quant?.needsSuv && quant.suv && (
              <div className="flex items-start gap-2 rounded-sm border border-[#3c434e] bg-[#232830] px-2.5 py-1.5 text-[11px] text-gray-400">
                <Wand2 size={14} className="mt-[1px] shrink-0 text-[#8cb8ff]" />
                <div>
                  <b className="text-gray-200">SUV scale detected</b> — adjusted {unit} from {fmt(quant.suv.factor)} Bq/ml, {quant.suv.weightG ? `${(quant.suv.weightG / 1000).toFixed(0)} kg` : 'weight unknown'},{' '}
                  {quant.suv.doseBq ? `${(quant.suv.doseBq / 1e6).toFixed(1)} MBq at scan start` : 'dose unknown'}.
                  {quant.suv.uptakeMin != null && ` Uptake time ${quant.suv.uptakeMin.toFixed(0)} min.`}
                  <div className="mt-0.5 text-[10.5px] text-gray-500">ROIs drawn on the fusion report SUVmean / SUVpeak / SUVmax.</div>
                </div>
              </div>
            )}
            {quant && !quant.needsSuv && (
              <div className="flex items-start gap-2 rounded-sm border border-[#4a4333] bg-[#2b2823] px-2.5 py-1.5 text-[11px] text-gray-400">
                <Ruler size={14} className="mt-[1px] shrink-0 text-[#d9b06a]" />
                <div>
                  <b className="text-gray-200">Relative scale only</b> — {quant.suv?.notes?.[0] ?? 'the header has no SUV factor'}. The colour bar
                  shows relative uptake and ROIs report stored values. Add the injected dose / patient weight in the header to get SUV.
                </div>
              </div>
            )}
          </>
        )}

        <div className="flex items-center gap-2 rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-1.5 text-[11.5px]">
          <Layers size={14} className="shrink-0 text-[#8cb8ff]" />
          <span className="text-gray-400">
            {mode === 'fusion' ? 'Fusion' : 'Subtraction'} is <b className={active ? 'text-emerald-400' : 'text-gray-500'}>{active ? 'ACTIVE' : 'off'}</b>
            {active && selSeries ? ` on ${selSeries.modality} · ${selSeries.description || 'series'}` : ''} — it applies to the active viewport only.
          </span>
        </div>

        {currentSeries && isNuclear(currentSeries) && mode === 'fusion' && (
          <p className="text-[11px] text-gray-500">
            The series on screen is itself {detectNuclear(currentSeries).kind === 'NM' ? 'a SPECT' : 'a PET'} series — the second series is
            blended over it, which is unusual but useful for PET-vs-PET comparisons.
          </p>
        )}
      </div>
    </Dialog>
  );

  function apply2(uid: string, pal: string, op: number, c: number, w: number) {
    setFusion(activeId, { seriesUid: uid, palette: pal, opacity: op, wc: c, ww: w });
  }
}

const fmt = (v: number) => (v < 0.01 ? v.toExponential(2) : v.toFixed(4));

function NuclearBadges({ quant }: { quant: ReturnType<typeof seriesQuant> }) {
  return (
    <div className="flex flex-wrap items-center gap-1 pt-0.5">
      <span className="rounded-sm bg-[#2f4a6b] px-1 py-[1px] text-[9.5px] font-semibold uppercase text-[#bcd9ff]">
        {quant.info.kind === 'NM' ? 'SPECT' : 'PET'} detected
      </span>
      {quant.info.unit && (
        <span className="rounded-sm bg-[#33404d] px-1 py-[1px] text-[9.5px] text-gray-300">stored {quant.info.unit}</span>
      )}
      {quant.needsSuv && quant.suv ? (
        <span className="rounded-sm bg-[#2c4a35] px-1 py-[1px] text-[9.5px] text-[#bfe8cb]">SUV available → {quant.suv.label}</span>
      ) : (
        <span className="rounded-sm bg-[#4a3f2c] px-1 py-[1px] text-[9.5px] text-[#e8d5a8]">relative (no SUV factor)</span>
      )}
    </div>
  );
}

function defaultWc(s: ReturnType<typeof findSeries>): number {
  const w = s?.images[0]?.inst.windows[0];
  return w ? w.wc : 0;
}
function defaultWw(s: ReturnType<typeof findSeries>): number {
  const w = s?.images[0]?.inst.windows[0];
  return w ? w.ww : 1000;
}
