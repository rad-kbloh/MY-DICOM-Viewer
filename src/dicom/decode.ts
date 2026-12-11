import dicomParser from 'dicom-parser';
import { Decoder as LosslessDecoder } from 'jpeg-lossless-decoder-js';
import type { Frame, ImageRef, Instance, PixelArray } from './types';
import { getCharLS } from './charls';

const TS = {
  implicitLE: '1.2.840.10008.1.2',
  explicitLE: '1.2.840.10008.1.2.1',
  explicitBE: '1.2.840.10008.1.2.2',
  deflated: '1.2.840.10008.1.2.1.99',
  rle: '1.2.840.10008.1.2.5',
};

const cache = new Map<string, Promise<Frame>>();
const sizes = new Map<string, number>();
let totalBytes = 0;
const MAX_BYTES = 700 * 1024 * 1024;

export function getFrame(ref: ImageRef): Promise<Frame> {
  const hit = cache.get(ref.key);
  if (hit) {
    cache.delete(ref.key);
    cache.set(ref.key, hit);
    return hit;
  }
  const p = decode(ref);
  cache.set(ref.key, p);
  p.then((f) => {
    sizes.set(ref.key, f.data.byteLength);
    totalBytes += f.data.byteLength;
    while (totalBytes > MAX_BYTES && cache.size > 2) {
      const k = cache.keys().next().value as string;
      if (k === ref.key) break;
      cache.delete(k);
      totalBytes -= sizes.get(k) ?? 0;
      sizes.delete(k);
    }
  }).catch(() => cache.delete(ref.key));
  return p;
}

export function clearFrameCache() {
  cache.clear();
  sizes.clear();
  totalBytes = 0;
}

type Kind = 'native' | 'rle' | 'jpeg' | 'jpeg-lossless' | 'jpeg-ls' | 'jpeg2000' | 'unsupported';

function kindOf(ts: string): Kind {
  if (ts === TS.implicitLE || ts === TS.explicitLE || ts === TS.explicitBE || ts === TS.deflated) return 'native';
  if (ts === TS.rle) return 'rle';
  if (ts === '1.2.840.10008.1.2.4.50' || ts === '1.2.840.10008.1.2.4.51') return 'jpeg';
  if (ts === '1.2.840.10008.1.2.4.57' || ts === '1.2.840.10008.1.2.4.70') return 'jpeg-lossless';
  if (ts === '1.2.840.10008.1.2.4.80' || ts === '1.2.840.10008.1.2.4.81') return 'jpeg-ls';
  if (ts === '1.2.840.10008.1.2.4.90' || ts === '1.2.840.10008.1.2.4.91') return 'jpeg2000';
  return 'unsupported';
}

export function transferSyntaxName(ts: string): string {
  const names: Record<string, string> = {
    [TS.implicitLE]: 'Implicit VR Little Endian',
    [TS.explicitLE]: 'Explicit VR Little Endian',
    [TS.explicitBE]: 'Explicit VR Big Endian',
    [TS.deflated]: 'Deflated Explicit VR Little Endian',
    [TS.rle]: 'RLE Lossless',
    '1.2.840.10008.1.2.4.50': 'JPEG Baseline (Process 1)',
    '1.2.840.10008.1.2.4.51': 'JPEG Extended (Process 2 & 4)',
    '1.2.840.10008.1.2.4.57': 'JPEG Lossless (Process 14)',
    '1.2.840.10008.1.2.4.70': 'JPEG Lossless SV1',
    '1.2.840.10008.1.2.4.80': 'JPEG-LS Lossless',
    '1.2.840.10008.1.2.4.81': 'JPEG-LS Near-Lossless',
    '1.2.840.10008.1.2.4.90': 'JPEG 2000 Lossless',
    '1.2.840.10008.1.2.4.91': 'JPEG 2000',
  };
  return names[ts] ?? ts;
}

