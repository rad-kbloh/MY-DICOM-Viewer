/**
 * Canvas painters for the vessel workspace. All views are plain <canvas> widgets driven
 * by the session state — no React re-render inside the paint loops.
 *
 *  • CPR strip + cross-section + TV view with the lumen / wall overlay contour
 *  • diameter profile with landing zones, landmarks and the cursor
 *  • clock diagram (FEVAR)
 *  • overview RVRT (the 3D scene) is drawn by scene.ts
 */
import type { BranchCandidate, LandingZone, ProfileSample, SectionMeasurement } from './types';
import type { CprImage, SectionImage } from './section';

export const COLORS = {
  bg: '#0d1014',
  panel: '#151a20',
  grid: '#252c35',
  text: '#c8d0dc',
  dim: '#7d8794',
  accent: '#3d8bfd',
  lumen: '#ff5a4a',
  wall: '#ffc46a',
  center: '#7fe3ff',
  zone: 'rgba(61,139,253,0.16)',
  cursor: '#ffd633',
  branch: '#ff8b3d',
  ok: '#4cd964',
  warn: '#ffb020',
};

export interface CprViewOpts {
  /** arc -> x mapping range (mm) */
  fromArc: number;
  toArc: number;
  /** cursor arc (mm) */
  cursor: number;
  window: { wc: number; ww: number };
  zones: LandingZone[];
  branches: BranchCandidate[];
  markers: Array<{ arc: number; label: string; color?: string }>;
  showOverlay: boolean;
  /** true: draw the centreline-related markers */
  invert?: boolean;
}

function huToGray(v: number, wc: number, ww: number): number {
  const t = (v - (wc - ww / 2)) / (ww || 1);
  return t < 0 ? 0 : t > 1 ? 255 : Math.round(t * 255);
}

