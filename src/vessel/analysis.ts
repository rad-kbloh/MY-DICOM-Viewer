/**
 * Vessel analysis — the numbers a 3mensio-style EVAR/TEVAR/FEVAR report shows.
 *
 *  • diameter profile along the centreline (iso-area Ø)
 *  • tortuosity index and the worst local angulation
 *  • aneurysm site: maximum diameter and where it is
 *  • landing zones (proximal / distal neck, iliacs): length, min/max/average
 *    diameter, angulation inside the zone, calcium and thrombus content
 *  • virtual stent planning: main body + limb selection from manufacturer lengths
 *    and diameters, with oversizing and warning rules
 *  • EVAR viability: neck length, neck diameter, angulation, thrombus and calcium
 */
import type { AnalysisMode, BranchCandidate, Centerline, CenterlinePoint, LandingZone, ProfileSample, Segmentation, StentPlan, VVol, V3 } from './types';
import { angulationBetween, interpByArc } from './section';
import { angleDeg, clamp, sampleTrilinear, vdot, vlen, vnorm, vsub } from './geometry';

export interface AnalysisInput {
  seg: Segmentation;
  vvol: VVol;
  cl: Centerline;
  branches: BranchCandidate[];
  mode: AnalysisMode;
  /** landing zone definitions, arc (mm) */
  zones: { proximal: [number, number]; distal: [number, number]; iliacL: [number, number]; iliacR: [number, number] };
}

export interface AnalysisResult {
  profile: ProfileSample[];
  tortuosity: number;
  maxTort: { value: number; arc: number };
  maxDiameter: { d: number; arc: number };
  zones: LandingZone[];
  plan: StentPlan;
  landmarks: Array<{ label: string; arc: number; diameter: number }>;
  bifurcationAngle: number;
  warnings: string[];
  notes: string[];
}

const CALC_HU = 300;
const SOFT_HU = 150;

/** sample the wall composition of a cross-section at a centreline point (percent) */
export function wallComposition(seg: Segmentation, vvol: VVol, p: CenterlinePoint): { calcPct: number; softPct: number } {
  const d = seg.dims;
  const decim = seg.decim;
  const R = p.radius + 3.5;
  const n = 48;
  let calc = 0;
  let soft = 0;
  let wallPts = 0;
  const b = { u: p.u, v: p.v };
  for (let ring = 1; ring <= 3; ring++) {
    const rr = p.radius + (ring * 3.5) / 3;
    for (let k = 0; k < n; k++) {
      const th = (k / n) * Math.PI * 2;
      const du = Math.sin(th) * rr;
      const dv = Math.cos(th) * rr;
      const world: V3 = [
        p.mm[0] + b.u[0] * du + b.v[0] * dv,
        p.mm[1] + b.u[1] * du + b.v[1] * dv,
        p.mm[2] + b.u[2] * du + b.v[2] * dv,
      ];
      const src = mmToSrc(vvol, world);
      const i = Math.round(src[0] / decim);
      const j = Math.round(src[1] / decim);
      const kk = Math.round(src[2] / decim);
      if (i < 0 || j < 0 || kk < 0 || i > d.cols - 1 || j > d.rows - 1 || kk > d.depth - 1) continue;
      const pi = i + d.cols * (j + d.rows * kk);
      if (!seg.wall[pi] && !seg.lumen[pi]) continue;
      const hu = sampleTrilinear(vvol.data, { cols: vvol.cols, rows: vvol.rows, depth: vvol.depth, sx: vvol.sx, sy: vvol.sy, sz: vvol.sz }, src[0], src[1], src[2]);
      wallPts++;
      if (hu >= CALC_HU) calc++;
      else if (hu < SOFT_HU) soft++;
      void R;
    }
  }
  if (!wallPts) return { calcPct: 0, softPct: 0 };
  return { calcPct: (100 * calc) / wallPts, softPct: (100 * soft) / wallPts };
}

