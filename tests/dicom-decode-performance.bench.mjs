/**
 * Compressed-series benchmark: builds an uncompressed CT series and a JPEG-LS (CharLS WASM) copy of it
 * through the app's own export path, then times loadFiles() and first-time (uncached) per-slice
 * decoding for each. CPU-only in Node; browser paint and worker effects are not measured.
 */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const FILES = Number(process.env.BENCH_FILES ?? 60);
const SIZE = Number(process.env.BENCH_SIZE ?? 512);
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 3);
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Read the entries of a ZIP written without compression (as makeDicomZip does). */
function readStoredZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = [];
  let p = 0;
  while (p + 30 <= bytes.byteLength && dv.getUint32(p, true) === 0x04034b50) {
    const method = dv.getUint16(p + 8, true);
    if (method !== 0) throw new Error('bench expects stored (uncompressed) ZIP entries');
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

const server = await createServer({ configFile: 'vite.config.ts', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
try {
  const [{ loadFiles }, { parseDicom }, { writeDicomFile, newUid }, { useStore }, { exportDicomArchive }, { getFrame, clearFrameCache, getStoredFrame }] = await Promise.all([
    server.ssrLoadModule('/src/dicom/loader.ts'),
    server.ssrLoadModule('/src/dicom/parser.ts'),
    server.ssrLoadModule('/src/dicom/writer.ts'),
    server.ssrLoadModule('/src/state/store.ts'),
    server.ssrLoadModule('/src/dicom/export.ts'),
    server.ssrLoadModule('/src/dicom/decode.ts'),
  ]);

  // 1. Synthetic uncompressed series with smooth, CT-like content (compresses realistically).
  const studyUid = newUid(), seriesUid = newUid();
  const uncompressed = Array.from({ length: FILES }, (_, i) => {
    const sopUid = newUid();
    const px = new Uint8Array(SIZE * SIZE * 2);
    const dv = new DataView(px.buffer);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const r = Math.hypot(x - SIZE / 2, y - SIZE / 2);
      const v = Math.round(1000 + 800 * Math.sin(r / 23 + i * 0.1) + 60 * Math.sin(x / 7) * Math.cos(y / 11));
      dv.setUint16((y * SIZE + x) * 2, Math.max(0, Math.min(4095, v)), true);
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
      { tag: 0x00280010, vr: 'US', value: SIZE },
      { tag: 0x00280011, vr: 'US', value: SIZE },
      { tag: 0x00280030, vr: 'DS', value: '0.7\\0.7' },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 12 },
      { tag: 0x00280102, vr: 'US', value: 11 },
      { tag: 0x00280103, vr: 'US', value: 0 },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ]));
    return bytes;
  });
  const uncompressedFiles = uncompressed.map((b, i) => new File([b], `slice-${String(i + 1).padStart(3, '0')}.dcm`));

  // 2. JPEG-LS copy produced by the app's own export path.
  const refs = uncompressed.map((b, i) => {
    const inst = parseDicom(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), `slice-${i + 1}.dcm`);
    return { inst, frame: 0, key: `bench-${i}` };
  });
  const exported = await exportDicomArchive(refs, { compression: 'jpeg-ls', anonymize: false });
  const entries = readStoredZip(new Uint8Array(await exported.blob.arrayBuffer()));
  const jpegFiles = entries.map((e) => new File([e.bytes], e.name));
  const sizeMB = (files) => files.reduce((s, f) => s + f.size, 0) / 1e6;

  const measure = async (files) => {
    const load = [], decode = [];
    for (let round = 0; round <= ROUNDS; round++) {
      useStore.getState().clearAll();
      clearFrameCache();
      let t = performance.now();
      await loadFiles(files);
      const l = performance.now() - t;
      const images = useStore.getState().studies[0]?.series[0]?.images ?? [];
      if (images.length !== FILES) throw new Error(`ingested ${images.length} of ${FILES}`);
      // Uncached first decode of every slice, as on first display or after the cache evicts.
      clearFrameCache();
      t = performance.now();
      for (const ref of images) await getFrame(ref);
      const d = performance.now() - t;
      if (round > 0) { load.push(l); decode.push(d); }
    }
    return { loadMs: +median(load).toFixed(1), decodeAllSlicesMs: +median(decode).toFixed(1), decodePerSliceMs: +(median(decode) / FILES).toFixed(2) };
  };

  // Correctness: JPEG-LS is lossless, so stored pixels must match the original exactly.
  clearFrameCache();
  useStore.getState().clearAll();
  await loadFiles(jpegFiles);
  const decodedImages = useStore.getState().studies[0].series[0].images;
  for (const idx of [0, Math.floor(FILES / 2), FILES - 1]) {
    const stored = await getStoredFrame(decodedImages[idx]);
    const original = refs[idx].inst.dataSet.elements.x7fe00010;
    const expected = new Uint16Array(refs[idx].inst.byteArray.buffer.slice(original.dataOffset, original.dataOffset + SIZE * SIZE * 2));
    assert.equal(stored.data.length, expected.length);
    for (let k = 0; k < expected.length; k++) if (stored.data[k] !== expected[k]) throw new Error(`JPEG-LS round trip differs at slice ${idx}, pixel ${k}`);
  }
  console.log('PASS JPEG-LS round trip is lossless on sampled slices');

  const native = await measure(uncompressedFiles);
  const jpegls = await measure(jpegFiles);
  console.log(JSON.stringify({
    workload: `${FILES} × ${SIZE}×${SIZE} 12-bit CT slices`,
    rounds: ROUNDS,
    uncompressed: { sizeMB: +sizeMB(uncompressedFiles).toFixed(1), ...native },
    jpegLsLossless: { sizeMB: +sizeMB(jpegFiles).toFixed(1), ...jpegls },
    note: 'Node CPU timing; decode uses the app getFrame() path with the frame cache cleared before each pass.',
  }, null, 2));
} finally {
  await server.close();
}
