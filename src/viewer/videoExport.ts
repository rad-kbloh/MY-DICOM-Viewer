/**
 * Series → video export.
 *
 * MP4 uses WebCodecs plus mp4-muxer for AVC, HEVC or AV1 when supported.
 * MediaRecorder provides browser-native MP4/WebM fallbacks.
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';

export type VideoFormat = 'mp4-h264' | 'mp4-h265' | 'mp4-av1' | 'webm';
export type VideoFileExtension = 'mp4' | 'webm';
export type VideoCodecChoice = { method: 'webcodecs' | 'mediarecorder'; codec: string; fallback?: string };

export interface EncoderSupport {
  h264: VideoCodecChoice | null;
  h265: VideoCodecChoice | null;
  av1: VideoCodecChoice | null;
  webm: string | null;
}

export interface SourceFrame {
  w: number;
  h: number;
  imageData: ImageData;
}

export interface VideoExportOptions {
  format: VideoFormat;
  fps: number;
  quality: number;
  /** long side of the output; 0 = keep the native size */
  maxDim: number;
  count: number;
  getSource: (index: number) => Promise<SourceFrame>;
  onProgress: (done: number, total: number) => void;
  shouldAbort: () => boolean;
}

export interface VideoExportResult {
  blob: Blob;
  ext: VideoFileExtension;
  width: number;
  height: number;
  frames: number;
  method: string;
}

export class VideoExportAborted extends Error {
  constructor() {
    super('Export cancelled');
    this.name = 'AbortError';
  }
}

const AVC_CANDIDATES = [
  'avc1.640032',
  'avc1.640028',
  'avc1.4d0032',
  'avc1.4d0028',
  'avc1.420028',
  'avc1.42001f',
  'avc1.42001e',
];
// Keep the selected sample-entry family aligned with the WebCodecs codec string.
const HEVC_CANDIDATES = [
  'hvc1.1.6.L93.B0', 'hvc1.1.6.L120.B0', 'hvc1.1.6.L123.B0', 'hvc1.1.6.L150.B0', 'hvc1.1.6.L153.B0', 'hvc1.1.6.L156.B0',
  'hev1.1.6.L93.B0', 'hev1.1.6.L120.B0', 'hev1.1.6.L123.B0', 'hev1.1.6.L150.B0', 'hev1.1.6.L153.B0', 'hev1.1.6.L156.B0',
];
const AV1_CANDIDATES = ['av01.0.08M.08', 'av01.0.05M.08', 'av01.0.04M.08'];
const MP4_MIMES: Record<'h264' | 'h265' | 'av1', string[]> = {
  h264: ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4'],
  h265: ['video/mp4;codecs=hvc1.1.6.L93.B0', 'video/mp4;codecs=hev1.1.6.L93.B0', 'video/mp4;codecs=hvc1', 'video/mp4;codecs=hev1'],
  av1: ['video/mp4;codecs=av01.0.08M.08', 'video/mp4;codecs=av01'],
};
const WEBM_MIMES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function mediaRecorderMime(candidates: string[]): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      /* try the next MIME type */
    }
  }
  return null;
}

interface EncoderProbeConfig {
  width?: number;
  height?: number;
  fps?: number;
  bitrate?: number;
}

async function probeWebCodecs(candidates: string[], options: EncoderProbeConfig = {}): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  const config = {
    width: options.width ?? 640,
    height: options.height ?? 480,
    bitrate: options.bitrate ?? 4_000_000,
    framerate: options.fps ?? 15,
  };
  for (const codec of candidates) {
    try {
      const result = await VideoEncoder.isConfigSupported({ codec, ...config });
      if (result.supported) {
        const supportedCodec = result.config?.codec ?? codec;
        const hevcFamily = /^(hvc1|hev1)(?:\.|$)/i.exec(codec)?.[1];
        if (hevcFamily && !supportedCodec.toLowerCase().startsWith(hevcFamily.toLowerCase())) continue;
        return supportedCodec;
      }
    } catch {
      /* try the next codec string */
    }
  }
  return null;
}

async function probeMp4Codec(key: 'h264' | 'h265' | 'av1', candidates: string[], options: EncoderProbeConfig): Promise<VideoCodecChoice | null> {
  const [webCodecs, recorder] = await Promise.all([
    probeWebCodecs(candidates, options),
    Promise.resolve(mediaRecorderMime(MP4_MIMES[key])),
  ]);
  if (webCodecs) return { method: 'webcodecs', codec: webCodecs, fallback: recorder ?? undefined };
  if (recorder) return { method: 'mediarecorder', codec: recorder };
  return null;
}

