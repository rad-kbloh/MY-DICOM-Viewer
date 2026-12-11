import type { DataSet, Element } from 'dicom-parser';
import type { Instance } from './types';

export type DicomExportCompression = 'uncompressed' | 'jpeg-ls';

export interface ExportPixelData {
  compression: DicomExportCompression;
  /** Full Pixel Data value for uncompressed output, or one JPEG-LS codestream per frame. */
  bytes: Uint8Array | Uint8Array[];
  rows: number;
  cols: number;
  samples: number;
  bitsAllocated: number;
  bitsStored: number;
  pixelRepresentation: number;
  photometric: string;
  planar: number;
  frames: number;
}

export interface DicomAnonymizationContext {
  uidMap: Map<string, string>;
  dateShiftDays: number;
}

const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const JPEG_LS_LOSSLESS = '1.2.840.10008.1.2.4.80';
const IMPLEMENTATION_UID = '1.2.826.0.1.3680043.9.7433.1.1';
const DICOM_TEXT = new TextDecoder();
const DICOM_ENCODER = new TextEncoder();
const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UR', 'UT', 'UN', 'SV', 'UV']);
const PRIVATE_GROUP_MASK = 1;

const ANONYMIZE_REMOVE = new Set([
  '00080050', // Accession Number
  '00080080', '00080081', '00080082', // institution
  '00080090', '00080092', '00080094', '00080096', // referring physician
  '0008009c', // Performing Physician's Name
  '00081010', '00081040', '00081041', '00081042', // station / department / physician ID
  '00081048', '00081049', '00081050', '00081052', '00081054', '00081060', '00081062', '00081070', '00081072',
  '00081080', // diagnoses description
  '00181000', '00181001', '00181002', '00181003', // device identifiers
  '00181030', // Protocol Name may contain free text
  '00200010', // Study ID
  '00321032', '00321033', // Requesting Physician / Service
  '0040a073', '0040a075', '00401101', '00401102', '00401103', '00401104', // person-identification attributes
]);

const UID_CLASS_TAGS = new Set([
  '00020002', // Media Storage SOP Class UID
  '00020010', // Transfer Syntax UID
  '00020012', // Implementation Class UID
  '00080016', // SOP Class UID
  '0008001a', // Related General SOP Class UID
  '0008001b', // Original Specialized SOP Class UID
  '0008010c', // Coding Scheme UID
  '0008010d', // Context Group Extension Creator UID
  '00081150', // Referenced SOP Class UID
]);

const IMPLICIT_VR: Record<string, string> = {
  '00080005': 'CS', '00080008': 'CS', '00080012': 'DA', '00080013': 'TM', '00080014': 'UI', '00080016': 'UI', '00080018': 'UI',
  '0008001a': 'UI', '0008001b': 'UI', '00080020': 'DA', '00080021': 'DA', '00080022': 'DA', '00080023': 'DA', '0008002a': 'DT', '00080030': 'TM',
  '00080031': 'TM', '00080032': 'TM', '00080033': 'TM', '00080050': 'SH', '00080060': 'CS', '00080070': 'LO',
  '00080080': 'LO', '00080090': 'PN', '00081010': 'SH', '00081030': 'LO', '0008103e': 'LO',
  '00081050': 'PN', '00081060': 'PN', '00081070': 'PN', '00081080': 'LO', '0008010c': 'UI', '0008010d': 'UI', '00081150': 'UI', '00081155': 'UI', '00083010': 'UI',
  '00100010': 'PN', '00100020': 'LO', '00100030': 'DA', '00100040': 'CS', '00101010': 'AS', '00101020': 'DS', '00101030': 'DS',
  '00181000': 'LO', '00181030': 'LO',
  '0020000d': 'UI', '0020000e': 'UI', '00200010': 'SH', '00200011': 'IS', '00200013': 'IS', '00200032': 'DS', '00200037': 'DS', '00200052': 'UI', '00200200': 'UI', '00209161': 'UI', '00209164': 'UI', '30060024': 'UI',
  '00280002': 'US', '00280004': 'CS', '00280006': 'US', '00280008': 'IS', '00280010': 'US', '00280011': 'US',
  '00280100': 'US', '00280101': 'US', '00280102': 'US', '00280103': 'US', '00281050': 'DS', '00281051': 'DS',
  '00281052': 'DS', '00281053': 'DS', '00281054': 'LO', '00120062': 'CS', '00120063': 'LO', '7fe00010': 'OW',
};

