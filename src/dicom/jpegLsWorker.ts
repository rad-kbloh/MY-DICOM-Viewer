/**
 * Prototype: decode JPEG-LS frames (CharLS WASM) off the main thread.
 * Request:  { id, bytes: ArrayBuffer (transferred), bitsAllocated, pixelRepresentation }
 * Response: { id, data: ArrayBuffer (transferred), samples, rows, cols } or { id, error }
 */
import { getCharLS } from './charls';

interface Request {
  id: number;
  bytes: ArrayBuffer;
  bitsAllocated: number;
  pixelRepresentation: number;
  rows: number;
  cols: number;
}

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

ctx.onmessage = async (event) => {
  const req = event.data;
  try {
    const mod = await getCharLS();
    const decoder = new mod.JpegLSDecoder();
    try {
      const bytes = new Uint8Array(req.bytes);
      const source = decoder.getEncodedBuffer(bytes.length);
      source.set(bytes);
      decoder.decode();
      const info = decoder.getFrameInfo();
      if (info.width !== req.cols || info.height !== req.rows) throw new Error('JPEG-LS frame dimensions do not match');
      const decoded = decoder.getDecodedBuffer().slice();
      const expected = info.width * info.height * info.componentCount * (req.bitsAllocated / 8);
      if (decoded.byteLength < expected) throw new Error('JPEG-LS decoder returned a truncated pixel buffer');
      ctx.postMessage({ id: req.id, data: decoded.buffer, samples: info.componentCount, rows: info.height, cols: info.width }, [decoded.buffer]);
    } finally {
      decoder.delete();
    }
  } catch (e) {
    ctx.postMessage({ id: req.id, error: (e as Error).message });
  }
};

export {};