function mmToSrc(vvol: VVol, p: V3): [number, number, number] {
  const d = vsub(p, vvol.origin);
  return [vdot(d, vvol.rowCos) / vvol.sx, vdot(d, vvol.colCos) / vvol.sy, vdot(d, vvol.normal) / vvol.sz];
}

/** diameter statistics in an arc window */
/**
 * Diameter statistics in an arc window. The *outer* diameter (lumen + wall/thrombus)
 * is the one stent planning uses when the wall can be segmented, because a stent seals
 * against the vessel wall, not the contrast column; the lumen diameter is reported too.
 */
export function zoneStats(pts: CenterlinePoint[], from: number, to: number) {
  const sel = pts.filter((p) => p.arc >= from && p.arc <= to);
  if (!sel.length) return { length: 0, dMin: 0, dMax: 0, dAvg: 0, lMin: 0, lMax: 0, lAvg: 0, angulation: 0, deltaAngle: 0 };
  let dMin = Infinity;
  let dMax = 0;
  let s = 0;
  let lMin = Infinity;
  let lMax = 0;
  let ls = 0;
  for (const p of sel) {
    const outer = p.outerEq ?? p.dEq ?? p.radius * 2;
    const lum = p.dEq || p.radius * 2;
    if (outer < dMin) dMin = outer;
    if (outer > dMax) dMax = outer;
    s += outer;
    if (lum < lMin) lMin = lum;
    if (lum > lMax) lMax = lum;
    ls += lum;
  }
  const a = interpByArc(pts, from);
  const b = interpByArc(pts, to);
  return {
    length: Math.max(0, to - from),
    dMin,
    dMax,
    dAvg: s / sel.length,
    lMin,
    lMax,
    lAvg: ls / sel.length,
    angulation: angulationBetween(pts, from, to),
    deltaAngle: angleDeg(a.tangent, b.tangent),
  };
}

const grade = (pct: number, lo: number, hi: number): 0 | 1 | 2 | 3 => (pct < lo ? 0 : pct < hi ? 1 : pct < hi * 2 ? 2 : 3);

export const CALC_GRADE_LABEL = ['None', 'Mild', 'Moderate', 'Severe'];
export const SOFT_GRADE_LABEL = ['None', 'Mild', 'Moderate', 'Severe'];