const DATE_VR_TAGS: Record<string, string> = {
  '00080012': 'DA', '00080013': 'TM', '00080020': 'DA', '00080021': 'DA', '00080022': 'DA', '00080023': 'DA', '0008002a': 'DT',
  '00080030': 'TM', '00080031': 'TM', '00080032': 'TM', '00080033': 'TM', '00100030': 'DA', '00181078': 'DT',
  '00400002': 'DA', '00400003': 'TM', '00400004': 'DA', '00400005': 'TM',
};

function createUid(): string {
  const random = new Uint8Array(16);
  crypto.getRandomValues(random);
  let value = 0n;
  for (const byte of random) value = (value << 8n) | BigInt(byte);
  return `2.25.${value.toString()}`;
}

export function createDicomAnonymizationContext(): DicomAnonymizationContext {
  const random = new Uint32Array(1);
  crypto.getRandomValues(random);
  // A consistent date shift preserves intervals within the exported study.
  return { uidMap: new Map(), dateShiftDays: (random[0] % 7301) - 3650 };
}

function normalizeTag(tag: string): string {
  return tag.toLowerCase().replace(/^x/, '').padStart(8, '0');
}

function tagNumber(tag: string): number {
  return Number.parseInt(normalizeTag(tag), 16) >>> 0;
}

function tagParts(tag: string): [number, number] {
  const key = normalizeTag(tag);
  return [Number.parseInt(key.slice(0, 4), 16), Number.parseInt(key.slice(4), 16)];
}

function uidValid(value: string): boolean {
  return value.length <= 64 && /^\d+(?:\.\d+)*$/.test(value);
}

function remapUid(value: string, context: DicomAnonymizationContext): string {
  const uid = value.trim();
  if (!uid) return createUid();
  let mapped = context.uidMap.get(uid);
  if (!mapped) {
    mapped = createUid();
    context.uidMap.set(uid, mapped);
  }
  return mapped;
}

function paddedBytes(value: string, vr: string): Uint8Array {
  const bytes = DICOM_ENCODER.encode(value);
  if (bytes.length % 2 === 0) return bytes;
  const out = new Uint8Array(bytes.length + 1);
  out.set(bytes);
  out[bytes.length] = vr === 'UI' ? 0 : 0x20;
  return out;
}

function readText(bytes: Uint8Array): string {
  return DICOM_TEXT.decode(bytes).replace(/[\0 ]+$/, '');
}

function shiftDatePart(value: string, days: number): string {
  const match = /^(\d{4})(\d{2})(\d{2})(.*)$/.exec(value);
  if (!match) return '';
  const [, y, m, d, tail] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(m) - 1 || date.getUTCDate() !== Number(d)) return '';
  date.setUTCDate(date.getUTCDate() + days);
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return '';
  const yy = String(date.getUTCFullYear()).padStart(4, '0');
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  return `${yy}${mm}${dd}${tail}`;
}

function shiftedDateValue(value: string, vr: string, days: number): string {
  return value.split('\\').map((part) => {
    if (!part) return '';
    if (vr === 'DA') return shiftDatePart(part, days);
    if (vr === 'DT') return shiftDatePart(part, days);
    return part;
  }).join('\\');
}

function effectiveVr(tag: string, el: Element): string {
  const vr = (el.vr ?? '').toUpperCase();
  if (vr.length === 2) return vr;
  if (el.items) return 'SQ';
  const key = normalizeTag(tag);
  if (key === '7fe00010') return 'OW';
  if (DATE_VR_TAGS[key]) return DATE_VR_TAGS[key];
  return IMPLICIT_VR[key] ?? 'UN';
}

