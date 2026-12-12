/**
 * Deterministic numerical tests for the offline CT centerline tracker.
 * Run with: node tests/centerline.test.mjs
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const tmp = await mkdtemp(path.join(os.tmpdir(), 'webdicom-centerline-'));
try {
  const entry = path.resolve('src/viewer/centerline/analysis.ts');
  const outfile = path.join(tmp, 'analysis.mjs');
  await build({ entryPoints: [entry], outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22' });
  const { trackCenterline, trimTrace } = await import(pathToFileURL(outfile));
  const { checkCenterlineSeries, toPatient, toVoxel, toMm, sample } = await import(pathToFileURL(await (async () => {
    const geo = path.join(tmp, 'geometry.mjs');
    await build({ entryPoints: [path.resolve('src/viewer/centerline/geometry.ts')], outfile: geo, bundle: true, format: 'esm', platform: 'node', target: 'node22' });
    return geo;
  })()));

  function volume(fn, dims = [132, 124, 112], spacing = [0.65, 0.75, 0.95]) {
    const [cols, rows, depth] = dims, [sx, sy, sz] = spacing;
    const data = new Int16Array(cols * rows * depth);
    let noise = 42891;
    for (let k = 0; k < depth; k++) for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      noise = noise * 16807 % 2147483647;
      data[(k * rows + j) * cols + i] = fn(i * sx, j * sy, k * sz) + (noise / 2147483647 - 0.5) * 12;
    }
    return { cols, rows, depth, sx, sy, sz, data, min: -1000, max: 1200,
      rowCos: [1, 0, 0], colCos: [0, 1, 0], normal: [0, 0, 1], origin: [-100, -80, 20], zSign: 1,
      seriesUid: 'synthetic', frameOfRef: '', unit: 'HU', wc: 200, ww: 600, description: 'Synthetic CTA' };
  }
  const edge = (distance, radius) => 45 + Math.round(Math.max(0, Math.min(1, 0.5 + (radius - distance) / 0.8)) * 420);
  const tubeSignal = (x, y, z) => {
    const cx = 43 + 2.2 * Math.sin(z * 0.035), cy = 43 + 1.4 * Math.sin(z * 0.06);
    const radius = 3 - 1.25 * Math.exp(-(((z - 49) / 4.5) ** 2)) + 2.1 * Math.exp(-(((z - 76) / 6) ** 2));
    return edge(Math.hypot(x - cx, y - cy), radius);
  };
  const tube = volume(tubeSignal);
  const traced = await trackCenterline(tube, [43, 43, 52], null);
  assert.ok(traced.stats.length > 90 && traced.stats.length < 110, `physical length ${traced.stats.length}`);
  assert.ok(Math.abs(traced.stats.mean - 6) < 0.8, `mean diameter ${traced.stats.mean}`);
  assert.ok(Math.abs(traced.stats.min - 3.5) < 1.0, `stenosis diameter ${traced.stats.min}`);
  assert.ok(Math.abs(traced.stats.max - 10) < 1.2, `dilation diameter ${traced.stats.max}`);
  assert.ok(traced.findings.some((f) => f.kind === 'Stenosis'));
  assert.ok(traced.findings.some((f) => f.kind === 'Dilation'));
  assert.ok(traced.points.every((p, i) => i === 0 || p.s > traced.points[i - 1].s));
  assert.ok(traced.points.every((p) => p.lumen === null || p.lumen.diameter > 0));

  const middle = traced.points[Math.floor(traced.points.length / 2)];
  const voxel = toVoxel(tube, middle.p);
  const mm = toMm(tube, voxel);
  assert.ok(mm.every((v, i) => Math.abs(v - middle.p[i]) < 1e-8));
  assert.ok(toPatient(tube, middle.p).every(Number.isFinite));
  assert.ok(Number.isNaN(sample(tube, -1, 0, 0)));
  const trimmed = trimTrace(traced, Math.floor(traced.points.length / 2), 'before');
  assert.equal(trimmed.points[0].s, 0);
  assert.ok(Math.abs(trimmed.stats.length - (traced.stats.length - middle.s)) < 1.5);

  // A closed vessel should traverse each arc once, not circle back over itself.
  const ring = volume((x, y, z) => edge(Math.hypot(y - 45, Math.hypot(x - 48, z - 49) - 25), 1.6), [160, 112, 106]);
  const loop = await trackCenterline(ring, [23, 45, 49], null);
  assert.ok(loop.stats.length > 145 && loop.stats.length < 175, `closed loop was double-counted: ${loop.stats.length} mm`);
  assert.match(loop.stop, /path loop/);

  const guided = await trackCenterline(tube, [43, 43, 30], [44, 43, 75]);
  assert.equal(guided.stop, 'End point reached');
  assert.ok(guided.stats.length > 35 && guided.stats.length < 55);
  const gap = volume((x, y, z) => z > 47 && z < 54 ? 45 : tubeSignal(x, y, z));
  await assert.rejects(trackCenterline(gap, [43, 43, 30], [43, 43, 75]), /No connected lumen/);

  const inst = (k) => ({ pixelSpacing: [0.75, 0.65], orientation: [[1, 0, 0], [0, 1, 0]],
    position: [-100, -80, 20 + 0.95 * k], samples: 1 });
  const series = { modality: 'CT', images: Array.from({ length: 5 }, (_, k) => ({ inst: inst(k) })) };
  assert.equal(checkCenterlineSeries(series), null);
  const broken = { ...series, images: series.images.map((image, i) => i === 3 ? { inst: { ...image.inst, position: [-100, -80, 25] } } : image) };
  assert.match(checkCenterlineSeries(broken), /uniformly spaced/);
  assert.match(checkCenterlineSeries({ ...series, modality: 'MR' }), /contrast-enhanced CT/);

  console.log(`PASS calibrated coordinates; ${traced.stats.length.toFixed(1)} mm tube, ${traced.stats.mean.toFixed(2)} mm mean lumen; stenosis/dilation; guided end point and disconnected rejection; ${loop.stats.length.toFixed(1)} mm single closed loop; trimming and stack validation`);
} finally {
  await rm(tmp, { recursive: true, force: true });
}
