/** DICOM loader regression test: bounded concurrent file reads, complete parsing and ingestion. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ configFile: 'vite.config.ts', appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } });
try {
  const [{ loadFiles }, { writeDicomFile, newUid }, { useStore }] = await Promise.all([
    server.ssrLoadModule('/src/dicom/loader.ts'),
    server.ssrLoadModule('/src/dicom/writer.ts'),
    server.ssrLoadModule('/src/state/store.ts'),
  ]);
  useStore.getState().clearAll();
  const studyUid = newUid(), seriesUid = newUid();
  let activeReads = 0, maxReads = 0;
  const files = Array.from({ length: 12 }, (_, i) => {
    const sopUid = newUid();
    const bytes = new Uint8Array(writeDicomFile('1.2.840.10008.5.1.4.1.1.2', sopUid, '1.2.840.10008.1.2.1', [
      { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.2' },
      { tag: 0x00080018, vr: 'UI', value: sopUid },
      { tag: 0x00080020, vr: 'DA', value: '20240101' },
      { tag: 0x00080060, vr: 'CS', value: 'CT' },
      { tag: 0x00081030, vr: 'LO', value: 'Loader test' },
      { tag: 0x00100010, vr: 'PN', value: 'TEST^PATIENT' },
      { tag: 0x00100020, vr: 'LO', value: 'TEST' },
      { tag: 0x0020000d, vr: 'UI', value: studyUid },
      { tag: 0x0020000e, vr: 'UI', value: seriesUid },
      { tag: 0x00200011, vr: 'IS', value: 1 },
      { tag: 0x00200013, vr: 'IS', value: i + 1 },
      { tag: 0x00200032, vr: 'DS', value: `0\\0\\${i}` },
      { tag: 0x00200037, vr: 'DS', value: '1\\0\\0\\0\\1\\0' },
      { tag: 0x00280002, vr: 'US', value: 1 },
      { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
      { tag: 0x00280010, vr: 'US', value: 2 },
      { tag: 0x00280011, vr: 'US', value: 2 },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 16 },
      { tag: 0x00280102, vr: 'US', value: 15 },
      { tag: 0x00280103, vr: 'US', value: 1 },
      { tag: 0x7fe00010, vr: 'OW', value: new Uint8Array([i, 0, i, 0, i, 0, i, 0]) },
    ]));
    return {
      name: `slice-${String(i + 1).padStart(3, '0')}.dcm`,
      async arrayBuffer() {
        activeReads++;
        maxReads = Math.max(maxReads, activeReads);
        await new Promise((resolve) => setTimeout(resolve, 3));
        activeReads--;
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      },
    };
  });

  await loadFiles(files);
  const state = useStore.getState();
  assert.equal(state.studies.length, 1);
  assert.equal(state.studies[0].series.length, 1);
  assert.equal(state.studies[0].series[0].images.length, files.length);
  assert.equal(maxReads, 4, 'loader performs reads in bounded groups of four');
  assert.equal(state.ui.busy, null);
  console.log(`PASS DICOM file loader: parsed and ingested ${files.length} images with bounded parallel reads (max ${maxReads})`);
} finally {
  await server.close();
}