function encapsulatedFrame(inst: Instance, frame: number): Uint8Array {
  const ds = inst.dataSet;
  const el = ds.elements.x7fe00010;
  const frags = el.fragments ?? [];
  if (inst.numFrames === 1) {
    return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, 0, frags.length) as Uint8Array;
  }
  if (el.basicOffsetTable && el.basicOffsetTable.length > 0) {
    return dicomParser.readEncapsulatedImageFrame(ds, el, frame, el.basicOffsetTable) as Uint8Array;
  }
  if (frags.length === inst.numFrames) {
    return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, frame, 1) as Uint8Array;
  }
  const bot = dicomParser.createJPEGBasicOffsetTable(ds, el);
  return dicomParser.readEncapsulatedImageFrame(ds, el, frame, bot) as Uint8Array;
}

function toTyped(bytes: Uint8Array, bits: number, signed: boolean, bigEndian: boolean): PixelArray {
  const bpe = bits / 8;
  if (bpe === 1) return signed ? new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes;
  let b = bytes;
  if (bigEndian) {
    b = bytes.slice();
    for (let i = 0; i + bpe <= b.length; i += bpe) {
      for (let j = 0; j < bpe >> 1; j++) {
        const t = b[i + j];
        b[i + j] = b[i + bpe - 1 - j];
        b[i + bpe - 1 - j] = t;
      }
    }
  } else if (b.byteOffset % bpe !== 0) {
    b = bytes.slice();
  }
  const n = Math.floor(b.byteLength / bpe);
  if (bits === 16) return signed ? new Int16Array(b.buffer, b.byteOffset, n) : new Uint16Array(b.buffer, b.byteOffset, n);
  if (bits === 32) return signed ? new Int32Array(b.buffer, b.byteOffset, n) : new Uint32Array(b.buffer, b.byteOffset, n);
  throw new Error(`Unsupported BitsAllocated ${bits}`);
}

function decodeRLE(inst: Instance, bytes: Uint8Array): Uint8Array {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nSeg = dv.getUint32(0, true);
  const bps = inst.bitsAllocated / 8;
  const samples = inst.samples;
  const nPix = inst.rows * inst.cols;
  const out = new Uint8Array(nPix * samples * bps);
  const stride = samples * bps;
  if (nSeg < samples * bps) throw new Error('Invalid RLE segment count');
  for (let s = 0; s < samples; s++) {
    for (let b = 0; b < bps; b++) {
      const seg = s * bps + b;
      let pos = dv.getUint32(4 + seg * 4, true);
      const end = seg + 1 < nSeg ? dv.getUint32(4 + (seg + 1) * 4, true) : bytes.length;
      const dst = s * bps + (bps - 1 - b);
      let p = 0;
      while (p < nPix && pos < end) {
        const h = (bytes[pos++] << 24) >> 24;
        if (h >= 0) {
          const n = h + 1;
          for (let i = 0; i < n && p < nPix; i++) out[p++ * stride + dst] = bytes[pos++];
        } else if (h !== -128) {
          const n = 1 - h;
          const v = bytes[pos++];
          for (let i = 0; i < n && p < nPix; i++) out[p++ * stride + dst] = v;
        }
      }
    }
  }
  return out;
}

async function decodeJpegBaseline(bytes: Uint8Array, samples: number): Promise<Uint8Array> {
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'image/jpeg' });
  const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  const n = bmp.width * bmp.height;
  const out = new Uint8Array(n * samples);
  if (samples === 1) for (let i = 0; i < n; i++) out[i] = d[i * 4];
  else
    for (let i = 0; i < n; i++) {
      out[i * 3] = d[i * 4];
      out[i * 3 + 1] = d[i * 4 + 1];
      out[i * 3 + 2] = d[i * 4 + 2];
    }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let openjpegPromise: Promise<any> | null = null;
