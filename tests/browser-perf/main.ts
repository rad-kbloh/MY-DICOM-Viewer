/**
 * Browser performance harness (driven by tests/browser-perf.bench.mjs).
 * Runs the app's own loader, export, volume and VRT code in Chromium and reports main-thread blocking
 * (Long Tasks API + requestAnimationFrame gaps) alongside wall-clock times.
 * Headless Chromium here renders WebGL through SwiftShader (CPU), so VRT numbers are relative only.
 */
import { loadFiles } from '../../src/dicom/loader';
import { parseDicom } from '../../src/dicom/parser';
import { writeDicomFile, newUid } from '../../src/dicom/writer';
import { exportDicomArchive } from '../../src/dicom/export';
import { getStoredFrame, clearFrameCache } from '../../src/dicom/decode';
import { buildVolume } from '../../src/viewer/volume';
import { VrtRenderer, VRT_PRESETS, resolvePreset } from '../../src/viewer/vrt';
import { useStore } from '../../src/state/store';
import type { ImageRef } from '../../src/dicom/types';

type Opts = { files: number; size: number; rounds: number; poolSizes: number[] };

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/** Read entries of a ZIP written without compression (as makeDicomZip does). */
function readStoredZip(bytes: Uint8Array): { name: string; bytes: Uint8Array }[] {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: { name: string; bytes: Uint8Array }[] = [];
  let p = 0;
  while (p + 30 <= bytes.byteLength && dv.getUint32(p, true) === 0x04034b50) {
    if (dv.getUint16(p + 8, true) !== 0) throw new Error('expected stored ZIP entries');
    const size = dv.getUint32(p + 18, true);
    const nameLen = dv.getUint16(p + 26, true);
    const extraLen = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 30, p + 30 + nameLen));
    const start = p + 30 + nameLen + extraLen;
    out.push({ name, bytes: bytes.slice(start, start + size) });
    p = start + size;
  }
  return out;
}

/** Records main-thread blocking: long tasks and the largest gap between animation frames. */
function startMonitor() {
  const longTasks: number[] = [];
  const po = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) longTasks.push(e.duration);
  });
  po.observe({ type: 'longtask', buffered: false });
  let stopped = false;
  const frames: number[] = [];
  const tick = (t: number) => {
    if (stopped) return;
    frames.push(t);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return () => {
    stopped = true;
    po.disconnect();
    let maxGap = 0;
    for (let i = 1; i < frames.length; i++) maxGap = Math.max(maxGap, frames[i] - frames[i - 1]);
    return {
      longTaskCount: longTasks.length,
      longTaskMaxMs: +Math.max(0, ...longTasks).toFixed(1),
      longTaskTotalMs: +longTasks.reduce((a, b) => a + b, 0).toFixed(1),
      maxFrameGapMs: +maxGap.toFixed(1),
    };
  };
}

async function measure<T>(fn: () => Promise<T>): Promise<{ wallMs: number; value: T } & ReturnType<ReturnType<typeof startMonitor>>> {
  const stop = startMonitor();
  await new Promise((r) => setTimeout(r, 0));
  const t0 = performance.now();
  const value = await fn();
  const wallMs = performance.now() - t0;
  return { wallMs: +wallMs.toFixed(1), value, ...stop() };
}

function makeFiles(n: number, size: number): { buffers: ArrayBuffer[] } {
  const studyUid = newUid(), seriesUid = newUid();
  const buffers = Array.from({ length: n }, (_, i) => {
    const sopUid = newUid();
    const px = new Uint8Array(size * size * 2);
    const dv = new DataView(px.buffer);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const r = Math.hypot(x - size / 2, y - size / 2);
      const v = Math.round(1000 + 800 * Math.sin(r / 23 + i * 0.1) + 60 * Math.sin(x / 7) * Math.cos(y / 11));
      dv.setUint16((y * size + x) * 2, Math.max(0, Math.min(4095, v)), true);
    }
    const bytes = new Uint8Array(writeDicomFile('1.2.840.10008.5.1.4.1.1.2', sopUid, '1.2.840.10008.1.2.1', [
      { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.2' },
      { tag: 0x00080018, vr: 'UI', value: sopUid },
      { tag: 0x00080060, vr: 'CS', value: 'CT' },
      { tag: 0x00100010, vr: 'PN', value: 'BENCH^PATIENT' },
      { tag: 0x0020000d, vr: 'UI', value: studyUid },
      { tag: 0x0020000e, vr: 'UI', value: seriesUid },
      { tag: 0x00200013, vr: 'IS', value: i + 1 },
      { tag: 0x00200032, vr: 'DS', value: `0\\0\\${i * 1.25}` },
      { tag: 0x00200037, vr: 'DS', value: '1\\0\\0\\0\\1\\0' },
      { tag: 0x00280002, vr: 'US', value: 1 },
      { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
      { tag: 0x00280010, vr: 'US', value: size },
      { tag: 0x00280011, vr: 'US', value: size },
      { tag: 0x00280030, vr: 'DS', value: '0.7\\0.7' },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 12 },
      { tag: 0x00280102, vr: 'US', value: 11 },
      { tag: 0x00280103, vr: 'US', value: 0 },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ]));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  });
  return { buffers };
}

