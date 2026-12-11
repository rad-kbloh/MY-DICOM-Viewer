/** End-to-end browser-module test for ZIP export, JPEG-LS encoding and DICOM round-trip. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import dicomParser from 'dicom-parser';

const server = await createServer({
  configFile: 'vite.config.ts',
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

try {
  const [{ writeDicomFile, newUid }, { parseDicom }, { exportDicomArchive }, { getStoredFrame }] = await Promise.all([
    server.ssrLoadModule('/src/dicom/writer.ts'),
    server.ssrLoadModule('/src/dicom/parser.ts'),
    server.ssrLoadModule('/src/dicom/export.ts'),
    server.ssrLoadModule('/src/dicom/decode.ts'),
  ]);

  const studyUid = newUid();
  const seriesUid = newUid();
  const sopUid = newUid();
  const source = writeDicomFile('1.2.840.10008.5.1.4.1.1.2', sopUid, '1.2.840.10008.1.2.1', [
    { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.2' },
    { tag: 0x00080018, vr: 'UI', value: sopUid },
    { tag: 0x00080020, vr: 'DA', value: '20200102' },
    { tag: 0x00080050, vr: 'SH', value: 'ACCESSION-123' },
    { tag: 0x00100010, vr: 'PN', value: 'SAMPLE^PATIENT' },
    { tag: 0x00100020, vr: 'LO', value: 'PATIENT-123' },
    { tag: 0x0020000d, vr: 'UI', value: studyUid },
    { tag: 0x0020000e, vr: 'UI', value: seriesUid },
    { tag: 0x00200011, vr: 'IS', value: '1' },
    { tag: 0x00200013, vr: 'IS', value: '1' },
    { tag: 0x00280002, vr: 'US', value: 1 },
    { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
    { tag: 0x00280010, vr: 'US', value: 2 },
    { tag: 0x00280011, vr: 'US', value: 2 },
    { tag: 0x00280008, vr: 'IS', value: '2' },
    { tag: 0x00280100, vr: 'US', value: 8 },
    { tag: 0x00280101, vr: 'US', value: 8 },
    { tag: 0x00280102, vr: 'US', value: 7 },
    { tag: 0x00280103, vr: 'US', value: 0 },
    { tag: 0x7fe00010, vr: 'OB', value: new Uint8Array([3, 9, 27, 81, 6, 12, 24, 48]) },
  ]);
  const instance = parseDicom(source, 'synthetic.dcm');
  assert.ok(instance);
  const refs = [
    { inst: instance, frame: 0, key: 'synthetic:0' },
    { inst: instance, frame: 1, key: 'synthetic:1' },
  ];
  const readArchiveFiles = async (blob) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const files = [];
    let offset = 0;
    while (offset + 4 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const size = view.getUint32(offset + 22, true);
      const nameStart = offset + 30;
      const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLength));
      const dataStart = nameStart + nameLength + extraLength;
      files.push({ name, bytes: bytes.slice(dataStart, dataStart + size) });
      offset = dataStart + size;
    }
    return files;
  };

  const plainResult = await exportDicomArchive(refs, { compression: 'uncompressed', anonymize: true });
  const [plainFile] = await readArchiveFiles(plainResult.blob);
  const plain = dicomParser.parseDicom(plainFile.bytes);
  assert.equal(plain.string('x00020010').trim(), '1.2.840.10008.1.2.1');
  assert.equal(plain.string('x00100010').trim(), 'ANONYMOUS');
  assert.equal(plain.string('x00100020').trim(), 'ANON');
  assert.equal(plain.string('x00080050'), undefined);
  assert.ok(!plainFile.name.includes('SAMPLE'));
  const plainPixel = plain.elements.x7fe00010;
  assert.equal(plain.string('x00280008').trim(), '2');
  assert.deepEqual([...plain.byteArray.subarray(plainPixel.dataOffset, plainPixel.dataOffset + plainPixel.length)], [3, 9, 27, 81, 6, 12, 24, 48]);

  const jpegLsResult = await exportDicomArchive(refs, { compression: 'jpeg-ls', anonymize: false });
  const [jpegLsFile] = await readArchiveFiles(jpegLsResult.blob);
  const jpegLs = dicomParser.parseDicom(jpegLsFile.bytes);
  assert.equal(jpegLs.string('x00020010').trim(), '1.2.840.10008.1.2.4.80');
  assert.equal(jpegLs.elements.x7fe00010.encapsulatedPixelData, true);
  const roundTrip = parseDicom(jpegLsFile.bytes, 'round-trip.dcm');
  const firstFrame = await getStoredFrame({ inst: roundTrip, frame: 0, key: 'round-trip:0' });
  const secondFrame = await getStoredFrame({ inst: roundTrip, frame: 1, key: 'round-trip:1' });
  assert.deepEqual([...firstFrame.data], [3, 9, 27, 81]);
  assert.deepEqual([...secondFrame.data], [6, 12, 24, 48]);
  assert.equal(plainResult.files, 1);
  assert.equal(plainResult.frames, 2);
  assert.equal(jpegLsResult.frames, 2);

  const secondSopUid = newUid();
  const secondSeriesUid = newUid();
  const secondSource = writeDicomFile('1.2.840.10008.5.1.4.1.1.2', secondSopUid, '1.2.840.10008.1.2.1', [
    { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.2' },
    { tag: 0x00080018, vr: 'UI', value: secondSopUid },
    { tag: 0x00100010, vr: 'PN', value: 'SAMPLE^PATIENT' },
    { tag: 0x00100020, vr: 'LO', value: 'PATIENT-123' },
    { tag: 0x0020000d, vr: 'UI', value: studyUid },
    { tag: 0x0020000e, vr: 'UI', value: secondSeriesUid },
    { tag: 0x00200011, vr: 'IS', value: '2' },
    { tag: 0x00200013, vr: 'IS', value: '1' },
    { tag: 0x00280002, vr: 'US', value: 1 },
    { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
    { tag: 0x00280010, vr: 'US', value: 2 },
    { tag: 0x00280011, vr: 'US', value: 2 },
    { tag: 0x00280100, vr: 'US', value: 8 },
    { tag: 0x00280101, vr: 'US', value: 8 },
    { tag: 0x00280102, vr: 'US', value: 7 },
    { tag: 0x00280103, vr: 'US', value: 0 },
    { tag: 0x7fe00010, vr: 'OB', value: new Uint8Array([12, 24, 48, 96]) },
  ]);
  const secondInstance = parseDicom(secondSource, 'second-series.dcm');
  assert.ok(secondInstance);
  const studyRefs = [...refs, { inst: secondInstance, frame: 0, key: 'second-series:0' }];
  const studyResult = await exportDicomArchive(studyRefs, { compression: 'uncompressed', anonymize: true });
  const studyFiles = await readArchiveFiles(studyResult.blob);
  assert.equal(studyFiles.length, 2, 'study export contains one DICOM file per source object');
  assert.equal(studyResult.files, 2);
  assert.equal(studyResult.frames, 3);
  assert.ok(studyFiles.every((file) => !file.name.includes('SAMPLE')));
  const exportedStudy = studyFiles.map((file) => dicomParser.parseDicom(file.bytes));
  assert.equal(new Set(exportedStudy.map((file) => file.string('x0020000d').trim())).size, 1, 'study UID remapping is consistent across series');
  assert.equal(new Set(exportedStudy.map((file) => file.string('x0020000e').trim())).size, 2, 'series UIDs remain distinct');
  assert.ok(exportedStudy.every((file) => file.string('x00100010').trim() === 'ANONYMOUS'));

  console.log('PASS DICOM series/study ZIP export, anonymization and JPEG-LS Lossless round-trip');
} finally {
  await server.close();
}
