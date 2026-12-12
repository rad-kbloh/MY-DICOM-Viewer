import { getCharLS } from './charls';
import { getFrame, getStoredFrame } from './decode';
import { createDicomAnonymizationContext, serializeDicomInstance } from './exportWriter';
import type { DicomExportCompression, ExportPixelData } from './exportWriter';
import type { ImageRef, Instance, PixelArray } from './types';

export type { DicomExportCompression } from './exportWriter';

export interface DicomExportOptions {
  compression: DicomExportCompression;
  anonymize: boolean;
}

export interface DicomExportProgress {
  doneFiles: number;
  totalFiles: number;
  doneFrames: number;
  totalFrames: number;
}

export interface DicomExportResult {
  blob: Blob;
  files: number;
  frames: number;
}

export class DicomExportAborted extends Error {
  constructor() {
    super('DICOM export cancelled');
    this.name = 'AbortError';
  }
}

interface NormalizedFrame {
  data: PixelArray;
  rows: number;
  cols: number;
  samples: number;
  bitsAllocated: number;
  bitsStored: number;
  pixelRepresentation: number;
  photometric: string;
  planar: number;
}

interface InstanceFrames {
  inst: Instance;
  refs: ImageRef[];
}

function isColorArray(data: PixelArray): boolean {
  return data instanceof Uint8Array || data instanceof Uint16Array || data instanceof Int16Array;
}

function typedLike(source: PixelArray, length: number): PixelArray {
  if (source instanceof Int8Array) return new Int8Array(length);
  if (source instanceof Uint8Array) return new Uint8Array(length);
  if (source instanceof Int16Array) return new Int16Array(length);
  if (source instanceof Uint16Array) return new Uint16Array(length);
  if (source instanceof Int32Array) return new Int32Array(length);
  if (source instanceof Uint32Array) return new Uint32Array(length);
  if (source instanceof Float32Array) return new Float32Array(length);
  return new Float64Array(length);
}

function interleaveColor(data: PixelArray, pixels: number): PixelArray {
  if (!isColorArray(data)) throw new Error('The selected color pixel data is not an integer sample array');
  const expected = pixels * 3;
  if (data.length < expected) throw new Error('The color image has an incomplete pixel buffer');
  const out = typedLike(data, expected);
  for (let i = 0; i < pixels; i++) {
    out[i * 3] = data[i] as number;
    out[i * 3 + 1] = data[pixels + i] as number;
    out[i * 3 + 2] = data[pixels * 2 + i] as number;
  }
  return out;
}

async function normalizeFrame(ref: ImageRef, compression: DicomExportCompression): Promise<NormalizedFrame> {
  const inst = ref.inst;
  if (compression === 'jpeg-ls' && inst.photometric === 'PALETTE COLOR') {
    // JPEG-LS transfer syntaxes do not carry palette indices and lookup tables as a palette image.
    // Convert the palette to RGB using the exact display LUT used by the viewer.
    const rgb = await getFrame(ref);
    return {
      data: rgb.data,
      rows: rgb.rows,
      cols: rgb.cols,
      samples: 3,
      bitsAllocated: 8,
      bitsStored: 8,
      pixelRepresentation: 0,
      photometric: 'RGB',
      planar: 0,
    };
  }

  const raw = await getStoredFrame(ref);
  let data = raw.data;
  const samples = raw.samples;
  let photometric = raw.photometric;
  let planar = raw.planar;

  if (samples === 3 && planar === 1) {
    data = interleaveColor(data, raw.rows * raw.cols);
    planar = 0;
  }
  if (photometric === 'YBR_FULL_422') photometric = 'YBR_FULL';

  return {
    data,
    rows: raw.rows,
    cols: raw.cols,
    samples,
    bitsAllocated: inst.bitsAllocated,
    bitsStored: inst.bitsStored,
    pixelRepresentation: inst.pixelRepresentation,
    photometric,
    planar,
  };
}

function pixelBytes(data: PixelArray, bitsAllocated: number): Uint8Array {
  if (bitsAllocated === 8) {
    if (!(data instanceof Int8Array || data instanceof Uint8Array)) throw new Error('8-bit DICOM pixels must use an 8-bit integer array');
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
  }
  if (bitsAllocated !== 16 && bitsAllocated !== 32) throw new Error(`Unsupported BitsAllocated ${bitsAllocated}`);
  const expectedBytes = data.length * (bitsAllocated / 8);
  const out = new Uint8Array(expectedBytes);
  const view = new DataView(out.buffer);
  if (bitsAllocated === 16) {
    if (!(data instanceof Int16Array || data instanceof Uint16Array)) throw new Error('16-bit DICOM pixels must use a 16-bit integer array');
    for (let i = 0; i < data.length; i++) view.setUint16(i * 2, data[i] & 0xffff, true);
  } else {
    if (!(data instanceof Int32Array || data instanceof Uint32Array)) throw new Error('32-bit DICOM pixels must use a 32-bit integer array');
    for (let i = 0; i < data.length; i++) view.setUint32(i * 4, data[i] >>> 0, true);
  }
  return out;
}

