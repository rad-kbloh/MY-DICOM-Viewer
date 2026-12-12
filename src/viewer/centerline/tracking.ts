/** Image-based CTA tracker. No model, ground truth, 3-D mask or copy of the
 * input volume is needed. Both modes return a physical polyline for the same
 * subvoxel refinement and measurement pass. */
import type { V3 } from '../../dicom/types';
import type { Volume } from '../volume';
import { add, clamp, cross, dot, mulS, norm3, sub } from '../math';
import { along, distance, mix, perpendicular, radial, sample } from './geometry';
import { centerAt, inBand, wallThreshold, type TrackingOptions } from './lumen';

export type Checkpoint = () => Promise<void>;
type Center = NonNullable<ReturnType<typeof centerAt>>;

/** Probe antipodal rays on a Fibonacci hemisphere. Score both clearance and
 * through-going support so a long one-sided ray into a side branch rarely wins. */
function initialAxis(vol: Volume, p: V3, opt: TrackingOptions) {
  const start = sample(vol, ...p);
  const lo = wallThreshold(start, opt);
  const step = clamp(Math.min(vol.sx, vol.sy, vol.sz), 0.3, 1);
  const support = (dir: V3, sign: number) => {
    let length = 0;
    for (let r = step; r <= opt.maxDiameter; r += step) {
      const hu = along(vol, p, dir, sign * r);
      if (!(hu >= lo && hu <= opt.maxHU)) break;
      length += step / (1 + ((hu - start) / start) ** 2);
    }
    return length;
  };
  const axes: V3[] = [[0, 0, 1], [0, 1, 0], [1, 0, 0]];
  for (let i = 0; i < 100; i++) {
    const z = i / 100, r = Math.sqrt(1 - z * z), angle = i * 2.399963;
    axes.push([r * Math.cos(angle), r * Math.sin(angle), z]);
  }
  let best = -1, axis = axes[0];
  for (const dir of axes) {
    const a = support(dir, 1), b = support(dir, -1);
    const score = a + b + Math.min(a, b);
    if (score > best) { best = score; axis = dir; }
  }
  return axis;
}

/** Score a forward cone: intensity continuity, room for the lumen at two
 * future stations, and a preference for continuing the current tangent. */
function predict(vol: Volume, { p, radius, hu }: Center, t: V3, opt: TrackingOptions) {
  const u = perpendicular(t), v = cross(t, u);
  const lo = Math.max(opt.minHU, 0.45 * hu);
  const scale = Math.max(50, 0.4 * hu);
  const match = (value: number) => value >= lo && value <= opt.maxHU ? 1 / (1 + ((value - hu) / scale) ** 2) : 0;
  let best = -Infinity, dir = t;
  for (const slope of [0, 0.45, 0.95, 1.8]) {
    for (let i = 0; i < (slope ? 8 : 1); i++) {
      const d = slope ? norm3(add(t, mulS(radial(u, v, i * Math.PI / 4), slope))) : t;
      const a = perpendicular(d), b = cross(d, a);
      let score = 2 * dot(t, d) + match(along(vol, p, d, radius * 0.6));
      for (const f of [1.1, 2]) {
        const q = add(p, mulS(d, f * radius));
        const center = match(sample(vol, ...q));
        if (!center) break;
        score += center;
        for (const axis of [a, b]) {
          score += 0.3 * (match(along(vol, q, axis, radius * 0.55)) + match(along(vol, q, axis, -radius * 0.55)));
        }
      }
      if (score > best) { best = score; dir = d; }
    }
  }
  return dir;
}

/** One direction of a seed-only trace. Step and search field follow the
 * measured scale. Stop rather than inventing a segment through missing lumen. */
async function follow(vol: Volume, start: Center, t: V3, opt: TrackingOptions, checkpoint: Checkpoint, other: V3[] = []) {
  const points: V3[] = [];
  let current = start, length = 0;
  const extent: V3 = [(vol.cols - 1) * vol.sx, (vol.rows - 1) * vol.sy, (vol.depth - 1) * vol.sz];
  const stop = (reason: string) => ({ points, reason });
  while (points.length < 4096 && length < 2400) {
    if (points.length % 16 === 0) await checkpoint();
    const { p, radius, hu } = current;
    let border = Infinity;
    for (let j = 0; j < 3; j++) {
      if (Math.abs(t[j]) > 1e-6) border = Math.min(border, ((t[j] > 0 ? extent[j] : 0) - p[j]) / t[j]);
    }
    // Don't steer away from the true axis just because the look-ahead is outside the scan.
    if (border < 0.05) return stop('volume border');
    const dir = border <= 2.1 * radius ? t : predict(vol, current, t, opt);
    const step = Math.min(border, clamp(0.65 * radius, 0.5, 5));
    const guess = add(p, mulS(dir, step));
    const next = centerAt(vol, guess, dir, opt, radius);
    if (!next) return stop(border <= radius ? 'volume border' : 'lumen lost');
    const move = norm3(sub(next.p, p));
    const travel = distance(next.p, p);
    if (dot(t, move) < 0.15 || travel < step * 0.25 || travel > step * 1.9 ||
        next.radius > radius * 1.8 || next.radius < radius * 0.42 ||
        Math.abs(next.hu - hu) > Math.max(90, 0.55 * hu) || !inBand(sample(vol, ...mix(p, next.p, 0.5)), opt)) {
      return stop('lumen lost');
    }
    // A loop may meet the opposite half of this trace. Don't count it twice.
    if (other.some((q) => distance(q, next.p) < step)) return stop('path loop');
    for (let i = points.length - 8; i >= 0; i -= 2) {
      if (distance(points[i], next.p) < step * 1.5) return stop('path loop');
    }
    points.push(next.p);
    length += travel;
    current = next;
    t = norm3(mix(dir, move, 0.7));
  }
  return stop('tracking limit');
}