async function decodeJ2K(bytes: Uint8Array): Promise<{ data: PixelArray; samples: number }> {
  if (!openjpegPromise) {
    openjpegPromise = import('@cornerstonejs/codec-openjpeg/decode').then((m) => m.default());
  }
  const mod = await openjpegPromise;
  const decoder = new mod.J2KDecoder();
  const enc = decoder.getEncodedBuffer(bytes.length);
  enc.set(bytes);
  decoder.decode();
  const fi = decoder.getFrameInfo();
  const dec: Uint8Array = decoder.getDecodedBuffer();
  const copy = dec.slice();
  let data: PixelArray;
  if (fi.bitsPerSample <= 8) data = new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength);
  else if (fi.bitsPerSample <= 16)
    data = fi.isSigned
      ? new Int16Array(copy.buffer, copy.byteOffset, copy.byteLength >> 1)
      : new Uint16Array(copy.buffer, copy.byteOffset, copy.byteLength >> 1);
  else
    data = fi.isSigned
      ? new Int32Array(copy.buffer, copy.byteOffset, copy.byteLength >> 2)
      : new Uint32Array(copy.buffer, copy.byteOffset, copy.byteLength >> 2);
  decoder.delete?.();
  return { data, samples: fi.componentCount };
}

export interface StoredFrame {
  rows: number;
  cols: number;
  samples: number;
  data: PixelArray;
  photometric: string;
  planar: number;
}

async function decodeJpegLs(inst: Instance, bytes: Uint8Array): Promise<{ data: PixelArray; samples: number }> {
  if (inst.bitsAllocated !== 8 && inst.bitsAllocated !== 16) {
    throw new Error(`JPEG-LS decoding requires 8- or 16-bit allocated pixels, not ${inst.bitsAllocated}-bit`);
  }
  const mod = await getCharLS();
  const decoder = new mod.JpegLSDecoder();
  try {
    const source = decoder.getEncodedBuffer(bytes.length);
    source.set(bytes);
    decoder.decode();
    const info = decoder.getFrameInfo();
    if (info.width !== inst.cols || info.height !== inst.rows) throw new Error('JPEG-LS frame dimensions do not match the DICOM image');
    const decoded = decoder.getDecodedBuffer().slice();
    const sampleCount = info.width * info.height * info.componentCount;
    const expectedBytes = sampleCount * (inst.bitsAllocated / 8);
    if (decoded.byteLength < expectedBytes) throw new Error('JPEG-LS decoder returned a truncated pixel buffer');
    const data: PixelArray = inst.bitsAllocated === 8
      ? inst.pixelRepresentation === 1
        ? new Int8Array(decoded.buffer, decoded.byteOffset, sampleCount)
        : new Uint8Array(decoded.buffer, decoded.byteOffset, sampleCount)
      : inst.pixelRepresentation === 1
        ? new Int16Array(decoded.buffer, decoded.byteOffset, sampleCount)
        : new Uint16Array(decoded.buffer, decoded.byteOffset, sampleCount);
    return { data, samples: info.componentCount };
  } finally {
    decoder.delete();
  }
}

