/** Regression tests for HEVC WebCodecs MP4 muxing and its MediaRecorder fallback. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const requests = [];
let encoderMode = 'valid';
let configuredVideoCodec = null;

function makeHvcC() {
  const parameterNals = [
    { type: 32, bytes: [0x40, 0x01, 0xaa] },
    { type: 33, bytes: [0x42, 0x01, 0xbb] },
    { type: 34, bytes: [0x44, 0x01, 0xcc] },
  ];
  const description = new Uint8Array(23 + parameterNals.reduce((size, nal) => size + 5 + nal.bytes.length, 0));
  description[0] = 1;
  description[21] = 3; // four-byte NAL length fields
  description[22] = parameterNals.length;
  let offset = 23;
  for (const nal of parameterNals) {
    description[offset++] = 0x80 | nal.type;
    description[offset++] = 0;
    description[offset++] = 1;
    description[offset++] = 0;
    description[offset++] = nal.bytes.length;
    description.set(nal.bytes, offset);
    offset += nal.bytes.length;
  }
  return description;
}

function annexBFrame() {
  return new Uint8Array([
    0, 0, 0, 1, 0x40, 0x01, 0xaa, // VPS (removed from hvc1 samples)
    0, 0, 1, 0x42, 0x01, 0xbb, // SPS (removed)
    0, 0, 0, 1, 0x44, 0x01, 0xcc, // PPS (removed)
    0, 0, 0, 1, 0x26, 0x01, 0xdd, // IDR slice
  ]);
}

class MockEncodedVideoChunk {
  constructor({ type, timestamp, duration, data }) {
    this.type = type;
    this.timestamp = timestamp;
    this.duration = duration;
    this.data = data;
    this.byteLength = data.byteLength;
  }
  copyTo(destination) {
    destination.set(this.data);
  }
}

class MockVideoFrame {
  constructor(_source, init) {
    Object.assign(this, init);
  }
  close() {}
}

class MockVideoEncoder {
  static async isConfigSupported(config) {
    requests.push(config);
    const supported = encoderMode === 'hev1-only'
      ? config.codec.startsWith('hev1')
      : config.codec.startsWith('hvc1');
    return { supported, config };
  }
  constructor({ output, error }) {
    this.output = output;
    this.error = error;
    this.encodeQueueSize = 0;
  }
  configure(config) {
    configuredVideoCodec = config.codec;
  }
  encode(frame, options) {
    const description = encoderMode === 'missing-hvcc' ? undefined : makeHvcC();
    const metadata = {
      decoderConfig: {
        codec: configuredVideoCodec,
        ...(description ? { description } : {}),
      },
    };
    this.output(new MockEncodedVideoChunk({
      type: options.keyFrame ? 'key' : 'delta',
      timestamp: frame.timestamp,
      duration: frame.duration,
      data: annexBFrame(),
    }), metadata);
  }
  async flush() {}
  close() {}
}

class MockMediaRecorder {
  static isTypeSupported(mime) {
    return /video\/mp4;codecs=(hvc1|hev1)/i.test(mime);
  }
  constructor(stream, options) {
    this.stream = stream;
    this.mimeType = options.mimeType;
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onstop = null;
    this.onerror = null;
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['browser-recorder-fallback'], { type: this.mimeType }) });
      this.onstop?.();
    });
  }
}

const originalGlobals = {
  VideoEncoder: globalThis.VideoEncoder,
  VideoFrame: globalThis.VideoFrame,
  EncodedVideoChunk: globalThis.EncodedVideoChunk,
  MediaRecorder: globalThis.MediaRecorder,
  document: globalThis.document,
};

globalThis.VideoEncoder = MockVideoEncoder;
globalThis.VideoFrame = MockVideoFrame;
globalThis.EncodedVideoChunk = MockEncodedVideoChunk;
globalThis.MediaRecorder = undefined;
globalThis.document = {
  createElement() {
    return {
      width: 0,
      height: 0,
      getContext() {
        return {
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
          putImageData() {},
          drawImage() {},
        };
      },
      captureStream() {
        return { getTracks: () => [{ stop() {} }] };
      },
    };
  },
};

const server = await createServer({
  configFile: 'vite.config.ts',
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

try {
  const { exportVideo, hevcChunkToMp4, probeEncoders, videoFileName } = await server.ssrLoadModule('/src/viewer/videoExport.ts');
  const config = makeHvcC();
  const identifiedName = videoFileName('Patient_123_CT_Chest', 5, 'mp4');
  assert.ok(identifiedName.includes('Patient_123_CT_Chest'), 'non-anonymized exports keep the requested base name');
  const anonymizedName = videoFileName('Patient_123_CT_Chest', 5, 'mp4', true);
  assert.match(anonymizedName, /^anonymized_video_5fps_.*\.mp4$/);
  assert.ok(!anonymizedName.includes('Patient_123'), 'anonymized exports do not expose patient identifiers in the filename');

  const converted = hevcChunkToMp4(annexBFrame(), config);
  const expectedSample = [0, 0, 0, 3, 0x26, 0x01, 0xdd];
  assert.deepEqual([...converted], expectedSample, 'Annex-B parameter sets are removed and slice NALs are length-prefixed');
  const lengthPrefixed = new Uint8Array([
    0, 0, 0, 3, 0x40, 0x01, 0xaa,
    0, 0, 0, 3, 0x42, 0x01, 0xbb,
    0, 0, 0, 3, 0x44, 0x01, 0xcc,
    0, 0, 0, 3, 0x26, 0x01, 0xdd,
  ]);
  assert.deepEqual([...hevcChunkToMp4(lengthPrefixed, config)], expectedSample, 'length-prefixed HEVC also excludes in-band parameter sets for hvc1');
  const hev1Sample = hevcChunkToMp4(annexBFrame(), config, 'hev1');
  assert.ok(hev1Sample.includes(0x40) && hev1Sample.includes(0x42) && hev1Sample.includes(0x44), 'hev1 retains in-band parameter sets');

  encoderMode = 'hev1-only';
  requests.length = 0;
  const hev1Support = await probeEncoders();
  assert.equal(hev1Support.h265?.codec, 'hev1.1.6.L93.B0');
  assert.ok(requests.some((request) => request.codec.startsWith('hev1')), 'WebCodecs probes hev1 when hvc1 is unavailable');
  const hev1Result = await exportVideo({
    format: 'mp4-h265',
    fps: 12,
    quality: 75,
    maxDim: 512,
    count: 1,
    getSource: async () => ({ w: 640, h: 480, imageData: { width: 640, height: 480 } }),
    onProgress() {},
    shouldAbort: () => false,
  });
  const hev1Mp4 = Buffer.from(await hev1Result.blob.arrayBuffer());
  assert.equal(hev1Result.method, 'H.265 · WebCodecs');
  assert.ok(hev1Mp4.includes(Buffer.from('hev1')), 'hev1-only encoder output gets a matching hev1 MP4 sample entry');
  assert.ok(!hev1Mp4.includes(Buffer.from('hvc1')), 'the MP4 must not advertise an hvc1 sample entry for hev1 output');
  assert.ok(hev1Mp4.includes(Buffer.from([0, 0, 0, 3, 0x40, 0x01, 0xaa])), 'hev1 MP4 keeps permitted in-band parameter sets');

  encoderMode = 'valid';
  requests.length = 0;
  configuredVideoCodec = null;
  const options = {
    format: 'mp4-h265',
    fps: 12,
    quality: 75,
    maxDim: 512,
    count: 2,
    getSource: async () => ({ w: 640, h: 480, imageData: { width: 640, height: 480 } }),
    onProgress() {},
    shouldAbort: () => false,
  };
  const result = await exportVideo(options);
  assert.equal(result.ext, 'mp4');
  assert.equal(result.method, 'H.265 · WebCodecs');
  assert.equal(configuredVideoCodec, 'hvc1.1.6.L93.B0');
  assert.ok(requests.some((request) => request.width === 512 && request.height === 384 && request.framerate === 12), 'export re-probes support at the actual output dimensions and frame rate');
  const mp4 = Buffer.from(await result.blob.arrayBuffer());
  assert.ok(mp4.includes(Buffer.from('hvc1')), 'MP4 uses the hvc1 sample entry');
  assert.ok(mp4.includes(Buffer.from('hvcC')), 'MP4 contains the HEVC decoder configuration box');
  assert.ok(mp4.includes(Buffer.from([0, 0, 0, 3, 0x26, 0x01, 0xdd])), 'MP4 sample contains a length-prefixed HEVC slice');
  assert.ok(!mp4.includes(Buffer.from([0, 0, 0, 3, 0x40, 0x01, 0xaa])), 'VPS is stored in hvcC rather than illegally in-band for hvc1');

  encoderMode = 'missing-hvcc';
  globalThis.MediaRecorder = MockMediaRecorder;
  const originalWarn = console.warn;
  console.warn = () => {};
  let fallback;
  try {
    fallback = await exportVideo(options);
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(fallback.ext, 'mp4');
  assert.equal(fallback.method, 'H.265 · MediaRecorder');
  assert.ok((await fallback.blob.text()).includes('browser-recorder-fallback'));

  console.log('PASS H.265 hvc1 probing, Annex-B normalization, MP4 muxing and MediaRecorder fallback');
} finally {
  await server.close();
  for (const [name, value] of Object.entries(originalGlobals)) {
    if (value === undefined) delete globalThis[name];
    else globalThis[name] = value;
  }
}