/** paint a sampled image (HU + masks) into an offscreen canvas at native size */
function imageCanvas(img: CprImage | SectionImage, wc: number, ww: number, overlays: boolean): HTMLCanvasElement {
  const w = 'w' in img ? img.w : img.n;
  const h = 'h' in img ? img.h : img.n;
  const hu = img.hu;
  const lumen = img.lumen;
  const wall = img.wall;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const id = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const g = huToGray(hu[i], wc, ww);
    let r = g;
    let gg = g;
    let b = g;
    if (overlays) {
      if (wall[i] > 0.35) {
        r = r * 0.5 + 255 * 0.5 * 0.55;
        gg = gg * 0.55 + 190 * 0.55 * 0.55;
        b = b * 0.6 + 60 * 0.55 * 0.55;
      }
      if (lumen[i] > 0.45) {
        r = r * 0.45 + 255 * 0.62;
        gg = gg * 0.45 + 70 * 0.62;
        b = b * 0.45 + 55 * 0.62;
      }
    }
    id.data[i * 4] = r;
    id.data[i * 4 + 1] = gg;
    id.data[i * 4 + 2] = b;
    id.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

// ---------------------------------------------------------------------------------- CPR

export interface CprDraw {
  img: CprImage;
  opts: CprViewOpts;
  w: number;
  h: number;
  dpr: number;
  /** px per mm on screen (zoom) when the strip is longer than the canvas */
  scale: number;
  panMm: number;
}

/**
 * Draw the straightened aorta (CPR). Horizontal = arc length (mm), vertical = mm across
 * the vessel; the overlay shows the lumen contour and the stent landing zones.
 */
export function drawCpr(ctx: CanvasRenderingContext2D, d: CprDraw): { toArc: (x: number) => number; toX: (arc: number) => number; rowTop: number; rowBottom: number } {
  const { img, opts, w, h, dpr, scale, panMm } = d;
  ctx.save();
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  const padL = 34 * dpr;
  const padR = 8 * dpr;
  const padT = 18 * dpr;
  const padB = 20 * dpr;
  const availW = w - padL - padR;
  const availH = h - padT - padB;
  const arcSpan = img.w * img.mmPerPx;
  // fit rows to the height
  const rowScale = availH / (img.h * img.mmPerRow);
  const colScale = (availW / arcSpan) * scale;
  const k = Math.min(rowScale, colScale);
  const drawW = img.w * img.mmPerPx * k;
  const drawH = img.h * img.mmPerRow * k;
  const ox = padL - panMm * k;
  const oy = padT + (availH - drawH) / 2;
  const off = imageCanvas(img, opts.window.wc, opts.window.ww, true);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, ox, oy, drawW, drawH);

  const toX = (arc: number) => ox + (arc - img.arc0) * k;
  const toArc = (x: number) => img.arc0 + (x - ox) / k;

  // clip to the image band
  ctx.beginPath();
  ctx.rect(padL, oy, availW, drawH);
  ctx.clip();

  // landing zones
  for (const z of opts.zones) {
    if (z.toArc <= z.fromArc) continue;
    ctx.fillStyle = 'rgba(61,139,253,0.14)';
    ctx.fillRect(toX(z.fromArc), oy, (z.toArc - z.fromArc) * k, drawH);
    ctx.strokeStyle = 'rgba(61,139,253,0.75)';
    ctx.setLineDash([4 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(toX(z.fromArc), oy);
    ctx.lineTo(toX(z.fromArc), oy + drawH);
    ctx.moveTo(toX(z.toArc), oy);
    ctx.lineTo(toX(z.toArc), oy + drawH);
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // branches: vertical tick + clock
  for (const b of opts.branches) {
    const x = toX(b.ostiumArc);
    const y0 = oy + drawH * 0.08;
    ctx.strokeStyle = 'rgba(255,139,61,0.9)';
    ctx.lineWidth = 1.4 * dpr;
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y0 + 10 * dpr);
    ctx.stroke();
    ctx.fillStyle = '#ffb37a';
    ctx.font = `${9.5 * dpr}px "Segoe UI", Arial`;
    ctx.textAlign = 'center';
    ctx.fillText(`${fmtClock(b.clock)}h`, x, y0 - 3 * dpr);
  }
  // centreline
  ctx.strokeStyle = 'rgba(127,227,255,0.55)';
  ctx.lineWidth = 1 * dpr;
  ctx.setLineDash([2 * dpr, 3 * dpr]);
  ctx.beginPath();
  ctx.moveTo(padL, oy + drawH / 2);
  ctx.lineTo(padL + availW, oy + drawH / 2);
  ctx.stroke();
  ctx.setLineDash([]);
  // ruler
  ctx.fillStyle = COLORS.dim;
  ctx.font = `${9.5 * dpr}px Arial`;
  ctx.textAlign = 'center';
  const step = arcSpan > 400 ? 50 : arcSpan > 200 ? 20 : 10;
  const a0 = Math.ceil(img.arc0 / step) * step;
  for (let a = a0; a <= img.arc0 + arcSpan; a += step) {
    const x = toX(a);
    if (x < padL || x > padL + availW) continue;
    ctx.fillRect(x - 0.5 * dpr, oy + drawH + 2 * dpr, dpr, 4 * dpr);
    ctx.fillText(String(Math.round(a)), x, oy + drawH + 15 * dpr);
  }
  // cursor
  const cx = toX(opts.cursor);
  ctx.strokeStyle = COLORS.cursor;
  ctx.lineWidth = 1.4 * dpr;
  ctx.beginPath();
  ctx.moveTo(cx, oy);
  ctx.lineTo(cx, oy + drawH);
  ctx.stroke();
  ctx.fillStyle = COLORS.cursor;
  ctx.beginPath();
  ctx.moveTo(cx - 5 * dpr, oy);
  ctx.lineTo(cx + 5 * dpr, oy);
  ctx.lineTo(cx, oy + 6 * dpr);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // labels
  ctx.fillStyle = COLORS.dim;
  ctx.font = `${9.5 * dpr}px Arial`;
  ctx.textAlign = 'left';
  ctx.fillText('prox', padL, padT - 6 * dpr);
  ctx.textAlign = 'right';
  ctx.fillText('dist', w - padR, padT - 6 * dpr);
  ctx.save();
  ctx.translate(11 * dpr, oy + drawH / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.fillText('mm across', 0, 0);
  ctx.restore();
  return { toArc, toX, rowTop: oy, rowBottom: oy + drawH };
}

const fmtClock = (h: number) => (Math.abs(h - 12) < 0.05 ? '12' : h.toFixed(1).replace(/\.0$/, ''));

// ---------------------------------------------------------------------------------- cross-section

export interface SectionDraw {
  img: SectionImage;
  w: number;
  h: number;
  dpr: number;
  window: { wc: number; ww: number };
  showMeasure: boolean;
  branchMarker?: { clock: number; label: string } | null;
  title?: string;
  subtitle?: string;
  showClock?: boolean;
}

/** draw a cross-section with the contour, diameters and a clock bezel */
export function drawSection(ctx: CanvasRenderingContext2D, d: SectionDraw) {
  const { img, w, h, dpr } = d;
  ctx.save();
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  const pad = 10 * dpr;
  const side = Math.min(w, h) - pad * 2;
  const ox = (w - side) / 2;
  const oy = (h - side) / 2;
  const off = imageCanvas(img, d.window.wc, d.window.ww, true);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(off, ox, oy, side, side);

  const mmPerPx = img.mmPerPx;
  const scale = side / (img.n * mmPerPx);
  const cx = ox + side / 2;
  const cy = oy + side / 2;
  const m = img.measurement as SectionMeasurement | null;

  if (m) {
    // contour
    ctx.strokeStyle = 'rgba(255,150,90,0.95)';
    ctx.lineWidth = 1.4 * dpr;
    ctx.beginPath();
    m.outline.forEach(([u, v], i) => {
      const x = cx + u * scale;
      const y = cy - v * scale;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.closePath();
    ctx.stroke();
    if (d.showMeasure) {
      // min / max diameter lines
      let kMin = 0;
      let kMax = 0;
      for (let k = 0; k < m.radii.length; k++) {
        const pair = m.radii[k] + m.radii[(k + m.radii.length / 2) % m.radii.length];
        const best = m.radii[kMin] + m.radii[(kMin + m.radii.length / 2) % m.radii.length];
        const worst = m.radii[kMax] + m.radii[(kMax + m.radii.length / 2) % m.radii.length];
        if (pair < best) kMin = k;
        if (pair > worst) kMax = k;
      }
      const line = (k: number, color: string) => {
        const a = (k / m.radii.length) * Math.PI * 2;
        const b = a + Math.PI;
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.2 * dpr;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * m.radii[k] * scale, cy - Math.sin(a) * m.radii[k] * scale);
        ctx.lineTo(cx + Math.cos(b) * m.radii[(k + m.radii.length / 2) % m.radii.length] * scale, cy - Math.sin(b) * m.radii[(k + m.radii.length / 2) % m.radii.length] * scale);
        ctx.stroke();
      };
      line(kMin, '#4cd964');
      if (kMax !== kMin) line(kMax, '#ffb020');
      const bars = [`Ø eq ${m.dEq.toFixed(1)} mm`, `min ${m.dMin.toFixed(1)} / max ${m.dMax.toFixed(1)}`];
      ctx.font = `${10.5 * dpr}px Arial`;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#e8eef8';
      bars.forEach((b, i) => {
        const y = h - pad - (bars.length - 1 - i) * 13 * dpr;
        ctx.strokeStyle = 'rgba(0,0,0,0.95)';
        ctx.lineWidth = 3 * dpr;
        ctx.strokeText(b, pad, y);
        ctx.fillText(b, pad, y);
      });
    }
  }
  // branch direction marker (clock)
  if (d.branchMarker && d.showClock) {
    const a = (d.branchMarker.clock / 12) * Math.PI * 2;
    const rr = side * 0.42;
    const x = cx + Math.sin(a) * rr;
    const y = cy - Math.cos(a) * rr;
    ctx.fillStyle = '#ff8b3d';
    ctx.beginPath();
    ctx.arc(x, y, 4 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ff8b3d';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.fillStyle = '#ffcf9e';
    ctx.font = `${10 * dpr}px Arial`;
    ctx.fillText(d.branchMarker.label, x + 6 * dpr, y + 3 * dpr);
  }
  if (d.showClock) {
    // clock bezel
    ctx.fillStyle = COLORS.dim;
    ctx.font = `${9.5 * dpr}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let hh = 1; hh <= 12; hh++) {
      const a = (hh / 12) * Math.PI * 2;
      const rr = side / 2 + 5 * dpr;
      const x = cx + Math.sin(a) * rr;
      const y = cy - Math.cos(a) * rr;
      if (x < 0 || y < 0 || x > w || y > h) continue;
      const txt = String(hh);
      ctx.strokeStyle = 'rgba(0,0,0,0.9)';
      ctx.lineWidth = 3 * dpr;
      ctx.strokeText(txt, x, y);
      ctx.fillText(txt, x, y);
    }
    ctx.textBaseline = 'alphabetic';
  }
  if (d.title) {
    ctx.fillStyle = '#e8eef8';
    ctx.font = `600 ${10.5 * dpr}px Arial`;
    ctx.textAlign = 'left';
    ctx.fillText(d.title, pad, pad + 10 * dpr);
  }
  if (d.subtitle) {
    ctx.fillStyle = COLORS.dim;
    ctx.font = `${9.5 * dpr}px Arial`;
    ctx.textAlign = 'right';
    ctx.fillText(d.subtitle, w - pad, pad + 10 * dpr);
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------------- profile

export interface ProfileDraw {
  profile: ProfileSample[];
  w: number;
  h: number;
  dpr: number;
  cursor: number;
  zones: LandingZone[];
  branches: BranchCandidate[];
  selectedBranch: number | null;
  /** pending zone edge being dragged */
  mode: 'evar' | 'tevar' | 'fevar';
  totalLength: number;
  showOuter: boolean;
  maxDiameter: { d: number; arc: number } | null;
}

export interface ProfileHit {
  x0: number;
  y0: number;
  w: number;
  h: number;
  arcMin: number;
  arcMax: number;
  dMax: number;
  toX: (arc: number) => number;
  toY: (d: number) => number;
}

export function drawProfile(ctx: CanvasRenderingContext2D, d: ProfileDraw): ProfileHit {
  const { profile, w, h, dpr } = d;
  ctx.save();
  ctx.fillStyle = COLORS.panel;
  ctx.fillRect(0, 0, w, h);
  const padL = 34 * dpr;
  const padR = 10 * dpr;
  const padT = 12 * dpr;
  const padB = 18 * dpr;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const arcMax = Math.max(10, d.totalLength || profile[profile.length - 1]?.arc || 10);
  const dMax = Math.max(20, ...profile.map((p) => p.outerMax ?? p.dMax ?? p.dEq));
  const toX = (arc: number) => padL + (arc / arcMax) * plotW;
  const toY = (diam: number) => padT + plotH - (diam / dMax) * plotH;

  // grid
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1;
  ctx.font = `${9 * dpr}px Arial`;
  ctx.fillStyle = COLORS.dim;
  const dStep = dMax > 60 ? 20 : dMax > 30 ? 10 : 5;
  for (let dd = 0; dd <= dMax; dd += dStep) {
    const y = toY(dd);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(String(dd), padL - 4 * dpr, y + 3 * dpr);
  }
  const aStep = arcMax > 400 ? 100 : arcMax > 200 ? 50 : 25;
  for (let a = 0; a <= arcMax; a += aStep) {
    const x = toX(a);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.fillText(String(a), x, h - 5 * dpr);
  }

  // zones
  for (const z of d.zones) {
    if (z.toArc <= z.fromArc) continue;
    const color = z.key === 'proximal' ? 'rgba(61,139,253,0.18)' : z.key === 'distal' ? 'rgba(76,217,100,0.15)' : 'rgba(255,159,26,0.12)';
    ctx.fillStyle = color;
    ctx.fillRect(toX(z.fromArc), padT, Math.max(1, toX(z.toArc) - toX(z.fromArc)), plotH);
    ctx.fillStyle = z.key === 'proximal' ? '#7fb2ff' : z.key === 'distal' ? '#8fe0a0' : '#ffc77a';
    ctx.font = `${9 * dpr}px Arial`;
    ctx.textAlign = 'left';
    ctx.fillText(z.key === 'proximal' ? 'prox' : z.key === 'distal' ? 'dist' : z.key, toX(z.fromArc) + 3 * dpr, padT + 10 * dpr);
  }

  const series = (key: 'dEq' | 'dMin' | 'dMax' | 'outerEq' | 'outerMin' | 'outerMax', color: string, wd: number, dash: boolean, show: boolean) => {
    if (!show) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = wd * dpr;
    ctx.setLineDash(dash ? [4 * dpr, 3 * dpr] : []);
    ctx.beginPath();
    profile.forEach((p, i) => {
      const v = p[key];
      if (v == null) return;
      const x = toX(p.arc);
      const y = toY(v);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  };
  series('outerMax', '#ffb020', 1, true, d.showOuter);
  series('outerMin', '#8a6a2a', 1, true, d.showOuter);
  series('dMax', '#ff8b6a', 1, false, true);
  series('dMin', '#7ac6ff', 1, false, true);
  series('dEq', '#f2f6ff', 1.8, false, true);
  if (d.showOuter) series('outerEq', '#ffc46a', 1.6, false, true);

  // max diameter marker
  if (d.maxDiameter && d.maxDiameter.d > 0) {
    const x = toX(d.maxDiameter.arc);
    const y = toY(d.maxDiameter.d);
    ctx.fillStyle = '#ff5a4a';
    ctx.beginPath();
    ctx.arc(x, y, 3.2 * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `${9 * dpr}px Arial`;
    ctx.textAlign = 'center';
    ctx.fillText(`max ${d.maxDiameter.d.toFixed(0)}`, x, y - 6 * dpr);
  }

  // branches
  for (const b of d.branches) {
    const x = toX(b.ostiumArc);
    const sel = b.id === d.selectedBranch;
    ctx.strokeStyle = sel ? COLORS.cursor : '#ff8b3d';
    ctx.lineWidth = (sel ? 2 : 1.2) * dpr;
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, padT + plotH);
    ctx.stroke();
    if (sel) {
      ctx.fillStyle = COLORS.cursor;
      ctx.beginPath();
      ctx.arc(x, toY(0) - 6 * dpr, 3 * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // cursor
  const cx = toX(d.cursor);
  ctx.strokeStyle = COLORS.cursor;
  ctx.lineWidth = 1.3 * dpr;
  ctx.beginPath();
  ctx.moveTo(cx, padT);
  ctx.lineTo(cx, padT + plotH);
  ctx.stroke();
  ctx.restore();
  return { x0: padL, y0: padT, w: plotW, h: plotH, arcMin: 0, arcMax, dMax, toX, toY };
}

// ---------------------------------------------------------------------------------- clock diagram

export interface ClockDraw {
  branches: BranchCandidate[];
  selected: number | null;
  w: number;
  h: number;
  dpr: number;
  radiusNorm: number;
}

/** FEVAR clock diagram: the aorta cross-section with each branch at its clock position */
export function drawClock(ctx: CanvasRenderingContext2D, d: ClockDraw) {
  const { w, h, dpr } = d;
  ctx.save();
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, w, h);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) / 2 - 20 * dpr;
  ctx.strokeStyle = COLORS.grid;
  ctx.lineWidth = 1 * dpr;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.15, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,90,74,0.5)';
  ctx.stroke();
  ctx.fillStyle = COLORS.dim;
  ctx.font = `${9.5 * dpr}px Arial`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let hh = 1; hh <= 12; hh++) {
    const a = (hh / 12) * Math.PI * 2;
    const x = cx + Math.sin(a) * (r + 10 * dpr);
    const y = cy - Math.cos(a) * (r + 10 * dpr);
    ctx.fillText(String(hh), x, y);
    ctx.beginPath();
    ctx.moveTo(cx + Math.sin(a) * r, cy - Math.cos(a) * r);
    ctx.lineTo(cx + Math.sin(a) * (r + 4 * dpr), cy - Math.cos(a) * (r + 4 * dpr));
    ctx.strokeStyle = COLORS.grid;
    ctx.stroke();
  }
  ctx.fillStyle = '#5a6472';
  ctx.font = `${8.5 * dpr}px Arial`;
  ctx.fillText('ANT', cx, cy - r * 0.35);
  ctx.fillText('POST', cx, cy + r * 0.4);
  ctx.fillText('L', cx + r * 0.35, cy + 3 * dpr);
  ctx.fillText('R', cx - r * 0.35, cy + 3 * dpr);
  for (const b of d.branches) {
    const a = (b.clock / 12) * Math.PI * 2;
    const rr = r * (0.55 + 0.35 * d.radiusNorm);
    const x = cx + Math.sin(a) * rr;
    const y = cy - Math.cos(a) * rr;
    const sel = b.id === d.selected;
    ctx.fillStyle = sel ? COLORS.cursor : COLORS.branch;
    ctx.beginPath();
    ctx.arc(x, y, (sel ? 7 : 5) * dpr, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#14181d';
    ctx.font = `600 ${8 * dpr}px Arial`;
    ctx.fillText(String(b.id), x, y + 0.5 * dpr);
    if (sel) {
      ctx.fillStyle = COLORS.cursor;
      ctx.font = `${9 * dpr}px Arial`;
      ctx.textAlign = a > Math.PI ? 'right' : 'left';
      ctx.fillText(`${fmtClock(b.clock)} h · Ø ${b.diameter.toFixed(1)}`, x + (a > Math.PI ? -10 : 10) * dpr, y);
      ctx.textAlign = 'center';
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------------------- overview (mask MIP)

/**
 * Small axial/coronal overview drawn straight from the segmentation — gives the user a
 * "where am I" map next to the CPR. Centre of the current cross-section is marked.
 */
export interface OverviewDraw {
  mask: Uint8Array;
  cols: number;
  rows: number;
  depth: number;
  w: number;
  h: number;
  dpr: number;
  /** axial slice index of the cursor, and sagittal/coronal indices */
  cursor: [number, number, number];
  plane: 'axial' | 'coronal';
  branches?: Array<{ clock: number; x: number; y: number; z: number; label: string }>;
}

export function drawOverview(ctx: CanvasRenderingContext2D, d: OverviewDraw) {
  const { mask, cols, rows, depth, w, h, dpr } = d;
  const img = ctx.createImageData(w, h);
  const isAxial = d.plane === 'axial';
  const sw = isAxial ? cols : cols;
  const sh = isAxial ? rows : depth;
  const scale = Math.min(w / sw, h / sh);
  const ox = (w - sw * scale) / 2;
  const oy = (h - sh * scale) / 2;
  const k = isAxial ? d.cursor[2] : d.cursor[1];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = Math.floor((x - ox) / scale);
      const j = Math.floor((y - oy) / scale);
      let v = 0;
      let lum = 0;
      if (i >= 0 && i < sw && j >= 0 && j < sh) {
        if (isAxial) {
          const z = k;
          if (z >= 0 && z < depth) {
            const p = i + cols * (j + rows * z);
            lum = mask[p];
            v = lum;
          }
        } else {
          // coronal: y = depth (top = deep?), x = column
          const jj = j;
          if (jj >= 0 && jj < rows) {
            const p = i + cols * (jj + rows * k);
            lum = mask[p];
            v = lum;
          }
        }
      }
      const o = (y * w + x) * 4;
      img.data[o] = v ? 255 : 10;
      img.data[o + 1] = v ? 90 : 13;
      img.data[o + 2] = v ? 70 : 17;
      img.data[o + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  // cursor crosshair
  const cx = ox + (isAxial ? d.cursor[0] : d.cursor[0]) * scale;
  const cy = oy + (isAxial ? d.cursor[1] : d.cursor[1]) * scale;
  ctx.strokeStyle = COLORS.cursor;
  ctx.lineWidth = 1 * dpr;
  ctx.beginPath();
  ctx.moveTo(cx - 6 * dpr, cy);
  ctx.lineTo(cx + 6 * dpr, cy);
  ctx.moveTo(cx, cy - 6 * dpr);
  ctx.lineTo(cx, cy + 6 * dpr);
  ctx.stroke();
  void lumExit();
}

function lumExit() {
  return 0;
}
