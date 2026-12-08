/**
 * Side-branch detection — the basis of the FEVAR clock-position analysis.
 *
 * Every 2 mm along the aorta centreline the EDT of the lumen is probed on a ring
 * around the centre. A side branch (renal, SMA, coeliac, IMA, subclavian, arch
 * vessel, iliac) opens onto the aorta as a local bulge of that ring profile:
 *
 *   1. ring profiles are computed perpendicular to the local tangent, with the
 *      in-plane axis pinned to the patient's left, so the angle is a clock position
 *      seen from the feet (12 = anterior);
 *   2. a lobe closer to the aorta wall than the ring median is a candidate;
 *   3. candidates are linked along the centreline; a group of ≥ 2 consecutive
 *      stations is a branch → its clock position, ostium diameter and take-off
 *      direction are recorded;
 *   4. a probe walks outwards from the ostium along the take-off direction, so the
 *      branch length and a short branch centreline can be reported too.
 *
 * This mirrors what 3mensio's FEVAR planning view shows for the visceral segment.
 */
import type { BranchCandidate, Centerline, CenterlinePoint, Segmentation, VVol, V3 } from './types';
import { angleDeg, clamp, clockLabel, clockOf, idx, projectUnit, sampleMask, sectionBasis, vadd, vdot, vlen, vmul, vnorm, vsub } from './geometry';
import { pointAtArc } from './centerline';

const RING = 72;

/** section axes used for the clock convention: `ant` points anterior, `left` to the patient's left */
export function clockBasis(tangent: V3): { left: V3; ant: V3 } {
  const t = vnorm(tangent);
  const left = projectUnit([1, 0, 0], t, projectUnit([0, 0, 1], t, [0, 1, 0]));
  const ant = projectUnit([0, -1, 0], t, projectUnit([0, 0, 1], t, [0, 1, 0]));
  return { left, ant };
}

/**
 * Ring profile around a centreline point. Because the EDT radius is usually smaller
 * than the real lumen (sparse voxels at a threshold), the probe runs an adaptive
 * ladder: first along the exact section plane, then along tilted cones whose
 * direction is projected into the plane, until a wall is found. The distance is
 * corrected by cos(tilt), so the result is comparable across directions.
 */
function profile(seg: Segmentation, p: CenterlinePoint): { radii: number[]; angles: number[]; med: number } {
  const d = seg.dims;
  const maxR = Math.max(9, p.radius * 5 + 8);
  const step = 0.4;
  const radii: number[] = [];
  const angles: number[] = [];
  // the ring must see the *kept* lumen: the raw contrast mask also contains ribs, bone and
  // disconnected bright structures, which made a lobe appear where the wall is bright
  const mask = seg.lumen;
  for (let k = 0; k < RING; k++) {
    const th = (k / RING) * Math.PI * 2;
    const sx = Math.sin(th);
    const cx = Math.cos(th);
    let hit = 0;
    for (const tilt of [0, 0.32, 0.55, 0.75]) {
      // direction = in-plane ray tilted toward the tangent; re-project so sections at a
      // tangent angle still measure the same anatomical direction
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      const dx = p.u[0] * sx * ct + p.v[0] * cx * ct + p.tangent[0] * st;
      const dy = p.u[1] * sx * ct + p.v[1] * cx * ct + p.tangent[1] * st;
      const dz = p.u[2] * sx * ct + p.v[2] * cx * ct + p.tangent[2] * st;
      let t = step;
      while (t <= maxR) {
        const i = p.vox[0] + (dx * t) / d.sx;
        const j = p.vox[1] + (dy * t) / d.sy;
        const kk = p.vox[2] + (dz * t) / d.sz;
        if (i < 0 || j < 0 || kk < 0 || i > d.cols - 1 || j > d.rows - 1 || kk > d.depth - 1) break;
        if (sampleMask(mask, d, i, j, kk) < 0.4) {
          let lo = t - step;
          let hi = t;
          for (let it = 0; it < 5; it++) {
            const mid = (lo + hi) / 2;
            const mi = p.vox[0] + (dx * mid) / d.sx;
            const mj = p.vox[1] + (dy * mid) / d.sy;
            const mk = p.vox[2] + (dz * mid) / d.sz;
            if (sampleMask(mask, d, mi, mj, mk) >= 0.4) lo = mid;
            else hi = mid;
          }
          t = (lo + hi) / 2;
          break;
        }
        t += step;
      }
      const dist = Math.min(t, maxR) * ct;
      // the tilted cone reached a wall: keep it, it is the most reliable sample
      if (t < maxR - 1e-3) {
        hit = dist;
        break;
      }
      hit = Math.max(hit, dist);
    }
    radii.push(Math.min(hit, maxR));
    angles.push((th * 180) / Math.PI);
  }
  const sorted = [...radii].sort((a, b2) => a - b2);
  const med = sorted[Math.floor(sorted.length / 2)];
  return { radii, angles, med };
}