/** Persistent worker pools, so WASM start-up is paid once and excluded from timings. */
const pools = new Map<number, Worker[]>();
function getPool(size: number): Worker[] {
  let pool = pools.get(size);
  if (!pool) {
    pool = Array.from({ length: size }, () => new Worker(new URL('../../src/dicom/jpegLsWorker.ts', import.meta.url), { type: 'module' }));
    pools.set(size, pool);
  }
  return pool;
}

/** Decode single-fragment JPEG-LS codestreams in the worker pool; resolves with each frame's decoded bytes. */
function decodeInWorkers(refs: ImageRef[], poolSize: number): Promise<ArrayBuffer[]> {
  const workers = getPool(poolSize);
  const results: ArrayBuffer[] = new Array(refs.length);
  let next = 0;
  let done = 0;
  return new Promise((resolve, reject) => {
    const feed = (w: Worker) => {
      if (next >= refs.length) return;
      const i = next++;
      const inst = refs[i].inst;
      const frag = inst.dataSet.elements.x7fe00010.fragments?.[0];
      if (!frag) return reject(new Error('expected one encapsulated fragment per frame'));
      const bytes = inst.byteArray.slice(frag.position, frag.position + frag.length).buffer;
      w.postMessage({ id: i, bytes, bitsAllocated: inst.bitsAllocated, pixelRepresentation: inst.pixelRepresentation, rows: inst.rows, cols: inst.cols }, [bytes]);
    };
    for (const w of workers) {
      w.onmessage = (e: MessageEvent) => {
        if (e.data.error) { reject(new Error(e.data.error)); return; }
        results[e.data.id] = e.data.data;
        done++;
        if (done === refs.length) resolve(results);
        else feed(w);
      };
      w.onerror = (err) => reject(new Error(err.message));
    }
    for (const w of workers) feed(w);
  });
}

