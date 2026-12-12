import type { V3 } from '../../dicom/types';
import type { Volume } from '../volume';
import { clamp, dot } from '../math';
import { distance, resample, sections, smooth, station, type Section } from './geometry';
import { centerAt, DEFAULT_TRACKING, measure, median, type Lumen, type TrackingOptions } from './lumen';
import { extractPath, type Checkpoint } from './tracking';

export interface Point extends Section {
  curvature: number; // mm^-1
  lumen: Lumen | null;
  reference: number | null; // local reference diameter in mm
}

export interface Finding {
  kind: 'Stenosis' | 'Dilation';
  start: number; // mm
  end: number;
  index: number; // station at peak deviation
  ratio: number; // measured diameter / local reference
}

export interface Trace {
  seed: V3;
  end: V3 | null;
  options: TrackingOptions;
  stop: string;
  points: Point[];
  stats: ReturnType<typeof statistics>;
  findings: Finding[];
}

function statistics(points: Point[]) {
  const last = points[points.length - 1];
  const length = last.s;
  const straight = distance(points[0].p, last.p);
  let min = Infinity, max = 0, minAt = 0, maxAt = 0, minArea = Infinity;
  let curvature = 0, maxCurvature = 0, diameter = 0, volume = 0, hu = 0, missing = 0;
  for (let i = 0; i < points.length; i++) {
    const { s, lumen, curvature: k } = points[i];
    maxCurvature = Math.max(maxCurvature, k);
    if (lumen) {
      if (lumen.diameter < min) { min = lumen.diameter; minAt = s; }
      if (lumen.diameter > max) { max = lumen.diameter; maxAt = s; }
      minArea = Math.min(minArea, lumen.area);
    }
    if (i === 0) continue;
    const prev = points[i - 1], before = prev.lumen;
    const ds = s - prev.s;
    curvature += (prev.curvature + k) * ds / 2;
    if (!lumen || !before) { missing += ds; continue; }
    diameter += (before.diameter + lumen.diameter) * ds / 2;
    volume += (before.area + lumen.area) * ds / 2;
    hu += (before.hu * before.area + lumen.hu * lumen.area) * ds / 2;
  }
  if (!volume) throw Error('No measurable length with a closed lumen contour. Check the seed and tracking limits.');
  return {
    length, straight, tortuosity: straight > 0 ? length / straight : null,
    meanCurvature: curvature / length, maxCurvature,
    mean: diameter / (length - missing), min, max, minAt, maxAt, minArea,
    volumeMl: volume / 1000, meanHU: hu / volume, missing,
  };
}

/** Exploratory diameter changes, not clinical grades. Compare to nearby
 * measurable sections, excluding the immediate neighbourhood of the lesion.
 * Group contiguous changes and retain the strongest station per run. */
function profile(points: Point[], mean: number): Finding[] {
  const findings: Finding[] = [];
  const near = Math.max(5, mean), far = Math.max(30, 3 * mean);
  let run: Finding | null = null;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const nearby: number[] = [];
    for (let j = station(points, pt.s - far); j < points.length && points[j].s <= pt.s + far; j++) {
      const q = points[j];
      if (q.lumen && Math.abs(q.s - pt.s) >= near) nearby.push(q.lumen.diameter);
    }
    pt.reference = nearby.length >= 8 ? median(nearby) : null;
    const ratio = pt.lumen && pt.reference ? pt.lumen.diameter / pt.reference : 1;
    const kind = ratio <= 0.7 ? 'Stenosis' : ratio >= 1.5 ? 'Dilation' : null;
    if (run && kind !== run.kind) { findings.push(run); run = null; }
    if (!kind) continue;
    if (!run) run = { kind, start: pt.s, end: pt.s, index: i, ratio };
    run.end = pt.s;
    if (Math.abs(ratio - 1) > Math.abs(run.ratio - 1)) { run.ratio = ratio; run.index = i; }
  }
  if (run) findings.push(run);
  return findings.filter((f) => f.end - f.start >= 0.95);
}

function analyse(points: Point[]) {
  const stats = statistics(points);
  const findings = profile(points, stats.mean);
  return { points, stats, findings };
}

/** Refine on uniformly spaced perpendicular cuts before the final dense pass.
 * In particular this removes the grid bias of a geodesic seed-to-end search. */
async function refine(vol: Volume, raw: V3[], radius: number, options: TrackingOptions, checkpoint: Checkpoint) {
  const pitch = clamp(radius / 3, 0.65, 1.5);
  const width = clamp(Math.round(radius * 0.65 / pitch), 1, 6);
  const path = smooth(resample(raw, pitch), width);
  const cuts = sections(path, width + 1);
  const centered: V3[] = [];
  for (let i = 0; i < cuts.length; i++) {
    if (i % 32 === 0) await checkpoint();
    const { p, t } = cuts[i];
    const c = centerAt(vol, p, t, options, radius);
    if (c && distance(p, c.p) < radius) {
      centered.push(c.p);
      radius = c.radius;
    } else centered.push(p);
  }
  return resample(smooth(centered, width + 1), 0.5);
}

/** Yield between small batches. Keeping the shared volume on this thread avoids
 * cloning hundreds of MB for a worker on file:// (no SharedArrayBuffer). */
export async function trackCenterline(vol: Volume, seed: V3, end: V3 | null = null,
                                      options = DEFAULT_TRACKING, signal?: AbortSignal): Promise<Trace> {
  let last = performance.now();
  const checkpoint = async () => {
    if (performance.now() - last > 12) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      last = performance.now();
    }
    signal?.throwIfAborted();
  };
  await checkpoint();
  const { path, radius, stop } = await extractPath(vol, seed, end, options, checkpoint);
  const line = await refine(vol, path, radius, options, checkpoint);
  const span = clamp(Math.round(radius), 4, 12);
  const frames = sections(line, span);
  if (frames[frames.length - 1].s < 3) throw Error('The trace is too short. Try another seed.');
  const points: Point[] = [];
  for (let i = 0; i < frames.length; i++) {
    if (i % 24 === 0) await checkpoint();
    const a = frames[Math.max(0, i - span)], b = frames[Math.min(frames.length - 1, i + span)];
    const curvature = Math.acos(clamp(dot(a.t, b.t), -1, 1)) / (b.s - a.s || 1);
    points.push({ ...frames[i], curvature, lumen: measure(vol, frames[i], options), reference: null });
  }
  return { seed, end, options, stop, ...analyse(points) };
}

export function trimTrace(trace: Trace, index: number, side: 'before' | 'after'): Trace {
  const part = side === 'before' ? trace.points.slice(index) : trace.points.slice(0, index + 1);
  if (part.length < 2) throw Error('Keep at least two stations.');
  const points = part.map((pt) => ({ ...pt, s: pt.s - part[0].s }));
  return {
    seed: points[0].p, end: points[points.length - 1].p, options: trace.options,
    stop: 'Trimmed to selection', ...analyse(points),
  };
}
