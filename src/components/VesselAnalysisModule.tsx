import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, Play, RotateCcw, X, Crosshair, Activity, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import { sliceFrame } from '../viewer/volume';
import { renderFrame } from '../viewer/render';
import { buildCurvedMpr } from '../viewer/curvedMpr';
import type { CurvedMprPoint } from '../viewer/curvedMpr';
import {
  DEMO_VESSELS,
  buildDemoModel,
  buildTracedVessel,
  defaultStentPlan,
  diameterAt,
  fmt,
  getDemoProfile,
  severityLabel,
  severityTone,
  clamp,
} from '../viewer/vesselAnalysis';
import type { VesselNode, VesselAnalysisModel, VesselProfile, StentPlan, VesselFinding } from '../viewer/vesselAnalysis';
import { Btn } from './ui';

type Tab = 'cross' | 'findings' | 'plan';

function calcColor(c: string) {
  if (c === 'Heavy') return 'text-[#ffb0a8]';
  if (c === 'Moderate') return 'text-[#ffd27a]';
  return 'text-gray-300';
}

function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  URL.revokeObjectURL(url);
}

/** Small canvas hook: gives a sized 2d context on each render trigger. */
function useCanvasDraw(
  ref: React.RefObject<HTMLCanvasElement | null>,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number) => void,
  deps: unknown[],
) {
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const parent = canvas.parentElement;
    const rect = (parent ?? canvas).getBoundingClientRect();
    const cssW = Math.max(80, Math.floor(rect.width));
    const cssH = Math.max(80, Math.floor(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.floor(cssW * dpr);
    const H = Math.floor(cssH * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    draw(ctx, cssW, cssH, dpr);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/* ---------------- schematic CPR (demo / fallback) ---------------- */
function drawSchematicCpr(ctx: CanvasRenderingContext2D, w: number, h: number, vessel: VesselNode, profile: VesselProfile, sliceT: number) {
  ctx.fillStyle = '#040b0f';
  ctx.fillRect(0, 0, w, h);
  // grid
  ctx.save();
  ctx.strokeStyle = 'rgba(92,144,148,.09)';
  ctx.lineWidth = 0.6;
  for (let x = 0; x < w; x += 18) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = 0; y < h; y += 18) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  ctx.restore();

  const padL = 18, padR = 18, yc = h * 0.47;
  const plotW = w - padL - padR;
  const yScale = (h * 0.40) / Math.max(vessel.dMax, 1);
  const xOf = (t: number) => padL + t * plotW;
  const maxPx = vessel.dMax * yScale * 0.62;
  const pts = profile.points;
  const upper: [number, number][] = [];
  const lower: [number, number][] = [];
  for (const pt of pts) {
    const x = xOf(pt.t);
    const r = (pt.d / 2) * yScale * 1.25;
    const wob = Math.sin(pt.t * 21 + 1) * 0.6 + Math.cos(pt.t * 13) * 0.4;
    upper.push([x, yc - r + wob]);
    lower.push([x, yc + r + wob * 0.6]);
  }
  // wall
  const wallG = ctx.createLinearGradient(0, yc - maxPx * 1.4, 0, yc + maxPx * 1.4);
  wallG.addColorStop(0, 'rgba(122,134,132,.17)');
  wallG.addColorStop(0.28, 'rgba(180,188,180,.36)');
  wallG.addColorStop(0.5, 'rgba(228,232,224,.54)');
  wallG.addColorStop(0.75, 'rgba(172,180,172,.30)');
  wallG.addColorStop(1, 'rgba(88,101,100,.12)');
  ctx.fillStyle = wallG;
  ctx.beginPath();
  ctx.moveTo(upper[0][0], upper[0][1]);
  for (const p of upper) ctx.lineTo(p[0], p[1]);
  for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i][0], lower[i][1]);
  ctx.closePath();
  ctx.shadowColor = 'rgba(205,236,230,.14)';
  ctx.shadowBlur = 7;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(208,226,220,.26)';
  ctx.lineWidth = 0.7;
  ctx.stroke();

  // plaque
  if (vessel.stenosisPct >= 15) {
    const stX = xOf(profile.stenosisPos);
    const pg = ctx.createLinearGradient(stX - 28, 0, stX + 28, 0);
    pg.addColorStop(0, 'rgba(231,202,141,0)');
    pg.addColorStop(0.5, 'rgba(231,202,141,.34)');
    pg.addColorStop(1, 'rgba(231,202,141,0)');
    ctx.fillStyle = pg;
    ctx.beginPath();
    ctx.ellipse(stX, yc, Math.max(18, plotW * 0.06), maxPx * 0.9, 0, 0, Math.PI * 2);
    ctx.fill();
    for (let i = 0; i < 7; i++) {
      const px = stX - 16 + i * 5.2;
      const py = yc + Math.sin(i * 1.3) * maxPx * 0.34 + (i % 2 ? 1 : -1) * maxPx * 0.16;
      ctx.fillStyle = `rgba(255,247,211,${0.3 + (i % 3) * 0.2})`;
      ctx.beginPath();
      ctx.arc(px, py, i % 3 === 0 ? 1.45 : 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // lumen glow
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const lumG = ctx.createLinearGradient(0, yc - maxPx, 0, yc + maxPx);
  lumG.addColorStop(0, 'rgba(116,206,194,.02)');
  lumG.addColorStop(0.42, 'rgba(175,245,234,.17)');
  lumG.addColorStop(0.5, 'rgba(217,255,248,.27)');
  lumG.addColorStop(0.6, 'rgba(144,220,212,.1)');
  lumG.addColorStop(1, 'rgba(50,130,128,.01)');
  ctx.fillStyle = lumG;
  ctx.beginPath();
  ctx.moveTo(upper[0][0], upper[0][1]);
  for (const p of upper) ctx.lineTo(p[0], p[1]);
  for (let i = lower.length - 1; i >= 0; i--) ctx.lineTo(lower[i][0], lower[i][1]);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // centerline
  ctx.strokeStyle = 'rgba(47,227,196,.55)';
  ctx.lineWidth = 0.8;
  ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(padL, yc); ctx.lineTo(w - padR, yc); ctx.stroke();
  ctx.setLineDash([]);

  // position marker
  const mx = xOf(sliceT);
  const md = diameterAt(vessel, sliceT);
  const mh = (md / 2) * yScale * 1.25;
  ctx.strokeStyle = 'rgba(255,215,116,.95)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(mx, yc - mh - 10); ctx.lineTo(mx, yc + mh + 10); ctx.stroke();
  ctx.fillStyle = 'rgba(255,215,116,.95)';
  ctx.beginPath(); ctx.arc(mx, yc, 2, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,215,116,.55)';
  ctx.beginPath(); ctx.arc(mx, yc, 5, 0, Math.PI * 2); ctx.stroke();
  // caliper
  ctx.strokeStyle = 'rgba(255,231,171,.6)';
  ctx.lineWidth = 0.7;
  ctx.beginPath(); ctx.moveTo(mx - 4, yc - mh); ctx.lineTo(mx + 4, yc - mh); ctx.moveTo(mx - 4, yc + mh); ctx.lineTo(mx + 4, yc + mh); ctx.stroke();
  const dLabel = `${fmt(md)} mm`;
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const dW = ctx.measureText(dLabel).width;
  const bx = clamp(mx + 8, padL, w - dW - 16);
  ctx.fillStyle = 'rgba(8,16,18,.92)';
  ctx.strokeStyle = 'rgba(255,215,116,.35)';
  ctx.beginPath(); ctx.roundRect(bx, yc - mh - 16, dW + 10, 16, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffe4a8';
  ctx.textBaseline = 'middle';
  ctx.fillText(dLabel, bx + 5, yc - mh - 8);

  // stenosis bracket
  if (vessel.stenosisPct >= 15) {
    const stX = xOf(profile.stenosisPos);
    const stTop = yc - ((vessel.dMin / 2) * yScale * 1.25) - 5;
    ctx.strokeStyle = 'rgba(255,115,128,.78)';
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2, 2]);
    ctx.beginPath();
    ctx.moveTo(stX - Math.max(14, plotW * 0.045), stTop);
    ctx.lineTo(stX + Math.max(14, plotW * 0.045), stTop);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffaab4';
    ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.fillText(`${vessel.stenosisPct}% STENOSIS`, stX - 28, stTop - 10);
  }

  // labels
  ctx.fillStyle = '#6f8d98';
  ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('PROXIMAL', padL, h - 8);
  const distLabel = 'DISTAL';
  ctx.fillText(distLabel, w - padR - ctx.measureText(distLabel).width, h - 8);

  // scale ruler
  ctx.strokeStyle = 'rgba(111,144,148,.35)';
  ctx.lineWidth = 0.6;
  const rulerY = h - 18;
  ctx.beginPath(); ctx.moveTo(padL, rulerY); ctx.lineTo(w - padR, rulerY); ctx.stroke();
  for (let mm = 0; mm <= vessel.lengthMm; mm += 20) {
    const x = xOf(mm / Math.max(1, vessel.lengthMm));
    ctx.beginPath(); ctx.moveTo(x, rulerY); ctx.lineTo(x, rulerY + 3); ctx.stroke();
    ctx.fillStyle = '#5f7b86';
    ctx.fillText(String(mm), x + 2, rulerY - 3);
  }
  // title chip
  ctx.fillStyle = 'rgba(5,15,19,.8)';
  ctx.strokeStyle = 'rgba(92,135,139,.25)';
  ctx.beginPath(); ctx.roundRect(padL, 6, 220, 18, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#8cc4bd';
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`CPR · ${vessel.name.toUpperCase()} · ${vessel.lengthMm} mm`, padL + 8, 19);
}

/* ---------------- schematic cross-section (demo / fallback) ---------------- */
function drawSchematicCrossSection(ctx: CanvasRenderingContext2D, w: number, h: number, vessel: VesselNode, sliceT: number) {
  const dNow = diameterAt(vessel, sliceT);
  const ratio = clamp(dNow / Math.max(0.1, vessel.dMax), 0.2, 1);
  const cx = w * 0.46;
  const cy = h * 0.52;
  const outer = Math.min(h - 30, w * 0.5) * 0.44;
  const ecc = vessel.id === 'rext' ? 0.28 : vessel.id === 'lext' ? 0.34 : 0.16;
  const lumenR = outer * (0.24 + ratio * 0.55);

  ctx.fillStyle = '#050d11';
  ctx.fillRect(0, 0, w, h);
  // grid
  const bg = ctx.createRadialGradient(cx, cy, 4, cx, cy, outer * 2.0);
  bg.addColorStop(0, 'rgba(24,56,59,.22)');
  bg.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(87,137,140,.10)';
  ctx.lineWidth = 0.5;
  for (let x = cx - outer * 2; x < cx + outer * 2; x += 10) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
  for (let y = cy - outer * 2; y < cy + outer * 2; y += 10) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

  // tissue
  ctx.save();
  ctx.filter = 'blur(8px)';
  ctx.fillStyle = 'rgba(107,121,117,.22)';
  ctx.beginPath(); ctx.ellipse(cx, cy, outer * 1.28, outer * 1.24, 0.2, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // wall
  const wallPath = () => {
    ctx.beginPath();
    const N = 64;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const n = 1 + Math.sin(a * 3 + 1.2) * 0.035 + Math.sin(a * 7 + 0.4) * 0.018;
      const x = cx + Math.cos(a) * outer * 1.04 * n;
      const y = cy + Math.sin(a) * outer * (1.04 - ecc * 0.24) * n;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
  };
  ctx.save();
  wallPath();
  ctx.fillStyle = 'rgba(52,60,58,.58)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(171,183,175,.33)';
  ctx.lineWidth = 0.8;
  ctx.stroke();

  // plaque crescent
  if (vessel.stenosisPct >= 10) {
    ctx.save();
    wallPath(); ctx.clip();
    const pg = ctx.createRadialGradient(cx + outer * 0.25, cy - outer * 0.1, outer * 0.2, cx, cy, outer * 1.1);
    pg.addColorStop(0, 'rgba(240,220,160,.05)');
    pg.addColorStop(0.45, 'rgba(236,208,132,.18)');
    pg.addColorStop(0.75, 'rgba(210,176,102,.28)');
    pg.addColorStop(1, 'rgba(120,95,60,.05)');
    ctx.fillStyle = pg;
    ctx.fillRect(cx - outer * 2, cy - outer * 2, outer * 4, outer * 4);
    // calcium speckles
    for (let i = 0; i < 10; i++) {
      const a = -0.6 + i * 0.18;
      const rr = outer * (0.72 + (i % 3) * 0.06);
      const px = cx + Math.cos(a) * rr;
      const py = cy + Math.sin(a) * rr * (1 - ecc * 0.2);
      ctx.fillStyle = `rgba(255,252,235,${0.25 + (i % 4) * 0.12})`;
      ctx.beginPath(); ctx.arc(px, py, 0.9 + (i % 3) * 0.45, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
  ctx.restore();

  // lumen
  ctx.save();
  ctx.beginPath();
  const N = 64;
  const stenosisBias = vessel.stenosisPct >= 20 ? (1 - ratio) : 0;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    const pinch = 1 - stenosisBias * 0.55 * Math.max(0, Math.cos(a + 0.6));
    const n = 1 + Math.sin(a * 4) * 0.02;
    const rx = lumenR * pinch * n;
    const ry = lumenR * (1 - ecc) * (1 - stenosisBias * 0.2 * Math.max(0, Math.sin(a + 0.3))) * n;
    const x = cx + Math.cos(a) * rx;
    const y = cy + Math.sin(a) * ry;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
  const lg = ctx.createRadialGradient(cx - lumenR * 0.2, cy - lumenR * 0.2, 1, cx, cy, lumenR * 1.2);
  lg.addColorStop(0, 'rgba(232,255,250,.82)');
  lg.addColorStop(0.35, 'rgba(140,228,214,.62)');
  lg.addColorStop(0.7, 'rgba(62,160,150,.38)');
  lg.addColorStop(1, 'rgba(20,70,72,.18)');
  ctx.fillStyle = lg;
  ctx.shadowColor = 'rgba(120,240,220,.35)';
  ctx.shadowBlur = 10;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(170,255,236,.7)';
  ctx.lineWidth = 1.1;
  ctx.stroke();
  ctx.restore();

  // diameter lines
  ctx.save();
  ctx.strokeStyle = 'rgba(255,211,102,.85)';
  ctx.lineWidth = 0.9;
  ctx.beginPath(); ctx.moveTo(cx - lumenR, cy); ctx.lineTo(cx + lumenR, cy); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(cx, cy - lumenR * (1 - ecc)); ctx.lineTo(cx, cy + lumenR * (1 - ecc)); ctx.stroke();
  ctx.fillStyle = 'rgba(255,211,102,.85)';
  for (const [x, y] of [[cx - lumenR, cy], [cx + lumenR, cy], [cx, cy - lumenR * (1 - ecc)], [cx, cy + lumenR * (1 - ecc)]]) {
    ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
  }
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#ffe39a';
  ctx.fillText(`min ${fmt(dNow)} mm`, cx + lumenR + 6, cy - 2);
  ctx.fillStyle = '#b8d8d3';
  ctx.fillText(`max ${fmt(dNow / Math.max(0.5, 1 - ecc * 0.35))} mm`, cx + 6, cy - lumenR * (1 - ecc) - 8);
  ctx.restore();

  // label
  ctx.fillStyle = 'rgba(5,15,19,.82)';
  ctx.strokeStyle = 'rgba(92,135,139,.22)';
  ctx.beginPath(); ctx.roundRect(8, 8, 210, 18, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#8cc4bd';
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`${vessel.short} · ${Math.round(sliceT * 100)}% · cross-section`, 14, 21);
}

/* ---------------- diameter profile chart (SVG) ---------------- */
function DiameterProfileChart({
  vessel,
  profile,
  sliceT,
  hoverT,
  onHoverT,
  onPickT,
}: {
  vessel: VesselNode;
  profile: VesselProfile;
  sliceT: number;
  hoverT: number | null;
  onHoverT: (t: number | null) => void;
  onPickT: (t: number) => void;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const W = 860;
  const H = 210;
  const pad = { l: 46, r: 18, t: 16, b: 30 };
  const iW = W - pad.l - pad.r;
  const iH = H - pad.t - pad.b;
  const maxD = Math.max(12, Math.ceil((Math.max(profile.max, vessel.dMax) + 2) / 2) * 2);
  const x = (t: number) => pad.l + clamp(t, 0, 1) * iW;
  const y = (d: number) => pad.t + (1 - clamp(d, 0, maxD) / maxD) * iH;
  const pts = profile.points;
  const nominal = profile.nominal;

  const linePath = (arr: { t: number; d: number }[]) =>
    arr.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(p.t).toFixed(2)} ${y(p.d).toFixed(2)}`).join(' ');
  const areaPath = (arr: { t: number; d: number }[]) => {
    if (!arr.length) return '';
    const top = linePath(arr);
    const last = arr[arr.length - 1];
    const first = arr[0];
    return `${top} L ${x(last.t).toFixed(2)} ${y(0).toFixed(2)} L ${x(first.t).toFixed(2)} ${y(0).toFixed(2)} Z`;
  };

  const yTicks = [] as number[];
  for (let d = 0; d <= maxD; d += 2) yTicks.push(d);
  const xTicks = [] as number[];
  const step = vessel.lengthMm > 120 ? 20 : vessel.lengthMm > 60 ? 10 : 5;
  for (let mm = 0; mm <= vessel.lengthMm; mm += step) xTicks.push(mm);
  if (xTicks[xTicks.length - 1] < vessel.lengthMm - 1) xTicks.push(vessel.lengthMm);

  const hoverPt = hoverT == null ? null : pts[clamp(Math.round(hoverT * (pts.length - 1)), 0, pts.length - 1)];
  const cursorPt = pts[clamp(Math.round(sliceT * (pts.length - 1)), 0, pts.length - 1)];

  const handlePos = (clientX: number) => {
    const svg = ref.current;
    if (!svg) return null;
    const r = svg.getBoundingClientRect();
    const px = clientX - r.left;
    const t = clamp((px - (pad.l / W) * r.width) / ((iW / W) * r.width), 0, 1);
    return t;
  };

  // stenosis zone around min
  const minPt = pts.reduce((a, b) => (b.d < a.d ? b : a), pts[0]);
  const sev = severityTone(vessel);
  const stroke = sev === 'danger' ? '#ff7181' : sev === 'warn' ? '#ffc357' : '#2fe3c4';

  return (
    <svg
      ref={ref}
      viewBox={`0 0 ${W} ${H}`}
      className="h-full w-full select-none"
      onMouseMove={(e) => { const t = handlePos(e.clientX); if (t != null) onHoverT(t); }}
      onMouseLeave={() => onHoverT(null)}
      onClick={(e) => { const t = handlePos(e.clientX); if (t != null) onPickT(t); }}
    >
      <defs>
        <linearGradient id="vaProfileFill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.32" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <rect x={0} y={0} width={W} height={H} fill="#091218" rx={6} />

      {/* grid */}
      {yTicks.map((d) => (
        <g key={`y${d}`}>
          <line x1={pad.l} x2={W - pad.r} y1={y(d)} y2={y(d)} stroke="#19303a" strokeWidth={d === 0 ? 1 : 0.7} strokeDasharray={d === 0 ? undefined : '3 4'} />
          <text x={pad.l - 8} y={y(d) + 3} textAnchor="end" fontSize="9" fill="#6f8a95" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">{d}</text>
        </g>
      ))}
      {xTicks.map((mm) => {
        const t = mm / Math.max(1, vessel.lengthMm);
        return (
          <g key={`x${mm}`}>
            <line x1={x(t)} x2={x(t)} y1={pad.t} y2={H - pad.b} stroke="#12242c" strokeWidth={0.7} />
            <text x={x(t)} y={H - 8} textAnchor="middle" fontSize="9" fill="#6f8a95" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">{mm}</text>
          </g>
        );
      })}

      {/* nominal reference */}
      <path d={linePath(nominal)} fill="none" stroke="#7e949a" strokeWidth={1} strokeDasharray="5 4" opacity={0.75} />

      {/* area + line */}
      <path d={areaPath(pts)} fill="url(#vaProfileFill)" />
      <path d={linePath(pts)} fill="none" stroke={stroke} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />

      {/* min marker */}
      <line x1={x(minPt.t)} x2={x(minPt.t)} y1={pad.t} y2={H - pad.b} stroke="#ff8a96" strokeWidth={0.8} strokeDasharray="3 3" opacity={0.7} />
      <circle cx={x(minPt.t)} cy={y(minPt.d)} r={3.5} fill="#ff7181" stroke="#0a1216" strokeWidth={1} />
      <text x={x(minPt.t) + 6} y={Math.max(pad.t + 10, y(minPt.d) - 8)} fontSize="9" fill="#ff9aa8" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">
        min {fmt(minPt.d)} mm
      </text>

      {/* cursor */}
      <line x1={x(sliceT)} x2={x(sliceT)} y1={pad.t} y2={H - pad.b} stroke="#ffd782" strokeWidth={1} />
      <circle cx={x(cursorPt.t)} cy={y(cursorPt.d)} r={3.5} fill="#ffd782" stroke="#0a1216" strokeWidth={1} />

      {/* hover */}
      {hoverPt && (
        <g>
          <line x1={x(hoverPt.t)} x2={x(hoverPt.t)} y1={pad.t} y2={H - pad.b} stroke="#9fd7ff" strokeWidth={0.8} strokeDasharray="2 3" />
          <circle cx={x(hoverPt.t)} cy={y(hoverPt.d)} r={3} fill="#9fd7ff" />
          <g transform={`translate(${clamp(x(hoverPt.t) + 10, pad.l, W - 150)}, ${clamp(y(hoverPt.d) - 38, pad.t, H - pad.b - 34)})`}>
            <rect width={132} height={30} rx={4} fill="rgba(7,16,20,.96)" stroke="#33505a" />
            <text x={8} y={12} fontSize="9" fill="#9bc6d1" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">{fmt(hoverPt.mm, 0)} mm</text>
            <text x={124} y={12} textAnchor="end" fontSize="9" fill={hoverPt.d < vessel.dMax * 0.7 ? '#ff9ca9' : '#7fe3c8'} fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">Ø {fmt(hoverPt.d)} mm</text>
            {hoverPt.hu != null && <text x={8} y={24} fontSize="8.5" fill="#88a6ae" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">{fmt(hoverPt.hu, 0)} HU</text>}
          </g>
        </g>
      )}

      {/* axis labels */}
      <text x={pad.l} y={H - 4} fontSize="9" fill="#5f7e89" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">PROX</text>
      <text x={W / 2} y={H - 4} textAnchor="middle" fontSize="9" fill="#5f7e89" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">distance (mm)</text>
      <text x={W - pad.r} y={H - 4} textAnchor="end" fontSize="9" fill="#5f7e89" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">DIST</text>
      <text transform={`translate(12 ${H / 2}) rotate(-90)`} textAnchor="middle" fontSize="9" fill="#5f7e89" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace">diameter (mm)</text>
    </svg>
  );
}


/* ---------------- helpers for real/trace mode ---------------- */
function diameterAtForModel(vessel: VesselNode, profile: VesselProfile, t: number): number {
  const pts = profile.points;
  if (!pts.length) return vessel.dMin;
  const i = clamp(Math.round(t * (pts.length - 1)), 0, pts.length - 1);
  return pts[i].d;
}

function stenosisForModel(vessel: VesselNode, profile: VesselProfile, t: number): number {
  const d = diameterAtForModel(vessel, profile, t);
  const ref = profile.refDiameter || vessel.refDiameter || vessel.dMax;
  return Math.max(0, Math.round((1 - d / Math.max(0.1, ref)) * 100));
}

function axialFit(vol: { cols: number; rows: number; sx: number; sy: number }, w: number, h: number) {
  const imgW = vol.cols * vol.sx;
  const imgH = vol.rows * vol.sy;
  const scale = Math.min((w - 16) / imgW, (h - 16) / imgH);
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const ox = (w - drawW) / 2;
  const oy = (h - drawH) / 2;
  return { scale: scale * vol.sx, ox, oy, drawW, drawH, scaleX: (drawW / vol.cols), scaleY: (drawH / vol.rows) };
}

function drawAxialReference(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  vol: import('../viewer/volume').Volume | null,
  tracePoints: CurvedMprPoint[],
  tracedPath: CurvedMprPoint[] | null,
  sliceK: number | null,
  traceMode: boolean,
) {
  ctx.fillStyle = '#050a0f';
  ctx.fillRect(0, 0, w, h);

  if (!vol) {
    ctx.fillStyle = '#6a8290';
    ctx.font = '12px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('No volume loaded — demo mode uses synthetic data.', w / 2, h / 2 - 8);
    ctx.fillStyle = '#4f6772';
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.fillText('Load a CT/CTA series and open Vessel Analysis to trace a real centerline.', w / 2, h / 2 + 10);
    return;
  }

  const k = clamp(Math.round(sliceK ?? Math.floor(vol.depth / 2)), 0, vol.depth - 1);
  const frame = sliceFrame(vol, 'axial', k, { n: 1, mode: 'avg' });
  // render to offscreen canvas
  const off = document.createElement('canvas');
  off.width = frame.cols;
  off.height = frame.rows;
  const octx = off.getContext('2d');
  if (!octx) return;
  const img = octx.createImageData(frame.cols, frame.rows);
  // use the volume's default window
  renderFrame(frame, img, { wc: vol.wc, ww: vol.ww }, false, 'gray');
  octx.putImageData(img, 0, 0);

  const fit = axialFit(vol, w, h);
  const drawW = vol.cols * fit.scaleX;
  const drawH = vol.rows * fit.scaleY;
  const ox = (w - drawW) / 2;
  const oy = (h - drawH) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(off, ox, oy, drawW, drawH);

  // border
  ctx.strokeStyle = 'rgba(120,160,170,.25)';
  ctx.lineWidth = 1;
  ctx.strokeRect(ox, oy, drawW, drawH);

  const toX = (i: number) => ox + (i + 0.5) * fit.scaleX;
  const toY = (j: number) => oy + (j + 0.5) * fit.scaleY;

  // draw existing traced path (computed model)
  if (tracedPath && tracedPath.length >= 2) {
    ctx.save();
    ctx.strokeStyle = 'rgba(47,227,196,.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    tracedPath.forEach((p, idx) => { const X = toX(p.i), Y = toY(p.j); if (idx === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); });
    ctx.stroke();
    ctx.fillStyle = 'rgba(47,227,196,.9)';
    for (const p of tracedPath) { ctx.beginPath(); ctx.arc(toX(p.i), toY(p.j), 2.5, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
  }

  // draw in-progress trace points
  if (tracePoints.length > 0) {
    ctx.save();
    ctx.strokeStyle = '#ffd782';
    ctx.lineWidth = 2;
    ctx.beginPath();
    tracePoints.forEach((p, idx) => { const X = toX(p.i), Y = toY(p.j); if (idx === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y); });
    ctx.stroke();
    for (let i = 0; i < tracePoints.length; i++) {
      const p = tracePoints[i];
      const X = toX(p.i), Y = toY(p.j);
      ctx.fillStyle = i === tracePoints.length - 1 ? '#ffcc66' : '#ffd782';
      ctx.beginPath(); ctx.arc(X, Y, i === 0 ? 4 : 3, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#0a1216'; ctx.lineWidth = 1; ctx.stroke();
    }
    ctx.restore();
  }

  // labels
  ctx.fillStyle = 'rgba(5,15,19,.82)';
  ctx.strokeStyle = 'rgba(92,135,139,.22)';
  ctx.beginPath(); ctx.roundRect(8, 8, 210, 18, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#8cc4bd';
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(`AXIAL  ·  slice ${k + 1}/${vol.depth}${traceMode ? '  ·  TRACE MODE' : ''}`, 14, 21);

  if (traceMode) {
    ctx.fillStyle = 'rgba(255,215,120,.12)';
    ctx.strokeStyle = 'rgba(255,215,120,.45)';
    ctx.lineWidth = 1;
    ctx.strokeRect(ox, oy, drawW, drawH);
    ctx.fillStyle = '#ffd782';
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Click to add centerline points', w / 2, h - 10);
  }
}

function drawRealCpr(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  cpr: import('../viewer/curvedMpr').CurvedMprResult,
  vol: import('../viewer/volume').Volume,
  profile: VesselProfile,
  sliceT: number,
  vessel: VesselNode,
) {
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);

  // render CPR frame to offscreen
  const off = document.createElement('canvas');
  off.width = cpr.frame.cols;
  off.height = cpr.frame.rows;
  const octx = off.getContext('2d');
  if (!octx) return;
  const img = octx.createImageData(off.width, off.height);
  renderFrame(cpr.frame, img, { wc: vol.wc, ww: vol.ww }, false, 'gray');
  octx.putImageData(img, 0, 0);

  const padL = 14, padR = 14, padT = 20, padB = 20;
  const availW = w - padL - padR;
  const availH = h - padT - padB;
  const physW = cpr.frame.cols * cpr.spacingX;
  const physH = cpr.frame.rows * cpr.spacingY;
  const scale = Math.min(availW / Math.max(1e-6, physW), availH / Math.max(1e-6, physH));
  const drawW = physW * scale;
  const drawH = physH * scale;
  const ox = padL + (availW - drawW) / 2;
  const oy = padT + (availH - drawH) / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(off, ox, oy, drawW, drawH);

  // overlay: centerline & position
  const x = ox + clamp(sliceT, 0, 1) * drawW;
  ctx.strokeStyle = 'rgba(255,215,116,.95)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, oy); ctx.lineTo(x, oy + drawH); ctx.stroke();

  // label
  ctx.fillStyle = 'rgba(5,15,19,.82)';
  ctx.strokeStyle = 'rgba(92,135,139,.22)';
  ctx.beginPath(); ctx.roundRect(8, 6, 260, 18, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#8cc4bd';
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(`CPR (curved reformat) · ${fmt(cpr.lengthMm, 0)} mm · traced`, 14, 19);

  // diameter annotation
  const d = diameterAtForModel(vessel, profile, sliceT);
  const label = `Ø ${fmt(d)} mm`;
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  const tw = ctx.measureText(label).width;
  const bx = clamp(x + 8, ox, ox + drawW - tw - 14);
  const by = oy + 10;
  ctx.fillStyle = 'rgba(8,16,18,.9)';
  ctx.strokeStyle = 'rgba(255,215,116,.35)';
  ctx.beginPath(); ctx.roundRect(bx, by, tw + 10, 16, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffe4a8';
  ctx.fillText(label, bx + 5, by + 12);
}

function drawTraceCrossSection(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  vol: import('../viewer/volume').Volume,
  path: CurvedMprPoint[],
  t: number,
  sliceK: number,
  vessel: VesselNode,
  profile: VesselProfile,
) {
  ctx.fillStyle = '#050d11';
  ctx.fillRect(0, 0, w, h);
  if (path.length < 2) {
    ctx.fillStyle = '#6a8290'; ctx.font = '12px ui-sans-serif, system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('Trace a centerline to see cross-section.', w / 2, h / 2);
    return;
  }
  // position along path
  // compute cumulative lengths
  const cum: number[] = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot((path[i].i - path[i - 1].i) * vol.sx, (path[i].j - path[i - 1].j) * vol.sy));
  const total = cum[cum.length - 1] || 1;
  const target = clamp(t, 0, 1) * total;
  let seg = 0; while (seg < cum.length - 2 && cum[seg + 1] < target) seg++;
  const span = cum[seg + 1] - cum[seg];
  const ft = span > 1e-9 ? (target - cum[seg]) / span : 0;
  const cxP = path[seg].i + (path[seg + 1].i - path[seg].i) * ft;
  const cyP = path[seg].j + (path[seg + 1].j - path[seg].j) * ft;

  // tangent direction in voxel space
  const dx = (path[Math.min(path.length - 1, seg + 1)].i - path[Math.max(0, seg - 1)].i) * vol.sx;
  const dy = (path[Math.min(path.length - 1, seg + 1)].j - path[Math.max(0, seg - 1)].j) * vol.sy;
  const len = Math.hypot(dx, dy) || 1;
  // perpendicular (in-plane normal)
  const nx = -dy / len; const ny = dx / len;
  const tx = dx / len; const ty = dy / len;

  // sample a small cross-section patch perpendicular to the path in the axial plane
  // Patch axes: horizontal = perpendicular to path, vertical = along path tangent (so we see lumen cross-cut context)
  const halfMm = 18; // half-size in mm
  const outSize = Math.floor(Math.min(w - 24, h - 40));
  const size = Math.max(64, Math.min(256, outSize));
  const off = document.createElement('canvas');
  off.width = size; off.height = size;
  const octx = off.getContext('2d');
  if (!octx) return;
  const img = octx.createImageData(size, size);
  const k = clamp(Math.round(sliceK), 0, vol.depth - 1);
  // For display, map HU to grayscale using volume window
  const wc = vol.wc; const ww = Math.max(1, vol.ww);
  const lo = wc - ww / 2;

  // We'll also estimate diameter along the horizontal axis of this patch
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const a = ((px / (size - 1)) * 2 - 1) * halfMm; // along normal (perpendicular)
      const b = ((py / (size - 1)) * 2 - 1) * halfMm; // along tangent
      const sx = cxP + (nx * a) / vol.sx + (tx * b) / vol.sx;
      const sy = cyP + (ny * a) / vol.sy + (ty * b) / vol.sy;
      // bilinear sample
      const x0 = Math.floor(clamp(sx, 0, vol.cols - 1));
      const y0 = Math.floor(clamp(sy, 0, vol.rows - 1));
      const x1 = Math.min(vol.cols - 1, x0 + 1);
      const y1 = Math.min(vol.rows - 1, y0 + 1);
      const fx = clamp(sx - x0, 0, 1);
      const fy = clamp(sy - y0, 0, 1);
      const base = k * vol.rows * vol.cols;
      const va = vol.data[base + y0 * vol.cols + x0] * (1 - fx) + vol.data[base + y0 * vol.cols + x1] * fx;
      const vb = vol.data[base + y1 * vol.cols + x0] * (1 - fx) + vol.data[base + y1 * vol.cols + x1] * fx;
      const vv = va * (1 - fy) + vb * fy;
      let g = ((vv - lo) / ww) * 255;
      g = g < 0 ? 0 : g > 255 ? 255 : g;
      const offi = (py * size + px) * 4;
      img.data[offi] = g; img.data[offi + 1] = g; img.data[offi + 2] = g; img.data[offi + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);

  // draw scaled
  const drawSize = Math.min(w - 24, h - 44);
  const ox = (w - drawSize) / 2;
  const oy = (h - drawSize) / 2 + 8;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, ox, oy, drawSize, drawSize);

  // crosshair at center
  const ccx = ox + drawSize / 2;
  const ccy = oy + drawSize / 2;
  ctx.strokeStyle = 'rgba(47,227,196,.7)';
  ctx.lineWidth = 0.8;
  ctx.beginPath(); ctx.moveTo(ccx - 10, ccy); ctx.lineTo(ccx + 10, ccy); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(ccx, ccy - 10); ctx.lineTo(ccx, ccy + 10); ctx.stroke();

  // diameter overlay (horizontal = perpendicular to path)
  const d = diameterAtForModel(vessel, profile, t);
  const pxPerMm = drawSize / (halfMm * 2);
  const halfPx = (d / 2) * pxPerMm;
  ctx.strokeStyle = 'rgba(255,211,102,.9)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(ccx - halfPx, ccy); ctx.lineTo(ccx + halfPx, ccy); ctx.stroke();
  ctx.fillStyle = 'rgba(255,211,102,.9)';
  for (const sx of [ccx - halfPx, ccx + halfPx]) { ctx.beginPath(); ctx.arc(sx, ccy, 2.2, 0, Math.PI * 2); ctx.fill(); }

  // labels
  ctx.fillStyle = 'rgba(5,15,19,.82)';
  ctx.strokeStyle = 'rgba(92,135,139,.22)';
  ctx.beginPath(); ctx.roundRect(8, 8, 240, 18, 3); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#8cc4bd';
  ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(`CROSS-SECTION (axial plane) · ${Math.round(t * 100)}%`, 14, 21);

  ctx.fillStyle = '#ffe39a';
  ctx.fillText(`Ø ${fmt(d)} mm`, ccx + halfPx + 6, ccy - 4);

  // scale bar
  const barMm = 10;
  const barPx = barMm * pxPerMm;
  const bx = ox + 10; const by = oy + drawSize - 12;
  ctx.strokeStyle = '#d7e8ea'; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + barPx, by); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(bx, by - 3); ctx.lineTo(bx, by + 3); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(bx + barPx, by - 3); ctx.lineTo(bx + barPx, by + 3); ctx.stroke();
  ctx.fillStyle = '#d7e8ea'; ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillText(`${barMm} mm`, bx + 2, by - 5);
}
/* ---------------- main module ---------------- */
export default function VesselAnalysisModule() {
  const vesselState = useStore((s) => s.vessel)!;
  const studies = useStore((s) => s.studies);
  const exit = useStore((s) => s.exitVesselAnalysis);

  const series = useMemo(() => findSeries(studies, vesselState.seriesUid), [studies, vesselState.seriesUid]);
  const seriesLabel = series ? (series.description || series.modality || 'Series') : 'No series loaded';

  const [model, setModel] = useState<VesselAnalysisModel>(() => buildDemoModel('CTA Aorta & Run-off (demo)'));
  const [activeVesselId, setActiveVesselId] = useState<string>('rext');
  const [tab, setTab] = useState<Tab>('cross');
  const [sliceT, setSliceT] = useState(0.55);
  const [hoverT, setHoverT] = useState<number | null>(null);
  const [stentPlans, setStentPlans] = useState<Record<string, StentPlan>>(() => {
    const m: Record<string, StentPlan> = {};
    for (const v of DEMO_VESSELS) m[v.id] = defaultStentPlan(v);
    return m;
  });
  const [running, setRunning] = useState(false);
  const [runPct, setRunPct] = useState(100);
  const [runLabel, setRunLabel] = useState('Analysis ready');
  const [showReport, setShowReport] = useState(false);

  // tracing (real volume)
  const [traceMode, setTraceMode] = useState(false);
  const [tracePoints, setTracePoints] = useState<CurvedMprPoint[]>([]);
  const [traceSliceK, setTraceSliceK] = useState<number | null>(null);
  const [traceMsg, setTraceMsg] = useState<string | null>(null);

  // derived
  const activeVessel = useMemo(() => model.vessels.find((v) => v.id === activeVesselId) ?? model.vessels[0], [model, activeVesselId]);
  const activeProfile = useMemo<VesselProfile>(() => {
    if (model.source === 'trace' && model.tracedPath && model.tracedPath.length >= 2 && vesselState.volume) {
      // recompute profile for the traced vessel from the volume (kept in model via tracedCpr/profile cache would be nicer, but cheap enough)
      const res = buildTracedVessel(vesselState.volume, model.tracedPath, { sliceK: model.tracedSliceK });
      if (res) return res.profile;
    }
    return getDemoProfile(activeVessel);
  }, [model, activeVessel, vesselState.volume]);

  const tracedCpr = useMemo(() => {
    if (model.source !== 'trace' || !vesselState.volume || !model.tracedPath || model.tracedPath.length < 2) return null;
    return model.tracedCpr ?? buildCurvedMpr(vesselState.volume, model.tracedPath);
  }, [model, vesselState.volume]);

  const totalLength = model.vessels.reduce((a, v) => a + v.lengthMm, 0);
  const severeCount = model.vessels.filter((v) => v.stenosisPct >= 50).length;
  const moderateCount = model.vessels.filter((v) => v.stenosisPct >= 25 && v.stenosisPct < 50).length;

  const currentDiameter = diameterAtForModel(activeVessel, activeProfile, sliceT);
  const currentStenosis = stenosisForModel(activeVessel, activeProfile, sliceT);
  const currentArea = Math.PI * Math.pow(currentDiameter / 2, 2);

  const stentPlan = stentPlans[activeVessel.id] ?? defaultStentPlan(activeVessel);

  useEffect(() => {
    // keep sliceT within range when vessel changes
    setSliceT((t) => clamp(t, 0, 1));
  }, [activeVesselId]);

  // when volume becomes ready, default trace slice to middle
  useEffect(() => {
    if (vesselState.volume && traceSliceK == null) {
      setTraceSliceK(Math.floor(vesselState.volume.depth / 2));
    }
  }, [vesselState.volume, traceSliceK]);

  const runDemoAnalysis = async () => {
    if (running) return;
    setRunning(true);
    setRunPct(0);
    setRunLabel('Resampling volume…');
    const steps = [
      [12, 'Resampling volume…'],
      [30, 'Extracting lumen mask…'],
      [52, 'Tracing centerlines…'],
      [74, 'Measuring cross-sections…'],
      [92, 'Computing findings…'],
      [100, 'Analysis ready'],
    ] as const;
    for (const [p, label] of steps) {
      await new Promise((r) => setTimeout(r, 220));
      setRunPct(p);
      setRunLabel(label);
    }
    const next = buildDemoModel(series ? (series.description || seriesLabel) : 'CTA Aorta & Run-off (demo)');
    setModel(next);
    setActiveVesselId('rext');
    setStentPlans(() => {
      const m: Record<string, StentPlan> = {};
      for (const v of next.vessels) m[v.id] = defaultStentPlan(v);
      return m;
    });
    setSliceT(0.55);
    setTab('cross');
    setTraceMode(false);
    setTracePoints([]);
    setRunning(false);
  };

  const resetToDemo = () => {
    const next = buildDemoModel(series ? (series.description || seriesLabel) : 'CTA Aorta & Run-off (demo)');
    setModel(next);
    setActiveVesselId('rext');
    setStentPlans(() => { const m: Record<string, StentPlan> = {}; for (const v of next.vessels) m[v.id] = defaultStentPlan(v); return m; });
    setTraceMode(false);
    setTracePoints([]);
    setTraceMsg(null);
    setRunLabel('Demo analysis loaded');
    setRunPct(100);
  };

  const startTrace = () => {
    if (!vesselState.volume) {
      setTraceMsg('Load a CT/CTA series (and open Vessel Analysis) to trace a real centerline. Demo mode is still available.');
      return;
    }
    setTraceMode(true);
    setTracePoints([]);
    setTraceMsg('Click along the vessel centerline on the axial slice, then choose “Compute from trace”.');
  };

  const computeFromTrace = () => {
    const vol = vesselState.volume;
    if (!vol) { setTraceMsg('No volume loaded.'); return; }
    if (tracePoints.length < 2) { setTraceMsg('Place at least 2 points to define a centerline.'); return; }
    const k = traceSliceK ?? Math.floor(vol.depth / 2);
    const res = buildTracedVessel(vol, tracePoints, { sliceK: k, lumenThresholdHU: 120, maxRadiusMm: 25 });
    if (!res) { setTraceMsg('Could not compute a profile from the trace. Try a longer path.'); return; }
    const finding: VesselFinding[] = res.vessel.stenosisPct >= 15 ? [{
      vesselId: res.vessel.id,
      severity: res.vessel.stenosisPct >= 50 ? 'severe' : 'moderate',
      level: severityLabel(res.vessel),
      title: `${severityLabel(res.vessel)} narrowing · traced vessel`,
      detail: `Minimum diameter ${fmt(res.vessel.dMin)} mm (ref ${fmt(res.vessel.refDiameter)} mm)`,
      location: `${Math.round(res.profile.stenosisPos * 100)}% along centerline`,
      stenosisPct: res.vessel.stenosisPct,
      dMin: res.vessel.dMin,
      refDiameter: res.vessel.refDiameter,
    }] : [];
    const next: VesselAnalysisModel = {
      source: 'trace',
      studyLabel: series?.studyUid ? 'Loaded study' : 'Loaded volume',
      patientLabel: series ? `${series.description || series.modality}` : 'Traced volume',
      seriesLabel: seriesLabel,
      vessels: [res.vessel],
      findings: finding,
      stentPlans: { [res.vessel.id]: defaultStentPlan(res.vessel) },
      tracedPath: res.path,
      tracedCpr: res.cpr,
      tracedSliceK: res.sliceK,
    };
    setModel(next);
    setActiveVesselId(res.vessel.id);
    setStentPlans({ [res.vessel.id]: defaultStentPlan(res.vessel) });
    setSliceT(res.profile.stenosisPos);
    setTraceMode(false);
    setTraceMsg(`Centerline computed: ${fmt(res.vessel.lengthMm, 1)} mm, min Ø ${fmt(res.vessel.dMin)} mm, stenosis ${res.vessel.stenosisPct}%.`);
    setRunLabel('Trace analysis ready');
    setRunPct(100);
  };

  const exportJson = () => {
    const payload = {
      module: 'MY-DICOM Vessel Analysis',
      version: 1,
      exportedAt: new Date().toISOString(),
      source: model.source,
      series: seriesLabel,
      patient: model.patientLabel,
      summary: {
        centerlineLengthMm: +totalLength.toFixed(1),
        vesselCount: model.vessels.length,
        moderateStenoses: moderateCount,
        significantStenoses: severeCount,
        minDiameterMm: Math.min(...model.vessels.map((v) => v.dMin)),
      },
      vessels: model.vessels.map((v) => ({
        id: v.id, name: v.name, group: v.group, lengthMm: v.lengthMm,
        minDiameterMm: v.dMin, maxDiameterMm: v.dMax, referenceDiameterMm: v.refDiameter,
        stenosisPct: v.stenosisPct, severity: severityLabel(v), calcification: v.calcification, location: v.location,
      })),
      findings: model.findings,
      stentPlan: stentPlan,
      tracedPath: model.tracedPath ?? null,
    };
    downloadJson(`vessel-analysis-${model.source}.json`, payload);
  };

  const updateStent = (patch: Partial<StentPlan>) => {
    setStentPlans((prev) => ({ ...prev, [activeVessel.id]: { ...stentPlan, ...patch } }));
  };

  // CPR rendering: real traced CPR image or schematic
  const cprCanvasRef = useRef<HTMLCanvasElement>(null);
  const crossCanvasRef = useRef<HTMLCanvasElement>(null);
  const axialCanvasRef = useRef<HTMLCanvasElement>(null);

  useCanvasDraw(cprCanvasRef, (ctx, w, h) => {
    if (model.source === 'trace' && tracedCpr && vesselState.volume) {
      drawRealCpr(ctx, w, h, tracedCpr, vesselState.volume, activeProfile, sliceT, activeVessel);
    } else {
      drawSchematicCpr(ctx, w, h, activeVessel, activeProfile, sliceT);
    }
  }, [model, tracedCpr, vesselState.volume, activeVessel, activeProfile, sliceT]);

  useCanvasDraw(crossCanvasRef, (ctx, w, h) => {
    if (model.source === 'trace' && vesselState.volume && model.tracedPath && model.tracedPath.length >= 2) {
      drawTraceCrossSection(ctx, w, h, vesselState.volume, model.tracedPath, sliceT, model.tracedSliceK ?? Math.floor(vesselState.volume.depth / 2), activeVessel, activeProfile);
    } else {
      drawSchematicCrossSection(ctx, w, h, activeVessel, sliceT);
    }
  }, [model, vesselState.volume, activeVessel, activeProfile, sliceT]);

  // axial reference / trace canvas
  useCanvasDraw(axialCanvasRef, (ctx, w, h) => {
    drawAxialReference(ctx, w, h, vesselState.volume, tracePoints, model.tracedPath ?? null, traceSliceK, traceMode);
  }, [vesselState.volume, tracePoints, model.tracedPath, traceSliceK, traceMode]);

  const onAxialClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!traceMode || !vesselState.volume) return;
    const vol = vesselState.volume;
    const canvas = axialCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    // map to image coords (same mapping as drawAxialReference)
    const fit = axialFit(vol, rect.width, rect.height);
    const drawW = vol.cols * fit.scaleX;
    const drawH = vol.rows * fit.scaleY;
    const ox = (rect.width - drawW) / 2;
    const oy = (rect.height - drawH) / 2;
    const i = (px - ox) / fit.scaleX;
    const j = (py - oy) / fit.scaleY;
    if (i < 0 || j < 0 || i >= vol.cols || j >= vol.rows) return;
    setTracePoints((prev) => [...prev, { i: Math.round(i), j: Math.round(j) }]);
  };

  const undoTracePoint = () => setTracePoints((p) => p.slice(0, -1));
  const clearTrace = () => { setTracePoints([]); setTraceMsg(traceMode ? 'Trace cleared.' : null); };

  const severityBadge = (v: VesselNode) => {
    const t = severityTone(v);
    const label = severityLabel(v);
    const cls = t === 'danger'
      ? 'bg-[#5a1f2a] text-[#ffb2bd] border-[#8a3040]'
      : t === 'warn'
      ? 'bg-[#4a3a18] text-[#ffd37a] border-[#7a5a20]'
      : 'bg-[#173a34] text-[#8ee7cf] border-[#2a6658]';
    return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-medium ${cls}`}>{label}</span>;
  };

  // Close the report with Escape without exiting the whole module.
  useEffect(() => {
    if (!showReport) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        setShowReport(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [showReport]);

  const kpiCard = (label: string, value: string, tone: 'neutral' | 'warn' | 'danger' = 'neutral') => {
    const cls = tone === 'danger' ? 'text-[#ff9aa8]' : tone === 'warn' ? 'text-[#ffd27a]' : 'text-[#dceef2]';
    return (
      <div className="rounded border border-[#31424d] bg-[#121a21] px-2.5 py-2">
        <div className={`text-[18px] font-semibold leading-none ${cls}`}>{value}</div>
        <div className="mt-1 text-[10px] uppercase tracking-wide text-gray-500">{label}</div>
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[#0b0f14] text-gray-200" data-vessel-analysis>
      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-black bg-[#20242a] px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded bg-[#123033] text-[#7fe3c8] border border-[#24524f]">
            <Activity size={15} />
          </div>
          <div>
            <div className="text-[13px] font-semibold text-white leading-tight">Vessel Analysis</div>
            <div className="text-[10px] text-gray-400 leading-tight">Centerline · CPR · diameter profile · stent planning</div>
          </div>
        </div>

        <div className="hidden h-6 w-px bg-[#3a424d] sm:block" />

        <div className="min-w-0">
          <div className="truncate text-[11px] text-gray-300">{seriesLabel}</div>
          <div className="text-[10px] text-gray-500">{model.source === 'demo' ? 'Demo dataset (synthetic CTA phantom) — no patient data' : 'Traced from loaded volume (computed locally)'}</div>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {vesselState.status === 'loading' && (
            <span className="mr-2 text-[11px] text-[#9cc4ff]">Building volume… {Math.round(vesselState.progress * 100)}%</span>
          )}
          <Btn onClick={runDemoAnalysis} disabled={running} title="Run the bundled demo vessel-analysis workflow">
            <span className="flex items-center gap-1.5"><Play size={12} /> {running ? 'Running…' : 'Run demo analysis'}</span>
          </Btn>
          <Btn onClick={startTrace} disabled={!vesselState.volume || vesselState.status !== 'ready'} title="Trace a centerline on the axial slice of the loaded volume">
            <span className="flex items-center gap-1.5"><Crosshair size={12} /> Trace centerline</span>
          </Btn>
          <Btn onClick={resetToDemo} title="Restore the bundled demo analysis">
            <span className="flex items-center gap-1.5"><RotateCcw size={12} /> Demo data</span>
          </Btn>
          <Btn onClick={exportJson} title="Export the analysis as JSON">
            <span className="flex items-center gap-1.5"><Download size={12} /> Export JSON</span>
          </Btn>
          <Btn onClick={() => setShowReport(true)} title="Open a printable structured report">
            <span className="flex items-center gap-1.5"><FileText size={12} /> Report</span>
          </Btn>
          <Btn onClick={exit} primary ariaLabel="Exit vessel analysis">Exit</Btn>
        </div>
      </div>

      {/* Progress / status strip */}
      <div className="flex shrink-0 items-center gap-3 border-b border-[#151b21] bg-[#14191f] px-3 py-1.5 text-[11px]">
        <div className="flex min-w-0 items-center gap-2 text-gray-300">
          <span className={`inline-block h-1.5 w-1.5 rounded-full ${running ? 'bg-[#ffd27a] animate-pulse' : 'bg-[#45d6a5]'}`} />
          <span className="truncate">{runLabel}</span>
        </div>
        <div className="h-1.5 w-40 overflow-hidden rounded bg-[#2a323c]">
          <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${runPct}%` }} />
        </div>
        {traceMsg && <span className="min-w-0 truncate text-[#9bc6d1]">{traceMsg}</span>}
        <div className="ml-auto flex items-center gap-3 text-[10px] text-gray-500">
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-[#2fe3c4]" />Lumen</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-[#f0d48a]" />Plaque / nominal</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-[#ff7181]" />Stenosis</span>
        </div>
      </div>

      {/* Main content */}
      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        {/* Left: visualizations */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col border-b border-[#1a222b] xl:border-b-0 xl:border-r">
          {/* Top: CPR + cross-section + axial */}
          <div className="grid min-h-0 flex-1 grid-cols-1 gap-px bg-[#151b21] lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]" style={{ minHeight: 340 }}>
            {/* CPR */}
            <section className="flex min-h-[260px] min-w-0 flex-col bg-[#0b0f14]">
              <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[#1a222b] bg-[#161c23] px-2 text-[10px] text-gray-400">
                <span className="font-semibold text-gray-200">Straightened CPR</span>
                <span className="text-gray-500">{activeVessel.name}</span>
                <span className="ml-auto font-mono text-[#9fd0c7]">{fmt(currentDiameter)} mm</span>
              </div>
              <div className="relative min-h-0 flex-1">
                <canvas ref={cprCanvasRef} className="absolute inset-0 h-full w-full" />
              </div>
            </section>

            {/* Cross-section */}
            <section className="flex min-h-[260px] min-w-0 flex-col bg-[#0b0f14]">
              <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[#1a222b] bg-[#161c23] px-2 text-[10px] text-gray-400">
                <span className="font-semibold text-gray-200">Cross-section</span>
                <span className="text-gray-500">{Math.round(sliceT * 100)}% along centerline</span>
              </div>
              <div className="relative min-h-0 flex-1">
                <canvas ref={crossCanvasRef} className="absolute inset-0 h-full w-full" />
              </div>
              <div className="border-t border-[#1a222b] bg-[#10161c] px-2 py-1.5">
                <div className="mb-1 flex items-center justify-between text-[10px] text-gray-400">
                  <span>Position</span>
                  <span className="font-mono text-gray-200">{Math.round(sliceT * 100)}%</span>
                </div>
                <input
                  type="range" min={0} max={1000} value={Math.round(sliceT * 1000)}
                  onChange={(e) => setSliceT(Number(e.target.value) / 1000)}
                  className="w-full accent-[#3d8bfd]"
                  aria-label="Cross-section position"
                />
              </div>
            </section>

            {/* Axial / trace */}
            <section className="flex min-h-[260px] min-w-0 flex-col bg-[#0b0f14]">
              <div className="flex h-7 shrink-0 items-center gap-2 border-b border-[#1a222b] bg-[#161c23] px-2 text-[10px] text-gray-400">
                <span className="font-semibold text-gray-200">Axial reference</span>
                <span className="text-gray-500">{traceMode ? 'click to trace' : 'centerline context'}</span>
                {vesselState.volume && (
                  <span className="ml-auto font-mono text-gray-500">
                    k {((traceSliceK ?? Math.floor(vesselState.volume.depth / 2)) + 1)}/{vesselState.volume.depth}
                  </span>
                )}
              </div>
              <div className="relative min-h-0 flex-1">
                <canvas
                  ref={axialCanvasRef}
                  className={`absolute inset-0 h-full w-full ${traceMode ? 'cursor-crosshair' : 'cursor-default'}`}
                  onClick={onAxialClick}
                />
              </div>
              <div className="border-t border-[#1a222b] bg-[#10161c] px-2 py-1.5">
                {vesselState.volume ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="flex min-w-0 flex-1 items-center gap-2 text-[10px] text-gray-400">
                      <span>Slice</span>
                      <input
                        type="range" min={0} max={Math.max(0, vesselState.volume.depth - 1)}
                        value={traceSliceK ?? Math.floor(vesselState.volume.depth / 2)}
                        onChange={(e) => setTraceSliceK(Number(e.target.value))}
                        className="min-w-0 flex-1 accent-[#3d8bfd]"
                      />
                    </label>
                    <button onClick={startTrace} className="rounded border border-[#3a5260] bg-[#1a2731] px-2 py-0.5 text-[10px] text-gray-200 hover:bg-[#243644]" title="Start tracing on this slice">Trace</button>
                    <button onClick={undoTracePoint} disabled={!tracePoints.length} className="rounded border border-[#3a5260] bg-[#1a2731] px-2 py-0.5 text-[10px] text-gray-200 hover:bg-[#243644] disabled:opacity-40">Undo</button>
                    <button onClick={clearTrace} disabled={!tracePoints.length} className="rounded border border-[#3a5260] bg-[#1a2731] px-2 py-0.5 text-[10px] text-gray-200 hover:bg-[#243644] disabled:opacity-40">Clear</button>
                    <button onClick={computeFromTrace} disabled={tracePoints.length < 2} className="rounded border border-[#2f7d6d] bg-[#163a35] px-2 py-0.5 text-[10px] font-medium text-[#9ff0de] hover:bg-[#1d4a43] disabled:opacity-40">Compute</button>
                  </div>
                ) : (
                  <div className="text-[10px] text-gray-500">Load a CT series to trace a real centerline. The demo analysis is shown by default.</div>
                )}
              </div>
            </section>
          </div>

          {/* Bottom: diameter profile */}
          <div className="flex min-h-[240px] flex-col border-t border-[#151b21] bg-[#0b0f14]">
            <div className="flex h-8 shrink-0 items-center gap-3 border-b border-[#1a222b] bg-[#161c23] px-3 text-[11px]">
              <span className="font-semibold text-gray-200">Lumen diameter profile</span>
              <span className="text-gray-500">{activeVessel.name}</span>
              <span className="ml-auto flex items-center gap-3 text-[10px] text-gray-400">
                <span>Min <b className="font-mono text-[#ff9aa8]">{fmt(activeProfile.min)} mm</b></span>
                <span>Max <b className="font-mono text-gray-200">{fmt(activeProfile.max)} mm</b></span>
                <span>Ref <b className="font-mono text-[#9bc6d1]">{fmt(activeProfile.refDiameter)} mm</b></span>
                <span>Stenosis <b className={`font-mono ${activeVessel.stenosisPct >= 50 ? 'text-[#ff9aa8]' : activeVessel.stenosisPct >= 25 ? 'text-[#ffd27a]' : 'text-[#8ee7cf]'}`}>{activeVessel.stenosisPct}%</b></span>
              </span>
            </div>
            <div className="min-h-0 flex-1 p-2">
              <div className="h-full min-h-[180px] w-full rounded border border-[#1b2a33] bg-[#091218]">
                <DiameterProfileChart
                  vessel={activeVessel}
                  profile={activeProfile}
                  sliceT={sliceT}
                  hoverT={hoverT}
                  onHoverT={setHoverT}
                  onPickT={(t) => { setSliceT(t); setHoverT(null); }}
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#1a222b] bg-[#10161c] px-3 py-1.5 text-[10px] text-gray-500">
              <span>Click the profile to move the cross-section cursor.</span>
              <span>Nominal diameter is shown as a dashed reference.</span>
              <span className="ml-auto font-mono text-gray-400">Length {fmt(activeVessel.lengthMm, 1)} mm</span>
            </div>
          </div>
        </div>

        {/* Right: analysis panel */}
        <aside className="flex w-full min-h-0 shrink-0 flex-col bg-[#10161c] xl:w-[390px]">
          {/* Summary */}
          <div className="border-b border-[#1a222b] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-300">Analysis summary</div>
                <div className="text-[10px] text-gray-500">{model.studyLabel}</div>
              </div>
              <span className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${model.source === 'demo' ? 'border-[#5a4a22] bg-[#3a2f12] text-[#ffd37a]' : 'border-[#2a6658] bg-[#153832] text-[#8ee7cf]'}`}>
                {model.source === 'demo' ? 'Demo' : 'Traced'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {kpiCard('Centerline length', `${fmt(totalLength, 0)} mm`, 'neutral')}
              {kpiCard('Branches analyzed', String(model.vessels.length), 'neutral')}
              {kpiCard('Moderate stenoses', String(moderateCount), moderateCount > 0 ? 'warn' : 'neutral')}
              {kpiCard('Significant stenoses', String(severeCount), severeCount > 0 ? 'danger' : 'neutral')}
            </div>
          </div>

          {/* Vessel tree */}
          <div className="min-h-0 flex-1 overflow-auto border-b border-[#1a222b] p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-gray-300">Vessels</div>
              <div className="text-[10px] text-gray-500">{model.vessels.length} items</div>
            </div>
            <div className="space-y-2">
              {Array.from(new Set(model.vessels.map((v) => v.group))).map((group) => (
                <div key={group}>
                  <div className="mb-1 px-1 text-[9px] font-semibold uppercase tracking-wider text-gray-500">{group}</div>
                  <div className="space-y-1">
                    {model.vessels.filter((v) => v.group === group).map((v) => {
                      const active = v.id === activeVessel.id;
                      return (
                        <button
                          key={v.id}
                          onClick={() => {
                            setActiveVesselId(v.id);
                            const p = model.source === 'trace' ? activeProfile : getDemoProfile(v);
                            setSliceT(p.stenosisPos);
                          }}
                          className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left transition-colors ${active ? 'border-[#3d8bfd] bg-[#183050] text-white' : 'border-[#28333d] bg-[#131a21] hover:bg-[#18212a] text-gray-200'}`}
                        >
                          <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${v.stenosisPct >= 50 ? 'bg-[#ff7181]' : v.stenosisPct >= 20 ? 'bg-[#ffc357]' : 'bg-[#45d6a5]'}`} />
                          <span className="min-w-0 flex-1">
                            <span className={`block truncate text-[11px] ${v.depth > 0 ? 'pl-2' : ''}`}>{v.name}</span>
                            <span className="block truncate text-[9px] text-gray-500">{fmt(v.lengthMm, 0)} mm · {v.calcification.toLowerCase()} Ca²⁺</span>
                          </span>
                          <span className="shrink-0 font-mono text-[10px] text-gray-300">{fmt(v.dMin)}<span className="text-gray-500"> mm</span></span>
                          <span className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] ${v.stenosisPct >= 50 ? 'bg-[#5a1f2a] text-[#ffb2bd]' : v.stenosisPct >= 20 ? 'bg-[#4a3a18] text-[#ffd37a]' : 'bg-[#16352d] text-[#8ee7cf]'}`}>
                            {v.stenosisPct}%
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Tabs */}
          <div className="shrink-0 border-b border-[#1a222b] px-3 pt-2">
            <div className="flex gap-1">
              {([
                ['cross', 'Cross-section'],
                ['findings', `Findings (${model.findings.length})`],
                ['plan', 'Stent plan'],
              ] as const).map(([id, label]) => (
                <button
                  key={id}
                  onClick={() => setTab(id)}
                  className={`rounded-t border border-b-0 px-2.5 py-1.5 text-[10px] ${tab === id ? 'border-[#3a5260] bg-[#16222c] text-white' : 'border-transparent text-gray-400 hover:text-gray-200'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-[220px] overflow-auto p-3">
            {tab === 'cross' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-[11px] font-semibold text-gray-200">{activeVessel.name}</div>
                  {severityBadge(activeVessel)}
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-gray-500">Min diameter</div><div className="mt-0.5 font-mono text-gray-100">{fmt(activeProfile.min)} mm</div></div>
                  <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-gray-500">Max diameter</div><div className="mt-0.5 font-mono text-gray-100">{fmt(activeProfile.max)} mm</div></div>
                  <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-gray-500">Area (at cursor)</div><div className="mt-0.5 font-mono text-gray-100">{fmt(currentArea)} mm²</div></div>
                  <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-gray-500">Stenosis (at cursor)</div><div className={`mt-0.5 font-mono ${currentStenosis >= 50 ? 'text-[#ff9aa8]' : currentStenosis >= 25 ? 'text-[#ffd27a]' : 'text-[#8ee7cf]'}`}>{currentStenosis}%</div></div>
                  <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-gray-500">Reference diameter</div><div className="mt-0.5 font-mono text-gray-100">{fmt(activeProfile.refDiameter)} mm</div></div>
                  <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-1.5"><div className="text-[9px] uppercase tracking-wide text-gray-500">Length</div><div className="mt-0.5 font-mono text-gray-100">{fmt(activeVessel.lengthMm, 1)} mm</div></div>
                </div>
                <div className="rounded border border-[#28333d] bg-[#121a21] px-2 py-2 text-[10px] text-gray-400">
                  <div className="flex justify-between"><span>Location</span><span className="text-gray-200">{activeVessel.location}</span></div>
                  <div className="mt-1 flex justify-between"><span>Calcification</span><span className={calcColor(activeVessel.calcification)}>{activeVessel.calcification}</span></div>
                  <div className="mt-1 flex justify-between"><span>Cursor position</span><span className="font-mono text-gray-200">{Math.round(sliceT * 100)}% · {fmt(sliceT * activeVessel.lengthMm, 1)} mm</span></div>
                </div>
                <p className="text-[10px] leading-relaxed text-gray-500">
                  {model.source === 'demo'
                    ? 'Demo cross-section is schematic. Trace a centerline on a loaded CT volume to compute a profile from real image data.'
                    : 'Cross-section is sampled from the loaded volume around the traced centerline (perpendicular in-plane patch). Diameter is estimated from the profile at the selected position.'}
                </p>
              </div>
            )}

            {tab === 'findings' && (
              <div className="space-y-2">
                {model.findings.length === 0 ? (
                  <div className="rounded border border-[#28333d] bg-[#121a21] p-3 text-[11px] text-gray-400">
                    <div className="flex items-center gap-2 text-[#8ee7cf]"><CheckCircle2 size={14} /> No significant findings above threshold.</div>
                    <p className="mt-2 text-[10px] text-gray-500">Findings are detected from the diameter profile (stenosis {'>='} 15%).</p>
                  </div>
                ) : (
                  model.findings.map((f, i) => (
                    <button
                      key={`${f.vesselId}-${i}`}
                      onClick={() => { setActiveVesselId(f.vesselId); setTab('cross'); }}
                      className={`w-full rounded border px-2.5 py-2 text-left ${f.severity === 'severe' ? 'border-[#6a2f3a] bg-[#2a161a]' : 'border-[#6a5624] bg-[#2a2214]'} hover:brightness-110`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-[11px] font-medium text-gray-100">{f.title}</div>
                          <div className="mt-0.5 text-[10px] text-gray-400">{f.detail}</div>
                        </div>
                        <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] ${f.severity === 'severe' ? 'bg-[#5a1f2a] text-[#ffb2bd]' : 'bg-[#4a3a18] text-[#ffd37a]'}`}>{f.level}</span>
                      </div>
                      <div className="mt-2 flex items-center gap-3 text-[10px] text-gray-400">
                        <span className="font-mono text-gray-200">{f.stenosisPct}%</span>
                        <span>min Ø {fmt(f.dMin)} mm</span>
                        <span className="text-gray-500">{f.location}</span>
                      </div>
                    </button>
                  ))
                )}
                <div className="rounded border border-[#28333d] bg-[#121a21] p-2.5 text-[10px] text-gray-500">
                  <div className="flex items-start gap-2">
                    <Info size={13} className="mt-0.5 shrink-0 text-[#7fb6c8]" />
                    <span>Automated findings are decision-support only. Confirm measurements on source images / MPR before clinical use.</span>
                  </div>
                </div>
              </div>
            )}

            {tab === 'plan' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-[11px] font-semibold text-gray-200">Stent plan</div>
                  <div className="text-[10px] text-gray-500">{activeVessel.short}</div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10px] text-gray-400">
                    <span className="mb-1 block">Length (mm)</span>
                    <input type="number" min={10} max={200} step={1} value={stentPlan.lengthMm}
                      onChange={(e) => updateStent({ lengthMm: clamp(Number(e.target.value) || 0, 10, 200) })}
                      className="w-full rounded border border-[#3a4652] bg-[#0f151b] px-2 py-1.5 font-mono text-[11px] text-gray-100 outline-none focus:border-[#3d8bfd]" />
                  </label>
                  <label className="text-[10px] text-gray-400">
                    <span className="mb-1 block">Diameter (mm)</span>
                    <input type="number" min={2} max={40} step={0.5} value={stentPlan.diameterMm}
                      onChange={(e) => updateStent({ diameterMm: clamp(Number(e.target.value) || 0, 2, 40) })}
                      className="w-full rounded border border-[#3a4652] bg-[#0f151b] px-2 py-1.5 font-mono text-[11px] text-gray-100 outline-none focus:border-[#3d8bfd]" />
                  </label>
                </div>
                <label className="block text-[10px] text-gray-400">
                  <div className="mb-1 flex items-center justify-between"><span>Oversizing</span><span className="font-mono text-gray-200">{stentPlan.oversizingPct}%</span></div>
                  <input type="range" min={0} max={30} step={1} value={stentPlan.oversizingPct}
                    onChange={(e) => updateStent({ oversizingPct: Number(e.target.value) })}
                    className="w-full accent-[#3d8bfd]" />
                </label>
                <div className="rounded border border-[#28333d] bg-[#121a21] px-2.5 py-2 text-[10px]">
                  <div className="flex justify-between py-0.5"><span className="text-gray-400">Proximal landing zone</span><span className="font-mono text-gray-200">{stentPlan.proximalLandingMm} mm · Ø {fmt(stentPlan.proximalDiameterMm)}</span></div>
                  <div className="flex justify-between py-0.5"><span className="text-gray-400">Distal landing zone</span><span className="font-mono text-gray-200">{stentPlan.distalLandingMm} mm · Ø {fmt(stentPlan.distalDiameterMm)}</span></div>
                  <div className="flex justify-between py-0.5"><span className="text-gray-400">Reference diameter</span><span className="font-mono text-gray-200">{fmt(activeVessel.refDiameter)} mm</span></div>
                  <div className="flex justify-between py-0.5"><span className="text-gray-400">Vessel min / max</span><span className="font-mono text-gray-200">{fmt(activeVessel.dMin)} / {fmt(activeVessel.dMax)} mm</span></div>
                </div>
                <div className="rounded border border-[#2a4a46] bg-[#112322] p-2.5 text-[10px] leading-relaxed text-[#b9dedd]">
                  <div className="mb-1 flex items-center gap-1.5 font-medium text-[#8ee7cf]"><CheckCircle2 size={12} /> Planning note</div>
                  {stentPlan.note}
                </div>
                {activeVessel.calcification === 'Heavy' && (
                  <div className="rounded border border-[#6a5624] bg-[#2a2214] p-2.5 text-[10px] leading-relaxed text-[#ffdca0]">
                    <div className="mb-1 flex items-center gap-1.5 font-medium"><AlertTriangle size={12} /> Heavy calcification</div>
                    Heavy calcification detected. Consider pre-dilatation and confirm device apposition on cross-sections.
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Report modal */}
      {showReport && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60 p-4" onPointerDown={(e) => e.target === e.currentTarget && setShowReport(false)}>
          <div className="flex max-h-[92vh] w-full max-w-[980px] flex-col overflow-hidden rounded border border-[#4a5260] bg-[#f7fafb] text-[#1f2f36] shadow-2xl">
            <div className="flex items-center gap-3 border-b border-[#d7e3e7] bg-[#eef4f6] px-4 py-2.5">
              <div>
                <div className="text-[13px] font-semibold text-[#17333a]">Vessel analysis report</div>
                <div className="text-[10px] text-[#607a84]">Structured summary · {model.source === 'demo' ? 'demo data' : 'traced from loaded volume'}</div>
              </div>
              <div className="ml-auto flex items-center gap-2">
                <button onClick={exportJson} className="rounded border border-[#b9c9cf] bg-white px-2.5 py-1 text-[11px] text-[#23424a] hover:bg-[#f3f7f8]">Export JSON</button>
                <button onClick={() => window.print()} className="rounded border border-[#1f8f7a] bg-[#2aa889] px-2.5 py-1 text-[11px] font-medium text-white hover:brightness-105">Print</button>
                <button onClick={() => setShowReport(false)} className="rounded p-1 text-[#55707a] hover:bg-[#dfe9ec]" aria-label="Close report"><X size={16} /></button>
              </div>
            </div>
            <div className="overflow-auto p-6">
              <div className="mx-auto max-w-[860px]">
                <div className="mb-4 flex items-start justify-between gap-4 border-b border-[#d7e3e7] pb-4">
                  <div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-[#4f8f84]">MY-DICOM Viewer</div>
                    <h2 className="mt-1 text-[24px] font-semibold text-[#17333a]">Vessel analysis report</h2>
                    <p className="mt-1 text-[12px] text-[#5f7882]">{model.studyLabel} · {model.seriesLabel}</p>
                  </div>
                  <div className="text-right text-[11px] text-[#5f7882]">
                    <div className="font-medium text-[#23424a]">{model.patientLabel}</div>
                    <div>Generated {new Date().toLocaleString()}</div>
                    <div>{model.source === 'demo' ? 'Synthetic demo data' : 'Computed from traced centerline'}</div>
                  </div>
                </div>

                <div className="mb-5 grid grid-cols-4 gap-3">
                  {[
                    ['Centerline length', `${fmt(totalLength, 0)} mm`],
                    ['Branches analyzed', String(model.vessels.length)],
                    ['Moderate stenoses', String(moderateCount)],
                    ['Significant stenoses', String(severeCount)],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded border border-[#d7e3e7] bg-white px-3 py-2">
                      <div className="text-[18px] font-semibold text-[#17333a]">{v}</div>
                      <div className="text-[10px] uppercase tracking-wide text-[#6a838d]">{k}</div>
                    </div>
                  ))}
                </div>

                <div className="mb-5">
                  <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#3f6872]">Vessel measurements</h3>
                  <table className="w-full border-collapse text-[11px]">
                    <thead>
                      <tr className="bg-[#edf3f5] text-left text-[#58727c]">
                        {['Vessel', 'Length', 'Min Ø', 'Max Ø', 'Ref Ø', 'Stenosis', 'Calcification', 'Severity'].map((h) => (
                          <th key={h} className="border-b border-[#d7e3e7] px-2 py-1.5 font-medium">{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {model.vessels.map((v) => (
                        <tr key={v.id} className={v.id === activeVessel.id ? 'bg-[#fff8ea]' : 'bg-white'}>
                          <td className="border-b border-[#e6edef] px-2 py-1.5 font-medium text-[#1f3c44]">{v.name}</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5 font-mono">{fmt(v.lengthMm, 1)} mm</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5 font-mono">{fmt(v.dMin)} mm</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5 font-mono">{fmt(v.dMax)} mm</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5 font-mono">{fmt(v.refDiameter)} mm</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5 font-mono">{v.stenosisPct}%</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5">{v.calcification}</td>
                          <td className="border-b border-[#e6edef] px-2 py-1.5">{severityLabel(v)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="mb-5">
                  <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#3f6872]">Key findings</h3>
                  {model.findings.length === 0 ? (
                    <div className="rounded border border-[#d7e3e7] bg-white px-3 py-2 text-[11px] text-[#56717b]">No stenosis {'>='} 15% detected.</div>
                  ) : (
                    <div className="space-y-2">
                      {model.findings.map((f, i) => (
                        <div key={i} className="rounded border border-[#d7e3e7] bg-white px-3 py-2">
                          <div className="flex items-center justify-between gap-3">
                            <div className="text-[12px] font-medium text-[#1f3c44]">{f.title}</div>
                            <div className="font-mono text-[11px] text-[#7a3b45]">{f.stenosisPct}%</div>
                          </div>
                          <div className="mt-0.5 text-[11px] text-[#5f7882]">{f.detail} · min Ø {fmt(f.dMin)} mm (ref {fmt(f.refDiameter)} mm) · {f.location}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mb-5">
                  <h3 className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-[#3f6872]">Stent plan ({activeVessel.name})</h3>
                  <div className="rounded border border-[#d7e3e7] bg-white px-3 py-3 text-[11px] text-[#38545d]">
                    <div className="grid grid-cols-2 gap-x-6 gap-y-1">
                      <div>Suggested length: <b className="font-mono">{stentPlan.lengthMm} mm</b></div>
                      <div>Suggested diameter: <b className="font-mono">{fmt(stentPlan.diameterMm)} mm</b></div>
                      <div>Oversizing: <b className="font-mono">{stentPlan.oversizingPct}%</b></div>
                      <div>Reference diameter: <b className="font-mono">{fmt(activeVessel.refDiameter)} mm</b></div>
                      <div>Proximal landing zone: <b className="font-mono">{stentPlan.proximalLandingMm} mm</b> (Ø {fmt(stentPlan.proximalDiameterMm)} mm)</div>
                      <div>Distal landing zone: <b className="font-mono">{stentPlan.distalLandingMm} mm</b> (Ø {fmt(stentPlan.distalDiameterMm)} mm)</div>
                    </div>
                    <p className="mt-2 text-[#5f7882]">{stentPlan.note}</p>
                  </div>
                </div>

                <div className="rounded border border-[#eadfbe] bg-[#fff9ea] px-3 py-2 text-[10px] leading-relaxed text-[#6a5a3a]">
                  <b>Not for diagnostic use.</b> Measurements are derived from {model.source === 'demo' ? 'a synthetic demo dataset' : 'a user-traced centerline sampled from the loaded volume'} and are intended for decision support / planning workflow demonstration only. Confirm all measurements, stenosis grading, and device sizing on source images before clinical use. The source study data is not modified.
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
