/**
 * DICOM load benchmark: times the real loadFiles() path on a synthetic CT series, plus the
 * read and parse stages on their own, so loading work can be compared before and after changes.
 * CPU-only in Node; it does not measure browser main-thread responsiveness.
 */
import { createServer } from 'vite';

const FILES = Number(process.env.BENCH_FILES ?? 120);
const SIZE = Number(process.env.BENCH_SIZE ?? 512);
const ROUNDS = Number(process.env.BENCH_ROUNDS ?? 5);

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const server = await createServer({ configFile: 'vite.config.ts', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
try {
  const [{ loadFiles }, { parseDicom }, { writeDicomFile, newUid }, { useStore }] = await Promise.all([
    server.ssrLoadModule('/src/dicom/loader.ts'),
    server.ssrLoadModule('/src/dicom/parser.ts'),
    server.ssrLoadModule('/src/dicom/writer.ts'),
    server.ssrLoadModule('/src/state/store.ts'),
  ]);

  // Build a synthetic uncompressed 16-bit CT series in memory.
  const studyUid = newUid(), seriesUid = newUid();
  const pixels = SIZE * SIZE * 2;
  const buffers = Array.from({ length: FILES }, (_, i) => {
    const sopUid = newUid();
    const px = new Uint8Array(pixels);
    for (let p = 0; p < px.length; p += 2) { const v = (p * 31 + i * 17) & 0x0fff; px[p] = v & 0xff; px[p + 1] = v >> 8; }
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
      { tag: 0x00280101, vr: 'US', value: 16 },
      { tag: 0x00280102, vr: 'US', value: 15 },
      { tag: 0x00280103, vr: 'US', value: 1 },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ]));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  });
  const files = buffers.map((buf, i) => new File([buf], `slice-${String(i + 1).padStart(3, '0')}.dcm`));
  const totalMB = buffers.reduce((s, b) => s + b.byteLength, 0) / 1e6;

  const loadTimes = [], readTimes = [], parseTimes = [];
  // Warm-up round (JIT, module init) is excluded from the medians.
  for (let round = 0; round <= ROUNDS; round++) {
    useStore.getState().clearAll();
    let t = performance.now();
    await loadFiles(files);
    const load = performance.now() - t;

    t = performance.now();
    const ab = await Promise.all(files.map((f) => f.arrayBuffer()));
    const read = performance.now() - t;

    t = performance.now();
    let parsed = 0;
    for (const b of ab) if (parseDicom(b, 'x.dcm')) parsed++;
    const parse = performance.now() - t;

    if (parsed !== FILES) throw new Error(`parsed ${parsed} of ${FILES}`);
    const images = useStore.getState().studies[0]?.series[0]?.images.length;
    if (images !== FILES) throw new Error(`ingested ${images} of ${FILES}`);
    if (round > 0) { loadTimes.push(load); readTimes.push(read); parseTimes.push(parse); }
  }

  console.log(JSON.stringify({
    workload: `${FILES} × ${SIZE}×${SIZE} uncompressed 16-bit CT slices (${totalMB.toFixed(1)} MB)`,
    rounds: ROUNDS,
    medianLoadFilesMs: +median(loadTimes).toFixed(1),
    medianReadStageMs: +median(readTimes).toFixed(1),
    medianParseStageMs: +median(parseTimes).toFixed(1),
    note: 'Node CPU timing of the loader path; excludes browser UI paint and worker/main-thread effects.',
  }, null, 2));
} finally {
  await server.close();
}
