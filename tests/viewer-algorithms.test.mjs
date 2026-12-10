/**
 * Curved-MPR, physical bone-brush, and VRT mask replacement tests.
 * Run with: node tests/viewer-algorithms.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const loadTs = async (path) => {
  const source = fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
};

const { buildCurvedMpr } = await loadTs('src/viewer/curvedMpr.ts');
const { brushMask } = await loadTs('src/viewer/boneSegment.ts');
const { VrtRenderer } = await loadTs('src/viewer/vrt.ts');

// Curved reformat: the output is sampled along a smoothed path through every slice.
const volume = {
  cols: 8,
  rows: 8,
  depth: 4,
  sx: 1,
  sy: 1,
  sz: 2,
  zSign: 1,
  data: new Float32Array(8 * 8 * 4),
  min: 0,
  max: 0,
};
for (let k = 0; k < volume.depth; k++) {
  for (let j = 0; j < volume.rows; j++) {
    for (let i = 0; i < volume.cols; i++) volume.data[(k * volume.rows + j) * volume.cols + i] = i + 10 * j + 100 * k;
  }
}
const curved = buildCurvedMpr(volume, [{ i: 1, j: 1 }, { i: 6, j: 1 }, { i: 6, j: 6 }]);
assert.ok(curved);
assert.equal(curved.frame.rows, volume.depth);
assert.ok(curved.frame.cols > 2);
assert.equal(curved.frame.data.length, curved.frame.cols * curved.frame.rows);
assert.equal(curved.frame.data[0], 11);
assert.equal(curved.frame.data[(curved.frame.rows - 1) * curved.frame.cols], 311);
assert.ok(Math.abs(curved.lengthMm - 10) < 0.5);
assert.equal(buildCurvedMpr(volume, [{ i: 1, j: 1 }]), null);

// A decimated analysis grid must not constrain the full-resolution physical brush.
const boneVolume = {
  data: new Int16Array(10 * 10 * 8).fill(500),
  cols: 10,
  rows: 10,
  depth: 8,
  sx: 0.5,
  sy: 0.5,
  sz: 1,
  min: 0,
  max: 500,
  zSign: 1,
};
const grid = { nx: 5, ny: 5, nz: 4, stx: 2, sty: 2, stz: 2 };
const mask = new Uint8Array(boneVolume.data.length);
const added = brushMask(boneVolume, mask, grid, { i: 5, j: 5, k: 3 }, 1.5, 'add');
assert.ok(added.changed > 1);
assert.equal(mask.reduce((sum, value) => sum + value, 0), added.changed);
const erased = brushMask(boneVolume, mask, grid, { i: 5, j: 5, k: 3 }, 1.5, 'subtract');
assert.equal(erased.changed, added.changed);
assert.equal(mask.reduce((sum, value) => sum + value, 0), 0);

// Replace the named bone cut in place, preserving cuts that are earlier in the stack.
const renderer = Object.create(VrtRenderer.prototype);
renderer.dims = [3, 1, 2];
renderer.src = new Int16Array(6).fill(500);
renderer.visThresh = 0;
renderer.u8Lo = -100;
renderer.u8Span = 1000;
renderer.cutId = new Uint8Array([2, 1, 2, 0, 0, 0]);
renderer.cuts = 2;
renderer.cutLabels = ['Scissor', 'Bone removal'];
renderer.cutFill = new Float32Array(256);
renderer.uploadSlices = (k0, k1) => { renderer.lastUpload = [k0, k1]; };
const replaced = renderer.replaceMask(new Uint8Array([0, 1, 1, 0, 1, 0]), 'Bone removal', 40);
assert.equal(replaced, 1);
assert.deepEqual([...renderer.cutId], [0, 1, 2, 0, 2, 0]);
assert.equal(renderer.cuts, 2);
assert.deepEqual(renderer.cutLabels, ['Scissor', 'Bone removal']);
renderer.replaceMask(new Uint8Array(6), 'Bone removal', 40);
assert.equal(renderer.hasCut('Bone removal'), 0);
assert.equal(renderer.cuts, 1);
assert.deepEqual(renderer.cutLabels, ['Scissor']);
assert.deepEqual([...renderer.cutId], [0, 1, 0, 0, 0, 0]);

// VRT ray-picking follows the same camera ray as projection and chooses the frontmost match.
const picker = Object.create(VrtRenderer.prototype);
picker.world = [1, 1, 1];
picker.dims = [4, 4, 4];
picker.src = new Int16Array(4 * 4 * 4).fill(500);
picker.src[(2 * 4 + 2) * 4 + 2] = 700;
picker.ortho = false;
picker.basis = () => ({ cam: [0.5, 0.5, 2], fwd: [0, 0, -1], right: [1, 0, 0], up: [0, 1, 0], tanHalf: 0.5, aspect: 1 });
assert.deepEqual(picker.pickVoxelAt(0, 0, () => true), { i: 2, j: 2, k: 3 });
assert.deepEqual(picker.pickVoxelAt(0, 0, (_index, value) => value >= 600), { i: 2, j: 2, k: 2 });
assert.equal(picker.pickVoxelAt(0, 0, (_index, value) => value >= 800), null);

console.log('PASS curved MPR sampling, full-resolution physical brush, in-place VRT mask replacement, and camera-ray picking');