function smoothCircular(arr: number[], rad: number): number[] {
  const n = arr.length;
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    let c = 0;
    for (let q = -rad; q <= rad; q++) {
      s += arr[(i + q + n) % n];
      c++;
    }
    out[i] = s / c;
  }
  return out;
}

/** reference (wall) radius of a ring: median of its lower 40 % */
function profRef(radii: number[]): number {
  const sorted = [...radii].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length * 0.4)];
}

/** full width at half maximum of a lobe around `angleDeg`, degrees (>= 12°) */
function lobeFwhm(radii: number[], angleDeg: number): number {
  const n = radii.length;
  const ref = profRef(radii);
  const c = Math.round((angleDeg / 360) * n) % n;
  const peak = radii[c];
  if (peak <= ref) return 24;
  const half = ref + (peak - ref) * 0.5;
  let lo = 0;
  let hi = 0;
  for (let q = 1; q <= n / 4; q++) {
    if (radii[((c - q) % n + n) % n] < half) {
      lo = q - 1;
      break;
    }
  }
  for (let q = 1; q <= n / 4; q++) {
    if (radii[(c + q) % n] < half) {
      hi = q - 1;
      break;
    }
  }
  return Math.max(12, ((lo + hi + 1) / n) * 360);
}

/** refine a lobe centre angle by scanning the ring for the contiguous run above the reference */
function refineLobeCentre(radii: number[], angleDeg: number): number {
  const n = radii.length;
  const sorted = [...radii].sort((a, b) => a - b);
  const ref = sorted[Math.floor(n * 0.4)];
  const c = Math.round((angleDeg / 360) * n);
  let lo = c;
  let hi = c;
  const above = (k: number) => radii[((k % n) + n) % n] > ref * 1.15 + 0.6;
  if (!above(c)) {
    // search nearby for an above-reference sample
    for (let q = 1; q < n / 8; q++) {
      if (above(c + q)) {
        lo = hi = c + q;
        break;
      }
      if (above(c - q)) {
        lo = hi = c - q;
        break;
      }
    }
    if (!above(lo)) return angleDeg;
  }
  for (let q = 0; q < n / 6; q++) {
    if (!above(lo - 1)) break;
    lo--;
  }
  for (let q = 0; q < n / 6; q++) {
    if (!above(hi + 1)) break;
    hi++;
  }
  const centre = ((lo + hi) / 2) * (360 / n);
  return ((centre % 360) + 360) % 360;
}

interface Lobe {
  angleDeg: number; // 0 = anterior, +90 = left
  /** relative excess over the wall reference (0.4 = 40 % longer than the wall ray) */
  excess: number;
  /** absolute radius of the lobe, mm */
  reach: number;
}

