import { parseDicom } from './parser';
import type { Instance } from './types';

/**
 * Patient identity editing.
 *
 * DICOM files are patched byte-for-byte (no re-encoding of the whole object):
 *  - shortening a value  -> pad the existing value field with spaces
 *  - lengthening a value -> insert bytes and update the explicit-VR length field
 *  - a tag missing from the file is reported instead of invented
 * The patched buffer is then re-parsed so every derived field stays consistent.
 */

export interface IdentityPatch {
  patientName?: string;
  patientId?: string;
  birthDate?: string; // YYYYMMDD
  sex?: string; // M / F / O / ''
  accession?: string;
}

export const IDENTITY_TAGS: Record<keyof IdentityPatch, string> = {
  patientName: 'x00100010',
  patientId: 'x00100020',
  birthDate: 'x00100030',
  sex: 'x00100040',
  accession: 'x00080050',
};

export const IDENTITY_LABELS: Record<keyof IdentityPatch, string> = {
  patientName: "Patient's Name",
  patientId: 'Patient ID',
  birthDate: "Patient's Birth Date",
  sex: "Patient's Sex",
  accession: 'Accession Number',
};

/** Printable ASCII only: DICOM default charset is ASCII and we do not rewrite the character set. */
const ascii = (s: string) => s.replace(/[^\u0020-\u007e]/g, '').replace(/\s+/g, ' ').trim();

const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UR', 'UT', 'UN']);
const IMPLICIT_LE = '1.2.840.10008.1.2';
const EXPLICIT_BE = '1.2.840.10008.1.2.2';
const DEFLATED_LE = '1.2.840.10008.1.2.1.99';
const MAX_VALUE_LENGTH: Record<keyof IdentityPatch, number> = {
  patientName: 64,
  patientId: 64,
  birthDate: 8,
  sex: 1,
  accession: 16,
};

export interface PatchResult {
  ok: boolean;
  notes: string[];
}

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function updateValueLength(bytes: Uint8Array, valueStart: number, vr: string | undefined, transferSyntax: string, length: number): boolean {
  const implicit = transferSyntax === IMPLICIT_LE;
  const littleEndian = transferSyntax !== EXPLICIT_BE;
  const longForm = !implicit && LONG_VR.has((vr ?? '').toUpperCase());
  if (!implicit && (!vr || vr.length !== 2)) return false;
  if (!implicit && !longForm && length > 0xffff) return false;

  const width = implicit || longForm ? 4 : 2;
  const lengthOffset = valueStart - width;
  if (lengthOffset < 0 || lengthOffset + width > bytes.length) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset + lengthOffset, width);
  if (width === 4) view.setUint32(0, length, littleEndian);
  else view.setUint16(0, length, littleEndian);
  return true;
}

export function applyIdentity(inst: Instance, patch: IdentityPatch): PatchResult {
  const notes: string[] = [];
  if (inst.transferSyntax === DEFLATED_LE) {
    return { ok: false, notes: ['Deflated Explicit VR Little Endian files cannot be safely patched in place'] };
  }

  let dataSet = inst.dataSet;
  let bytes = inst.byteArray.slice();
  let changed = 0;

  for (const key of Object.keys(IDENTITY_TAGS) as (keyof IdentityPatch)[]) {
    const raw = patch[key];
    if (raw === undefined) continue;
    const tag = IDENTITY_TAGS[key];
    const el = dataSet.elements[tag];
    if (!el) {
      notes.push(`${IDENTITY_LABELS[key]}: tag not present in this file`);
      continue;
    }

    let value = key === 'birthDate' ? String(raw).replace(/[^0-9]/g, '').slice(0, 8) : ascii(String(raw));
    if (key === 'sex' && value) value = value[0].toUpperCase();
    if (value.length > MAX_VALUE_LENGTH[key]) {
      notes.push(`${IDENTITY_LABELS[key]}: exceeds the DICOM value limit of ${MAX_VALUE_LENGTH[key]} characters`);
      continue;
    }
    if (el.length <= 0) {
      notes.push(`${IDENTITY_LABELS[key]}: element has zero length, cannot edit in place`);
      continue;
    }

    const target = value.length <= el.length ? el.length : value.length + (value.length % 2);
    if (target > el.length) {
      const valueStart = el.dataOffset;
      const delta = target - el.length;
      if (valueStart < 0 || valueStart + el.length > bytes.length ||
          !updateValueLength(bytes, valueStart, el.vr, inst.transferSyntax, target)) {
        return { ok: false, notes: [...notes, `${IDENTITY_LABELS[key]}: unsupported or invalid DICOM value-length encoding`] };
      }

      const out = new Uint8Array(bytes.length + delta);
      out.set(bytes.subarray(0, valueStart));
      const encoded = new Uint8Array(target);
      encoded.fill(0x20);
      for (let i = 0; i < value.length; i++) encoded[i] = value.charCodeAt(i);
      out.set(encoded, valueStart);
      out.set(bytes.subarray(valueStart + el.length), valueStart + target);
      bytes = out;

      // Earlier insertions move later tags. Reparse before using any subsequent offsets.
      const reparsed = parseDicom(arrayBufferOf(bytes), inst.fileName);
      if (!reparsed) return { ok: false, notes: [...notes, `${IDENTITY_LABELS[key]}: the lengthened file could not be parsed safely`] };
      dataSet = reparsed.dataSet;
      notes.push(`${IDENTITY_LABELS[key]}: element lengthened to ${target} bytes`);
    } else {
      if (el.dataOffset < 0 || el.dataOffset + el.length > bytes.length) {
        return { ok: false, notes: [...notes, `${IDENTITY_LABELS[key]}: value lies outside the source file`] };
      }
      for (let i = 0; i < target; i++) bytes[el.dataOffset + i] = i < value.length ? value.charCodeAt(i) : 0x20;
    }
    changed++;
  }

  if (!changed) return { ok: false, notes: notes.length ? notes : ['Nothing to change'] };

  const reparsed = parseDicom(arrayBufferOf(bytes), inst.fileName);
  if (!reparsed) return { ok: false, notes: [...notes, 'The patched file could not be parsed again'] };

  // Keep the original instance identity so annotation keys and thumbnails stay valid.
  inst.dataSet = reparsed.dataSet;
  inst.byteArray = reparsed.byteArray;
  inst.meta = reparsed.meta;
  inst.sopUid = reparsed.sopUid;
  inst.fileName = reparsed.fileName;
  return { ok: true, notes };
}