(window as unknown as Record<string, unknown>).runBench = async (opts: Opts) => {
  const out: Record<string, unknown> = { hardwareConcurrency: navigator.hardwareConcurrency };
  const { buffers } = makeFiles(opts.files, opts.size);
  const nativeFiles = buffers.map((b, i) => new File([b], `slice-${String(i + 1).padStart(3, '0')}.dcm`));
  const refs = buffers.map((b, i) => ({ inst: parseDicom(b, `slice-${i + 1}.dcm`)!, frame: 0, key: `enc-${i}` }));
  const exported = await exportDicomArchive(refs, { compression: 'jpeg-ls', anonymize: false });
  const jpegFiles = readStoredZip(new Uint8Array(await exported.blob.arrayBuffer()) as Uint8Array<ArrayBuffer>).map((e) => new File([e.bytes.slice().buffer], e.name));
  out.sizesMB = {
    uncompressed: +(nativeFiles.reduce((s, f) => s + f.size, 0) / 1e6).toFixed(1),
    jpegLs: +(jpegFiles.reduce((s, f) => s + f.size, 0) / 1e6).toFixed(1),
  };

  const loadSeries = async (files: File[]) => {
    useStore.getState().clearAll();
    clearFrameCache();
    await loadFiles(files);
    return useStore.getState().studies[0].series[0];
  };

  const runs = <T,>(fn: () => Promise<T>) => (async () => {
    const samples: Awaited<ReturnType<typeof measure<unknown>>>[] = [];
    for (let r = 0; r <= opts.rounds; r++) {
      clearFrameCache();
      const m = await measure(fn);
      if (r > 0) samples.push(m);
    }
    // Wall time: median of rounds. Stall metrics: worst round, because a single long task is what the user feels.
    const worst = (k: 'longTaskMaxMs' | 'maxFrameGapMs') => Math.max(...samples.map((s) => s[k]));
    return {
      wallMs: median(samples.map((s) => s.wallMs)),
      worstLongTaskMs: worst('longTaskMaxMs'),
      worstFrameGapMs: worst('maxFrameGapMs'),
      longTasksPerRunMax: Math.max(...samples.map((s) => s.longTaskCount)),
      totalLongTaskMsMedian: median(samples.map((s) => s.longTaskTotalMs)),
    };
  })();

  // A. The app's real path: buildVolume() decodes every frame on the main thread (opening MPR/VRT).
  const nativeSeries = await loadSeries(nativeFiles);
  out.buildVolumeUncompressed = await runs(() => buildVolume(nativeSeries, () => undefined));
  const jpegSeries = await loadSeries(jpegFiles);
  out.buildVolumeJpegLsMainThread = await runs(() => buildVolume(jpegSeries, () => undefined));

  // A2. Decode-only baseline on the main thread (same work the worker does, no volume assembly).
  out.decodeOnlyMainThreadJpegLs = await runs(async () => {
    for (const ref of jpegSeries.images) await getStoredFrame(ref);
  });

  // B. Prototype: decode all JPEG-LS frames in a worker pool; main thread only waits.
  const jpegRefs = jpegSeries.images;
  // Correctness first (outside the timed region): worker output must equal the app's own decoded stored pixels.
  const expectedPixels = [] as Uint8Array[];
  for (const ref of nativeSeries.images) {
    const stored = await getStoredFrame(ref);
    expectedPixels.push(new Uint8Array(stored.data.buffer, stored.data.byteOffset, stored.data.byteLength));
  }
  const check = await decodeInWorkers(jpegRefs, 1);
  let mismatches = 0;
  for (let i = 0; i < check.length; i++) {
    const got = new Uint8Array(check[i]);
    const want = expectedPixels[i];
    if (got.length !== want.length || got.some((v, k) => v !== want[k])) mismatches++;
  }
  out.workerMismatchedSlices = mismatches;
  if (mismatches) throw new Error(`worker decode differs from app decode on ${mismatches} slices`);

  for (const pool of opts.poolSizes) {
    await decodeInWorkers(jpegRefs, pool); // warm-up: WASM start-up excluded from timings
    out[`workerDecodePool${pool}`] = await runs(() => decodeInWorkers(jpegRefs, pool));
  }

  // C. VRT: setup (texture upload) and render cost on the uncompressed volume (decode path does not change rendering).
  const vol = await buildVolume(nativeSeries, () => undefined);
  const canvas = document.createElement('canvas');
  canvas.width = 2; canvas.height = 2; // start small so setSize(512, 512) actually resizes
  document.body.appendChild(canvas);
  let t = performance.now();
  const renderer = new VrtRenderer(canvas, vol);
  const setupMs = performance.now() - t;
  const preset = resolvePreset(VRT_PRESETS.find((p) => p.id === 'bone')!, { min: vol.min, max: vol.max });
  renderer.setTransfer(preset.points, preset.lo, preset.hi, 1);
  renderer.setWindow(400, 1500);
  renderer.setSize(512, 512);
  const gl = (renderer as unknown as { gl: WebGL2RenderingContext }).gl;
  const px = new Uint8Array(4);
  const timed = (fn: () => void) => { const t0 = performance.now(); fn(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return performance.now() - t0; };
  const first = timed(() => renderer.render());
  const avg = (fn: () => void, n = 6) => { const xs: number[] = []; for (let i = 0; i < n; i++) xs.push(timed(fn)); return +median(xs).toFixed(1); };
  renderer.steps = 256;
  const steps256 = avg(() => renderer.render());
  renderer.steps = 128;
  const steps128 = avg(() => renderer.render());
  renderer.steps = 256;
  const rotating = avg(() => { renderer.rotate(0.08, 0); renderer.render(); });
  out.vrt = {
    volume: `${vol.cols}×${vol.rows}×${vol.depth}`,
    setupMs: +setupMs.toFixed(1),
    firstFrameMs: +first.toFixed(1),
    medianFrameMs_steps256: steps256,
    medianFrameMs_steps128: steps128,
    medianFrameMs_rotating_steps256: rotating,
    renderer: 'WebGL2 via SwiftShader (CPU rasterizer) in headless Chromium; absolute numbers are not GPU numbers',
  };
  renderer.dispose();
  canvas.remove();
  return out;
};
(window as unknown as { __ready: boolean }).__ready = true;