function lobes(radii: number[], med: number): Lobe[] {
  const sm = smoothCircular(radii, 2);
  const out: Lobe[] = [];
  const n = sm.length;
  // reference = median of the lower half of the ring: the aortic wall. The upper half
  // contains the branch openings and must not raise the reference.
  const sorted = [...sm].sort((a, b2) => a - b2);
  const ref = Math.min(med, sorted[Math.floor(sorted.length * 0.4)]);
  for (let k = 0; k < n; k++) {
    const a = sm[(k - 1 + n) % n];
    const b = sm[k];
    const c = sm[(k + 1) % n];
    if (!(b > a && b >= c)) continue;
    if (b < ref * 1.28 + 0.6) continue;
    if (ref < 1.2) continue; // vessel too thin for a ring analysis
    out.push({ angleDeg: (k / n) * 360, excess: b / ref, reach: b });
  }
  // merge lobes closer than 12°
  const merged: Lobe[] = [];
  for (const l of out.sort((x, y) => y.excess - x.excess)) {
    if (merged.some((m) => angularDistance(m.angleDeg, l.angleDeg) < 12)) continue;
    merged.push(l);
    if (merged.length >= 6) break;
  }
  return merged;
}

function angularDistance(a: number, b: number): number {
  let d = Math.abs(a - b) % 360;
  if (d > 180) d = 360 - d;
  return d;
}

export interface BranchOptions {
  /** ostium radius of the probe, mm */
  probeMm: number;
  /** sampling step along the centreline for the analysis, mm */
  stepMm: number;
  /** cross-section measurement used to calibrate branch diameters (measureSection) */
  measure?: (p: CenterlinePoint) => { dEq: number; dMin: number; dMax: number } | null;
  /** only look between these arcs (mm) — used to skip the heart / iliacs */
  fromArc?: number;
  toArc?: number;
  /** how often a ring must show the lobe */
  minStations: number;
  onProgress?: (p: number) => void;
}

interface Station {
  arc: number;
  point: CenterlinePoint;
  lobes: Lobe[];
  prof: { radii: number[]; med: number };
}