export function analyse(input: AnalysisInput): AnalysisResult {
  const { cl, zones, mode } = input;
  const pts = cl.pts;
  const warnings: string[] = [];
  const notes: string[] = [];

  // ---- profile, every ~2 mm
  const profile: ProfileSample[] = [];
  for (let arc = 0; arc <= cl.length + 1e-6; arc += 2) {
    const p = interpByArc(pts, Math.min(arc, cl.length));
    profile.push({
      arc: p.arc,
      dEq: p.dEq || p.radius * 2,
      dMin: p.dMin || p.radius * 2,
      dMax: p.dMax || p.radius * 2,
      outerEq: p.outerEq,
      outerMin: p.outerMin,
      outerMax: p.outerMax,
    });
  }

  // ---- tortuosity (path over chord) + worst local angulation in a 20 mm window
  let tortuosity = 1;
  let maxTort = { value: 0, arc: 0 };
  {
    let net = 0;
    for (let i = 1; i < pts.length; i++) net += vlen(vsub(pts[i].mm, pts[i - 1].mm));
    const chord = vlen(vsub(pts[pts.length - 1].mm, pts[0].mm));
    tortuosity = chord > 1e-6 ? net / chord : 1;
    for (const p of pts) {
      const a = interpByArc(pts, Math.max(0, p.arc - 10));
      const b = interpByArc(pts, Math.min(cl.length, p.arc + 10));
      const ang = angleDeg(a.tangent, b.tangent);
      if (ang > maxTort.value) maxTort = { value: ang, arc: p.arc };
    }
  }

  // ---- maximum diameter / aneurysm
  let maxDiameter = { d: 0, arc: 0 };
  for (const p of profile) {
    const outer = p.outerEq ?? p.dEq;
    if (outer > maxDiameter.d) maxDiameter = { d: outer, arc: p.arc };
  }

  // ---- landing zones
  const zoneDefs: Array<{ key: LandingZone['key']; label: string; range: [number, number] }> = [
    { key: 'proximal', label: mode === 'tevar' ? 'Proximal landing zone (arch)' : 'Proximal neck', range: zones.proximal },
    { key: 'distal', label: mode === 'tevar' ? 'Distal landing zone' : 'Distal neck / bifurcation', range: zones.distal },
    { key: 'iliacL', label: 'Left iliac landing zone', range: zones.iliacL },
    { key: 'iliacR', label: 'Right iliac landing zone', range: zones.iliacR },
  ];
  const landing: LandingZone[] = [];
  // a traced branch carries its own centreline: the iliac it reaches is measured there
  const tracedPath = (side: 'L' | 'R') => {
    const b = input.branches.find((q) => q.path.length > 3 && q.side === side && /iliac/i.test(q.name));
    return b ? b.path : null;
  };
  const landingPath: Partial<Record<LandingZone['key'], CenterlinePoint[]>> = {
    iliacL: tracedPath('L') ?? pts,
    iliacR: tracedPath('R') ?? pts,
  };
  for (const def of zoneDefs) {
    const [a, b] = def.range;
    if (b - a < 1) continue;
    const path = landingPath[def.key] ?? pts;
    const st = zoneStats(path, a, b);
    const mid = interpByArc(path, (a + b) / 2);
    const wc = wallComposition(input.seg, input.vvol, mid);
    landing.push({
      key: def.key,
      label: def.label,
      fromArc: a,
      toArc: b,
      length: st.length,
      dMin: st.dMin,
      dMax: st.dMax,
      dAvg: st.dAvg,
      lMin: st.lMin,
      lMax: st.lMax,
      lAvg: st.lAvg,
      angulation: st.angulation,
      deltaAngle: st.deltaAngle,
      calcPct: wc.calcPct,
      softPct: wc.softPct,
      calcGrade: grade(wc.calcPct, 4, 12),
      softGrade: grade(wc.softPct, 20, 50),
    });
  }

  // ---- bifurcation angle: angle between the two iliac take-off directions
  let bifurcationAngle = 0;
  {
    // the two diverging iliac continuations give the true bifurcation angle; fall back to
    // the last two iliac branches when only one side was detected
    const lower = input.branches.filter((b) => b.ostiumArc > cl.length * 0.62);
    const div = lower.filter((b) => b.diverging && /iliac/i.test(b.name)).slice(0, 2);
    const il = div.length === 2 ? div : lower.filter((b) => /iliac/i.test(b.name)).slice(0, 2);
    if (il.length === 2) bifurcationAngle = angleDeg(il[0].dir, il[1].dir);
    else {
      const a = interpByArc(pts, cl.length * 0.96);
      const b = interpByArc(pts, cl.length);
      bifurcationAngle = angleDeg(a.tangent, b.tangent);
    }
  }

  // ---- virtual stent plan
  const plan = planStent(mode, landing, maxDiameter, bifurcationAngle, warnings);
  if (mode !== 'tevar') {
    const prox = landing.find((z) => z.key === 'proximal');
    if (prox) {
      if (prox.length < 10) warnings.push(`Proximal neck is only ${prox.length.toFixed(0)} mm — below the usual 15 mm for standard EVAR.`);
      if (prox.dMax - prox.dMin > 4) warnings.push('Proximal neck is tapered or irregular (Ø varies by more than 4 mm).');
      if (prox.deltaAngle > 60) warnings.push(`Proximal neck angle ${prox.deltaAngle.toFixed(0)}° — consider a more flexible device or a fenestrated strategy.`);
      if (prox.softGrade >= 2) warnings.push('Thrombus at the proximal landing zone — risk of endoleak / migration.');
      if (prox.calcGrade >= 2) warnings.push('Heavy calcification at the proximal landing zone.');
    }
    const dist = landing.find((z) => z.key === 'distal');
    if (dist && dist.length < 10) warnings.push(`Distal neck is short (${dist.length.toFixed(0)} mm) — a bifurcated device may need to extend into the iliacs.`);
  } else {
    const prox = landing.find((z) => z.key === 'proximal');
    if (prox) {
      if (prox.length < 20) warnings.push('Proximal landing zone < 20 mm — consider a fenestrated / branched thoracic device.');
      if (prox.deltaAngle > 60) warnings.push(`Arch angulation ${prox.deltaAngle.toFixed(0)}° — risky landing zone.`);
    }
  }

  // ---- landmarks (for the report)
  const landmarks: Array<{ label: string; arc: number; diameter: number }> = [];
  const addLandmark = (label: string, arc: number) => {
    const p = interpByArc(pts, arc);
    landmarks.push({ label, arc, diameter: p.dEq || p.radius * 2 });
  };
  addLandmark(mode === 'tevar' ? 'Distal ascending aorta' : 'Lowest renal artery', zones.proximal[1]);
  addLandmark('Aneurysm maximum', maxDiameter.arc);
  addLandmark('Aortic bifurcation', zones.distal[1]);
  for (const b of input.branches) if (b.ostiumArc > 1) landmarks.push({ label: b.name, arc: b.ostiumArc, diameter: b.diameter });
  landmarks.sort((x, y) => x.arc - y.arc);

  if (maxDiameter.d < 30 && mode !== 'tevar') notes.push('Maximum aortic diameter below 30 mm — no aneurysm threshold reached.');
  if (tortuosity > 1.25) notes.push(`Marked tortuosity (index ${tortuosity.toFixed(2)}).`);

  return { profile, tortuosity, maxTort, maxDiameter, zones: landing, plan, landmarks, bifurcationAngle, warnings, notes };
}