/** Ask the current browser which requested codecs it can actually encode. */
export async function probeEncoders(options: EncoderProbeConfig = {}): Promise<EncoderSupport> {
  const [h264, h265, av1] = await Promise.all([
    probeMp4Codec('h264', AVC_CANDIDATES, options),
    probeMp4Codec('h265', HEVC_CANDIDATES, options),
    probeMp4Codec('av1', AV1_CANDIDATES, options),
  ]);
  return { h264, h265, av1, webm: mediaRecorderMime(WEBM_MIMES) };
}

export function videoFormatSupported(support: EncoderSupport, format: VideoFormat): boolean {
  if (format === 'webm') return !!support.webm;
  if (format === 'mp4-h264') return !!support.h264;
  if (format === 'mp4-h265') return !!support.h265;
  return !!support.av1;
}

export function videoFormatLabel(format: VideoFormat): string {
  if (format === 'mp4-h264') return 'H.264 / MP4';
  if (format === 'mp4-h265') return 'H.265 / MP4';
  if (format === 'mp4-av1') return 'AV1 / MP4';
  return 'WebM';
}

function bitrateFor(width: number, height: number, fps: number, quality: number): number {
  const q = Math.max(1, Math.min(100, quality));
  const bitsPerPixelFrame = 0.045 + q * 0.00135;
  return Math.min(50_000_000, Math.max(250_000, Math.round(width * height * fps * bitsPerPixelFrame)));
}

function prepareCanvases(nw: number, nh: number, width: number, height: number) {
  const native = document.createElement('canvas');
  native.width = nw;
  native.height = nh;
  const nctx = native.getContext('2d')!;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const octx = out.getContext('2d')!;
  octx.imageSmoothingEnabled = true;
  octx.imageSmoothingQuality = 'high';
  const draw = (src: SourceFrame) => {
    if (native.width !== src.w || native.height !== src.h) {
      native.width = src.w;
      native.height = src.h;
    }
    nctx.putImageData(src.imageData, 0, 0);
    octx.drawImage(native, 0, 0, width, height);
  };
  return { out, draw };
}

function codecFor(format: VideoFormat): 'avc' | 'hevc' | 'av1' {
  if (format === 'mp4-h265') return 'hevc';
  if (format === 'mp4-av1') return 'av1';
  return 'avc';
}

function bufferSourceBytes(source: AllowSharedBufferSource): Uint8Array {
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  return new Uint8Array(source as ArrayBuffer);
}

function findAnnexBStartCode(bytes: Uint8Array, from: number): { offset: number; size: number } | null {
  for (let i = from; i + 2 < bytes.length; i++) {
    if (bytes[i] !== 0 || bytes[i + 1] !== 0) continue;
    if (bytes[i + 2] === 1) return { offset: i, size: 3 };
    if (i + 3 < bytes.length && bytes[i + 2] === 0 && bytes[i + 3] === 1) return { offset: i, size: 4 };
  }
  return null;
}

function hevcLengthSize(config: Uint8Array, sampleEntry: 'hvc1' | 'hev1'): number {
  if (config.length < 23) throw new Error('The HEVC encoder returned an incomplete hvcC decoder configuration');
  const lengthSize = (config[21] & 0x03) + 1;
  const parameterSets = new Set<number>();
  let offset = 23;
  for (let array = 0; array < config[22]; array++) {
    if (offset + 3 > config.length) throw new Error('The HEVC encoder returned a truncated hvcC parameter array');
    const arrayType = config[offset++] & 0x3f;
    const count = (config[offset] << 8) | config[offset + 1];
    offset += 2;
    for (let i = 0; i < count; i++) {
      if (offset + 2 > config.length) throw new Error('The HEVC encoder returned a truncated hvcC NAL length');
      const nalLength = (config[offset] << 8) | config[offset + 1];
      offset += 2;
      if (nalLength < 2 || offset + nalLength > config.length) throw new Error('The HEVC encoder returned an invalid hvcC NAL unit');
      const nalUnitType = (config[offset] >> 1) & 0x3f;
      if (nalUnitType !== arrayType) throw new Error('The HEVC encoder returned a mismatched hvcC NAL array');
      parameterSets.add(nalUnitType);
      offset += nalLength;
    }
  }
  if (sampleEntry === 'hvc1' && ![32, 33, 34].every((type) => parameterSets.has(type))) {
    throw new Error('The HEVC encoder returned hvcC without the required VPS/SPS/PPS parameter sets');
  }
  return lengthSize;
}

