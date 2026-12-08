/**
 * Report generator — builds a 3mensio-style iPAS report: patient header, the
 * diameter chart, the landing-zone table, the branch table with clock positions
 * and the virtual stent plan. Two forms come out of the same data:
 *
 *   • a printable / shareable HTML document (self-contained, opened in a blob tab
 *     or downloaded), and
 *   • the structured `VesselReport` used for the JSON export.
 */
import type { AnalysisMode, AnalysisResultLike, BranchCandidate, Centerline, LandingZone, PatientMeta, ProfileSample, StentPlan, VesselReport } from './types';
import { CLOCK_LABELS, VESSEL_DISCLAIMER } from './types';
import { CALC_GRADE_LABEL, SOFT_GRADE_LABEL } from './analysis';
import { clockLabel } from './geometry';

export interface ReportInput {
  patient: PatientMeta;
  series: VesselReport['series'];
  mode: AnalysisMode;
  centerline: Centerline;
  branches: BranchCandidate[];
  analysis: AnalysisResultLike;
  segmentation: VesselReport['segmentation'];
  tortuosity: number;
  maxTortuosity: number;
  notes: string[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const f1 = (v: number) => (Number.isFinite(v) ? v.toFixed(1) : '–');
const f0 = (v: number) => (Number.isFinite(v) ? v.toFixed(0) : '–');

export function buildReport(input: ReportInput): VesselReport {
  const { centerline, analysis } = input;
  return {
    patient: input.patient,
    series: input.series,
    mode: input.mode,
    generatedAt: new Date().toISOString(),
    centerlineLength: centerline.length,
    centerlineStart: centerline.pts[0]?.mm ?? [0, 0, 0],
    centerlineEnd: centerline.pts[centerline.pts.length - 1]?.mm ?? [0, 0, 0],
    tortuosity: input.tortuosity,
    maxTortuosity: input.maxTortuosity,
    profile: analysis.profile,
    branches: input.branches,
    landing: analysis.zones,
    plan: analysis.plan,
    segmentation: input.segmentation,
    landmarks: analysis.landmarks,
    notes: [...analysis.warnings, ...analysis.notes, ...input.notes],
    disclaimer: VESSEL_DISCLAIMER,
  };
}

export function reportJson(r: VesselReport): string {
  return JSON.stringify(r, null, 2);
}

// ---------------------------------------------------------------------------------- SVG chart

/** diameter-over-length chart as inline SVG (the whole report stays a single string) */
export function diameterChartSvg(profile: ProfileSample[], zones: LandingZone[], markers: Array<{ arc: number; text: string }>, width = 760, height = 210): string {
  const padL = 46;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const maxArc = Math.max(1, profile[profile.length - 1]?.arc ?? 1);
  const maxD = Math.max(...profile.map((p) => p.dMax || p.dEq), 30) * 1.12;
  const x = (arc: number) => padL + (arc / maxArc) * (width - padL - padR);
  const y = (d: number) => height - padB - (d / maxD) * (height - padT - padB);
  const pts = profile.filter((_, i) => i % Math.max(1, Math.floor(profile.length / 320)) === 0);
  const line = (key: 'dEq' | 'dMin' | 'dMax') => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.arc).toFixed(1)} ${y(p[key]).toFixed(1)}`).join('');
  const zonesSvg = zones
    .map((z) => `<rect x="${x(z.fromArc).toFixed(1)}" y="${padT}" width="${Math.max(1, x(z.toArc) - x(z.fromArc)).toFixed(1)}" height="${height - padT - padB}" fill="#3d8bfd" opacity="0.13"/>`)
    .join('');
  const marks = markers
    .map(
      (m) =>
        `<g><line x1="${x(m.arc).toFixed(1)}" y1="${padT}" x2="${x(m.arc).toFixed(1)}" y2="${height - padB}" stroke="#ffd633" stroke-dasharray="3 3" stroke-width="1"/><text x="${x(m.arc).toFixed(1)}" y="${padT - 4}" fill="#d8c76a" font-size="9" text-anchor="middle">${esc(m.text)}</text></g>`
    )
    .join('');
  const gridY = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const d = maxD * t;
      return `<line x1="${padL}" y1="${y(d).toFixed(1)}" x2="${width - padR}" y2="${y(d).toFixed(1)}" stroke="#333a44"/><text x="${padL - 6}" y="${(y(d) + 3).toFixed(1)}" fill="#8b93a1" font-size="9" text-anchor="end">${f0(d)}</text>`;
    })
    .join('');
  const gridX = [0, 0.25, 0.5, 0.75, 1]
    .map((t) => {
      const a = maxArc * t;
      return `<text x="${x(a).toFixed(1)}" y="${height - padB + 13}" fill="#8b93a1" font-size="9" text-anchor="middle">${f0(a)}</text>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="Diameter profile">
  <rect width="${width}" height="${height}" fill="#15181d"/>
  ${zonesSvg}${marks}${gridY}${gridX}
  <path d="${line('dMax')}" fill="none" stroke="#ff9f1a" stroke-width="1.1" opacity="0.8"/>
  <path d="${line('dMin')}" fill="none" stroke="#4cd964" stroke-width="1.1" opacity="0.8"/>
  <path d="${line('dEq')}" fill="none" stroke="#e8ecf3" stroke-width="1.7"/>
  <text x="${padL}" y="${height - 2}" fill="#8b93a1" font-size="9">length along centreline, mm</text>
  <text x="4" y="${padT + 2}" fill="#8b93a1" font-size="9">Ø mm</text>
  <g font-size="9" font-family="Arial"><text x="${width - padR - 168}" y="${padT + 2}" fill="#e8ecf3">— iso-area</text><text x="${width - padR - 96}" y="${padT + 2}" fill="#ff9f1a">— max</text><text x="${width - padR - 44}" y="${padT + 2}" fill="#4cd964">— min</text></g>
</svg>`;
}

/** clock diagram as inline SVG: the aortic cross-section with every branch at its clock position */
export function clockSvg(branches: BranchCandidate[], size = 230, selectedId = -1): string {
  const c = size / 2;
  const r = size / 2 - 26;
  const marks = CLOCK_LABELS.map((h, i) => {
    const a = (i / 12) * Math.PI * 2;
    const x = c + Math.sin(a) * (r + 13);
    const y = c - Math.cos(a) * (r + 13);
    return `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" text-anchor="middle" fill="#8b93a1" font-size="9">${h}</text>`;
  }).join('');
  const ticks = CLOCK_LABELS.map((_, i) => {
    const a = (i / 12) * Math.PI * 2;
    return `<line x1="${(c + Math.sin(a) * r).toFixed(1)}" y1="${(c - Math.cos(a) * r).toFixed(1)}" x2="${(c + Math.sin(a) * (r + 4)).toFixed(1)}" y2="${(c - Math.cos(a) * (r + 4)).toFixed(1)}" stroke="#3b424d"/>`;
  }).join('');
  const dots = branches
    .map((b, i) => {
      const a = ((b.clock % 12) / 12) * Math.PI * 2;
      const x = c + Math.sin(a) * r * 0.82;
      const y = c - Math.cos(a) * r * 0.82;
      const color = b.id === selectedId ? '#ffd633' : '#ff5a4a';
      return `<g><circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${color}" opacity="0.9"/><text x="${x.toFixed(1)}" y="${(y + 3.2).toFixed(1)}" text-anchor="middle" font-size="8" fill="#101318">${i + 1}</text></g>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="Clock positions">
  <circle cx="${c}" cy="${c}" r="${r}" fill="#1a1d22" stroke="#3b424d"/>
  ${ticks}${marks}${dots}
  <text x="${c}" y="${c - 5}" text-anchor="middle" fill="#6b7381" font-size="9">A</text>
  <text x="${c}" y="${c + r - 6}" text-anchor="middle" fill="#6b7381" font-size="9">P</text>
</svg>`;
}

// ---------------------------------------------------------------------------------- HTML

const css = `
:root { color-scheme: dark; }
body { margin: 0; padding: 22px; background: #14171c; color: #d8dee8; font: 13px/1.45 "Segoe UI", system-ui, Arial, sans-serif; }
.wrap { max-width: 1000px; margin: 0 auto; }
h1 { font-size: 19px; margin: 0 0 2px; color: #fff; }
h2 { font-size: 12px; text-transform: uppercase; letter-spacing: 0.08em; color: #8b93a1; margin: 22px 0 8px; border-bottom: 1px solid #2c323b; padding-bottom: 4px; }
.sub { color: #8b93a1; font-size: 12px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid #262c34; }
th { color: #9aa3b2; font-weight: 600; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip { background: #1d222a; border: 1px solid #2c323b; border-radius: 4px; padding: 6px 10px; }
.chip b { display: block; font-size: 15px; color: #fff; }
.chip span { font-size: 10.5px; color: #8b93a1; text-transform: uppercase; letter-spacing: 0.05em; }
.warn { background: #2b2213; border-left: 3px solid #ffb020; padding: 7px 10px; margin: 5px 0; font-size: 12px; border-radius: 2px; }
.ok { background: #14261a; border-left: 3px solid #4cd964; padding: 7px 10px; margin: 5px 0; font-size: 12px; border-radius: 2px; }
.cols { display: grid; grid-template-columns: 1fr 250px; gap: 18px; align-items: start; }
.grade { display: inline-block; min-width: 58px; padding: 1px 6px; border-radius: 8px; font-size: 10.5px; text-align: center; }
.g0 { background: #23301f; color: #8ed07a; } .g1 { background: #2b2a1a; color: #d8c76a; }
.g2 { background: #33241a; color: #f0a35a; } .g3 { background: #351a1a; color: #ff7a6b; }
.foot { margin-top: 26px; color: #6b7381; font-size: 10.5px; line-height: 1.5; border-top: 1px solid #2c323b; padding-top: 10px; }
.dev { background: #1d222a; border: 1px solid #2c323b; border-radius: 4px; padding: 8px 10px; margin: 6px 0; }
.dev b { color: #fff; }
mark { background: #ffd633; color: #101318; padding: 0 3px; border-radius: 2px; }
@media print {
  body { background: #fff; color: #14171c; padding: 0; }
  h1, .chip b, .dev b { color: #000; }
  .chip, .dev, .chip span { border-color: #ccc; }
  .warn { background: #fff4e0; } .ok { background: #eefbef; }
  .grade { border: 1px solid #bbb; }
  svg rect[fill="#15181d"] { fill: #fff; }
  svg circle[fill="#1a1d22"] { fill: #fff; }
  svg text[fill="#8b93a1"], svg text[fill="#d8c76a"] { fill: #555; }
  svg path[stroke="#e8ecf3"] { stroke: #000; }
}
`;

function deviceText(c: StentPlan['proximal'], label: string): string {
  if (!c) return '';
  return `<div class="dev"><b>${esc(label)}</b> — Ø ${c.diameter} mm × ${c.length} mm <span class="sub">(measured Ø ${f1(c.needDiameter)} mm at ${c.oversizePct} % oversizing; required length ${f0(c.needLength)} mm)</span></div>`;
}

function landingRow(z: LandingZone): string {
  const calc = `<span class="grade g${z.calcGrade}">${CALC_GRADE_LABEL[z.calcGrade]} ${f0(z.calcPct)}%</span>`;
  const soft = `<span class="grade g${z.softGrade}">${SOFT_GRADE_LABEL[z.softGrade]} ${f0(z.softPct)}%</span>`;
  return `<tr><td>${esc(z.label)}</td><td class="num">${f0(z.length)}</td><td class="num">${f1(z.dMin)}</td><td class="num">${f1(z.dMax)}</td><td class="num">${f1(z.dAvg)}</td><td class="num">${f1(z.deltaAngle)}°</td><td class="num">${f1(z.angulation)}°</td><td>${calc}</td><td>${soft}</td></tr>`;
}

export function reportHtml(r: VesselReport, chartSvg: string, clockSvgStr: string): string {
  const modeLabel = r.mode === 'tevar' ? 'TEVAR — thoracic' : r.mode === 'fevar' ? 'FEVAR — fenestrated' : 'EVAR — abdominal';
  const branchRows = r.branches
    .map(
      (b, i) =>
        `<tr><td class="num">${i + 1}</td><td>${esc(b.name)}</td><td class="num">${clockLabel(b.clock)} h</td><td class="num">${f1(b.diameter)}</td><td class="num">${f0(b.length)}</td><td class="num">${f0(b.ostiumArc)}</td><td class="num">${f1((Math.acos(Math.min(1, Math.abs(b.dir[2]))) * 180) / Math.PI)}°</td></tr>`
    )
    .join('');
  const landmarkRows = r.landmarks.map((l) => `<tr><td>${esc(l.label)}</td><td class="num">${f1(l.arc)}</td><td class="num">${f1(l.diameter)}</td></tr>`).join('');
  const plan = r.plan;
  const limbHtml = plan.limbs.map((l) => deviceText(l.device, `${l.side === 'L' ? 'Left' : 'Right'} iliac limb`)).join('');
  const warnings = r.notes.length
    ? r.notes.map((n) => `<div class="warn">${esc(n)}</div>`).join('')
    : `<div class="ok">No planning rule violations detected.</div>`;
  const age = ageFrom(r.patient.birthDate);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Vessel report — ${esc(r.patient.name || r.patient.id || 'patient')}</title><style>${css}</style></head><body><div class="wrap">
<h1>${esc(r.patient.name || 'Patient')} <span class="sub">· ${esc(r.patient.id)}${age ? ` · ${age} y` : ''}${r.patient.sex ? ` · ${esc(r.patient.sex)}` : ''}</span></h1>
<div class="sub">${esc(modeLabel)} · ${esc(r.series.description)} · ${esc(r.series.modality)} · generated ${esc(new Date(r.generatedAt).toLocaleString())}</div>
<h2>Case summary</h2>
<div class="chips">
  <div class="chip"><span>Centreline length</span><b>${f0(r.centerlineLength)} mm</b></div>
  <div class="chip"><span>Maximum Ø</span><b>${f1(plan.maxDiameter)} mm</b></div>
  <div class="chip"><span>Proximal neck</span><b>${f0(plan.neckLength)} mm</b></div>
  <div class="chip"><span>Bifurcation angle</span><b>${f1(plan.bifurcationAngle)}°</b></div>
  <div class="chip"><span>Tortuosity index</span><b>${f1(r.tortuosity)}</b></div>
  <div class="chip"><span>Worst local angulation</span><b>${f1(r.maxTortuosity)}°</b></div>
  <div class="chip"><span>Lumen / wall</span><b>${f0(r.segmentation.lumenMl)} / ${f0(r.segmentation.wallMl)} mL</b></div>
</div>
<h2>Diameter along the centreline</h2>
${chartSvg}
<h2>Landing zones</h2>
<table><thead><tr><th>Zone</th><th class="num">Length mm</th><th class="num">Ø min</th><th class="num">Ø max</th><th class="num">Ø avg</th><th class="num">Δ angle</th><th class="num">Angulation</th><th>Calcium</th><th>Thrombus</th></tr></thead><tbody>
${r.landing.map(landingRow).join('') || '<tr><td colspan="9" class="sub">No landing zones defined.</td></tr>'}
</tbody></table>
<div class="cols"><div>
<h2>Side branches — clock position</h2>
<table><thead><tr><th class="num">#</th><th>Branch</th><th class="num">Clock</th><th class="num">Ø mm</th><th class="num">Length mm</th><th class="num">Height mm</th><th class="num">Take-off</th></tr></thead><tbody>
${branchRows || '<tr><td colspan="7" class="sub">No side branches detected.</td></tr>'}
</tbody></table>
<h2>Virtual stent plan</h2>
${deviceText(plan.proximal, r.mode === 'tevar' ? 'Thoracic stent graft' : 'Main body')}
${limbHtml}
${plan.notes.map((n) => `<div class="sub">${esc(n)}</div>`).join('')}
<h2>Planning notes</h2>
${warnings}
</div><div>
<h2>Clock positions</h2>
${clockSvgStr}
<div class="sub" style="font-size:10.5px;margin-top:4px">Seen from the feet: 12 = anterior, 3 = patient left, 6 = posterior, 9 = right.</div>
<h2>Landmarks</h2>
<table><tbody>${landmarkRows}</tbody></table>
</div></div>
</div>
<div class="wrap foot">
Threshold ${r.segmentation.threshold} HU · ${esc(r.series.dims)} · spacing ${esc(r.series.spacing)} · decimation ×${r.segmentation.decim} · segmentation ${f0(r.segmentation.ms)} ms<br>
${esc(r.disclaimer)}
</div>
</body></html>`;
}

function ageFrom(birth?: string): number | null {
  if (!birth || !/^\d{8}$/.test(birth)) return null;
  const y = +birth.slice(0, 4);
  const m = +birth.slice(4, 6);
  const d = +birth.slice(6, 8);
  const bd = new Date(y, m - 1, d).getTime();
  if (Number.isNaN(bd)) return null;
  return Math.max(0, Math.floor((Date.now() - bd) / (365.25 * 24 * 3600 * 1000)));
}

export { esc, f1, f0 };