function jpegLsInput(data: PixelArray, bitsAllocated: number, bitsStored: number): Uint8Array {
  if (bitsAllocated !== 8 && bitsAllocated !== 16) throw new Error('JPEG-LS Lossless supports images with 8- or 16-bit allocated pixels');
  if (bitsStored < 2 || bitsStored > 16 || bitsStored > bitsAllocated) throw new Error(`JPEG-LS cannot encode ${bitsStored} stored bits`);
  const mask = bitsStored === 16 ? 0xffff : (1 << bitsStored) - 1;
  const bytesPerSample = bitsAllocated / 8;
  const out = new Uint8Array(data.length * bytesPerSample);
  const view = new DataView(out.buffer);
  for (let i = 0; i < data.length; i++) {
    const sample = Number(data[i]) & mask;
    if (bitsAllocated === 8) out[i] = sample;
    else view.setUint16(i * 2, sample, true);
  }
  return out;
}

async function encodeJpegLs(frame: NormalizedFrame): Promise<Uint8Array> {
  if (frame.rows > 0xffff || frame.cols > 0xffff) throw new Error('JPEG-LS supports dimensions up to 65535 pixels');
  if (frame.samples < 1 || frame.samples > 255) throw new Error(`JPEG-LS cannot encode ${frame.samples} samples per pixel`);
  const input = jpegLsInput(frame.data, frame.bitsAllocated, frame.bitsStored);
  const codec = await getCharLS();
  const encoder = new codec.JpegLSEncoder();
  try {
    encoder.setNearLossless(0);
    encoder.setInterleaveMode(frame.samples > 1 ? 2 : 0);
    const destination = encoder.getDecodedBuffer({
      width: frame.cols,
      height: frame.rows,
      bitsPerSample: frame.bitsStored,
      componentCount: frame.samples,
    });
    if (destination.length !== input.length) throw new Error('JPEG-LS encoder allocated an unexpected pixel buffer size');
    destination.set(input);
    encoder.encode();
    return encoder.getEncodedBuffer().slice();
  } finally {
    encoder.delete();
  }
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const length = chunks.reduce((sum, item) => sum + item.length, 0);
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function collectInstances(refs: ImageRef[]): InstanceFrames[] {
  const instances = new Map<string, InstanceFrames>();
  for (const ref of refs) {
    let entry = instances.get(ref.inst.id);
    if (!entry) {
      entry = { inst: ref.inst, refs: [] };
      instances.set(ref.inst.id, entry);
    }
    if (!entry.refs.some((frame) => frame.frame === ref.frame)) entry.refs.push(ref);
  }
  return [...instances.values()].map((entry) => ({
    ...entry,
    refs: entry.refs.sort((a, b) => a.frame - b.frame),
  }));
}

function zipCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): [number, number] {
  const year = Math.max(1980, date.getFullYear());
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return [time, day];
}

function zipName(value: string): string {
  return value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\.\./g, '_')
    .replace(/^\.+|\s+$/g, '')
    .slice(0, 120) || 'instance';
}

export function makeDicomZip(files: Array<{ name: string; bytes: Uint8Array }>): Blob {
  const encoder = new TextEncoder();
  const localParts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  const now = dosDateTime(new Date());
  let localOffset = 0;
  let centralSize = 0;
  if (files.length > 0xffff) throw new Error('This export contains too many DICOM files for a ZIP archive');

  for (const file of files) {
    if (file.bytes.length > 0xffffffff) throw new Error('A DICOM file exceeds the ZIP32 size limit');
    const name = encoder.encode(zipName(file.name));
    if (name.length > 0xffff) throw new Error('A DICOM filename is too long for a ZIP archive');
    const crc = zipCrc32(file.bytes);

    const local = new Uint8Array(30);
    const localView = new DataView(local.buffer);
    localView.setUint32(0, 0x04034b50, true);
    localView.setUint16(4, 20, true);
    localView.setUint16(6, 0x0800, true); // UTF-8 filename
    localView.setUint16(8, 0, true); // Store without recompression
    localView.setUint16(10, now[0], true);
    localView.setUint16(12, now[1], true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, file.bytes.length, true);
    localView.setUint32(22, file.bytes.length, true);
    localView.setUint16(26, name.length, true);
    localView.setUint16(28, 0, true);
    localParts.push(local as unknown as BlobPart, name as unknown as BlobPart, file.bytes as unknown as BlobPart);

    const central = new Uint8Array(46 + name.length);
    const centralView = new DataView(central.buffer);
    centralView.setUint32(0, 0x02014b50, true);
    centralView.setUint16(4, 20, true);
    centralView.setUint16(6, 20, true);
    centralView.setUint16(8, 0x0800, true);
    centralView.setUint16(10, 0, true);
    centralView.setUint16(12, now[0], true);
    centralView.setUint16(14, now[1], true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, file.bytes.length, true);
    centralView.setUint32(24, file.bytes.length, true);
    centralView.setUint16(28, name.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, localOffset, true);
    central.set(name, 46);
    centralParts.push(central);
    centralSize += central.length;
    localOffset += local.length + name.length + file.bytes.length;
    if (localOffset > 0xffffffff) throw new Error('This archive exceeds the ZIP32 size limit');
  }

  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(4, 0, true);
  endView.setUint16(6, 0, true);
  endView.setUint16(8, files.length, true);
  endView.setUint16(10, files.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, localOffset, true);
  endView.setUint16(20, 0, true);
  return new Blob([...localParts, ...centralParts.map((part) => part as unknown as BlobPart), end as unknown as BlobPart], { type: 'application/zip' });
}

