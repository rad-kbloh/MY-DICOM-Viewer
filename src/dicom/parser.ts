import dicomParser from 'dicom-parser';
import type { DataSet } from 'dicom-parser';
import type { Instance, Meta, V3 } from './types';

let counter = 0;

const str = (ds: DataSet, tag: string): string => {
  try {
    return (ds.string(tag) ?? '').trim();
  } catch {
    return '';
  }
};
const nums = (ds: DataSet, tag: string): number[] =>
  str(ds, tag)
    .split('\\')
    .map((s) => parseFloat(s))
    .filter((n) => Number.isFinite(n));
const u16 = (ds: DataSet, tag: string, def = 0): number => {
  try {
    return ds.uint16(tag) ?? def;
  } catch {
    return def;
  }
};

export const formatPN = (s: string) =>
  s
    .split('=')[0]
    .replace(/\^+/g, ' ')
    .trim();
export const formatDA = (s: string) => {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(s);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : s;
};
export const formatTM = (s: string) => {
  const m = /^(\d{2})(\d{2})(\d{2})?/.exec(s);
  return m ? `${m[1]}:${m[2]}${m[3] ? ':' + m[3] : ''}` : s;
};

export function parseDicom(buffer: ArrayBuffer, fileName: string): Instance | null {
  const byteArray = new Uint8Array(buffer);
  let ds: DataSet;
  try {
    ds = dicomParser.parseDicom(byteArray);
  } catch {
    try {
      ds = dicomParser.parseDicom(byteArray, { TransferSyntaxUID: '1.2.840.10008.1.2' } as never);
    } catch {
      return null;
    }
  }
  const px = ds.elements.x7fe00010;
  if (!px) return null;
  const rows = u16(ds, 'x00280010');
  const cols = u16(ds, 'x00280011');
  if (!rows || !cols) return null;

  const transferSyntax = str(ds, 'x00020010') || '1.2.840.10008.1.2';
  const samples = u16(ds, 'x00280002', 1);
  const bitsAllocated = u16(ds, 'x00280100', 16);
  const bitsStored = u16(ds, 'x00280101', bitsAllocated);
  const modality = str(ds, 'x00080060');

  const wc = nums(ds, 'x00281050');
  const ww = nums(ds, 'x00281051');
  const windows = wc
    .map((c, i) => ({ wc: c, ww: ww[i] ?? ww[0] ?? 0 }))
    .filter((w) => w.ww > 0);

  let spacing = nums(ds, 'x00280030');
  let spacingSource: Instance['spacingSource'] = null;
  if (spacing.length >= 2 && spacing[0] > 0 && spacing[1] > 0) spacingSource = 'pixel';
  else {
    spacing = nums(ds, 'x00181164');
    if (spacing.length >= 2 && spacing[0] > 0 && spacing[1] > 0) spacingSource = 'imager';
  }
  const pos = nums(ds, 'x00200032');
  const ori = nums(ds, 'x00200037');
  const slope = nums(ds, 'x00281053')[0];
  const intercept = nums(ds, 'x00281052')[0];
  const rescaleType = str(ds, 'x00281054');
  const unit = modality === 'CT' ? 'HU' : rescaleType && rescaleType !== 'US' ? rescaleType : '';
  const sliceLoc = nums(ds, 'x00201041');
  const thick = nums(ds, 'x00180050');

  const meta: Meta = {
    patientName: formatPN(str(ds, 'x00100010')),
    patientId: str(ds, 'x00100020'),
    birthDate: formatDA(str(ds, 'x00100030')),
    sex: str(ds, 'x00100040'),
    age: str(ds, 'x00101010'),
    studyDate: formatDA(str(ds, 'x00080020')),
    studyTime: formatTM(str(ds, 'x00080030')),
    studyDescription: str(ds, 'x00081030'),
    seriesDescription: str(ds, 'x0008103e'),
    institution: str(ds, 'x00080080'),
    modality,
    bodyPart: str(ds, 'x00180015'),
    protocol: str(ds, 'x00181030'),
    manufacturer: str(ds, 'x00080070'),
    model: str(ds, 'x00081090'),
    accession: str(ds, 'x00080050'),
    kvp: str(ds, 'x00180060'),
    mA: str(ds, 'x00181151'),
    exposure: str(ds, 'x00181152'),
    tr: str(ds, 'x00180080'),
    te: str(ds, 'x00180081'),
    kernel: str(ds, 'x00181210'),
    patientPosition: str(ds, 'x00185100'),
    studyId: str(ds, 'x00200010'),
    acquisitionTime: formatTM(str(ds, 'x00080032')),
    seriesNumber: str(ds, 'x00200011'),
  };

  return {
    id: `i${++counter}`,
    fileName,
    dataSet: ds,
    byteArray: ds.byteArray as Uint8Array,
    transferSyntax,
    sopUid: str(ds, 'x00080018') || `local-${counter}`,
    sopClass: str(ds, 'x00080016'),
    seriesUid: str(ds, 'x0020000e') || 'unknown-series',
    studyUid: str(ds, 'x0020000d') || 'unknown-study',
    frameOfReference: str(ds, 'x00200052'),
    instanceNumber: parseInt(str(ds, 'x00200013'), 10) || 0,
    rows,
    cols,
    samples,
    bitsAllocated,
    bitsStored,
    highBit: u16(ds, 'x00280102', bitsStored - 1),
    pixelRepresentation: u16(ds, 'x00280103', 0),
    planar: u16(ds, 'x00280006', 0),
    photometric: str(ds, 'x00280004') || 'MONOCHROME2',
    numFrames: Math.max(1, parseInt(str(ds, 'x00280008'), 10) || 1),
    slope: slope && Number.isFinite(slope) ? slope : 1,
    intercept: Number.isFinite(intercept) ? intercept : 0,
    windows,
    pixelSpacing: spacingSource ? [spacing[0], spacing[1]] : null,
    spacingSource,
    position: pos.length >= 3 ? ([pos[0], pos[1], pos[2]] as V3) : null,
    orientation:
      ori.length >= 6
        ? [
            [ori[0], ori[1], ori[2]],
            [ori[3], ori[4], ori[5]],
          ]
        : null,
    sliceLocation: sliceLoc.length ? sliceLoc[0] : null,
    sliceThickness: thick.length ? thick[0] : null,
    unit,
    meta,
  };
}
