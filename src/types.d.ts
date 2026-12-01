declare module 'jpeg-lossless-decoder-js' {
  export class Decoder {
    constructor(buffer?: ArrayBuffer | null, numBytes?: number);
    decode(buffer?: ArrayBuffer, offset?: number, length?: number, numBytes?: number): Uint8Array | Uint16Array;
  }
}

declare module '@cornerstonejs/codec-openjpeg/decode' {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const factory: (opts?: any) => Promise<any>;
  export default factory;
}