/** Decode a stored pixel frame without the display-oriented rescale, palette or color transforms. */
export async function getStoredFrame(ref: ImageRef): Promise<StoredFrame> {
  const inst = ref.inst;
  const kind = kindOf(inst.transferSyntax);
  const signed = inst.pixelRepresentation === 1;
  const n = inst.rows * inst.cols;
  let data: PixelArray;
  let photometric = inst.photometric;
  let samples = inst.samples;
  let planar = inst.planar;

  if (kind === 'native') {
    if (inst.bitsAllocated !== 8 && inst.bitsAllocated !== 16 && inst.bitsAllocated !== 32)
      throw new Error(`Unsupported BitsAllocated: ${inst.bitsAllocated}`);
    const el = inst.dataSet.elements.x7fe00010;
    const bps = inst.bitsAllocated / 8;
    const ybr422 = samples === 3 && photometric === 'YBR_FULL_422' && inst.bitsAllocated === 8;
    const frameSize = ybr422 ? n * 2 : n * samples * bps;
    const start = el.dataOffset + ref.frame * frameSize;
    if (start + frameSize > inst.byteArray.length) throw new Error('Pixel data is truncated');
    const bytes = inst.byteArray.subarray(start, start + frameSize);
    if (ybr422) {
      // Expand the subsampled chroma to full YBR pixels before writing a standard uncompressed or JPEG-LS frame.
      const out = new Uint8Array(n * 3);
      for (let i = 0, j = 0; i + 1 < n; i += 2, j += 4) {
        const cb = bytes[j + 2];
        const cr = bytes[j + 3];
        out[i * 3] = bytes[j];
        out[i * 3 + 1] = cb;
        out[i * 3 + 2] = cr;
        out[i * 3 + 3] = bytes[j + 1];
        out[i * 3 + 4] = cb;
        out[i * 3 + 5] = cr;
      }
      data = out;
      planar = 0;
    } else {
      data = toTyped(bytes, inst.bitsAllocated, signed, inst.transferSyntax === TS.explicitBE);
    }
  } else if (kind === 'rle') {
    const bytes = encapsulatedFrame(inst, ref.frame);
    data = toTyped(decodeRLE(inst, bytes), inst.bitsAllocated, signed, false);
    planar = 0;
  } else if (kind === 'jpeg') {
    if (inst.bitsAllocated > 8)
      throw new Error('12-bit lossy JPEG (Extended, process 4) cannot be decoded in the browser — convert the study to an uncompressed or JPEG 2000 syntax');
    const bytes = encapsulatedFrame(inst, ref.frame);
    data = await decodeJpegBaseline(bytes, samples);
    planar = 0;
    if (samples === 3) photometric = 'RGB';
  } else if (kind === 'jpeg-lossless') {
    const bytes = encapsulatedFrame(inst, ref.frame);
    const dec = new LosslessDecoder();
    const out = dec.decode(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength, Math.ceil(inst.bitsAllocated / 8));
    if (inst.bitsAllocated <= 8) data = signed ? new Int8Array(out.buffer) : new Uint8Array(out.buffer);
    else data = signed ? new Int16Array(out.buffer) : new Uint16Array(out.buffer);
    planar = 0;
  } else if (kind === 'jpeg-ls') {
    const bytes = encapsulatedFrame(inst, ref.frame);
    const decoded = await decodeJpegLs(inst, bytes);
    data = decoded.data;
    samples = decoded.samples;
    planar = 0;
  } else if (kind === 'jpeg2000') {
    const bytes = encapsulatedFrame(inst, ref.frame);
    const r = await decodeJ2K(bytes);
    data = r.data;
    samples = r.samples;
    planar = 0;
    if (samples === 3) photometric = 'RGB';
  } else {
    throw new Error(`Unsupported transfer syntax: ${transferSyntaxName(inst.transferSyntax)}`);
  }
  return { rows: inst.rows, cols: inst.cols, samples, data, photometric, planar };
}

async function decode(ref: ImageRef): Promise<Frame> {
  const raw = await getStoredFrame(ref);
  return buildFrame(ref.inst, raw.data, raw.samples, raw.photometric, raw.planar);
}