/** group per-lobe detections along the centreline into branches */
export function detectBranches(seg: Segmentation, vvol: VVol, cl: Centerline, opts: BranchOptions): BranchCandidate[] {
  const pts = cl.pts;
  if (pts.length < 4) return [];
  const from = opts.fromArc ?? 0;
  const to = opts.toArc ?? cl.length;
  const stations: Station[] = [];
  let nextArc = from;
  // pre-index: walk the centreline with ~step spacing
  let idxPt = 0;
  while (nextArc <= to + 1e-6 && pts.length) {
    while (idxPt < pts.length - 1 && pts[idxPt + 1].arc < nextArc) idxPt++;
    const p = pts[idxPt];
    const prof = profile(seg, p);
    stations.push({ arc: p.arc, point: p, lobes: lobes(prof.radii, prof.med), prof });
    nextArc += opts.stepMm;
  }
  opts.onProgress?.(0.5);

  // link lobes across stations: same angle (±28°) and max 3 stations apart
  const groups: Array<{ angle: number; stations: Station[]; lobes: Lobe[] }> = [];
  for (const st of stations) {
    for (const l of st.lobes) {
      let best: (typeof groups)[number] | null = null;
      let bestD = Infinity;
      for (const g of groups) {
        const last = g.stations[g.stations.length - 1];
        if (st.arc - last.arc > opts.stepMm * 3.5 || st.arc <= last.arc) continue;
        const dd = angularDistance(g.angle, l.angleDeg);
        if (dd < 30 && dd < bestD) {
          best = g;
          bestD = dd;
        }
      }
      if (best) {
        best.stations.push(st);
        best.lobes.push(l);
        best.angle = (best.angle * (best.lobes.length - 1) + l.angleDeg) / best.lobes.length;
      } else {
        groups.push({ angle: l.angleDeg, stations: [st], lobes: [l] });
      }
    }
  }
  opts.onProgress?.(0.65);

  const out: BranchCandidate[] = [];
  for (const g of groups) {
    if (g.stations.length < opts.minStations) continue;
    // strongest station = ostium
    let bi = 0;
    for (let i = 1; i < g.lobes.length; i++) if (g.lobes[i].excess > g.lobes[bi].excess) bi = i;
    const st = g.stations[bi];
    const p = st.point;
    const lobe = g.lobes[bi];
    // refine the ostium direction: bisect the two flanks of the lobe where the ring
    // falls back to the wall reference
    const prof = st.prof;
    const refined = refineLobeCentre(prof.radii, lobe.angleDeg);
    // ostium direction in patient mm
    const b = clockBasis(p.tangent);
    const th = (refined * Math.PI) / 180;
    const dir = vnorm(vadd(vmul(b.left, Math.sin(th)), vmul(b.ant, Math.cos(th))));
    const widthDeg = lobeFwhm(prof.radii, refined);
    const ref = profRef(prof.radii);
    const diameter = Math.max(2, 2 * Math.max(ref, 2) * Math.sin(Math.min(Math.PI / 2, ((widthDeg / 2) * Math.PI) / 180)));
    // the probe walks 12 mm out of the ostium: long enough to leave the parent's lumen,
    // short enough that it stays inside a 4–8 mm branch
    const probe = probeBranch(seg, vvol, p, dir, 12);
    // A lobe counts as an ostium only when the probe leaves the parent vessel: its
    // average calibre must be clearly below the parent's (ribs, bones and the aneurysm
    // wall do not produce that) and the track must actually travel into a narrower tube.
    const travel = probe.reduce((acc, q, i) => (i ? acc + vlen(vsub(q.mm, probe[i - 1].mm)) : 0), 0);
    const probeEdt = probe.map((q) => q.radius).filter((v) => v > 0.2);
    const parentR = p.radius || 1;
    const avgProbe = probeEdt.length ? probeEdt.reduce((a, b) => a + b, 0) / probeEdt.length : 0;
    const tailEdt = probe.length ? probe[probe.length - 1].radius : 0;
    const calibre = avgProbe / Math.max(0.5, parentR);
    // A real ostium: the probe leaves the parent and *ends* in a narrower tube (a side
    // branch), or the lobe is a pronounced, long projection (a large branch or the iliac
    // continuation of a bifurcation). Ring noise from plaque never satisfies both.
    const narrowTail = probe.length >= 2 && tailEdt > 0.3 && tailEdt < 0.8 * parentR;
    const bigLobe = lobe.reach > 0.9 * parentR + 1.2 && lobe.excess > 1.45 && travel >= 6;
    if (!(narrowTail || bigLobe)) continue;
    let diam = diameter;
    if (probe.length >= 2) {
      // The probe leaves the parent vessel, so its last points are the branch calibre;
      // a cross-section there is cleaner than the tear-drop at the ostium.
      const at = probe[probe.length - 1];
      const meas = opts.measure ? opts.measure(at) : null;
      if (meas && meas.dEq > 1) diam = meas.dEq;
      else if (probeEdt.length >= 2) {
        const tail = probeEdt.slice(-Math.max(1, Math.ceil(probeEdt.length / 2)));
        const sorted = [...tail].sort((x, y) => x - y);
        diam = Math.max(2, 2 * sorted[Math.floor(sorted.length / 2)]);
      }
    } else if (probeEdt.length === 2 && probeEdt[1] > 0.2) {
      diam = 2 * probeEdt[1];
    }
    // an ostium is never wider than the vessel it leaves
    diam = Math.min(diam, 0.92 * (p.dEq || p.radius * 2 || diam));
    const l0 = probe.length ? probe[0].mm : p.mm;
    const l1 = probe.length ? probe[probe.length - 1].mm : vadd(p.mm, vmul(dir, 6));
    const length = Math.max(travel > 0 ? travel : vlen(vsub(l1, l0)), lobe.reach);
    out.push({
      id: out.length + 1,
      name: 'Side branch',
      ostiumArc: p.arc,
      clock: clockOf(dir, p.tangent),
      diameter: diam,
      length,
      calibreRatio: calibre,
      dir: vnorm(vsub(l1, l0)),
      path: probe,
      side: '',
      custom: false,
    });
  }
  opts.onProgress?.(0.8);

  // merge detections that describe the same ostium (close arc + close clock)
  out.sort((a, b) => b.diameter - a.diameter);
  const merged: BranchCandidate[] = [];
  for (const c of out) {
    const dup = merged.find((m) => Math.abs(m.ostiumArc - c.ostiumArc) < 9 && angularDistance(m.clock * 30, c.clock * 30) < 45);
    if (dup) {
      if (c.diameter > dup.diameter) merged[merged.indexOf(dup)] = c;
      continue;
    }
    merged.push(c);
  }
  const branches = merged;
  branches.sort((a, b) => a.ostiumArc - b.ostiumArc);
  // a continuation (iliac bifurcation, arch) keeps most of the parent's calibre; a side
  // branch is clearly narrower. This is what separates the two in the naming step.
  for (const c of branches) {
    const parent = pointAtArc(pts, c.ostiumArc);
    const ratio = c.calibreRatio ?? (parent ? c.diameter / Math.max(1, parent.dEq || parent.radius * 2) : 1);
    c.diverging = ratio >= 0.5;
  }
  // duplicate ostia: keep the detection whose diameter fits a branch best (clearly
  // narrower than the parent vessel), then the wider one
  const score = (c: BranchCandidate) => {
    const parent = pointAtArc(pts, c.ostiumArc);
    const ratio = parent ? c.diameter / Math.max(1, parent.dEq || parent.radius * 2) : 1;
    return (ratio < 0.8 ? 0 : 100) + (c.diverging ? 0 : 30) + c.diameter * 0.5;
  };
  const unique: BranchCandidate[] = [];
  for (const c of branches) {
    // the first / last millimetres of a centreline are cut by the seed: no ostia there
    if (c.ostiumArc < cl.length * 0.02 || c.ostiumArc > cl.length * 0.985) continue;
    const dup = unique.find((m) => Math.abs(m.ostiumArc - c.ostiumArc) < 12 && angularDistance(m.clock * 30, c.clock * 30) < 50);
    if (dup) {
      if (score(c) > score(dup)) Object.assign(dup, c, { id: dup.id });
      continue;
    }
    unique.push(c);
  }
  branches.length = 0;
  branches.push(...unique);
  for (let i = 0; i < branches.length; i++) {
    branches[i].id = i + 1;
    branches[i].side = classifySide(branches[i], cl);
  }
  // measure the clock direction again at the ostium itself (the station ring can be a
  // couple of millimetres off, which shifts the clock beat)
  for (const c of branches) {
    const p = pointAtArc(pts, c.ostiumArc);
    if (!p) continue;
    const b = clockBasis(p.tangent);
    const probe = profile(seg, p);
    const refined = refineLobeCentre(probe.radii, c.clock * 30);
    c.clock = clockOf(vnorm(vadd(vmul(b.left, Math.sin((refined * Math.PI) / 180)), vmul(b.ant, Math.cos((refined * Math.PI) / 180)))), p.tangent);
  }
  for (const c of branches) c.name = autoName(c, branches, cl);
  opts.onProgress?.(1);
  return branches;
}

