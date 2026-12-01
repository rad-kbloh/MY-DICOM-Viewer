import type { DataSet } from 'dicom-parser';

export type V3 = [number, number, number];

export type PixelArray =
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

/** A decoded image frame ready for windowing. */
export interface Frame {
  rows: number;
  cols: number;
  /** 1 = grayscale (stored values), 3 = interleaved RGB (8 bit) */
  samples: 1 | 3;
  data: PixelArray;
  /** range of stored values (grayscale only) */
  min: number;
  max: number;
  slope: number;
  intercept: number;
  /** MONOCHROME1 */
  invert: boolean;
}

export interface WindowLevel {
  wc: number;
  ww: number;
}

export type Meta = Record<string, string>;

export interface Instance {
  id: string;
  fileName: string;
  dataSet: DataSet;
  byteArray: Uint8Array;
  transferSyntax: string;
  sopUid: string;
  sopClass: string;
  seriesUid: string;
  studyUid: string;
  frameOfReference: string;
  instanceNumber: number;
  rows: number;
  cols: number;
  samples: number;
  bitsAllocated: number;
  bitsStored: number;
  highBit: number;
  pixelRepresentation: number;
  planar: number;
  photometric: string;
  numFrames: number;
  slope: number;
  intercept: number;
  windows: WindowLevel[];
  /** [row spacing (mm between rows), column spacing (mm between columns)] */
  pixelSpacing: [number, number] | null;
  spacingSource: 'pixel' | 'imager' | null;
  position: V3 | null;
  /** [row direction cosines, column direction cosines] */
  orientation: [V3, V3] | null;
  sliceLocation: number | null;
  sliceThickness: number | null;
  unit: string;
  meta: Meta;
}

export interface ImageRef {
  inst: Instance;
  frame: number;
  key: string;
}

export interface Series {
  uid: string;
  studyUid: string;
  number: number;
  modality: string;
  description: string;
  images: ImageRef[];
  frameOfReference: string;
}

export interface Study {
  uid: string;
  patientName: string;
  patientId: string;
  birthDate: string;
  sex: string;
  date: string;
  time: string;
  description: string;
  accession: string;
  series: Series[];
}