function endianUnit(vr: string): number {
  if (vr === 'US' || vr === 'SS' || vr === 'OW' || vr === 'AT') return 2;
  if (vr === 'UL' || vr === 'SL' || vr === 'FL' || vr === 'OF') return 4;
  if (vr === 'FD' || vr === 'OD' || vr === 'OV' || vr === 'SV' || vr === 'UV') return 8;
  return 1;
}

function littleEndianValue(source: Uint8Array, el: Element, vr: string, sourceTransferSyntax: string): Uint8Array {
  if (el.length < 0) throw new Error(`Unsupported undefined-length ${vr} value at ${el.tag}`);
  const start = el.dataOffset;
  const end = start + el.length;
  if (start < 0 || end > source.length) throw new Error(`DICOM value at ${el.tag} is outside the source file`);
  const value = source.slice(start, end);
  if (sourceTransferSyntax !== '1.2.840.10008.1.2.2') return value;
  const unit = endianUnit(vr);
  if (unit < 2) return value;
  for (let offset = 0; offset + unit <= value.length; offset += unit) {
    for (let i = 0; i < unit / 2; i++) {
      const other = unit - 1 - i;
      const tmp = value[offset + i];
      value[offset + i] = value[offset + other];
      value[offset + other] = tmp;
    }
  }
  return value;
}

function isLongVr(vr: string): boolean {
  return LONG_VR.has(vr);
}

function encodeTagAndLength(tag: string, vr: string, length: number): Uint8Array {
  const [group, element] = tagParts(tag);
  const long = isLongVr(vr);
  if (!long && length > 0xffff) return encodeTagAndLength(tag, 'UN', length);
  const header = new Uint8Array(long ? 12 : 8);
  const view = new DataView(header.buffer);
  view.setUint16(0, group, true);
  view.setUint16(2, element, true);
  header[4] = vr.charCodeAt(0);
  header[5] = vr.charCodeAt(1);
  if (long) view.setUint32(8, length, true);
  else view.setUint16(6, length, true);
  return header;
}

function encodeElement(tag: string, vr: string, value: Uint8Array): Uint8Array {
  const normalizedVr = isLongVr(vr) || vr.length === 2 ? vr : 'UN';
  const header = encodeTagAndLength(tag, normalizedVr, value.length);
  const out = new Uint8Array(header.length + value.length);
  out.set(header);
  out.set(value, header.length);
  return out;
}

function encodeItem(value: Uint8Array): Uint8Array {
  if (value.length > 0xffffffff) throw new Error('A DICOM sequence item is too large to export');
  const out = new Uint8Array(8 + value.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0xfffe, true);
  view.setUint16(2, 0xe000, true);
  view.setUint32(4, value.length, true);
  out.set(value, 8);
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, item) => sum + item.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const item of chunks) {
    out.set(item, offset);
    offset += item.length;
  }
  return out;
}

function encodeSequence(tag: string, items: Element[], source: Uint8Array, sourceTransferSyntax: string, context?: DicomAnonymizationContext): Uint8Array {
  const itemChunks = items.map((item) => {
    if (!item.dataSet) throw new Error(`Sequence ${tag} contains an item that could not be parsed`);
    return encodeItem(serializeDataset(item.dataSet, source, sourceTransferSyntax, context, false));
  });
  return encodeElement(tag, 'SQ', concatBytes(itemChunks));
}

function shouldRemove(tag: string, vr: string, context: DicomAnonymizationContext | undefined, root: boolean): boolean {
  if (!context) return false;
  const [group] = tagParts(tag);
  if (group & PRIVATE_GROUP_MASK) return true;
  if (group === 0x0010 && (!root || (tag !== '00100010' && tag !== '00100020'))) return true;
  if (ANONYMIZE_REMOVE.has(tag)) return true;
  // Avoid retaining unanticipated personal names embedded in nested structured content.
  return vr === 'PN' && !(root && tag === '00100010');
}

