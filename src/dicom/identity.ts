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

const LONG_VR = new Set(['OB', 'OW', 'OF', 'OD', 'OL', 'SQ', 'UC', 'UR', 'UT', 'UN']);

export interface PatchResult {
  ok: boolean;
  notes: string[];
}

export function applyIdentity(inst: Instance, patch: IdentityPatch): PatchResult {
  const notes: string[] = [];
  const ds = inst.dataSet;
  let bytes = inst.byteArray.slice();
  let changed = 0;

  for (const key of Object.keys(IDENTITY_TAGS) as (keyof IdentityPatch)[]) {
    const raw = patch[key];
    if (raw === undefined) continue;
    const tag = IDENTITY_TAGS[key];
    const el = ds.elements[tag];
    if (!el) {
      notes.push(`${IDENTITY_LABELS[key]}: tag not present in this file`);
      continue;
    }
    let value = key === 'birthDate' ? String(raw).replace(/[^0-9]/g, '').slice(0, 8) : ascii(String(raw));
    if (key === 'sex' && value) value = value[0].toUpperCase();
    if (el.length === 0) {
      notes.push(`${IDENTITY_LABELS[key]}: element has zero length, cannot edit in place`);
      continue;
    }
    const even = (n: number) => (n % 2 ? n + 1 : n);
    const fits = value.length <= el.length;
    const target = fits ? el.length : even(value.length);
    if (!fits) {
      // grow the value field: insert bytes and update the explicit-VR length
      const delta = target - el.length;
      const out = new Uint8Array(bytes.length + delta);
      const valueStart = el.dataOffset;
      out.set(bytes.subarray(0, valueStart), 0);
      const encoded = new Uint8Array(target);
      encoded.fill(0x20);
      for (let i = 0; i < Math.min(value.length, target); i++) encoded[i] = value.charCodeAt(i);
      out.set(encoded, valueStart);
      out.set(bytes.subarray(valueStart + el.length), valueStart + target);
      // length field position
      const longForm = LONG_VR.has(el.vr ?? '');
      const lenPos = valueStart - (longForm ? 4 : 2);
      const dv = new DataView(out.buffer, lenPos, 4);
      if (longForm) dv.setUint32(0, target, true);
      else dv.setUint16(0, target, true);
      bytes = out;
      notes.push(`${IDENTITY_LABELS[key]}: element lengthened to ${target} bytes`);
    } else {
      for (let i = 0; i < target; i++) bytes[el.dataOffset + i] = i < value.length ? value.charCodeAt(i) : 0x20;
    }
    changed++;
  }

  if (!changed) return { ok: false, notes: notes.length ? notes : ['Nothing to change'] };

  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const reparsed = parseDicom(buffer, inst.fileName);
  if (!reparsed) return { ok: false, notes: [...notes, 'The patched file could not be parsed again'] };

  // keep the original instance identity so annotation keys and thumbnails stay valid
  inst.dataSet = reparsed.dataSet;
  inst.byteArray = reparsed.byteArray;
  inst.meta = reparsed.meta;
  inst.sopUid = reparsed.sopUid;
  inst.fileName = reparsed.fileName;
  return { ok: true, notes };
}