/**
 * Try to name a branch from the user-visible labels on the overview image:
 * the nearest label smaller than 4 % of the vessel length wins.
 */
export function nameFromLabels(c: BranchCandidate, labels: Array<{ text: string; arc: number }>): string {
  let best: string | null = null;
  let bd = Infinity;
  for (const l of labels) {
    if (!l.text.trim()) continue;
    const d = Math.abs(l.arc - c.ostiumArc);
    if (d < bd) {
      bd = d;
      best = l.text.trim();
    }
  }
  return best && bd < 12 ? best : '';
}

/**
 * Heuristic naming from the geometry, mirroring how a vascular surgeon reads the case:
 * the anterior branches at the top of the abdominal segment are the coeliac trunk and
 * the SMA, the lateral ones are the renal arteries, the posterior one is the IMA, and
 * the last lateral pair are the common iliacs.
 */
function autoName(c: BranchCandidate, all: BranchCandidate[], cl: Centerline): string {
  const total = cl.length || 1;
  const rel = c.ostiumArc / total;
  const anterior = c.clock >= 10.4 || c.clock <= 1.6;
  const left = c.clock > 1.6 && c.clock <= 5.2;
  const right = c.clock >= 6.8 && c.clock < 10.4;
  const posterior = c.clock > 5.2 && c.clock < 6.8;

  // ---- iliac block: the lowest third of the path. The aortic bifurcation is the point
  //      where the main vessel ends and the two iliacs continue; a lobe that keeps the
  //      parent's calibre there is that continuation, a narrow one is an iliac branch
  //      (internal iliac etc.).
  const lower = all.filter((b) => b.ostiumArc > total * 0.62);
  if (rel > 0.62) {
    const conts = lower.filter((b) => b.diverging).sort((a, b) => b.ostiumArc - a.ostiumArc);
    if (conts.length >= 1 && Math.abs(c.ostiumArc - conts[0].ostiumArc) < 8) return 'Common iliac continuation';
    if (c.diameter < 3.8 && posterior) return 'Sacral / median branch';
    if (c.side === 'L') return 'Left iliac branch';
    if (c.side === 'R') return 'Right iliac branch';
    return 'Iliac branch';
  }

  // ---- visceral block: between the first side branch above the bifurcation and the
  //      bifurcation itself
  const upper = all.filter((b) => b.ostiumArc < total * 0.62);
  const ant = upper.filter((b) => b.clock >= 10.4 || b.clock <= 1.6).sort((a, b) => a.ostiumArc - b.ostiumArc);
  if (rel > 0.28) {
    if (anterior) {
      if (ant.indexOf(c) === 0) return 'Coeliac trunk';
      if (ant.indexOf(c) === 1) return 'Superior mesenteric artery';
      return 'Anterior visceral branch';
    }
    if (left) return 'Left renal artery';
    if (right) return 'Right renal artery';
    if (posterior) return 'Inferior mesenteric artery';
    return 'Visceral branch';
  }
  return 'Side branch';
}

