/** Shared browser/WASM bridge for CharLS JPEG-LS encoding and decoding. */

export interface CharLSFrameInfo {
  width: number;
  height: number;
  bitsPerSample: number;
  componentCount: number;
}

export interface CharLSEncoder {
  getDecodedBuffer(frameInfo: CharLSFrameInfo): Uint8Array;
  getEncodedBuffer(): Uint8Array;
  setInterleaveMode(mode: number): void;
  setNearLossless(value: number): void;
  encode(): void;
  delete(): void;
}

export interface CharLSDecoder {
  getEncodedBuffer(size: number): Uint8Array;
  getDecodedBuffer(): Uint8Array;
  getFrameInfo(): CharLSFrameInfo;
  getInterleaveMode(): number;
  decode(): void;
  delete(): void;
}

export interface CharLSModule {
  JpegLSEncoder: new () => CharLSEncoder;
  JpegLSDecoder: new () => CharLSDecoder;
}

let charlsPromise: Promise<CharLSModule> | null = null;

async function loadCharLS(): Promise<CharLSModule> {
  const [{ default: createModule }, { default: wasmUrl }] = await Promise.all([
    import('@cornerstonejs/codec-charls'),
    import('@cornerstonejs/codec-charls/wasm?url&inline'),
  ]);
  const response = await fetch(wasmUrl);
  if (!response.ok) throw new Error(`Unable to load the JPEG-LS encoder (${response.status})`);
  const wasmBinary = await response.arrayBuffer();
  return createModule({ wasmBinary }) as Promise<CharLSModule>;
}

/** Load the encoder module once and keep it available for subsequent frames. */
export function getCharLS(): Promise<CharLSModule> {
  if (!charlsPromise) {
    charlsPromise = loadCharLS();
    charlsPromise.catch(() => {
      charlsPromise = null;
    });
  }
  return charlsPromise;
}
