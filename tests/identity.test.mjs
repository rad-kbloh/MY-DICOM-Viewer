/** Regression tests for patient identity byte-patching across DICOM transfer syntaxes. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const TS = {
  explicitLE: '1.2.840.10008.1.2.1',
  implicitLE: '1.2.840.10008.1.2',
  explicitBE: '1.2.840.10008.1.2.2',
  deflatedLE: '1.2.840.10008.1.2.1.99',
};
const SOP_CLASS = '1.2.840.10008.5.1.4.1.1.2';
const SOP_UID = '1.2.826.0.1.3680043.9.7433.1001';
const STUDY_UID = '1.2.826.0.1.3680043.9.7433.1002';
const SERIES_UID = '1.2.826.0.1.3680043.9.7433.1003';

const server = await createServer({
  configFile: 'vite.config.ts',
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

function valueBytes(vr, value, littleEndian) {
  if (vr === 'US') {
    const out = new Uint8Array(2);
    new DataView(out.buffer).setUint16(0, value, littleEndian);
    return out;
  }
  if (value instanceof Uint8Array) return value;
  const text = String(value);
  const bytes = new TextEncoder().encode(text);
  if (bytes.length % 2 === 0) return bytes;
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes);
  out[bytes.length] = vr === 'UI' ? 0 : 0x20;
  return out;
}

function encodeElement(tag, vr, value, syntax) {
  const implicit = syntax === TS.implicitLE;
  const littleEndian = syntax !== TS.explicitBE;
  const bytes = valueBytes(vr, value, littleEndian);
  const [group, element] = [Number.parseInt(tag.slice(0, 4), 16), Number.parseInt(tag.slice(4), 16)];
  const long = !implicit && ['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UR', 'UT', 'UN'].includes(vr);
  const header = new Uint8Array(implicit ? 8 : long ? 12 : 8);
  const view = new DataView(header.buffer);
  view.setUint16(0, group, littleEndian);
  view.setUint16(2, element, littleEndian);
  if (implicit) view.setUint32(4, bytes.length, littleEndian);
  else {
    header[4] = vr.charCodeAt(0);
    header[5] = vr.charCodeAt(1);
    if (long) view.setUint32(8, bytes.length, littleEndian);
    else view.setUint16(6, bytes.length, littleEndian);
  }
  const out = new Uint8Array(header.length + bytes.length);
  out.set(header);
  out.set(bytes, header.length);
  return out;
}

function makeFixture(syntax, writeDicomFile) {
  const elements = [
    ['00080016', 'UI', SOP_CLASS],
    ['00080018', 'UI', SOP_UID],
    ['00080020', 'DA', '20240102'],
    ['00080050', 'SH', 'A'],
    ['00100010', 'PN', 'A'],
    ['00100020', 'LO', 'P'],
    ['00100030', 'DA', '19800102'],
    ['00100040', 'CS', 'M'],
    ['0020000d', 'UI', STUDY_UID],
    ['0020000e', 'UI', SERIES_UID],
    ['00280002', 'US', 1],
    ['00280004', 'CS', 'MONOCHROME2'],
    ['00280010', 'US', 2],
    ['00280011', 'US', 2],
    ['00280100', 'US', 8],
    ['00280101', 'US', 8],
    ['00280102', 'US', 7],
    ['00280103', 'US', 0],
    ['7fe00010', 'OB', new Uint8Array([11, 22, 33, 44])],
  ];
  const meta = new Uint8Array(writeDicomFile(SOP_CLASS, SOP_UID, syntax, []));
  const body = elements
    .sort(([a], [b]) => Number.parseInt(a, 16) - Number.parseInt(b, 16))
    .map(([tag, vr, value]) => encodeElement(tag, vr, value, syntax));
  const bodyLength = body.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(meta.length + bodyLength);
  out.set(meta);
  let offset = meta.length;
  for (const chunk of body) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out.buffer;
}

try {
  const [{ parseDicom }, { applyIdentity }, { writeDicomFile }] = await Promise.all([
    server.ssrLoadModule('/src/dicom/parser.ts'),
    server.ssrLoadModule('/src/dicom/identity.ts'),
    server.ssrLoadModule('/src/dicom/writer.ts'),
  ]);

  for (const syntax of [TS.explicitLE, TS.implicitLE, TS.explicitBE]) {
    const inst = parseDicom(makeFixture(syntax, writeDicomFile), `identity-${syntax}.dcm`);
    assert.ok(inst, `fixture should parse with transfer syntax ${syntax}`);
    assert.equal(inst.transferSyntax, syntax);
    const id = inst.id;

    const result = applyIdentity(inst, {
      patientName: 'DOE^JANE^MIDDLE',
      patientId: 'PATIENT-ID-12345',
      birthDate: '19911231',
      sex: 'F',
      accession: 'ACCESSION-90210',
    });
    assert.equal(result.ok, true, `${syntax}: ${result.notes.join('; ')}`);
    assert.equal(inst.id, id, 'patching must preserve the identity used by annotation/cache keys');
    assert.equal(inst.dataSet.string('x00100010').trim(), 'DOE^JANE^MIDDLE');
    assert.equal(inst.dataSet.string('x00100020').trim(), 'PATIENT-ID-12345');
    assert.equal(inst.dataSet.string('x00100030').trim(), '19911231');
    assert.equal(inst.dataSet.string('x00100040').trim(), 'F');
    assert.equal(inst.dataSet.string('x00080050').trim(), 'ACCESSION-90210');
    assert.equal(inst.dataSet.string('x00080018').trim(), SOP_UID);
    assert.equal(inst.dataSet.string('x0020000d').trim(), STUDY_UID);
    const pixel = inst.dataSet.elements.x7fe00010;
    assert.deepEqual([...inst.byteArray.subarray(pixel.dataOffset, pixel.dataOffset + pixel.length)], [11, 22, 33, 44]);
  }

  const deflated = parseDicom(makeFixture(TS.explicitLE, writeDicomFile), 'deflated-policy-test.dcm');
  assert.ok(deflated);
  const before = deflated.byteArray.slice();
  deflated.transferSyntax = TS.deflatedLE;
  const rejected = applyIdentity(deflated, { patientName: 'A much longer name' });
  assert.equal(rejected.ok, false);
  assert.match(rejected.notes.join(' '), /Deflated/);
  assert.deepEqual(deflated.byteArray, before, 'unsupported syntax must fail without changing the source instance');

  console.log('PASS identity editing: multiple growing fields, correct offsets, and explicit/implicit little-endian plus explicit big-endian');
} finally {
  await server.close();
}