function annexBNalUnits(bytes: Uint8Array, firstStart: { offset: number; size: number }): Uint8Array[] {
  const nals: Uint8Array[] = [];
  let start = firstStart.offset + firstStart.size;
  while (start < bytes.length) {
    const next = findAnnexBStartCode(bytes, start);
    let end = next?.offset ?? bytes.length;
    while (end > start && bytes[end - 1] === 0) end--; // strip Annex-B trailing_zero_8bits
    if (end - start >= 2) nals.push(bytes.subarray(start, end));
    if (!next) break;
    start = next.offset + next.size;
  }
  return nals;
}

function lengthPrefixedNalUnits(bytes: Uint8Array, lengthSize: number): Uint8Array[] {
  const nals: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (offset + lengthSize > bytes.length) throw new Error('The HEVC encoder returned a truncated NAL length');
    let length = 0;
    for (let i = 0; i < lengthSize; i++) length = length * 256 + bytes[offset + i];
    offset += lengthSize;
    if (length < 2 || offset + length > bytes.length) throw new Error('The HEVC encoder returned an invalid length-prefixed NAL unit');
    nals.push(bytes.subarray(offset, offset + length));
    offset += length;
  }
  return nals;
}

/** Normalize HEVC chunks to the length-prefixed, out-of-band format required by an MP4 hvc1 sample entry. */
export function hevcChunkToMp4(
  bytes: Uint8Array,
  decoderDescription: AllowSharedBufferSource,
  sampleEntry: 'hvc1' | 'hev1' = 'hvc1',
): Uint8Array {
  const config = bufferSourceBytes(decoderDescription);
  const lengthSize = hevcLengthSize(config, sampleEntry);
  const firstStart = findAnnexBStartCode(bytes, 0);
  const annexB = firstStart && bytes.subarray(0, firstStart.offset).every((byte) => byte === 0);
  const sourceNals = annexB && firstStart ? annexBNalUnits(bytes, firstStart) : lengthPrefixedNalUnits(bytes, lengthSize);
  // hvc1 carries VPS/SPS/PPS in hvcC; hev1 may also carry them in-band.
  const nals = sampleEntry === 'hev1' ? sourceNals : sourceNals.filter((nal) => {
    const nalUnitType = (nal[0] >> 1) & 0x3f;
    return nalUnitType < 32 || nalUnitType > 34;
  });
  if (nals.length === 0) throw new Error('The HEVC encoder returned no coded picture NAL units');

  const maxNalLength = 2 ** (lengthSize * 8) - 1;
  const outputLength = nals.reduce((sum, nal) => {
    if (nal.length > maxNalLength) throw new Error('An HEVC NAL unit exceeds the hvcC length field');
    return sum + lengthSize + nal.length;
  }, 0);
  const output = new Uint8Array(outputLength);
  let offset = 0;
  for (const nal of nals) {
    let length = nal.length;
    for (let i = lengthSize - 1; i >= 0; i--) {
      output[offset + i] = length & 0xff;
      length >>>= 8;
    }
    offset += lengthSize;
    output.set(nal, offset);
    offset += nal.length;
  }
  return output;
}

function setHevcSampleEntry(buffer: ArrayBuffer, sampleEntry: 'hvc1' | 'hev1'): void {
  if (sampleEntry === 'hvc1') return; // mp4-muxer already uses this sample entry.
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const typeAt = (offset: number, value: string) =>
    offset + 4 <= bytes.length && value.split('').every((char, index) => bytes[offset + index] === char.charCodeAt(0));

  // Locate the hvc1 visual sample entry by its box header and mandatory hvcC child,
  // then change only that FourCC. The sample entry's fixed visual header is 78 bytes.
  for (let typeOffset = 4; typeOffset + 4 <= bytes.length; typeOffset++) {
    if (!typeAt(typeOffset, 'hvc1')) continue;
    const boxStart = typeOffset - 4;
    const boxSize = view.getUint32(boxStart, false);
    const boxEnd = boxStart + boxSize;
    const hvcCTypeOffset = boxStart + 90;
    if (boxSize < 94 || boxEnd > bytes.length || !typeAt(hvcCTypeOffset, 'hvcC')) continue;
    bytes.set([0x68, 0x65, 0x76, 0x31], typeOffset); // hev1
    return;
  }
  throw new Error('Unable to write the HEVC hev1 sample entry to the MP4 container');
}

