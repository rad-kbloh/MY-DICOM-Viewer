/**
 * Series → video export.
 *
 * Fast path: WebCodecs VideoEncoder (H.264) + mp4-muxer → a real, hardware-accelerated .mp4.
 * Fallback:   MediaRecorder → .mp4 when the browser can mux it, otherwise .webm (VP9/VP8).
 * The two paths are tried in that order, so the user always gets a playable file.
 */
import { ArrayBufferTarget, Muxer } from 'mp4-muxer';

export type VideoFormat = 'mp4' | 'webm';

export interface EncoderSupport {
  /** how MP4 can be produced, or null when this browser cannot encode MP4 */
  mp4: 'webcodecs' | 'mediarecorder' | null;
  webm: boolean;
}

export interface SourceFrame {
  w: number;
  h: number;
  imageData: ImageData;
}

export interface VideoExportOptions {
  format: VideoFormat;
  fps: number;
  /** long side of the output; 0 = keep the native size */
  maxDim: number;
  count: number;
  getSource: (index: number) => Promise<SourceFrame>;
  onProgress: (done: number, total: number) => void;
  shouldAbort: () => boolean;
}

export interface VideoExportResult {
  blob: Blob;
  ext: VideoFormat;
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

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Ask the browser what it can actually encode. */
export async function probeEncoders(): Promise<EncoderSupport> {
  let mp4: EncoderSupport['mp4'] = null;
  if (typeof VideoEncoder !== 'undefined') {
    for (const codec of AVC_CANDIDATES) {
      try {
        const s = await VideoEncoder.isConfigSupported({ codec, width: 640, height: 480, bitrate: 4_000_000, framerate: 15 });
        if (s.supported) {
          mp4 = 'webcodecs';
          break;
        }
      } catch {
        /* try the next profile */
      }
    }
  }
  if (!mp4 && typeof MediaRecorder !== 'undefined') {
    for (const t of ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4']) {
      if (MediaRecorder.isTypeSupported(t)) {
        mp4 = 'mediarecorder';
        break;
      }
    }
  }
  const webm =
    typeof MediaRecorder !== 'undefined' &&
    (MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ||
      MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ||
      MediaRecorder.isTypeSupported('video/webm'));
  return { mp4, webm };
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

async function encodeMp4WebCodecs(
  o: VideoExportOptions,
  width: number,
  height: number,
  draw: (s: SourceFrame) => void,
  out: HTMLCanvasElement
): Promise<VideoExportResult> {
  const bitrate = Math.min(16_000_000, Math.max(800_000, Math.round(width * height * o.fps * 0.14)));
  let codec: string | null = null;
  for (const c of AVC_CANDIDATES) {
    try {
      const s = await VideoEncoder.isConfigSupported({ codec: c, width, height, bitrate, framerate: o.fps });
      if (s.supported) {
        codec = c;
        break;
      }
    } catch {
      /* next */
    }
  }
  if (!codec) throw new Error('H.264 encoding is not available in this browser');

  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height, frameRate: o.fps },
    fastStart: 'in-memory',
  });
  let encError: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      encError = e;
    },
  });
  encoder.configure({ codec, width, height, bitrate, framerate: o.fps, avc: { format: 'avc' } });

  const gop = Math.max(1, Math.round(o.fps * 2));
  try {
    for (let i = 0; i < o.count; i++) {
      if (o.shouldAbort()) throw new VideoExportAborted();
      if (encError) throw encError;
      const src = await o.getSource(i);
      draw(src);
      const timestamp = Math.round((i * 1_000_000) / o.fps);
      const frame = new VideoFrame(out, { timestamp, duration: Math.round(1_000_000 / o.fps) });
      encoder.encode(frame, { keyFrame: i % gop === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 6) await delay(4);
      o.onProgress(i + 1, o.count);
    }
    await encoder.flush();
    if (encError) throw encError;
    muxer.finalize();
  } finally {
    try {
      encoder.close();
    } catch {
      /* already closed */
    }
  }
  const blob = new Blob([muxer.target.buffer], { type: 'video/mp4' });
  return { blob, ext: 'mp4', width, height, frames: o.count, method: 'H.264 · WebCodecs' };
}

async function encodeMediaRecorder(
  o: VideoExportOptions,
  width: number,
  height: number,
  draw: (s: SourceFrame) => void,
  out: HTMLCanvasElement,
  preferMp4: boolean
): Promise<VideoExportResult> {
  const candidates = preferMp4
    ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4;codecs=avc1.42E01E', 'video/mp4'];
  const mimeType = candidates.find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t)) ?? '';
  if (!mimeType && typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record video');

  const bitrate = Math.min(16_000_000, Math.max(800_000, Math.round(width * height * o.fps * 0.14)));
  const stream = out.captureStream(o.fps);
  const rec = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: bitrate } : undefined);
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) parts.push(e.data);
  };
  const stopped = new Promise<void>((res) => {
    rec.onstop = () => res();
  });

  // first frame before starting so the track is not blank
  const first = await o.getSource(0);
  draw(first);
  o.onProgress(1, o.count);
  rec.start(200);
  const step = 1000 / o.fps;
  for (let i = 1; i < o.count; i++) {
    if (o.shouldAbort()) break;
    await delay(step);
    if (o.shouldAbort()) break;
    const src = await o.getSource(i);
    draw(src);
    o.onProgress(i + 1, o.count);
  }
  await delay(Math.max(250, step));
  if (rec.state !== 'inactive') rec.stop();
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  if (o.shouldAbort()) throw new VideoExportAborted();

  const type = rec.mimeType || mimeType || 'video/webm';
  const blob = new Blob(parts, { type });
  const ext: VideoFormat = type.includes('mp4') ? 'mp4' : 'webm';
  const method = ext === 'mp4' ? 'H.264 · MediaRecorder' : 'VP9/VP8 · MediaRecorder';
  return { blob, ext, width, height, frames: o.count, method };
}

export async function exportVideo(o: VideoExportOptions): Promise<VideoExportResult> {
  if (o.count < 1) throw new Error('The series has no images to export');
  const first = await o.getSource(0);
  const scale = o.maxDim > 0 ? o.maxDim / Math.max(first.w, first.h) : 1;
  const width = even(first.w * scale);
  const height = even(first.h * scale);
  const { out, draw } = prepareCanvases(first.w, first.h, width, height);

  const support = await probeEncoders();
  if (o.format === 'mp4' && support.mp4 === 'webcodecs') {
    try {
      return await encodeMp4WebCodecs(o, width, height, draw, out);
    } catch (e) {
      if (e instanceof VideoExportAborted) throw e;
      // fall through to MediaRecorder (e.g. encoder error mid-way)
      console.warn('WebCodecs MP4 failed, falling back to MediaRecorder:', e);
    }
  }
  if (typeof MediaRecorder === 'undefined') throw new Error('This browser cannot record video');
  return encodeMediaRecorder(o, width, height, draw, out, o.format === 'mp4');
}

export function videoFileName(base: string, fps: number, ext: VideoFormat): string {
  const safe = (s: string) =>
    s
      .replace(/[^\w.-]+/g, '_')
      .replace(/_{2,}/g, '_')
      .slice(0, 48)
      .replace(/_$/, '');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `${safe(base) || 'series'}_${fps}fps_${stamp}.${ext}`;
}