function sourceFileName(entry: InstanceFrames, index: number, anonymize: boolean): string {
  const seriesNumber = Number.parseInt(entry.inst.meta.seriesNumber, 10) || 0;
  const instanceNumber = entry.inst.instanceNumber || index + 1;
  const original = entry.inst.fileName.replace(/\.[^./\\]+$/, '');
  const label = anonymize ? `series-${seriesNumber || 1}` : zipName(original || `series-${seriesNumber || 1}`);
  return `${label}_instance-${String(instanceNumber).padStart(4, '0')}_${String(index + 1).padStart(4, '0')}.dcm`;
}

function checkAbort(shouldAbort: () => boolean) {
  if (shouldAbort()) throw new DicomExportAborted();
}

/** Convert the selected DICOM instances and package them into a browser-downloadable ZIP archive. */
export async function exportDicomArchive(
  refs: ImageRef[],
  options: DicomExportOptions,
  onProgress: (progress: DicomExportProgress) => void = () => undefined,
  shouldAbort: () => boolean = () => false,
): Promise<DicomExportResult> {
  const instances = collectInstances(refs);
  if (!instances.length) throw new Error('There are no DICOM images to export');
  const totalFrames = instances.reduce((sum, entry) => sum + entry.refs.length, 0);
  const anonymization = options.anonymize ? createDicomAnonymizationContext() : undefined;
  const files: Array<{ name: string; bytes: Uint8Array }> = [];
  let doneFrames = 0;

  for (let fileIndex = 0; fileIndex < instances.length; fileIndex++) {
    checkAbort(shouldAbort);
    const entry = instances[fileIndex];
    if (entry.refs.length !== entry.inst.numFrames) {
      throw new Error(`${entry.inst.fileName || 'DICOM instance'} has ${entry.refs.length} of ${entry.inst.numFrames} frames available`);
    }

    let metadata: NormalizedFrame | null = null;
    let uncompressedChunks: Uint8Array[] = [];
    let compressedFrames: Uint8Array[] = [];

    for (const ref of entry.refs) {
      checkAbort(shouldAbort);
      const frame = await normalizeFrame(ref, options.compression);
      if (!metadata) metadata = frame;
      else if (
        frame.rows !== metadata.rows || frame.cols !== metadata.cols || frame.samples !== metadata.samples ||
        frame.bitsAllocated !== metadata.bitsAllocated || frame.bitsStored !== metadata.bitsStored ||
        frame.pixelRepresentation !== metadata.pixelRepresentation || frame.photometric !== metadata.photometric
      ) {
        throw new Error('Frames in one DICOM object have inconsistent pixel metadata');
      }

      if (options.compression === 'jpeg-ls') compressedFrames.push(await encodeJpegLs(frame));
      else uncompressedChunks.push(pixelBytes(frame.data, frame.bitsAllocated));

      doneFrames++;
      onProgress({ doneFiles: fileIndex, totalFiles: instances.length, doneFrames, totalFrames });
      if (doneFrames % 4 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    if (!metadata) throw new Error('The DICOM object has no image frames');
    checkAbort(shouldAbort);
    const pixel: ExportPixelData = {
      compression: options.compression,
      bytes: options.compression === 'jpeg-ls' ? compressedFrames : concatBytes(uncompressedChunks),
      rows: metadata.rows,
      cols: metadata.cols,
      samples: metadata.samples,
      bitsAllocated: metadata.bitsAllocated,
      bitsStored: metadata.bitsStored,
      pixelRepresentation: metadata.pixelRepresentation,
      photometric: metadata.photometric,
      planar: 0,
      frames: entry.inst.numFrames,
    };
    const serialized = serializeDicomInstance(entry.inst, pixel, anonymization);
    files.push({ name: sourceFileName(entry, fileIndex, options.anonymize), bytes: serialized });
    onProgress({ doneFiles: fileIndex + 1, totalFiles: instances.length, doneFrames, totalFrames });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  checkAbort(shouldAbort);
  return { blob: makeDicomZip(files), files: files.length, frames: totalFrames };
}

/** A stable, PHI-free archive name when anonymization is enabled. */
export function dicomArchiveFileName(label: string, anonymize: boolean): string {
  const safe = label.replace(/[^\w.-]+/g, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '').slice(0, 48);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const base = anonymize ? 'anonymized-dicom' : (safe || 'dicom-export');
  return `${base}_${stamp}.zip`;
}