function buildFrame(inst: Instance, data: PixelArray, samples: number, photometric: string, planar: number): Frame {
  const { rows, cols } = inst;
  const n = rows * cols;

  if (samples === 3) {
    let rgb: Uint8Array;
    const src = data as Uint8Array | Uint16Array;
    const shift = inst.bitsAllocated > 8 ? inst.bitsStored - 8 : 0;
    rgb = new Uint8Array(n * 3);
    if (planar === 1) {
      for (let i = 0; i < n; i++) {
        rgb[i * 3] = src[i] >> shift;
        rgb[i * 3 + 1] = src[n + i] >> shift;
        rgb[i * 3 + 2] = src[2 * n + i] >> shift;
      }
    } else if (shift === 0 && src instanceof Uint8Array) {
      rgb = src.length >= n * 3 ? src.subarray(0, n * 3) : rgb;
      if (photometric.startsWith('YBR')) rgb = rgb.slice();
    } else {
      for (let i = 0; i < n * 3; i++) rgb[i] = src[i] >> shift;
    }
    if (photometric === 'YBR_FULL' || photometric === 'YBR_FULL_422') {
      for (let i = 0; i < n; i++) {
        const y = rgb[i * 3];
        const cb = rgb[i * 3 + 1] - 128;
        const cr = rgb[i * 3 + 2] - 128;
        const r = y + 1.402 * cr;
        const g = y - 0.344136 * cb - 0.714136 * cr;
        const b = y + 1.772 * cb;
        rgb[i * 3] = r < 0 ? 0 : r > 255 ? 255 : r;
        rgb[i * 3 + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
        rgb[i * 3 + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      }
    }
    return { rows, cols, samples: 3, data: rgb, min: 0, max: 255, slope: 1, intercept: 0, invert: false };
  }

  // Palette colour -> RGB
  if (photometric === 'PALETTE COLOR') {
    const ds = inst.dataSet;
    const desc = [0, 1, 2].map((i) => ds.uint16('x00281101', i) ?? 0);
    const dr = [0, 1, 2].map((i) => ds.uint16('x00281102', i) ?? 0);
    void dr;
    const size = desc[0] === 0 ? 65536 : desc[0];
    const first = desc[1];
    const bits = desc[2] || 16;
    const lut = (tag: string) => {
      const el = ds.elements[tag];
      const out = new Uint16Array(size);
      if (el) for (let i = 0; i < size; i++) out[i] = ds.uint16(tag, i) ?? 0;
      return out;
    };
    const R = lut('x00281201');
    const G = lut('x00281202');
    const B = lut('x00281203');
    const sh = bits > 8 ? 8 : 0;
    const rgb = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      let idx = (data[i] as number) - first;
      idx = idx < 0 ? 0 : idx >= size ? size - 1 : idx;
      rgb[i * 3] = R[idx] >> sh;
      rgb[i * 3 + 1] = G[idx] >> sh;
      rgb[i * 3 + 2] = B[idx] >> sh;
    }
    return { rows, cols, samples: 3, data: rgb, min: 0, max: 255, slope: 1, intercept: 0, invert: false };
  }

  // Grayscale: mask / sign-extend when bits stored < bits allocated
  const bs = inst.bitsStored;
  const ba = inst.bitsAllocated;
  let arr = data;
  if (n > 0 && bs < ba && bs > 0 && (ba === 16 || ba === 8)) {
    const signed = inst.pixelRepresentation === 1;
    const a = arr as Int16Array | Uint16Array | Int8Array | Uint8Array;
    // only touch data if high bits are polluted (cheap probe over whole frame)
    const mask = (1 << bs) - 1;
    const sh = 32 - bs;
    let dirty = false;
    if (signed) {
      for (let i = 0; i < n; i++) {
        const v = a[i];
        if (((v << sh) >> sh) !== v) {
          dirty = true;
          break;
        }
      }
      if (dirty) {
        arr = (ba === 16 ? new Int16Array(n) : new Int8Array(n)) as PixelArray;
        for (let i = 0; i < n; i++) (arr as Int16Array)[i] = (a[i] << sh) >> sh;
      }
    } else {
      for (let i = 0; i < n; i++) {
        if ((a[i] & mask) !== a[i]) {
          dirty = true;
          break;
        }
      }
      if (dirty) {
        arr = (ba === 16 ? new Uint16Array(n) : new Uint8Array(n)) as PixelArray;
        for (let i = 0; i < n; i++) (arr as Uint16Array)[i] = a[i] & mask;
      }
    }
  }
  let min = Infinity;
  let max = -Infinity;
  const total = Math.min(arr.length, n);
  for (let i = 0; i < total; i++) {
    const v = arr[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 0;
  }
  return {
    rows,
    cols,
    samples: 1,
    data: arr,
    min,
    max,
    slope: inst.slope,
    intercept: inst.intercept,
    invert: photometric === 'MONOCHROME1',
  };
}
