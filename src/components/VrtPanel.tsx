import { useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Bone, Check as CheckIcon, ChevronDown, Minus, Paintbrush, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import type { Volume } from '../viewer/volume';
import { Dropdown, MenuHeader } from './ui';
import { VRT_PRESETS, nearestVisibleColor, presetSwatch, sampleCurve } from '../viewer/vrt';
import type { VrtPoint } from '../viewer/vrt';
import type { VrtSettings } from '../viewer/vrtSettings';
import type { BrushMode, SmartBoneInfo, SmartBoneParams } from '../viewer/boneSegment';

type Win = { wl: number; ww: number };

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const toHex = (p: number[]) =>
  '#' +
  [1, 2, 3]
    .map((i) => Math.round(clamp01(p[i]) * 255)
      .toString(16)
      .padStart(2, '0'))
    .join('');
const fromHex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const fmt = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

// ------------------------------------------------------------------------------------------- bits

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-[#353b45] px-3 py-2.5">
      <h3 className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-gray-500">{title}</h3>
      <div className="space-y-2">{children}</div>
    </section>
  );
}

function Slider({ label, aria, value, min, max, step, onChange, disabled, format }: { label: string; aria: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void; disabled?: boolean; format?: (v: number) => string }) {
  return (
    <label className={`flex items-center gap-2 text-[11.5px] ${disabled ? 'opacity-40' : ''}`}>
      <span className="w-[74px] shrink-0 text-gray-400">{label}</span>
      <input type="range" aria-label={aria} min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(+e.target.value)} className="min-w-0 flex-1 accent-[#3d8bfd]" />
      <span className="w-12 shrink-0 text-right tabular-nums text-gray-100">{format ? format(value) : value}</span>
    </label>
  );
}

