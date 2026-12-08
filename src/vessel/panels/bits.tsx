import type { ReactNode } from 'react';

export function Row({ k, v, unit, strong, color }: { k: string; v: ReactNode; unit?: string; strong?: boolean; color?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-[#262c35] py-[3px] text-[11.5px] last:border-0">
      <span className="text-gray-400">{k}</span>
      <span className={`tabular-nums ${strong ? 'font-semibold text-white' : 'text-gray-100'}`} style={color ? { color } : undefined}>
        {v}
        {unit && <span className="ml-0.5 text-[10px] text-gray-500">{unit}</span>}
      </span>
    </div>
  );
}

export function Field({ text, children }: { text: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-gray-500">{text}</span>
      {children}
    </label>
  );
}

export function Num({ value, onChange, min, max, step = 1, suffix }: { value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; suffix?: string }) {
  return (
    <div className="relative">
      <input
        type="number"
        value={Number.isFinite(value) ? value : 0}
        min={min}
        max={max}
        step={step}
        onChange={(e) => onChange(+e.target.value)}
        className="h-[26px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 pr-8 text-[12px] text-gray-100 outline-none focus:border-[#3d8bfd]"
      />
      {suffix && <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] text-gray-500">{suffix}</span>}
    </div>
  );
}

export function Grade({ grade, pct, kind }: { grade: 0 | 1 | 2 | 3; pct: number; kind: 'calc' | 'soft' }) {
  const labels = ['None', 'Mild', 'Moderate', 'Severe'];
  const cls = ['bg-[#23301f] text-[#8ed07a]', 'bg-[#2b2a1a] text-[#d8c76a]', 'bg-[#33241a] text-[#f0a35a]', 'bg-[#351a1a] text-[#ff7a6b]'];
  return (
    <span className={`inline-block rounded-full px-1.5 py-[1px] text-[10px] ${cls[grade]}`} title={kind === 'calc' ? 'calcification grade' : 'thrombus / soft plaque grade'}>
      {labels[grade]} {pct.toFixed(0)}%
    </span>
  );
}