interface Override {
  vr: string;
  bytes: Uint8Array;
}

function textOverride(vr: string, value: string): Override {
  return { vr, bytes: paddedBytes(value, vr) };
}

function usOverride(value: number): Override {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return { vr: 'US', bytes };
}

function rootOverrides(inst: Instance, pixel: ExportPixelData, context?: DicomAnonymizationContext): { values: Map<string, Override>; uids: { sop: string; study: string; series: string; sopClass: string } } {
  const read = (tag: string) => {
    try { return (inst.dataSet.string(`x${tag}`) ?? '').trim(); } catch { return ''; }
  };
  const origSop = uidValid(inst.sopUid) ? inst.sopUid : createUid();
  const origStudy = uidValid(inst.studyUid) ? inst.studyUid : createUid();
  const origSeries = uidValid(inst.seriesUid) ? inst.seriesUid : createUid();
  const sop = context ? remapUid(origSop, context) : origSop;
  const study = context ? remapUid(origStudy, context) : origStudy;
  const series = context ? remapUid(origSeries, context) : origSeries;
  const sopClass = inst.sopClass || read('00080016') || '1.2.840.10008.5.1.4.1.1.2';
  const values = new Map<string, Override>([
    ['00080016', textOverride('UI', sopClass)],
    ['00080018', textOverride('UI', sop)],
    ['0020000d', textOverride('UI', study)],
    ['0020000e', textOverride('UI', series)],
    ['00280002', usOverride(pixel.samples)],
    ['00280004', textOverride('CS', pixel.photometric)],
    ['00280010', usOverride(pixel.rows)],
    ['00280011', usOverride(pixel.cols)],
    ['00280100', usOverride(pixel.bitsAllocated)],
    ['00280101', usOverride(pixel.bitsStored)],
    ['00280102', usOverride(pixel.bitsStored - 1)],
    ['00280103', usOverride(pixel.pixelRepresentation)],
  ]);
  if (pixel.samples > 1) values.set('00280006', usOverride(pixel.planar));
  if (pixel.frames > 1 || inst.dataSet.elements.x00280008) values.set('00280008', textOverride('IS', String(pixel.frames)));
  if (context) {
    values.set('00100010', textOverride('PN', 'ANONYMOUS'));
    values.set('00100020', textOverride('LO', 'ANON'));
    values.set('00120062', textOverride('CS', 'YES'));
    values.set('00120063', textOverride('LO', 'WebDICOM export anonymization'));
    values.set('00081030', textOverride('LO', 'Anonymized study'));
    values.set('0008103e', textOverride('LO', 'Anonymized series'));
  }
  return { values, uids: { sop, study, series, sopClass } };
}

function transformValue(tag: string, vr: string, value: Uint8Array, context?: DicomAnonymizationContext): Uint8Array {
  if (!context) return value;
  if (vr === 'UI' && !UID_CLASS_TAGS.has(tag)) {
    const parts = readText(value).split('\\').map((part) => remapUid(part, context));
    return paddedBytes(parts.join('\\'), 'UI');
  }
  if (vr === 'DA' || vr === 'DT') {
    return paddedBytes(shiftedDateValue(readText(value), vr, context.dateShiftDays), vr);
  }
  if (vr === 'PN') return paddedBytes('ANONYMOUS', vr);
  return value;
}