function Check({ label, aria, checked, onChange }: { label: string; aria: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-gray-200">
      <input type="checkbox" aria-label={aria} checked={checked} onChange={(e) => onChange(e.target.checked)} className="accent-[#3d8bfd]" />
      {label}
    </label>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string; aria: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="flex overflow-hidden rounded-sm border border-[#4a5260]" role="group">
      {options.map((o) => (
        <button
          key={o.id}
          aria-label={o.aria}
          aria-pressed={value === o.id}
          onClick={() => onChange(o.id)}
          className={`flex-1 px-2 py-1 text-[11.5px] ${value === o.id ? 'bg-[#3d8bfd] text-white' : 'bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const miniBtn = 'flex items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11.5px] text-gray-200 hover:bg-[#4a5260] disabled:opacity-40';

// ------------------------------------------------------------------------------- opacity curve

interface CurveProps {
  points: VrtPoint[];
  domain: { lo: number; hi: number };
  win: Win;
  vol: Volume;
  hist: Float32Array | null;
  edited: boolean;
  onChange: (p: VrtPoint[]) => void;
  onReset: () => void;
}

/**
 * Editable opacity + colour curve (the "opacity table" of a volume viewer): drag a handle to move
 * it, double-click empty space to add a point, double-click a handle to remove it.
 * The horizontal axis is labelled in real values, i.e. after the window level / width.
 */
function CurveEditor({ points, domain, win, vol, hist, edited, onChange, onReset }: CurveProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [sel, setSel] = useState(0);
  const drag = useRef<number | null>(null);
  const span = domain.hi - domain.lo || 1;
  const winLo = win.wl - win.ww / 2;
  const fx = (hu: number) => (hu - domain.lo) / span;
  const eff = (hu: number) => winLo + fx(hu) * win.ww;
  const s = Math.min(sel, points.length - 1);
  const cur = points[s];

  const cols = 96;
  const histPath = useMemo(() => {
    if (!hist) return '';
    const bins = hist.length;
    const vspan = vol.max - vol.min || 1;
    let d = 'M0,100';
    for (let c = 0; c < cols; c++) {
      const hu = winLo + ((c + 0.5) / cols) * win.ww;
      const b = Math.floor(((hu - vol.min) / vspan) * (bins - 1));
      const v = b < 0 || b >= bins ? 0 : hist[b];
      d += ` L${(c / cols) * 100},${100 - v * 70} L${((c + 1) / cols) * 100},${100 - v * 70}`;
    }
    return d + ' L100,100 Z';
  }, [hist, winLo, win.ww, vol.min, vol.max]);

  const curveD = useMemo(() => {
    const p = points.map((q) => `${fx(q[0]) * 100},${(1 - q[4]) * 100}`);
    return { line: `0,${(1 - points[0][4]) * 100} ${p.join(' ')} 100,${(1 - points[points.length - 1][4]) * 100}`, first: points[0][4], last: points[points.length - 1][4] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, domain.lo, domain.hi]);

  const posOf = (e: { clientX: number; clientY: number }) => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: clamp01((e.clientX - r.left) / r.width), a: clamp01(1 - (e.clientY - r.top) / r.height) };
  };

  const onMove = (i: number, e: React.PointerEvent) => {
    if (drag.current !== i || !boxRef.current) return;
    const { x, a } = posOf(e);
    const gap = span * 0.002;
    const lo = i > 0 ? points[i - 1][0] + gap : domain.lo;
    const hi = i < points.length - 1 ? points[i + 1][0] - gap : domain.hi;
    const np = points.map((p) => [...p] as VrtPoint);
    np[i][0] = Math.min(hi, Math.max(lo, domain.lo + x * span));
    if (points[i][4] < 0.001 && a > 0.001) {
      const c = nearestVisibleColor(points, i);
      if (c) [np[i][1], np[i][2], np[i][3]] = c;
    }
    np[i][4] = a;
    onChange(np);
  };

  const insert = (hu: number, a: number) => {
    const sorted = [...points].sort((p, q) => p[0] - q[0]);
    const c = sampleCurve(sorted, hu);
    const np = [...points.map((p) => [...p] as VrtPoint), [hu, c[0], c[1], c[2], a] as VrtPoint].sort((p, q) => p[0] - q[0]);
    setSel(np.findIndex((p) => p[0] === hu));
    onChange(np);
  };

  const remove = (i: number) => {
    if (points.length <= 2 || i < 0) return;
    onChange(points.filter((_, k) => k !== i));
    setSel(Math.max(0, i - 1));
  };

  const onDouble = (e: React.MouseEvent) => {
    const t = (e.target as HTMLElement).closest('[data-vrt-point]');
    if (t) {
      remove(Number(t.getAttribute('data-vrt-point')));
      return;
    }
    const { x, a } = posOf(e);
    insert(domain.lo + x * span, a);
  };

  const addMid = () => {
    const i = s < points.length - 1 ? s : points.length - 2;
    const p = points[i];
    const q = points[i + 1];
    insert((p[0] + q[0]) / 2, (p[4] + q[4]) / 2);
  };

  const recolor = (hex: string) => {
    const [r, g, b] = fromHex(hex);
    const np = points.map((p) => [...p] as VrtPoint);
    [np[s][1], np[s][2], np[s][3]] = [r, g, b];
    onChange(np);
  };

  return (
    <div className="space-y-1.5">
      <div
        ref={boxRef}
        data-vrt-curve
        data-points={points.length}
        onDoubleClick={onDouble}
        className="relative h-[120px] w-full touch-none select-none overflow-hidden rounded-sm border border-[#3c434e] bg-[#15181d]"
        title="Drag handles · double-click to add or remove a point"
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
          <defs>
            <linearGradient id={`g${gid}`} x1="0" x2="1" y1="0" y2="0">
              {points.map((p, i) => (
                <stop key={i} offset={`${clamp01(fx(p[0])) * 100}%`} stopColor={toHex(p)} />
              ))}
            </linearGradient>
          </defs>
          {[25, 50, 75].map((y) => (
            <line key={y} x1="0" x2="100" y1={y} y2={y} stroke="#2a2f37" strokeWidth="1" style={{ vectorEffect: 'non-scaling-stroke' }} />
          ))}
          <path d={histPath} fill="#2f3743" />
          <polygon points={`0,100 ${curveD.line} 100,100`} fill={`url(#g${gid})`} opacity="0.6" />
          <polyline points={curveD.line} fill="none" stroke="#e8e8e8" strokeWidth="1.4" style={{ vectorEffect: 'non-scaling-stroke' }} />
        </svg>
        {points.map((p, i) => (
          <button
            key={i}
            data-vrt-point={i}
            data-hu={Math.round(eff(p[0]))}
            data-alpha={p[4].toFixed(3)}
            data-color={toHex(p)}
            aria-label={`Curve point ${i + 1}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* ignore */
              }
              drag.current = i;
              setSel(i);
            }}
            onPointerMove={(e) => onMove(i, e)}
            onPointerUp={() => (drag.current = null)}
            onPointerCancel={() => (drag.current = null)}
            style={{ left: `${fx(p[0]) * 100}%`, top: `${(1 - p[4]) * 100}%`, backgroundColor: toHex(p) }}
            className={`absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 touch-none rounded-full border pointer-coarse:h-6 pointer-coarse:w-6 ${i === s ? 'border-white ring-2 ring-[#3d8bfd]' : 'border-black/70'}`}
          />
        ))}
      </div>

      <div className="flex justify-between px-0.5 text-[10px] tabular-nums text-gray-500">
        <span>{fmt(winLo)}</span>
        <span>{fmt(win.wl)}</span>
        <span>{fmt(winLo + win.ww)}</span>
      </div>

      {cur && (
        <div className="flex items-center gap-2 text-[11.5px] text-gray-300">
          <span className="tabular-nums" data-vrt-selected>
            {fmt(eff(cur[0]))} · {Math.round(cur[4] * 100)}%
          </span>
          <input type="color" aria-label="Point colour" value={toHex(cur)} onChange={(e) => recolor(e.target.value)} className="h-6 w-8 cursor-pointer rounded-sm border border-[#4a5260] bg-transparent p-0" />
          <div className="flex-1" />
          <button className={miniBtn} onClick={addMid} aria-label="Add point" title="Insert a point after the selected one">
            <Plus size={12} />
          </button>
          <button className={miniBtn} onClick={() => remove(s)} disabled={points.length <= 2} aria-label="Delete point" title="Delete the selected point">
            <Trash2 size={12} />
          </button>
          <button className={miniBtn} onClick={onReset} disabled={!edited} aria-label="Reset curve" title="Back to the preset curve">
            <RotateCcw size={12} />
          </button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------- the panel

export interface VrtPanelProps {
  vol: Volume;
  cfg: VrtSettings;
  patch: (p: Partial<VrtSettings>) => void;
  presetId: string;
  edited: boolean;
  onPreset: (id: string) => void;
  points: VrtPoint[];
  onPoints: (p: VrtPoint[]) => void;
  onResetCurve: () => void;
  domain: { lo: number; hi: number };
  win: Win;
  onWin: (w: Win) => void;
  onResetWin: () => void;
  mipWin: Win;
  onMipWin: (w: Win) => void;
  hist: Float32Array | null;
  onResetAll: () => void;
  bone: {
    supported: boolean;
    on: boolean;
    running: boolean;
    progress: number;
    hasMask: boolean;
    info: SmartBoneInfo | null;
    autoT: number;
    maxT: number;
    params: SmartBoneParams;
    brushMode: BrushMode;
    brushSize: number;
    brushActive: boolean;
  };
  onBoneToggle: () => void;
  onRunBone: () => void;
  onBrushToggle: () => void;
  onBrushMode: (mode: BrushMode) => void;
  onBrushSize: (size: number) => void;
  onClose: () => void;
}

export default function VrtPanel(p: VrtPanelProps) {
  const { vol, cfg, patch } = p;
  const span = Math.max(vol.max - vol.min, 1e-6);
  const step = Math.max(span / 2000, 0.01);
  const mip = cfg.mode === 'mip';
  const w = mip ? p.mipWin : p.win;
  const setW = mip ? p.onMipWin : p.onWin;

  return (
    <aside
      data-vrt-panel
      aria-label="VRT settings"
      className="touch-panel absolute inset-y-0 right-0 z-20 flex w-[min(92vw,320px)] flex-col border-l border-black bg-[#23272e] shadow-2xl shadow-black/60 md:static md:inset-auto md:z-auto md:w-[300px] md:shrink-0 md:shadow-none"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-black bg-[#2a2f37] px-3 py-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-300">Rendering settings</span>
        <button aria-label="Close VRT settings" title="Close" onClick={p.onClose} className="rounded p-1 text-gray-400 hover:bg-[#4a5260] hover:text-white">
          <X size={14} />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
        <Section title="Look-up table (LUT)">
          <Dropdown
            minWidth={268}
            renderButton={({ toggle, open }) => {
              const cur = VRT_PRESETS.find((x) => x.id === p.presetId) ?? VRT_PRESETS[0];
              return (
                <button
                  onClick={toggle}
                  aria-label="LUT menu"
                  aria-expanded={open}
                  data-lut-trigger
                  className="flex w-full items-center gap-2 rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 py-1.5 text-left hover:bg-[#262b33]"
                >
                  <span className="h-4 w-16 shrink-0 rounded-[2px] border border-black/40" style={{ backgroundImage: presetSwatch(cur) }} />
                  <span className="min-w-0 flex-1 truncate text-[12px] text-gray-100">{p.edited ? 'Custom' : cur.name}</span>
                  <ChevronDown size={12} className="shrink-0 text-gray-500" />
                </button>
              );
            }}
          >
            {(close) => (
              <>
                <MenuHeader>Look-up table</MenuHeader>
                {VRT_PRESETS.map((pr) => {
                  const on = p.presetId === pr.id && !p.edited;
                  return (
                    <button
                      key={pr.id}
                      data-preset={pr.id}
                      aria-label={`Preset: ${pr.name}`}
                      aria-pressed={on}
                      title={pr.note}
                      onClick={() => {
                        p.onPreset(pr.id);
                        close();
                      }}
                      className={`flex w-full items-center gap-2.5 px-3 py-1.5 text-left ${on ? 'bg-[#3d8bfd]/25' : 'hover:bg-[#3d8bfd]/15'}`}
                    >
                      <span className="h-4 w-14 shrink-0 rounded-[2px] border border-black/40" style={{ backgroundColor: '#15181d', backgroundImage: presetSwatch(pr) }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] text-gray-100">{pr.name}</span>
                        <span className="block truncate text-[10.5px] text-gray-500">{pr.note}</span>
                      </span>
                      {on && <CheckIcon size={13} className="shrink-0 text-[#3d8bfd]" />}
                    </button>
                  );
                })}
              </>
            )}
          </Dropdown>

          <CurveEditor points={p.points} domain={p.domain} win={p.win} vol={vol} hist={p.hist} edited={p.edited} onChange={p.onPoints} onReset={p.onResetCurve} />

          <Slider label={mip ? 'MIP level' : 'Level'} aria="Window level" min={vol.min} max={vol.max} step={step} value={w.wl} onChange={(v) => setW({ ...w, wl: v })} format={fmt} />
          <Slider label={mip ? 'MIP width' : 'Width'} aria="Window width" min={step} max={span * 1.5} step={step} value={w.ww} onChange={(v) => setW({ ...w, ww: v })} format={fmt} />
          <div className="flex justify-end">
            <button className={miniBtn} aria-label="Reset window" onClick={() => (mip ? p.onMipWin(defaultMip(vol)) : p.onResetWin())}>
              <RotateCcw size={12} /> Reset window
            </button>
          </div>
          <Slider label="Opacity" aria="Opacity" min={0.15} max={3} step={0.05} value={cfg.opacity} onChange={(v) => patch({ opacity: v })} format={(v) => `${v.toFixed(2)}×`} />
        </Section>

        <Section title="Bone removal">
          <button
            aria-label={p.bone.hasMask ? (p.bone.on ? 'Restore bone' : 'Remove bone') : 'Remove bone'}
            aria-pressed={p.bone.on}
            data-bone-panel-toggle
            disabled={!p.bone.supported || !p.bone.hasMask || p.bone.running}
            onClick={p.onBoneToggle}
            className={`flex w-full items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-[12px] disabled:opacity-40 ${
              p.bone.on ? 'border-[#3d8bfd] bg-[#3d8bfd]/25 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-100 hover:bg-[#4a5260]'
            }`}
          >
            <Bone size={14} /> {p.bone.on ? 'Restore bone' : 'Remove bone'}
          </button>
          <button
            aria-label={p.bone.hasMask ? 'Re-segment bone' : 'Segment bone'}
            disabled={!p.bone.supported || p.bone.running}
            onClick={p.onRunBone}
            className="flex w-full items-center justify-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1.5 text-[12px] text-gray-100 hover:bg-[#4a5260] disabled:opacity-40"
          >
            <Bone size={13} /> {p.bone.running ? `Segmenting… ${Math.round(p.bone.progress * 100)} %` : p.bone.hasMask ? 'Re-segment bone' : 'Segment bone'}
          </button>
          <div data-bone-status className="min-h-[30px] text-[11px] leading-snug text-gray-400">
            {!p.bone.supported ? (
              <span className="text-amber-400/90">Bone removal needs a CT series in Hounsfield units.</span>
            ) : p.bone.info ? (
              <>
                {p.bone.on ? 'Removed' : 'Segmented'} <b className="text-gray-200">{p.bone.info.boneVoxels.toLocaleString('en-US')}</b> voxels ({p.bone.info.percent.toFixed(1)} %) · {p.bone.info.boneParts} bone part{p.bone.info.boneParts === 1 ? '' : 's'} · {p.bone.info.grownVoxels.toLocaleString('en-US')} edge-grown · rim {Math.round(p.bone.info.rimHU)} HU · {p.bone.info.smallKept} small objects kept · vessel / organ parts protected by the edge constraints · {(p.bone.info.ms / 1000).toFixed(1)} s
              </>
            ) : p.bone.running ? (
              'Building the bone mask…'
            ) : (
              'Creates a bone mask, then removes it from the VRT. The mask can be brushed in 3D or fine-tuned in MPR.'
            )}
          </div>
          <Check
            label={`Auto threshold (${Math.round(p.bone.autoT)} HU)`}
            aria="Auto bone threshold"
            checked={cfg.boneAuto}
            onChange={(v) => patch(v ? { boneAuto: true } : { boneAuto: false, boneThreshold: Math.round(p.bone.autoT) })}
          />
          <Slider
            label="Threshold"
            aria="Bone threshold"
            min={150}
            max={p.bone.maxT}
            step={5}
            value={Math.min(p.bone.maxT, Math.max(150, p.bone.params.threshold))}
            disabled={!p.bone.supported || cfg.boneAuto}
            onChange={(v) => patch({ boneAuto: false, boneThreshold: v })}
            format={(v) => `${Math.round(v)} HU`}
          />
          <Slider label="Edge" aria="Bone edge sensitivity" min={0} max={1} step={0.05} value={cfg.boneEdge} disabled={!p.bone.supported} onChange={(v) => patch({ boneEdge: v })} format={(v) => v.toFixed(2)} />
          <Slider label="Margin" aria="Bone margin" min={0} max={8} step={0.5} value={cfg.boneMargin} disabled={!p.bone.supported} onChange={(v) => patch({ boneMargin: v })} format={(v) => `${v.toFixed(1)} mm`} />
          <Slider label="Vessel" aria="Vessel rejection" min={0} max={6} step={0.5} value={cfg.boneVessel} disabled={!p.bone.supported} onChange={(v) => patch({ boneVessel: v })} format={(v) => `${v.toFixed(1)} mm`} />
          <Slider label="Keep small" aria="Keep small objects" min={0} max={2000} step={10} value={cfg.boneMinSize} disabled={!p.bone.supported} onChange={(v) => patch({ boneMinSize: v })} format={(v) => `${Math.round(v)} mm³`} />
          <details className="rounded-sm border border-[#353b45] bg-[#1f2329] px-2 py-1.5 text-[10.5px] text-gray-400">
            <summary className="cursor-pointer select-none text-gray-300">Advanced segmentation</summary>
            <div className="mt-2 space-y-2">
              <Slider label="Bridge" aria="Bone bridge" min={0} max={8} step={0.5} value={cfg.boneBridge} disabled={!p.bone.supported} onChange={(v) => patch({ boneBridge: v })} format={(v) => `${v.toFixed(1)} mm`} />
              <Slider label="Close" aria="Bone close" min={0} max={8} step={0.5} value={cfg.boneClose} disabled={!p.bone.supported} onChange={(v) => patch({ boneClose: v })} format={(v) => `${v.toFixed(1)} mm`} />
              <Slider label="Seal" aria="Bone seal" min={0} max={12} step={0.5} value={cfg.boneSeal} disabled={!p.bone.supported} onChange={(v) => patch({ boneSeal: v })} format={(v) => `${v.toFixed(1)} mm`} />
            </div>
          </details>
          <p className="text-[10.5px] leading-snug text-gray-500">
            Threshold seeds dense cortex; edge sensitivity and margin control growth into its partial-volume shell. Vessel rejection suppresses thin contrast-filled structures. Only voxels at or above 100 HU can be added by the brush.
          </p>
        </Section>

        <Section title="Fine-tuning brush">
          <div className="flex overflow-hidden rounded-sm border border-[#4a5260]">
            <button
              className={`flex flex-1 items-center justify-center gap-1 px-2 py-1 text-[11.5px] ${p.bone.brushMode === 'add' ? 'bg-[#3d8bfd] text-white' : 'bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'}`}
              onClick={() => p.onBrushMode('add')}
              disabled={!p.bone.hasMask}
              aria-label="Bone brush add"
            >
              <Plus size={12} /> Add
            </button>
            <button
              className={`flex flex-1 items-center justify-center gap-1 px-2 py-1 text-[11.5px] ${p.bone.brushMode === 'subtract' ? 'bg-[#e05a5a] text-white' : 'bg-[#363c46] text-gray-200 hover:bg-[#4a5260]'}`}
              onClick={() => p.onBrushMode('subtract')}
              disabled={!p.bone.hasMask}
              aria-label="Bone brush subtract"
            >
              <Minus size={12} /> Subtract
            </button>
          </div>
          <Slider label="Brush size" aria="Bone brush size" min={1} max={10} step={0.5} value={p.bone.brushSize} disabled={!p.bone.hasMask} onChange={p.onBrushSize} format={(v) => `${v.toFixed(1)} mm`} />
          <button
            className={`${miniBtn} w-full ${p.bone.brushActive ? '!border-[#3d8bfd] !bg-[#3d8bfd]/25 text-white' : ''}`}
            aria-label="Toggle bone brush"
            aria-pressed={p.bone.brushActive}
            disabled={!p.bone.hasMask}
            onClick={p.onBrushToggle}
          >
            <Paintbrush size={12} /> {p.bone.brushActive ? 'Brush active · drag on the 3D view' : 'Activate brush'}
          </button>
          <p className="text-[10.5px] leading-snug text-gray-500">Paints a spherical region on the volume surface. Add follows voxels ≥ 100 HU; subtract restores voxels in the current mask. Edits update the removal cut immediately.</p>
        </Section>

        <Section title="Shading">
          <Check label="Shading (surface lighting)" aria="Shading" checked={cfg.shading} onChange={(v) => patch({ shading: v })} />
          <Slider label="Ambient" aria="Ambient" min={0} max={1} step={0.05} value={cfg.ambient} disabled={!cfg.shading || mip} onChange={(v) => patch({ ambient: v })} format={(v) => v.toFixed(2)} />
          <Slider label="Diffuse" aria="Diffuse" min={0} max={1.5} step={0.05} value={cfg.diffuse} disabled={!cfg.shading || mip} onChange={(v) => patch({ diffuse: v })} format={(v) => v.toFixed(2)} />
          <Slider label="Specular" aria="Specular" min={0} max={1.5} step={0.05} value={cfg.specular} disabled={!cfg.shading || mip} onChange={(v) => patch({ specular: v })} format={(v) => v.toFixed(2)} />
          <Slider label="Spec. power" aria="Specular power" min={1} max={128} step={1} value={cfg.specPower} disabled={!cfg.shading || mip} onChange={(v) => patch({ specPower: v })} format={(v) => String(Math.round(v))} />
        </Section>

        <Section title="Rendering">
          <Seg
            value={cfg.mode}
            onChange={(v) => patch({ mode: v })}
            options={[
              { id: 'vr', label: 'Volume', aria: 'Mode: Volume rendering' },
              { id: 'mip', label: 'MIP', aria: 'Mode: MIP' },
            ]}
          />
          <Seg
            value={cfg.ortho ? 'par' : 'per'}
            onChange={(v) => patch({ ortho: v === 'par' })}
            options={[
              { id: 'per', label: 'Perspective', aria: 'Projection: Perspective' },
              { id: 'par', label: 'Parallel', aria: 'Projection: Parallel' },
            ]}
          />
          <label className="flex items-center gap-2 text-[11.5px]">
            <span className="w-[74px] shrink-0 text-gray-400">Quality</span>
            <select
              aria-label="Quality"
              value={cfg.steps}
              onChange={(e) => patch({ steps: +e.target.value })}
              className="h-[26px] min-w-0 flex-1 rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12px] text-gray-100 outline-none focus:border-[#3d8bfd]"
            >
              <option value={128}>Draft — 128 samples</option>
              <option value={256}>Normal — 256</option>
              <option value={384}>High — 384</option>
              <option value={512}>Best — 512</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-[11.5px]">
            <span className="w-[74px] shrink-0 text-gray-400">Background</span>
            <input type="color" aria-label="Background colour" value={cfg.background} onChange={(e) => patch({ background: e.target.value })} className="h-6 w-10 cursor-pointer rounded-sm border border-[#4a5260] bg-transparent p-0" />
            <span className="tabular-nums text-gray-400">{cfg.background}</span>
          </label>
        </Section>

        <Section title="Mouse">
          <Check label="Invert mouse direction" aria="Invert mouse direction" checked={cfg.invertMouse} onChange={(v) => patch({ invertMouse: v })} />
          <p className="text-[10.5px] leading-snug text-gray-500">
            On: the volume follows the cursor, as if grabbed. Off: the camera orbits instead. Applies to the Rotate tool and to right / middle-button drags while the scissors are armed (scissors draw under the cursor, so there is nothing to invert for the drawing itself).
          </p>
        </Section>

        <div className="px-3 py-2.5">
          <button className={`${miniBtn} w-full`} aria-label="Reset rendering settings" onClick={p.onResetAll}>
            <RotateCcw size={12} /> Reset rendering settings
          </button>
        </div>
      </div>
    </aside>
  );
}

function defaultMip(vol: Volume): Win {
  return vol.unit === 'HU' ? { wl: 250, ww: 1000 } : { wl: (vol.min + vol.max) / 2, ww: Math.max(vol.max - vol.min, 1e-6) };
}