function supportFor(support: EncoderSupport, format: VideoFormat): VideoCodecChoice | null {
  if (format === 'mp4-h264') return support.h264;
  if (format === 'mp4-h265') return support.h265;
  if (format === 'mp4-av1') return support.av1;
  return null;
}

async function encodeMp4WebCodecs(
  o: VideoExportOptions,
  choice: VideoCodecChoice,
  width: number,
  height: number,
  draw: (source: SourceFrame) => void,
  out: HTMLCanvasElement,
  first: SourceFrame,
): Promise<VideoExportResult> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') throw new Error('WebCodecs is unavailable');
  const bitrate = bitrateFor(width, height, o.fps, o.quality);
  const codec = codecFor(o.format);
  const hevcSampleEntry: 'hvc1' | 'hev1' = choice.codec.toLowerCase().startsWith('hev1') ? 'hev1' : 'hvc1';
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec, width, height, frameRate: o.fps },
    fastStart: 'in-memory',
  });
  let encoderError: unknown = null;
  let hevcDescription: AllowSharedBufferSource | undefined;
  let outputCount = 0;
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      if (encoderError) return;
      try {
        if (codec === 'hevc') {
          const decoderConfig = metadata?.decoderConfig;
          if (decoderConfig) {
            if (!decoderConfig.codec.toLowerCase().startsWith(hevcSampleEntry)) {
              throw new Error(`The HEVC encoder returned ${decoderConfig.codec} configuration for a ${hevcSampleEntry} MP4 track`);
            }
            if (!decoderConfig.description || decoderConfig.description.byteLength < 23) {
              throw new Error('The HEVC encoder did not provide the hvcC configuration required for MP4');
            }
            hevcDescription = decoderConfig.description;
          }
          if (!hevcDescription) throw new Error('The HEVC encoder did not provide hvcC decoder configuration');
          const encoded = new Uint8Array(chunk.byteLength);
          chunk.copyTo(encoded);
          const mp4Sample = hevcChunkToMp4(encoded, hevcDescription, hevcSampleEntry);
          muxer.addVideoChunkRaw(mp4Sample, chunk.type, chunk.timestamp, chunk.duration ?? Math.round(1_000_000 / o.fps), metadata);
        } else {
          muxer.addVideoChunk(chunk, metadata);
        }
        outputCount++;
      } catch (error) {
        encoderError = error;
      }
    },
    error: (error) => {
      encoderError = error;
    },
  });
  const config: VideoEncoderConfig = {
    codec: choice.codec,
    width,
    height,
    bitrate,
    framerate: o.fps,
  };
  if (codec === 'avc') config.avc = { format: 'avc' };

  try {
    encoder.configure(config);
    const gop = Math.max(1, Math.round(o.fps * 2));
    for (let i = 0; i < o.count; i++) {
      if (o.shouldAbort()) throw new VideoExportAborted();
      if (encoderError) throw encoderError;
      const source = i === 0 ? first : await o.getSource(i);
      draw(source);
      const timestamp = Math.round((i * 1_000_000) / o.fps);
      const frame = new VideoFrame(out, { timestamp, duration: Math.round(1_000_000 / o.fps) });
      encoder.encode(frame, { keyFrame: i % gop === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) {
        if (encoderError) throw encoderError;
        if (o.shouldAbort()) throw new VideoExportAborted();
        await delay(4);
      }
      o.onProgress(i + 1, o.count);
    }
    await encoder.flush();
    if (encoderError) throw encoderError;
    if (outputCount === 0) throw new Error('The video encoder produced no frames');
    if (codec === 'hevc' && !hevcDescription) throw new Error('The HEVC encoder returned no hvcC decoder configuration');
    muxer.finalize();
    if (codec === 'hevc') setHevcSampleEntry(muxer.target.buffer, hevcSampleEntry);
  } finally {
    try {
      encoder.close();
    } catch {
      /* already closed */
    }
  }
  const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
  const label = o.format === 'mp4-h264' ? 'H.264' : o.format === 'mp4-h265' ? 'H.265' : 'AV1';
  return { blob, ext: 'mp4', width, height, frames: o.count, method: `${label} · WebCodecs` };
}

