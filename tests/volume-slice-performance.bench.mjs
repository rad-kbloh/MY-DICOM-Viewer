/** Compare the prior branch-heavy sampler with the optimized implementation on CT-sized voxels. */
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.config.ts', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
try {
  const { sliceFrame, clearVolumeCache } = await server.ssrLoadModule('/src/viewer/volume.ts');
  const cols = 512, rows = 512, depth = 57;
  const data = new Int16Array(cols * rows * depth);
  for (let i = 0; i < data.length; i++) data[i] = ((i * 7919) % 4096) - 2048;
  const volume = { seriesUid: 'sampler-benchmark', cols, rows, depth, data, sx: 0.7, sy: 0.7, sz: 1.25, min: -2048, max: 2047, rowCos: [1, 0, 0], colCos: [0, 1, 0], normal: [0, 0, 1], origin: [0, 0, 0], zSign: 1, frameOfRef: '', unit: 'HU', wc: 0, ww: 400, description: '' };
  const planes = [['axial', 28], ['coronal', 256], ['sagittal', 256]];
  const oldSampler = (plane, index) => {
    const w = plane === 'axial' ? cols : plane === 'coronal' ? cols : rows;
    const h = plane === 'axial' ? rows : depth;
    const out = new Int16Array(w * h);
    let min = Infinity, max = -Infinity;
    for (let py = 0; py < h; py++) {
      const z = py;
      for (let px = 0; px < w; px++) {
        const base = plane === 'axial' ? py * cols + px : plane === 'coronal' ? z * rows * cols + px : z * rows * cols + px * cols;
        const value = plane === 'axial' ? data[base + index * rows * cols] : plane === 'coronal' ? data[base + index * cols] : data[base + index];
        out[py * w + px] = value;
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
    return { data: out, min, max };
  };
  const rounds = 9;
  const iterations = 6;
  const baseline = [], optimized = [];
  let sink = 0;
  for (let warm = 0; warm < 2; warm++) for (const [plane, index] of planes) sliceFrame(volume, plane, index + warm, { n: 1, mode: 'avg' });
  for (let round = 0; round < rounds; round++) {
    clearVolumeCache();
    let t = performance.now();
    for (let i = 0; i < iterations; i++) for (const [plane, index] of planes) sink += oldSampler(plane, index + i).data[0];
    baseline.push(performance.now() - t);
    clearVolumeCache();
    t = performance.now();
    for (let i = 0; i < iterations; i++) for (const [plane, index] of planes) sink += sliceFrame(volume, plane, index + i, { n: 1, mode: 'avg' }).data[0];
    optimized.push(performance.now() - t);
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const before = median(baseline), after = median(optimized);
  console.log(JSON.stringify({
    workload: `${cols}×${rows}×${depth} int16 volume; 3 planes × ${iterations} uncached slices per round`,
    rounds,
    medianPreviousSamplerMs: +before.toFixed(2),
    medianOptimizedSamplerMs: +after.toFixed(2),
    samplerSpeedup: +(before / after).toFixed(2),
    note: 'CPU microbenchmark of single-slice extraction only; does not represent total viewer speedup.',
    sink,
  }, null, 2));
} finally {
  await server.close();
}