function serializeDataset(
  dataSet: DataSet,
  source: Uint8Array,
  sourceTransferSyntax: string,
  context: DicomAnonymizationContext | undefined,
  root: boolean,
  overrides?: Map<string, Override>,
  pixel?: ExportPixelData,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  const keys = new Set(Object.keys(dataSet.elements).map(normalizeTag));
  if (root && overrides) for (const tag of overrides.keys()) keys.add(tag);
  if (root && pixel && !keys.has('7fe00010')) keys.add('7fe00010');
  const sorted = [...keys].sort((a, b) => tagNumber(a) - tagNumber(b));
  let wrotePixel = false;

  for (const tag of sorted) {
    const [group, element] = tagParts(tag);
    if (root && group === 0x0002) continue; // File Meta Information is rebuilt below.
    if (element === 0x0000) continue; // group lengths become stale when tags are removed or rewritten.
    if (context && shouldRemove(tag, effectiveVr(tag, dataSet.elements[`x${tag}`] ?? ({ tag, length: 0, dataOffset: 0 } as Element)), context, root)) continue;
    if (root && pixel && tag === '7fe00010') {
      chunks.push(encodePixelData(pixel));
      wrotePixel = true;
      continue;
    }

    const override = root ? overrides?.get(tag) : undefined;
    if (override) {
      if (context && shouldRemove(tag, override.vr, context, root)) continue;
      chunks.push(encodeElement(tag, override.vr, override.bytes));
      continue;
    }

    const el = dataSet.elements[`x${tag}`];
    if (!el) continue;
    const vr = effectiveVr(tag, el);
    if (context && shouldRemove(tag, vr, context, root)) continue;
    if (vr === 'SQ' && el.items) {
      chunks.push(encodeSequence(tag, el.items, source, sourceTransferSyntax, context));
      continue;
    }
    if (vr === 'SQ' && el.length === 0) {
      chunks.push(encodeElement(tag, 'SQ', new Uint8Array(0)));
      continue;
    }
    if (vr === 'SQ' && sourceTransferSyntax === '1.2.840.10008.1.2.2') {
      throw new Error(`Cannot safely convert the unparsed big-endian sequence ${tag}`);
    }
    let value = littleEndianValue(source, el, vr, sourceTransferSyntax);
    value = transformValue(tag, vr, value, context);
    chunks.push(encodeElement(tag, vr, value));
  }

  if (root && pixel && !wrotePixel) chunks.push(encodePixelData(pixel));
  return concatBytes(chunks);
}

function encodePixelData(pixel: ExportPixelData): Uint8Array {
  if (pixel.compression === 'uncompressed') {
    if (!(pixel.bytes instanceof Uint8Array)) throw new Error('Uncompressed pixel data must be a byte array');
    const value = pixel.bytes.length % 2 ? concatBytes([pixel.bytes, new Uint8Array([0])]) : pixel.bytes;
    return encodeElement('7fe00010', pixel.bitsAllocated > 8 ? 'OW' : 'OB', value);
  }

  if (!Array.isArray(pixel.bytes) || pixel.bytes.length !== pixel.frames) throw new Error('JPEG-LS export needs one encoded fragment per frame');
  const fragments = pixel.bytes.map((frame) => frame.length % 2 ? concatBytes([frame, new Uint8Array([0])]) : frame);
  const offsets = new Uint8Array(fragments.length * 4);
  const offsetsView = new DataView(offsets.buffer);
  let offset = 0;
  fragments.forEach((fragment, index) => {
    if (offset > 0xffffffff || fragment.length > 0xffffffff) throw new Error('JPEG-LS frame is too large for a DICOM offset table');
    offsetsView.setUint32(index * 4, offset, true);
    offset += 8 + fragment.length;
  });
  const basicOffsetTable = encodeItem(offsets);
  const fragmentItems = fragments.map(encodeItem);
  const delimiter = new Uint8Array(8);
  const delimiterView = new DataView(delimiter.buffer);
  delimiterView.setUint16(0, 0xfffe, true);
  delimiterView.setUint16(2, 0xe0dd, true);
  delimiterView.setUint32(4, 0, true);
  const valueLength = basicOffsetTable.length + fragmentItems.reduce((sum, item) => sum + item.length, 0) + delimiter.length;
  const header = new Uint8Array(12);
  const view = new DataView(header.buffer);
  view.setUint16(0, 0x7fe0, true);
  view.setUint16(2, 0x0010, true);
  header[4] = 0x4f; // OB
  header[5] = 0x42;
  view.setUint32(8, 0xffffffff, true);
  const out = new Uint8Array(header.length + valueLength);
  out.set(header);
  let cursor = header.length;
  for (const chunk of [basicOffsetTable, ...fragmentItems, delimiter]) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}