async function encodeMediaRecorder(
  o: VideoExportOptions,
  mimeType: string,
  width: number,
  height: number,
  draw: (source: SourceFrame) => void,
  out: HTMLCanvasElement,
  first: SourceFrame,
): Promise<VideoExportResult> {
  if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record video');
  const bitrate = bitrateFor(width, height, o.fps, o.quality);
  const stream = out.captureStream(o.fps);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: bitrate });
  const parts: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size) parts.push(event.data);
  };
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
  });
  const failed = new Promise<never>((_, reject) => {
    recorder.onerror = (event) => reject((event as Event & { error?: DOMException }).error ?? new Error('MediaRecorder failed'));
  });

  try {
    if (o.shouldAbort()) throw new VideoExportAborted();
    draw(first);
    o.onProgress(1, o.count);
    recorder.start(200);
    const step = 1000 / o.fps;
    for (let i = 1; i < o.count; i++) {
      if (o.shouldAbort()) break;
      await delay(step);
      if (o.shouldAbort()) break;
      const source = await o.getSource(i);
      draw(source);
      o.onProgress(i + 1, o.count);
    }
    await delay(Math.max(250, step));
    if (recorder.state !== 'inactive') recorder.stop();
    await Promise.race([stopped, failed]);
  } finally {
    if (recorder.state !== 'inactive') recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
  }
  if (o.shouldAbort()) throw new VideoExportAborted();

  const type = recorder.mimeType || mimeType;
  const blob = new Blob(parts, { type });
  const ext: VideoFileExtension = type.includes('mp4') ? 'mp4' : 'webm';
  const webmCodec = /vp8/i.test(type) ? 'VP8' : /vp9/i.test(type) ? 'VP9' : 'WebM';
  const codecLabel = o.format === 'mp4-h264' ? 'H.264' : o.format === 'mp4-h265' ? 'H.265' : o.format === 'mp4-av1' ? 'AV1' : webmCodec;
  return { blob, ext, width, height, frames: o.count, method: `${codecLabel} · MediaRecorder` };
}

export async function exportVideo(o: VideoExportOptions): Promise<VideoExportResult> {
  if (o.count < 1) throw new Error('The series has no images to export');
  if (!Number.isFinite(o.fps) || o.fps < 1 || o.fps > 30) throw new Error('Frame rate must be between 1 and 30 fps');
  const first = await o.getSource(0);
  const scale = o.maxDim > 0 ? o.maxDim / Math.max(first.w, first.h) : 1;
  const width = even(first.w * scale);
  const height = even(first.h * scale);
  const { out, draw } = prepareCanvases(first.w, first.h, width, height);
  const support = await probeEncoders({ width, height, fps: o.fps, bitrate: bitrateFor(width, height, o.fps, o.quality) });

  if (o.format === 'webm') {
    if (!support.webm) throw new Error('This browser cannot encode WebM');
    return encodeMediaRecorder(o, support.webm, width, height, draw, out, first);
  }

  const choice = supportFor(support, o.format);
  if (!choice) throw new Error(`${videoFormatLabel(o.format)} encoding is not supported in this browser`);
  if (choice.method === 'mediarecorder') {
    return encodeMediaRecorder(o, choice.codec, width, height, draw, out, first);
  }

  try {
    return await encodeMp4WebCodecs(o, choice, width, height, draw, out, first);
  } catch (error) {
    if (error instanceof VideoExportAborted) throw error;
    if (choice.fallback) {
      console.warn(`${videoFormatLabel(o.format)} WebCodecs failed; falling back to MediaRecorder:`, error);
      return encodeMediaRecorder(o, choice.fallback, width, height, draw, out, first);
    }
    throw new Error(`${videoFormatLabel(o.format)} encoding failed: ${(error as Error).message}`);
  }
}

export function videoFileName(base: string, fps: number, ext: VideoFileExtension, anonymize = false): string {
  const safe = (s: string) =>
    s
      .replace(/[^\w.-]+/g, '_')
      .replace(/_{2,}/g, '_')
      .slice(0, 48)
      .replace(/_$/, '');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const filenameBase = anonymize ? 'anonymized_video' : safe(base) || 'series';
  return `${filenameBase}_${fps}fps_${stamp}.${ext}`;
}