// ---------------------------------------------------------------------------------- stent plan

/** manufacturer-flavoured device tables (mm) */
const MAIN_BODY = {
  diameter: [20, 22, 24, 26, 28, 30, 32, 34, 36],
  length: [100, 120, 145, 170],
};
const LIMB = {
  diameter: [10, 12, 13, 14, 16, 18, 20, 22, 24],
  length: [40, 60, 80, 100, 120, 140],
};
const TEVAR = {
  diameter: [24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46],
  length: [100, 150, 200],
};

const pick = (arr: number[], want: number) => arr.reduce((best, v) => (Math.abs(v - want) < Math.abs(best - want) ? v : best), arr[0]);

function choice(needDiameter: number, needLength: number, dTable: number[], lTable: number[], oversizePct: number): { diameter: number; length: number; needDiameter: number; needLength: number; oversizePct: number } {
  // device diameter = measured Ø × (1 + oversizing)
  const want = needDiameter * (1 + oversizePct / 100);
  return {
    diameter: pick(dTable, want),
    length: pick(lTable, needLength),
    needDiameter,
    needLength,
    oversizePct,
  };
}

export function planStent(
  mode: AnalysisMode,
  zones: LandingZone[],
  maxDiameter: { d: number; arc: number },
  bifurcationAngle: number,
  warnings: string[]
): StentPlan {
  const prox = zones.find((z) => z.key === 'proximal');
  const dist = zones.find((z) => z.key === 'distal');
  const ilL = zones.find((z) => z.key === 'iliacL');
  const ilR = zones.find((z) => z.key === 'iliacR');
  void bifurcationAngle;

  if (mode === 'tevar') {
    if (!prox || !dist) {
      return { proximal: null, distal: null, limbs: [], neckLength: 0, maxDiameter: maxDiameter.d, maxDiameterArc: maxDiameter.arc, bifurcationAngle, warnings, notes: [] };
    }
    // thoracic covered length = distance between the distal edge of the proximal landing and the proximal edge of the distal landing
    const deviceLength = Math.max(0, dist.fromArc - prox.toArc + 20); // 20 mm overlap at each end is typical
    const proxDev = choice(Math.max(prox.dMax, dist.dMax), TEVAR.length[0], TEVAR.diameter, TEVAR.length, 10);
    proxDev.length = pick(TEVAR.length, Math.max(deviceLength, 100));
    return {
      proximal: proxDev,
      distal: null,
      limbs: [],
      neckLength: prox.length,
      maxDiameter: maxDiameter.d,
      maxDiameterArc: maxDiameter.arc,
      bifurcationAngle,
      warnings,
      notes: [`Covered length between the landing zones: ${deviceLength.toFixed(0)} mm (includes 20 mm overlap).`],
    };
  }

  if (!prox || !dist) {
    return { proximal: null, distal: null, limbs: [], neckLength: 0, maxDiameter: maxDiameter.d, maxDiameterArc: maxDiameter.arc, bifurcationAngle, warnings, notes: [] };
  }
  const mainLen = Math.max(prox.length + (maxDiameter.arc - prox.toArc) + 30, 100);
  const main = choice(prox.dAvg, mainLen, MAIN_BODY.diameter, MAIN_BODY.length, 15);
  // limbs: cover from the distal graft edge down into the iliac landing zones
  const limbs: StentPlan['limbs'] = [];
  for (const [side, z] of [
    ['L', ilL],
    ['R', ilR],
  ] as const) {
    if (!z) {
      limbs.push({ side, device: null });
      continue;
    }
    const need = Math.max(z.length, 40) + 15;
    const dev = choice(z.dAvg, need, LIMB.diameter, LIMB.length, 15);
    // the ladder tops out at 24 mm: an iliac wider than that needs a flared / iliac
    // extension device, so report the requirement instead of a silently under-sized limb
    if (dev.diameter + 0.5 < dev.needDiameter * 1.05) {
      warnings.push(
        `${side} iliac measures ${dev.needDiameter.toFixed(1)} mm — wider than the 24 mm limb ladder. ` +
          `Use a flared iliac limb or plan an iliac branch device.`
      );
    }
    limbs.push({ side, device: dev });
  }
  const notes: string[] = [`Main body selected to cover ${mainLen.toFixed(0)} mm from the proximal neck.`];
  if (!ilL || !ilR) {
    const missing = !ilL && !ilR ? 'both common iliacs' : !ilL ? 'the left common iliac' : 'the right common iliac';
    notes.push(`Only one iliac is reached by this centreline — ${missing} could not be measured. Trace a branch centreline into it for a full limb plan.`);
    warnings.push(`Iliac limb not planned: ${missing} not covered by the centreline.`);
  }
  const neck = prox.length;
  if (neck < 15) warnings.push('Neck < 15 mm: standard EVAR may be unsuitable.');
  return {
    proximal: main,
    distal: main,
    limbs,
    neckLength: neck,
    maxDiameter: maxDiameter.d,
    maxDiameterArc: maxDiameter.arc,
    bifurcationAngle,
    warnings,
    notes,
  };
}

/** ideal C-arm projection (LAO/RAO, CRA/CAU) so the centreline lies flat on the detector */
export function cArmAngles(pts: CenterlinePoint[], from: number, to: number): { laoRao: number; craCau: number } {
  // average tangent
  let t: V3 = [0, 0, 0];
  for (const p of pts) if (p.arc >= from && p.arc <= to) t = [t[0] + p.tangent[0], t[1] + p.tangent[1], t[2] + p.tangent[2]];
  t = vnorm(t);
  // LAO/RAO aligns the vessel perpendicular to the left-right axis → rotate in the axial plane
  const side = vdot(t, [1, 0, 0]);
  const post = vdot(t, [0, 1, 0]);
  const lao = Math.atan2(side, post) * (180 / Math.PI);
  // CRANIAL/CAUDAL tips the vessel perpendicular to the vertical axis
  const cra = Math.asin(clamp(-t[2], -1, 1)) * (180 / Math.PI);
  return { laoRao: clamp(lao, -90, 90), craCau: clamp(cra, -60, 60) };
}