function encodeMeta(sopClass: string, sopInstance: string, transferSyntax: string, implementation: string): Uint8Array {
  const entries: Array<{ tag: string; vr: string; value: Uint8Array }> = [
    { tag: '00020001', vr: 'OB', value: new Uint8Array([0, 1]) },
    { tag: '00020002', vr: 'UI', value: paddedBytes(sopClass, 'UI') },
    { tag: '00020003', vr: 'UI', value: paddedBytes(sopInstance, 'UI') },
    { tag: '00020010', vr: 'UI', value: paddedBytes(transferSyntax, 'UI') },
    { tag: '00020012', vr: 'UI', value: paddedBytes(implementation, 'UI') },
    { tag: '00020013', vr: 'SH', value: paddedBytes('MYDICOM_EXPORT', 'SH') },
  ];
  const body = concatBytes(entries.map((entry) => encodeElement(entry.tag, entry.vr, entry.value)));
  const groupLengthValue = new Uint8Array(4);
  new DataView(groupLengthValue.buffer).setUint32(0, body.length, true);
  const groupLength = encodeElement('00020000', 'UL', groupLengthValue);
  return concatBytes([groupLength, body]);
}

/** Serialize one parsed DICOM instance as a standards-based Explicit VR Little Endian Part-10 object. */
export function serializeDicomInstance(inst: Instance, pixel: ExportPixelData, context?: DicomAnonymizationContext): Uint8Array {
  if (!Number.isInteger(pixel.rows) || !Number.isInteger(pixel.cols) || pixel.rows < 1 || pixel.cols < 1 || !Number.isInteger(pixel.frames) || pixel.frames < 1) {
    throw new Error('The DICOM image has invalid pixel dimensions');
  }
  if (!Number.isInteger(pixel.samples) || pixel.samples < 1 || !Number.isInteger(pixel.bitsStored) || pixel.bitsStored < 1 || pixel.bitsStored > pixel.bitsAllocated) {
    throw new Error('The DICOM image has invalid sample metadata');
  }
  if (![8, 16, 32].includes(pixel.bitsAllocated)) throw new Error(`Unsupported BitsAllocated ${pixel.bitsAllocated}`);
  if (pixel.bytes instanceof Uint8Array && pixel.compression === 'jpeg-ls') throw new Error('JPEG-LS frame data must be an array of codestreams');
  if (!pixel.bytes.length) throw new Error('The DICOM image contains no pixel data');
  if (pixel.compression === 'uncompressed') {
    const expected = pixel.rows * pixel.cols * pixel.samples * (pixel.bitsAllocated / 8) * pixel.frames;
    if (!(pixel.bytes instanceof Uint8Array) || pixel.bytes.length !== expected) throw new Error('Uncompressed Pixel Data length does not match the image dimensions');
  } else if (!Array.isArray(pixel.bytes) || pixel.bytes.length !== pixel.frames || pixel.bytes.some((frame) => !frame.length)) {
    throw new Error('JPEG-LS frame count does not match the DICOM object');
  }

  const overrides = rootOverrides(inst, pixel, context);
  const body = serializeDataset(inst.dataSet, inst.byteArray, inst.transferSyntax, context, true, overrides.values, pixel);
  let implementation = '';
  try { implementation = (inst.dataSet.string('x00020012') ?? '').trim(); } catch { /* use the application UID */ }
  if (!uidValid(implementation)) implementation = IMPLEMENTATION_UID;
  const transferSyntax = pixel.compression === 'jpeg-ls' ? JPEG_LS_LOSSLESS : EXPLICIT_LE;
  const meta = encodeMeta(overrides.uids.sopClass, overrides.uids.sop, transferSyntax, implementation);
  const out = new Uint8Array(132 + meta.length + body.length);
  out.set(DICOM_ENCODER.encode('DICM'), 128);
  out.set(meta, 132);
  out.set(body, 132 + meta.length);
  return out;
}
