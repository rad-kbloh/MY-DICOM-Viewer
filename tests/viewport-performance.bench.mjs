/**
 * Targeted microbenchmark for the MPR bone-mask overlay preparation cached by source
 * mask and slice in Viewport.tsx.
 *
 * Run with: node tests/viewport-performance.bench.mjs
 * This measures CPU-side slice extraction + RGBA filling only; it is not an end-to-end
 * browser/render benchmark and intentionally has no machine-specific timing assertion.
 */
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/viewer/boneSegment.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const { boneSlice } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

const cols = 512;
const rows = 512;
const depth = 57;
const voxelCount = cols * rows * depth;
const mask = new Uint8Array(voxelCount);
for (let i = 0; i < voxelCount; i++) mask[i] = i % 20 === 0 ? 1 : 0;
const volume = { data: new Int16Array(voxelCount), cols, rows, depth, sx: 1, sy: 1, sz: 1, min: 0, max: 1, zSign: 1 };
const panes = [['axial', 28], ['coronal', 240], ['sagittal', 256]];

function prepareOverlays() {
  return panes.map(([plane, index]) => {
    const slice = boneSlice(volume, mask, plane, index);
    const rgba = new Uint8ClampedArray(slice.length * 4);
    for (let i = 0; i < slice.length; i++) {
      const offset = i * 4;
      rgba[offset] = 0xff;
      rgba[offset + 1] = 0xb0;
      rgba[offset + 2] = 0x30;
      rgba[offset + 3] = slice[i] ? 220 : 0;
    }
    return rgba;
  });
}

// Warm up the JIT before comparing repeated unchanged-slice paints with a cached raster.
for (let i = 0; i < 5; i++) prepareOverlays();
const paints = 40;
const rounds = 5;
let sink = 0;
const uncachedRuns = [];
const memoizedRuns = [];
for (let round = 0; round < rounds; round++) {
  let start = performance.now();
  for (let i = 0; i < paints; i++) sink += prepareOverlays()[0][35];
  uncachedRuns.push(performance.now() - start);

  start = performance.now();
  const cachedOverlays = prepareOverlays();
  for (let i = 0; i < paints; i++) sink += cachedOverlays[0][35];
  memoizedRuns.push(performance.now() - start);
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const uncachedMs = median(uncachedRuns);
const cachedMs = median(memoizedRuns);

console.log(JSON.stringify({
  workload: `${cols}×${rows}×${depth} volume mask; three orthogonal MPR overlays; ${paints} unchanged-slice paints per round`,
  rounds,
  medianUncachedPreparationMs: +uncachedMs.toFixed(2),
  medianMemoizedPreparationMs: +cachedMs.toFixed(2),
  preparationSpeedup: +(uncachedMs / Math.max(cachedMs, 0.01)).toFixed(1),
  caveat: 'CPU microbenchmark only: excludes React, browser canvas upload/draw, and DICOM decoding; not an overall viewer speedup.',
  sink,
}, null, 2));