// Sparse A* for an explicit end point. A dense cost/distance volume can be
// larger than the scan itself (e.g. a 1200-slice peripheral CTA).
interface Node {
  id: number;
  p: V3;
  cost: number;
  rank: number;
  parent: Node | null;
}
function push(heap: Node[], n: Node) {
  let i = heap.length;
  while (i && heap[(i - 1) >> 1].rank > n.rank) {
    heap[i] = heap[(i - 1) >> 1];
    i = (i - 1) >> 1;
  }
  heap[i] = n;
}
function pop(heap: Node[]) {
  const top = heap[0], tail = heap.pop()!;
  if (heap.length) {
    let i = 0;
    while (2 * i + 1 < heap.length) {
      let child = 2 * i + 1;
      if (child + 1 < heap.length && heap[child + 1].rank < heap[child].rank) child++;
      if (heap[child].rank >= tail.rank) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = tail;
  }
  return top;
}

async function guided(vol: Volume, seed: Center, end: V3, opt: TrackingOptions, checkpoint: Checkpoint) {
  const h = clamp(seed.radius * 0.35, 0.5, 2);
  const nx = Math.ceil(vol.cols * vol.sx / h) + 2, ny = Math.ceil(vol.rows * vol.sy / h) + 2;
  const steps = [];
  for (let z = -1; z <= 1; z++) for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
    if (!x && !y && !z) continue;
    const delta = mulS([x, y, z], h);
    steps.push({ delta, offset: (z * ny + y) * nx + x, length: h * Math.hypot(x, y, z) });
  }
  const start: Node = { id: 0, p: seed.p, cost: 0, rank: 0, parent: null };
  const best = new Map<number, number>([[0, 0]]);
  const heap = [start];
  const low = Math.max(opt.minHU, Math.min(seed.hu, sample(vol, ...end)) * 0.4);
  const valid = (v: number) => v >= low && v <= opt.maxHU;
  const probes = steps.filter((d) => d.length === h).map(({ delta }) => mulS(delta, seed.radius * 0.6 / h));
  let visited = 0;
  while (heap.length) {
    if (++visited % 256 === 0) await checkpoint();
    if (best.size > 250000) throw Error('Search limit reached. Try a closer end point or a new seed.');
    const current = pop(heap);
    if (current.cost !== best.get(current.id)) continue;
    // Weighted heuristic: close expanded nodes to bound work on tortuous paths.
    best.set(current.id, -1);
    if (distance(current.p, end) <= h * 1.1 && valid(sample(vol, ...mix(current.p, end, 0.5)))) {
      const path = [end];
      for (let n: Node | null = current; n; n = n.parent) path.push(n.p);
      return path.reverse();
    }
    for (const { delta, offset, length } of steps) {
      const id = current.id + offset;
      const old = best.get(id) ?? Infinity;
      if (current.cost + length >= old) continue;
      const p = add(current.p, delta);
      const hu = sample(vol, ...p);
      if (!valid(hu) || !valid(sample(vol, ...mix(current.p, p, 0.5)))) continue;
      let penalty = 1.5 * ((hu - seed.hu) / seed.hu) ** 2;
      for (const probe of probes) if (!valid(along(vol, p, probe, 1))) penalty += 0.15;
      const cost = current.cost + length * (1 + penalty);
      if (cost >= old) continue;
      best.set(id, cost);
      push(heap, { id, p, cost, rank: cost + 1.4 * distance(p, end), parent: current });
    }
  }
  throw Error('No connected lumen found. Check the end point and HU range.');
}

export async function extractPath(vol: Volume, seed: V3, end: V3 | null, opt: TrackingOptions, checkpoint: Checkpoint) {
  if (!(opt.minHU > 0 && opt.minHU < opt.maxHU && opt.maxDiameter >= 2 && opt.maxDiameter <= 120)) {
    throw Error('Check the lumen HU limits and maximum diameter.');
  }
  const validate = (p: V3, name: string) => {
    const hu = sample(vol, ...p);
    if (!inBand(hu, opt)) {
      const value = Number.isFinite(hu) ? `${Math.round(hu)} HU` : 'outside the volume';
      throw Error(`${name} is ${value}. Click inside contrast-filled blood (${opt.minHU}–${opt.maxHU} HU).`);
    }
  };
  validate(seed, 'Seed');
  if (end) validate(end, 'End point');
  let t = initialAxis(vol, seed, opt);
  const initial = centerAt(vol, seed, t, opt, 0, 4);
  if (!initial || distance(seed, initial.p) > initial.radius * 1.1) {
    throw Error('No bounded lumen at the seed. Choose the center of an enhanced vessel away from a junction.');
  }
  if (end) {
    if (distance(initial.p, end) < 3) throw Error('Place the end point at least 3 mm from the seed.');
    const path = await guided(vol, initial, end, opt, checkpoint);
    return { path, radius: initial.radius, stop: 'End point reached' };
  }
  t = initialAxis(vol, initial.p, opt);
  const start = centerAt(vol, initial.p, t, opt, initial.radius) ?? initial;
  const back = await follow(vol, start, mulS(t, -1), opt, checkpoint);
  const front = await follow(vol, start, t, opt, checkpoint, back.points);
  const path = [...back.points.reverse(), start.p, ...front.points];
  if (path.length < 4) throw Error('No continuous vessel found. Try a seed farther from the edge or change the tracking limits.');
  const reasons = [...new Set([back.reason, front.reason])];
  return { path, radius: start.radius, stop: `Stopped: ${reasons.join(' / ')}` };
}
