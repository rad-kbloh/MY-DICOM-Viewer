import { useState } from 'react';
import { Blend, Layers, Minus, Trash2 } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import { PALETTE_NAMES } from '../viewer/palettes';
import { Btn, Dialog } from './ui';

type Mode = 'fusion' | 'subtract';

export default function FusionDialog() {
  const close = () => useStore.getState().openDialog(null);
  const mode: Mode = useStore((s) => s.ui.dialogPayload === 'subtract' ? 'subtract' : 'fusion');
  const studies = useStore((s) => s.studies);
  const vp = useStore((s) => s.viewports[s.activeId]);
  const activeId = useStore((s) => s.activeId);
  const setFusion = useStore((s) => s.setFusion);
  const setSubtract = useStore((s) => s.setSubtract);

  const all = studies.flatMap((st) => st.series);
  const current = vp?.seriesUid ?? null;
  const others = all.filter((se) => se.uid !== current);
  const activeCfg = mode === 'fusion' ? vp?.fusion : vp?.subtract ? { seriesUid: vp.subtract.seriesUid } : null;

  const [sel, setSel] = useState<string>(activeCfg?.seriesUid ?? others[0]?.uid ?? '');
  const selSeries = findSeries(studies, sel);
  const selIdx = selSeries ? selSeries.images.length : 0;

  const [palette, setPalette] = useState(vp?.fusion?.palette ?? 'pet');
  const [opacity, setOpacity] = useState(vp?.fusion?.opacity ?? 0.55);
  const [wc, setWc] = useState<number>(() => vp?.fusion?.wc ?? defaultWc(selSeries));
  const [ww, setWw] = useState<number>(() => vp?.fusion?.ww ?? defaultWw(selSeries));

  const clear = () => (mode === 'fusion' ? setFusion(activeId, null) : setSubtract(activeId, null));

  const label = 'text-[11.5px] text-gray-400';
  const selCls = 'mt-0.5 h-[27px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12.5px] text-gray-100 outline-none focus:border-[#3d8bfd]';
  const active = !!activeCfg;

  return (
    <Dialog
      title={mode === 'fusion' ? 'Fusion — PET/CT overlay' : 'Subtraction — non-contrast vs contrast'}
      onClose={close}
      width={540}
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
              The selected series is colour-washed over the image on screen. Pick the <b className="text-gray-200">PET</b> or SPECT
              series for PET-CT fusion — low uptake stays transparent so the anatomy remains visible underneath.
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
          <div className={label}>Second series ({others.length} available)</div>
          <select
            className={selCls}
            value={sel}
            disabled={!others.length}
            onChange={(e) => {
              const uid = e.target.value;
              setSel(uid);
              // each series brings its own window (PET arrives in SUV, CT in HU)
              const w = findSeries(studies, uid)?.images[0]?.inst.windows[0];
              const c = w ? w.wc : 0;
              const wd = w ? w.ww : 1000;
              setWc(c);
              setWw(wd);
              if (mode === 'fusion') setFusion(activeId, { seriesUid: uid, palette, opacity, wc: c, ww: wd });
              else setSubtract(activeId, uid);
            }}
          >
            {!others.length && <option value="">— load a second series first —</option>}
            {others.map((se) => (
              <option key={se.uid} value={se.uid}>
                {se.modality || '??'} · {se.description || 'Series'} · {se.images.length} img
                {se.uid === current ? ' (current)' : ''}
              </option>
            ))}
          </select>
          {selSeries && (
            <div className="mt-1 text-[10.5px] text-gray-500">
              {selSeries.modality} — {selSeries.description || 'no description'} · {selIdx} image(s)
              {selSeries.frameOfReference && vp && findSeries(studies, vp.seriesUid ?? null)?.frameOfReference === selSeries.frameOfReference
                ? ' · same frame of reference'
                : ' · different frame of reference — mapped geometrically'}
            </div>
          )}
        </div>

        {mode === 'fusion' && (
          <div className="grid grid-cols-2 gap-3">
            <label className={label}>
              Colour palette
              <select className={selCls} value={palette} onChange={(e) => { setPalette(e.target.value); if (sel) apply2(sel, e.target.value, opacity, wc, ww); }}>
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
              Overlay WC
              <input
                type="number"
                className={selCls}
                value={wc}
                onChange={(e) => {
                  const v = +e.target.value;
                  setWc(v);
                  if (sel) apply2(sel, palette, opacity, v, ww);
                }}
              />
            </label>
            <label className={label}>
              Overlay WW
              <input
                type="number"
                className={selCls}
                value={ww}
                onChange={(e) => {
                  const v = Math.max(1, +e.target.value);
                  setWw(v);
                  if (sel) apply2(sel, palette, opacity, wc, v);
                }}
              />
            </label>
          </div>
        )}

        <div className="flex items-center gap-2 rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-1.5 text-[11.5px]">
          <Layers size={14} className="shrink-0 text-[#8cb8ff]" />
          <span className="text-gray-400">
            {mode === 'fusion' ? 'Fusion' : 'Subtraction'} is <b className={active ? 'text-emerald-400' : 'text-gray-500'}>{active ? 'ACTIVE' : 'off'}</b>
            {active && selSeries ? ` on ${selSeries.modality} · ${selSeries.description || 'series'}` : ''} — it applies to the active viewport only.
          </span>
        </div>
      </div>
    </Dialog>
  );

  function apply2(uid: string, pal: string, op: number, c: number, w: number) {
    setFusion(activeId, { seriesUid: uid, palette: pal, opacity: op, wc: c, ww: w });
  }
}

function defaultWc(s: ReturnType<typeof findSeries>): number {
  const w = s?.images[0]?.inst.windows[0];
  return w ? w.wc : 0;
}
function defaultWw(s: ReturnType<typeof findSeries>): number {
  const w = s?.images[0]?.inst.windows[0];
  return w ? w.ww : 1000;
}
