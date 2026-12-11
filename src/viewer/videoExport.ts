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
const HEVC_CANDIDATES = ['hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0', 'hvc1.1.6.L120.B0', 'hev1.1.6.L120.B0'];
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

async function probeWebCodecs(candidates: string[]): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  for (const codec of candidates) {
    try {
      const result = await VideoEncoder.isConfigSupported({ codec, width: 640, height: 480, bitrate: 4_000_000, framerate: 15 });
      if (result.supported) return codec;
    } catch {
      /* try the next codec string */
    }
  }
  return null;
}

async function probeMp4Codec(key: 'h264' | 'h265' | 'av1', candidates: string[]): Promise<VideoCodecChoice | null> {
  const [webCodecs, recorder] = await Promise.all([
    probeWebCodecs(candidates),
    Promise.resolve(mediaRecorderMime(MP4_MIMES[key])),
  ]);
  if (webCodecs) return { method: 'webcodecs', codec: webCodecs, fallback: recorder ?? undefined };
  if (recorder) return { method: 'mediarecorder', codec: recorder };
  return null;
}

/** Ask the current browser which requested codecs it can actually encode. */
export async function probeEncoders(): Promise<EncoderSupport> {
  const [h264, h265, av1] = await Promise.all([
    probeMp4Codec('h264', AVC_CANDIDATES),
    probeMp4Codec('h265', HEVC_CANDIDATES),
    probeMp4Codec('av1', AV1_CANDIDATES),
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
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec, width, height, frameRate: o.fps },
    fastStart: 'in-memory',
  });
  let encoderError: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => muxer.addVideoChunk(chunk, metadata),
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
    muxer.finalize();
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
  const support = await probeEncoders();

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

export function videoFileName(base: string, fps: number, ext: VideoFileExtension): string {
  const safe = (s: string) =>
    s
      .replace(/[^\w.-]+/g, '_')
      .replace(/_{2,}/g, '_')
      .slice(0, 48)
      .replace(/_$/, '');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `${safe(base) || 'series'}_${fps}fps_${stamp}.${ext}`;
}