/**
 * Left / right of the patient for the iliac block. Clock positions cannot decide it (a
 * branch that leaves sideways is "lateral" from both sides), so the sign of the patient
 * x-axis is used: DICOM LPS puts +x at the patient's left.
 */
function classifySide(c: BranchCandidate, cl: Centerline): '' | 'L' | 'R' {
  if (c.ostiumArc < (cl.length || 1) * 0.62) return '';
  const dx = c.dir[0];
  if (dx > 0.25) return 'L';
  if (dx < -0.25) return 'R';
  return '';
}

/**
 * Probe a side branch: walk outwards from the ostium centre along the take-off
 * direction while staying in the lumen; each step records the local radius from the
 * EDT so the branch gets its own short centreline.
 */
export function probeBranch(seg: Segmentation, vvol: VVol, p: CenterlinePoint, dir: V3, stepMm: number): CenterlinePoint[] {
  const d = seg.dims;
  const out: CenterlinePoint[] = [];
  const step = Math.max(0.5, stepMm);
  let pos = vadd(p.mm, vmul(dir, Math.max(1, p.radius * 0.6)));
  let dirc = dir;
  for (let s = 0; s < 48; s++) {
    const src = mmToSource(vvol, pos);
    const i = src[0] / seg.decim;
    const j = src[1] / seg.decim;
    const k = src[2] / seg.decim;
    if (i < 0 || j < 0 || k < 0 || i > d.cols - 1 || j > d.rows - 1 || k > d.depth - 1) break;
    const m = sampleMask(seg.contrast, d, i, j, k);
    if (m < 0.45 && s > 1) break;
    const radius = seg.edt[idx(d, clamp(Math.round(i), 0, d.cols - 1), clamp(Math.round(j), 0, d.rows - 1), clamp(Math.round(k), 0, d.depth - 1))] || 0;
    const b = sectionBasis(dirc);
    const arc = s === 0 ? p.arc : out[out.length - 1].arc + step;
    out.push({
      mm: pos,
      vox: [i, j, k],
      arc,
      tangent: dirc,
      u: b.u,
      v: b.v,
      radius: radius || p.radius * 0.5,
      dEq: (radius || p.radius * 0.5) * 2,
      dMin: (radius || p.radius * 0.5) * 2,
      dMax: (radius || p.radius * 0.5) * 2,
      curvature: 0,
      part: 1,
    });
    // advance: direction blended with the local EDT gradient so curving branches are followed
    const g = edtGradient(seg, [i, j, k]);
    const bend = vsub(g, vmul(dirc, vdot(g, dirc)));
    if (vlen(bend) > 1e-3) dirc = vnorm(vadd(dirc, vmul(vnorm(bend), 0.25)));
    pos = vadd(pos, vmul(dirc, step));
    if (out.length >= 2) {
      const l = vlen(vsub(pos, out[0].mm));
      if (l > 45) break;
    }
  }
  return out;
}

