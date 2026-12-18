/** Exact regression coverage for orthogonal volume sampling, including slab and reversed-z paths. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.config.ts', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
try {
  const { sliceFrame, clearVolumeCache } = await server.ssrLoadModule('/src/viewer/volume.ts');
  const reference = (volume, plane, index, slab) => {
    const { cols, rows, depth, data } = volume;
    const dims = plane === 'axial'
      ? { cols, rows, count: depth }
      : plane === 'coronal'
        ? { cols, rows: depth, count: rows }
        : { cols: rows, rows: depth, count: cols };
    const out = data instanceof Int16Array ? new Int16Array(dims.cols * dims.rows) : new Float32Array(dims.cols * dims.rows);
    const n = Math.max(1, slab.n);
    let lo = index - Math.floor((n - 1) / 2);
    let hi = lo + n - 1;
    lo = Math.max(0, lo);
    hi = Math.min(dims.count - 1, hi);
    const cnt = hi - lo + 1;
    const step = plane === 'axial' ? rows * cols : plane === 'coronal' ? cols : 1;
    const mode = cnt === 1 ? 'avg' : slab.mode;
    let min = Infinity;
    let max = -Infinity;
    for (let py = 0; py < dims.rows; py++) {
      const z = volume.zSign === 1 ? py : depth - 1 - py;
      for (let px = 0; px < dims.cols; px++) {
        const base = plane === 'axial' ? py * cols + px : plane === 'coronal' ? z * rows * cols + px : z * rows * cols + px * cols;
        let value;
        if (cnt === 1) value = data[base + lo * step];
        else if (mode === 'mip') {
          value = -Infinity;
          for (let t = lo; t <= hi; t++) value = Math.max(value, data[base + t * step]);
        } else if (mode === 'minip') {
          value = Infinity;
          for (let t = lo; t <= hi; t++) value = Math.min(value, data[base + t * step]);
        } else {
          let sum = 0;
          for (let t = lo; t <= hi; t++) sum += data[base + t * step];
          value = sum / cnt;
        }
        out[py * dims.cols + px] = value;
        min = Math.min(min, value);
        max = Math.max(max, value);
      }
    }
    return { rows: dims.rows, cols: dims.cols, data: out, min, max };
  };

  let fixtureId = 0;
  for (const zSign of [1, -1]) {
    for (const float of [false, true]) {
      const data = float ? new Float32Array(4 * 3 * 5) : new Int16Array(4 * 3 * 5);
      for (let i = 0; i < data.length; i++) data[i] = float ? (i * 0.25) - 23.5 : (i * 17) % 101 - 50;
      const volume = { seriesUid: `fixture-${fixtureId++}`, cols: 4, rows: 3, depth: 5, sx: 0.7, sy: 1.2, sz: 2.5, data, min: -50, max: 50, rowCos: [1, 0, 0], colCos: [0, 1, 0], normal: [0, 0, 1], origin: [0, 0, 0], zSign, frameOfRef: '', unit: 'HU', wc: 0, ww: 400, description: '' };
      for (const plane of ['axial', 'coronal', 'sagittal']) {
        const count = plane === 'axial' ? volume.depth : plane === 'coronal' ? volume.rows : volume.cols;
        for (const index of new Set([0, Math.floor(count / 2), count - 1])) {
          for (const slab of [{ n: 1, mode: 'avg' }, { n: 3, mode: 'avg' }, { n: 3, mode: 'mip' }, { n: 3, mode: 'minip' }, { n: 9, mode: 'avg' }]) {
            const expected = reference(volume, plane, index, slab);
            const actual = sliceFrame(volume, plane, index, slab);
            assert.equal(actual.rows, expected.rows, `${plane} rows`);
            assert.equal(actual.cols, expected.cols, `${plane} cols`);
            assert.deepEqual([...actual.data], [...expected.data], `${plane} ${index} ${JSON.stringify(slab)} zSign=${zSign}`);
            assert.equal(actual.min, expected.min);
            assert.equal(actual.max, expected.max);
          }
        }
      }
    }
  }
  clearVolumeCache();
  console.log('PASS orthogonal slice sampling exactness: axial, coronal, sagittal; slab avg/MIP/MinIP; signed/float pixels; both z directions');
} finally {
  await server.close();
}
