/** Volume-grid geometry validation tests for MPR and VRT input stacks. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  configFile: 'vite.config.ts',
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

try {
  const { volumeGeometry, buildVolume } = await server.ssrLoadModule('/src/viewer/volume.ts');
  const axial = [[1, 0, 0], [0, 1, 0]];
  const makeSeries = (patches = []) => ({
    uid: 'geometry-fixture',
    frameOfReference: 'FOR-1',
    images: Array.from({ length: 3 }, (_, index) => {
      const inst = {
        rows: 4,
        cols: 5,
        samples: 1,
        orientation: axial.map((v) => [...v]),
        position: [0, 0, index * 2],
        pixelSpacing: [0.5, 0.6],
        frameOfReference: 'FOR-1',
        windows: [],
        unit: 'HU',
        slope: 1,
        intercept: 0,
      };
      Object.assign(inst, patches[index] ?? {});
      return { inst, frame: 0, key: `geometry-${index}` };
    }),
  });

  const valid = volumeGeometry(makeSeries());
  assert.deepEqual(valid.normal, [0, 0, 1]);
  assert.equal(valid.sx, 0.6);
  assert.equal(valid.sy, 0.5);
  assert.equal(valid.sz, 2);

  const invalidCases = [
    ['irregular slice spacing', makeSeries([{ position: [0, 0, 0] }, { position: [0, 0, 1] }, { position: [0, 0, 4] }]), /uniformly spaced/],
    ['duplicate slice positions', makeSeries([{ position: [0, 0, 0] }, { position: [0, 0, 0] }, { position: [0, 0, 2] }]), /uniformly spaced/],
    ['non-monotonic order', makeSeries([{ position: [0, 0, 0] }, { position: [0, 0, 4] }, { position: [0, 0, 2] }]), /uniformly spaced/],
    ['sheared/shifted slice origins', makeSeries([{ position: [0, 0, 0] }, { position: [0.25, 0, 2] }, { position: [0.5, 0, 4] }]), /uniformly spaced/],
    ['orientation mismatch', makeSeries([{ orientation: axial }, { orientation: [[0, 1, 0], [-1, 0, 0]] }, { orientation: axial }]), /different image orientations/],
    ['pixel spacing mismatch', makeSeries([{ pixelSpacing: [0.5, 0.6] }, { pixelSpacing: [0.5, 0.7] }, { pixelSpacing: [0.5, 0.6] }]), /different pixel spacing/],
    ['Frame of Reference mismatch', makeSeries([{ frameOfReference: 'FOR-1' }, { frameOfReference: 'FOR-2' }, { frameOfReference: 'FOR-1' }]), /Frame of Reference/],
    ['missing pixel spacing', makeSeries([{ pixelSpacing: [0.5, 0.6] }, { pixelSpacing: null }, { pixelSpacing: [0.5, 0.6] }]), /pixel spacing/],
    ['incomplete pixel spacing', makeSeries([{ pixelSpacing: [] }, { pixelSpacing: [] }, { pixelSpacing: [] }]), /pixel spacing/],
    ['incomplete orientation', makeSeries([{ orientation: [[1, 0, 0]] }, { orientation: [[1, 0, 0]] }, { orientation: [[1, 0, 0]] }]), /image position\/orientation/],
    ['non-finite position', makeSeries([{ position: [0, 0, Number.NaN] }, { position: [0, 0, 2] }, { position: [0, 0, 4] }]), /valid image position\/orientation/],
    ['invalid direction cosines', makeSeries([{ orientation: [[2, 0, 0], [0, 1, 0]] }, { orientation: [[2, 0, 0], [0, 1, 0]] }, { orientation: [[2, 0, 0], [0, 1, 0]] }]), /unit and perpendicular/],
    ['color images', makeSeries([{ samples: 3 }, { samples: 3 }, { samples: 3 }]), /grayscale/],
    ['invalid dimensions', makeSeries([{ rows: 0 }, { rows: 0 }, { rows: 0 }]), /invalid image dimensions/],
    ['dimension mismatch', makeSeries([{ rows: 4 }, { rows: 5 }, { rows: 4 }]), /different dimensions/],
  ];

  for (const [name, series, expected] of invalidCases) {
    assert.throws(() => volumeGeometry(series), expected, name);
  }
  await assert.rejects(buildVolume(invalidCases[0][1], () => undefined), /uniformly spaced/);

  console.log(`PASS volume geometry: valid calibrated stack accepted; ${invalidCases.length} inconsistent stacks rejected before volume allocation`);
} finally {
  await server.close();
}