function edtGradient(seg: Segmentation, v: [number, number, number]): V3 {
  const d = seg.dims;
  const at = (i: number, j: number, k: number) => {
    const ci = clamp(Math.round(i), 0, d.cols - 1);
    const cj = clamp(Math.round(j), 0, d.rows - 1);
    const ck = clamp(Math.round(k), 0, d.depth - 1);
    return seg.edt[idx(d, ci, cj, ck)];
  };
  const gx = (at(v[0] + 1, v[1], v[2]) - at(v[0] - 1, v[1], v[2])) / (2 * d.sx);
  const gy = (at(v[0], v[1] + 1, v[2]) - at(v[0], v[1] - 1, v[2])) / (2 * d.sy);
  const gz = (at(v[0], v[1], v[2] + 1) - at(v[0], v[1], v[2] - 1)) / (2 * d.sz);
  return [gx, gy, gz];
}

function mmToSource(vvol: VVol, p: V3): [number, number, number] {
  const d = vsub(p, vvol.origin);
  return [vdot(d, vvol.rowCos) / vvol.sx, vdot(d, vvol.colCos) / vvol.sy, vdot(d, vvol.normal) / vvol.sz];
}

/** user friendly "LRA 3.2 h · 6.4 mm" description used in tooltips and reports */
export function describeBranch(b: BranchCandidate): string {
  return `${b.name} · ${clockLabel(b.clock)} h · Ø ${b.diameter.toFixed(1)} mm · ${b.length.toFixed(0)} mm`;
}

/** the clock position in the 12-hour convention used by fenestrated graft planning */
export const branchClockText = (b: BranchCandidate) => `${clockLabel(b.clock)} o'clock`;

/** average take-off angle of a branch relative to the aorta tangent, degrees */
export function takeOffAngle(b: BranchCandidate, cl: Centerline): number {
  const p = nearestPoint(cl, b.ostiumArc);
  if (!p) return 90;
  return angleDeg(b.dir, p.tangent);
}

function nearestPoint(cl: Centerline, arc: number): CenterlinePoint | null {
  let best: CenterlinePoint | null = null;
  let bd = Infinity;
  for (const p of cl.pts) {
    const d = Math.abs(p.arc - arc);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}
