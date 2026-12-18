/** Numerical equivalence test for the oblique single-slice hot path vs the pre-optimization loop. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.config.ts', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
try {
  const [{ obliqueFrame, nativeFrames, rotateFrames }, volumeApi] = await Promise.all([
    server.ssrLoadModule('/src/viewer/oblique.ts'),
    server.ssrLoadModule('/src/viewer/volume.ts'),
  ]);
  const { planeDims, cursorInPlane } = volumeApi;
  const { sliceFrame } = volumeApi;
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const norm = (a) => { const n = Math.hypot(...a) || 1; return a.map((x) => x / n); };
  const slabAxis = (v, plane) => plane === 'axial' ? { sign: 1, step: v.sz } : plane === 'coronal' ? { sign: -v.zSign, step: v.sy } : { sign: v.zSign, step: v.sx };

  // Reference implementation preserved from the pre-optimization generic sampler.
  function reference(v, plane, frames, cursor, slab) {
    const f = frames[plane], nsl = Math.max(1, slab.n), mode = nsl === 1 ? 'avg' : slab.mode;
    const dims = planeDims(v, plane), W = dims.cols, H = dims.rows;
    const nrm = norm(cross(f.u, f.v)), { sign, step } = slabAxis(v, plane);
    const [cx, cy] = cursorInPlane(v, plane, cursor);
    const isx = 1 / v.sx, isy = 1 / v.sy, isz = 1 / v.sz;
    const dux = dims.sx * f.u[0] * isx, duy = dims.sx * f.u[1] * isy, duz = dims.sx * f.u[2] * isz;
    const dvx = dims.sy * f.v[0] * isx, dvy = dims.sy * f.v[1] * isy, dvz = dims.sy * f.v[2] * isz;
    const dwx = step * sign * nrm[0] * isx, dwy = step * sign * nrm[1] * isy, dwz = step * sign * nrm[2] * isz;
    const bx = cursor.i + (0.5 - cx) * dux + (0.5 - cy) * dvx;
    const by = cursor.j + (0.5 - cx) * duy + (0.5 - cy) * dvy;
    const bz = cursor.k + (0.5 - cx) * duz + (0.5 - cy) * dvz;
    const t0 = -Math.floor((nsl - 1) / 2), nx = v.cols, ny = v.rows, nz = v.depth, nxy = nx * ny, data = v.data;
    const out = data instanceof Int16Array ? new Int16Array(W * H) : new Float32Array(W * H);
    let min = Infinity, max = -Infinity;
    for (let iy = 0; iy < H; iy++) {
      const rx = bx + iy * dvx, ry = by + iy * dvy, rz = bz + iy * dvz;
      for (let ix = 0; ix < W; ix++) {
        const px = rx + ix * dux, py = ry + ix * duy, pz = rz + ix * duz;
        let acc = 0, cnt = 0, best = mode === 'mip' ? -Infinity : Infinity;
        for (let s = 0; s < nsl; s++) {
          const tt = t0 + s;
          let x = px + tt * dwx, y = py + tt * dwy, z = pz + tt * dwz;
          if (x < -0.5 || y < -0.5 || z < -0.5 || x > nx - 0.5 || y > ny - 0.5 || z > nz - 0.5) continue;
          x = Math.max(0, Math.min(nx - 1, x)); y = Math.max(0, Math.min(ny - 1, y)); z = Math.max(0, Math.min(nz - 1, z));
          const x0 = x | 0, y0 = y | 0, z0 = z | 0;
          const x1 = x0 + 1 < nx ? x0 + 1 : x0, y1 = y0 + 1 < ny ? y0 + 1 : y0, z1 = z0 + 1 < nz ? z0 + 1 : z0;
          const fx = x - x0, fy = y - y0, fz = z - z0;
          const i00 = z0 * nxy + y0 * nx, i01 = z0 * nxy + y1 * nx, i10 = z1 * nxy + y0 * nx, i11 = z1 * nxy + y1 * nx;
          const c00 = data[i00 + x0] * (1 - fx) + data[i00 + x1] * fx;
          const c01 = data[i01 + x0] * (1 - fx) + data[i01 + x1] * fx;
          const c10 = data[i10 + x0] * (1 - fx) + data[i10 + x1] * fx;
          const c11 = data[i11 + x0] * (1 - fx) + data[i11 + x1] * fx;
          const val = (c00 * (1 - fy) + c01 * fy) * (1 - fz) + (c10 * (1 - fy) + c11 * fy) * fz;
          cnt++;
          if (mode === 'avg') acc += val; else if (mode === 'mip') best = Math.max(best, val); else best = Math.min(best, val);
        }
        let val = cnt === 0 ? v.min : mode === 'avg' ? acc / cnt : best;
        if (data instanceof Int16Array) val = Math.round(val);
        out[iy * W + ix] = val;
        min = Math.min(min, val); max = Math.max(max, val);
      }
    }
    return { rows: H, cols: W, data: out, min, max };
  }

  for (const zSign of [1, -1]) {
    for (const typed of ['int16', 'float32']) {
      const cols = 19, rows = 15, depth = 11;
      const data = typed === 'int16' ? new Int16Array(cols * rows * depth) : new Float32Array(cols * rows * depth);
      for (let i = 0; i < data.length; i++) data[i] = typed === 'int16' ? ((i * 193) % 701) - 350 : ((i * 193) % 701) / 3 - 116.5;
      const volume = { seriesUid: `oblique-${zSign}-${typed}`, cols, rows, depth, sx: 0.8, sy: 1.1, sz: 1.7, data, min: -350, max: 350, rowCos: [1, 0, 0], colCos: [0, 1, 0], normal: [0, 0, 1], origin: [0, 0, 0], zSign, frameOfRef: '', unit: 'HU', wc: 0, ww: 400, description: '' };
      const cursor = { i: 8.35, j: 7.2, k: 5.1 };
      for (const [about, angle] of [['axial', 0.31], ['coronal', -0.47], ['sagittal', 0.66]]) {
        const frames = rotateFrames(nativeFrames(zSign), about, angle);
        for (const plane of ['axial', 'coronal', 'sagittal']) {
          for (const slab of [{ n: 1, mode: 'avg' }, { n: 3, mode: 'avg' }, { n: 5, mode: 'mip' }, { n: 5, mode: 'minip' }]) {
            const want = reference(volume, plane, frames, cursor, slab);
            const got = obliqueFrame(volume, plane, frames, cursor, slab);
            assert.equal(got.rows, want.rows);
            assert.equal(got.cols, want.cols);
            assert.deepEqual([...got.data], [...want.data], `${typed} z=${zSign} ${about}→${plane} slab=${JSON.stringify(slab)}`);
            assert.equal(got.min, want.min);
            assert.equal(got.max, want.max);
          }
        }
      }
    }
  }

  // Native, unrotated samples remain equivalent to standard orthogonal slice extraction.
  const vol = { seriesUid: 'native-equivalence', cols: 8, rows: 7, depth: 5, sx: 1, sy: 1, sz: 1, data: Int16Array.from({ length: 280 }, (_, i) => i - 100), min: -100, max: 179, rowCos: [1, 0, 0], colCos: [0, 1, 0], normal: [0, 0, 1], origin: [0, 0, 0], zSign: 1, frameOfRef: '', unit: 'HU', wc: 0, ww: 400, description: '' };
  for (const plane of ['axial', 'coronal', 'sagittal']) {
    const cursor = { i: 3, j: 4, k: 2 };
    const oblique = obliqueFrame(vol, plane, nativeFrames(1), cursor, { n: 1, mode: 'avg' });
    const index = plane === 'axial' ? cursor.k : plane === 'coronal' ? cursor.j : cursor.i;
    assert.deepEqual([...oblique.data], [...sliceFrame(vol, plane, index, { n: 1, mode: 'avg' }).data]);
  }
  const cols = 512, rows = 512, depth = 57;
  const benchData = new Int16Array(cols * rows * depth);
  for (let i = 0; i < benchData.length; i++) benchData[i] = (i * 7919) % 4096 - 2048;
  const benchVol = { seriesUid: 'oblique-benchmark', cols, rows, depth, sx: 0.7, sy: 0.7, sz: 1.25, data: benchData, min: -2048, max: 2047, rowCos: [1, 0, 0], colCos: [0, 1, 0], normal: [0, 0, 1], origin: [0, 0, 0], zSign: 1, frameOfRef: '', unit: 'HU', wc: 0, ww: 400, description: '' };
  const benchFrames = rotateFrames(nativeFrames(1), 'coronal', 0.37);
  const before = [], after = [];
  let sink = 0;
  for (let i = 0; i < 3; i++) {
    const c = { i: 256 + i * 0.02, j: 256, k: 28 };
    reference(benchVol, 'axial', benchFrames, c, { n: 1, mode: 'avg' });
    obliqueFrame(benchVol, 'axial', benchFrames, c, { n: 1, mode: 'avg' });
  }
  for (let i = 3; i < 8; i++) {
    const c = { i: 256 + i * 0.02, j: 256, k: 28 };
    let t = performance.now();
    sink += reference(benchVol, 'axial', benchFrames, c, { n: 1, mode: 'avg' }).data[0];
    before.push(performance.now() - t);
    t = performance.now();
    sink += obliqueFrame(benchVol, 'axial', benchFrames, c, { n: 1, mode: 'avg' }).data[0];
    after.push(performance.now() - t);
  }
  const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const beforeMs = median(before), afterMs = median(after);
  console.log('PASS oblique single-slice output matches prior trilinear sampler; multi-slab and native-plane equivalence preserved');
  console.log(JSON.stringify({ workload: `${cols}×${rows}×${depth} Int16 volume; rotated axial single-slice resampling`, medianPreviousSamplerMs: +beforeMs.toFixed(2), medianOptimizedSamplerMs: +afterMs.toFixed(2), speedup: +(beforeMs / afterMs).toFixed(2), sink }, null, 2));
} finally {
  await server.close();
}
