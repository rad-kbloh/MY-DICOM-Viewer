/** Targeted Part-10, pixel-data and anonymization tests for the DICOM export writer. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import dicomParser from 'dicom-parser';

const loadTs = async (path) => {
  const source = fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
};

const { serializeDicomInstance } = await loadTs('src/dicom/exportWriter.ts');
const encoder = new TextEncoder();

function createFixture({ nested = false } = {}) {
  const sourceParts = [];
  const elements = {};
  const strings = new Map();
  let offset = 0;
  const add = (tag, vr, value) => {
    const text = String(value);
    const raw = encoder.encode(text.length % 2 ? `${text} ` : text);
    sourceParts.push(raw);
    elements[`x${tag}`] = { tag: `x${tag}`, vr, length: raw.length, dataOffset: offset };
    strings.set(tag, text);
    offset += raw.length;
  };
  add('00080016', 'UI', '1.2.840.10008.5.1.4.1.1.2');
  add('00080018', 'UI', '1.2.3.4.5.6.1');
  add('00080020', 'DA', '20200102');
  add('00080050', 'SH', 'ACCESSION-42');
  add('00081030', 'LO', 'Clinical study');
  add('00100010', 'PN', 'DOE^JANE');
  add('00100020', 'LO', 'PATIENT-42');
  add('00100030', 'DA', '19750412');
  add('00100040', 'CS', 'F');
  add('00111010', 'LO', 'private-patient-note');
  add('0020000d', 'UI', '1.2.3.4.1');
  add('0020000e', 'UI', '1.2.3.4.2');
  add('00280010', 'US', '\u0002\u0000');
  add('00280011', 'US', '\u0002\u0000');
  add('7fe00010', 'OB', '\u0000\u0000');

  if (nested) {
    const nestedStart = offset;
    const patientId = encoder.encode('NESTED-ID');
    sourceParts.push(patientId);
    offset += patientId.length;
    const nestedDataSet = {
      byteArray: new Uint8Array(0),
      elements: {
        x00100020: { tag: 'x00100020', vr: 'LO', length: patientId.length, dataOffset: nestedStart },
      },
    };
    const sequence = {
      tag: 'x0040a730', vr: 'SQ', length: -1, dataOffset: 0,
      items: [{ tag: 'xfffee000', length: -1, dataOffset: 0, dataSet: nestedDataSet }],
    };
    elements.x0040a730 = sequence;
    strings.set('0040a730', '');
  }

  const bytes = new Uint8Array(offset);
  let cursor = 0;
  for (const part of sourceParts) {
    bytes.set(part, cursor);
    cursor += part.length;
  }
  const dataSet = {
    byteArray: bytes,
    elements,
    string(tag) {
      return strings.get(tag.slice(1)) ?? '';
    },
  };
  const instance = {
    id: 'fixture',
    fileName: 'fixture.dcm',
    dataSet,
    byteArray: bytes,
    transferSyntax: '1.2.840.10008.1.2.1',
    sopUid: '1.2.3.4.5.6.1',
    sopClass: '1.2.840.10008.5.1.4.1.1.2',
    seriesUid: '1.2.3.4.2',
    studyUid: '1.2.3.4.1',
    instanceNumber: 1,
    numFrames: 1,
    meta: { seriesNumber: '1' },
  };
  return instance;
}

const pixel = {
  compression: 'uncompressed',
  bytes: new Uint8Array([1, 2, 3, 4]),
  rows: 2,
  cols: 2,
  samples: 1,
  bitsAllocated: 8,
  bitsStored: 8,
  pixelRepresentation: 0,
  photometric: 'MONOCHROME2',
  planar: 0,
  frames: 1,
};

const plain = serializeDicomInstance(createFixture(), pixel);
const parsedPlain = dicomParser.parseDicom(plain);
assert.equal(parsedPlain.string('x00020010').trim(), '1.2.840.10008.1.2.1');
assert.equal(parsedPlain.string('x00080018').trim(), parsedPlain.string('x00020003').trim());
assert.equal(parsedPlain.uint16('x00280010'), 2);
const plainPixel = parsedPlain.elements.x7fe00010;
assert.equal(plainPixel.vr, 'OB');
assert.deepEqual([...parsedPlain.byteArray.subarray(plainPixel.dataOffset, plainPixel.dataOffset + plainPixel.length)], [1, 2, 3, 4]);

const anonymized = serializeDicomInstance(createFixture({ nested: true }), pixel, { uidMap: new Map(), dateShiftDays: 30 });
const parsedAnon = dicomParser.parseDicom(anonymized);
assert.equal(parsedAnon.string('x00100010').trim(), 'ANONYMOUS');
assert.equal(parsedAnon.string('x00100020').trim(), 'ANON');
assert.equal(parsedAnon.string('x00080050'), undefined);
assert.equal(parsedAnon.string('x00081030').trim(), 'Anonymized study');
assert.equal(parsedAnon.string('x00120062').trim(), 'YES');
assert.equal(parsedAnon.string('x00120063').trim(), 'WebDICOM export anonymization');
assert.equal(parsedAnon.string('x00080020').trim(), '20200201');
assert.notEqual(parsedAnon.string('x0020000d').trim(), '1.2.3.4.1');
assert.notEqual(parsedAnon.string('x0020000e').trim(), '1.2.3.4.2');
assert.equal(parsedAnon.elements.x00111010, undefined);
assert.equal(parsedAnon.elements.x0040a730.items[0].dataSet.elements.x00100020, undefined);

const jpegLs = serializeDicomInstance(createFixture(), {
  ...pixel,
  compression: 'jpeg-ls',
  bytes: [new Uint8Array([0xff, 0xd8, 0xff, 0xd9])],
});
const parsedJpegLs = dicomParser.parseDicom(jpegLs);
assert.equal(parsedJpegLs.string('x00020010').trim(), '1.2.840.10008.1.2.4.80');
assert.equal(parsedJpegLs.elements.x7fe00010.encapsulatedPixelData, true);
assert.equal(parsedJpegLs.elements.x7fe00010.fragments.length, 1);

console.log('PASS DICOM Part-10 export, pixel syntax conversion, UID/date scrubbing and nested anonymization');
