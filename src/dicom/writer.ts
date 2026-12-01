/** Minimal DICOM Part-10 writer (Explicit VR Little Endian) used to build the built-in demo study. */

export type VR =
  | 'AE' | 'AS' | 'CS' | 'DA' | 'DS' | 'DT' | 'IS' | 'LO' | 'LT' | 'PN' | 'SH' | 'ST' | 'TM' | 'UI' | 'UT'
  | 'US' | 'UL' | 'SS' | 'OB' | 'OW';

export interface El {
  tag: number;
  vr: VR;
  value: string | number | number[] | Uint8Array | Uint16Array;
}

const LONG = new Set(['OB', 'OW', 'SQ', 'UT', 'UN', 'OF']);
const enc = new TextEncoder();

function valueBytes(e: El): Uint8Array {
  const { vr, value } = e;
  if (vr === 'US' || vr === 'SS') {
    const arr = Array.isArray(value) ? value : [value as number];
    const out = new Uint8Array(arr.length * 2);
    const dv = new DataView(out.buffer);
    arr.forEach((v, i) => (vr === 'US' ? dv.setUint16(i * 2, v, true) : dv.setInt16(i * 2, v, true)));
    return out;
  }
  if (vr === 'UL') {
    const arr = Array.isArray(value) ? value : [value as number];
    const out = new Uint8Array(arr.length * 4);
    const dv = new DataView(out.buffer);
    arr.forEach((v, i) => dv.setUint32(i * 4, v, true));
    return out;
  }
  if (value instanceof Uint16Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof Uint8Array) {
    if (value.length % 2 === 0) return value;
    const o = new Uint8Array(value.length + 1);
    o.set(value);
    return o;
  }
  let s = Array.isArray(value) ? value.join('\\') : String(value);
  if (s.length % 2 === 1) s += vr === 'UI' ? '\0' : ' ';
  return enc.encode(s);
}

function encodeElement(e: El): Uint8Array {
  const val = valueBytes(e);
  const long = LONG.has(e.vr);
  const hdr = long ? 12 : 8;
  const out = new Uint8Array(hdr + val.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, e.tag >>> 16, true);
  dv.setUint16(2, e.tag & 0xffff, true);
  out[4] = e.vr.charCodeAt(0);
  out[5] = e.vr.charCodeAt(1);
  if (long) dv.setUint32(8, val.length, true);
  else dv.setUint16(6, val.length, true);
  out.set(val, hdr);
  return out;
}

export function writeDicomFile(sopClass: string, sopUid: string, transferSyntax: string, elements: El[]): ArrayBuffer {
  const meta: El[] = [
    { tag: 0x00020001, vr: 'OB', value: new Uint8Array([0, 1]) },
    { tag: 0x00020002, vr: 'UI', value: sopClass },
    { tag: 0x00020003, vr: 'UI', value: sopUid },
    { tag: 0x00020010, vr: 'UI', value: transferSyntax },
    { tag: 0x00020012, vr: 'UI', value: '1.2.826.0.1.3680043.9.7433.1.1' },
    { tag: 0x00020013, vr: 'SH', value: 'WEBDICOM_DEMO' },
  ];
  const metaBytes = meta.map(encodeElement);
  const metaLen = metaBytes.reduce((a, b) => a + b.length, 0);
  const groupLen = encodeElement({ tag: 0x00020000, vr: 'UL', value: metaLen });
  const body = [...elements].sort((a, b) => a.tag - b.tag).map(encodeElement);
  const total = 132 + groupLen.length + metaLen + body.reduce((a, b) => a + b.length, 0);
  const out = new Uint8Array(total);
  out.set(enc.encode('DICM'), 128);
  let p = 132;
  for (const chunk of [groupLen, ...metaBytes, ...body]) {
    out.set(chunk, p);
    p += chunk.length;
  }
  return out.buffer;
}

export function newUid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  let n = BigInt(0);
  for (const x of b) n = (n << BigInt(8)) | BigInt(x);
  return '2.25.' + n.toString();
}
