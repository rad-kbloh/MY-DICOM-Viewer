import type { Series, Study } from './types';
import { findSeries } from './library';
import { makeDicomZip } from './export';
import { newUid, writeDicomFile } from './writer';
import { planeDims, planeGeom, sliceFrame, type Plane, type Volume } from '../viewer/volume';

const CT_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.2';
const MR_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.4';
const PET_IMAGE_STORAGE = '1.2.840.10008.5.1.4.1.1.128';
const EXPLICIT_LE = '1.2.840.10008.1.2.1';
const pad = (n: number) => Math.max(1, Math.min(65535, Math.round(n)));
const ds = (n: number) => Number.isFinite(n) ? Number(n.toFixed(6)).toString() : '0';

function elementsForImage(args: {
  study: Study;
  source: Series;
  volume: Volume;
  plane: Plane;
  index: number;
  seriesUid: string;
  sopUid: string;
  studyUid: string;
  frameUid: string;
  anonymize: boolean;
}) {
  const { study, source, volume, plane, index, seriesUid, sopUid, studyUid, frameUid, anonymize } = args;
  const dims = planeDims(volume, plane);
  const geom = planeGeom(volume, plane, index);
  const frame = sliceFrame(volume, plane, index, { n: 1, mode: 'avg' });
  const pixels = new Int16Array(frame.data.length);
  for (let i = 0; i < frame.data.length; i++) pixels[i] = Math.max(-32768, Math.min(32767, Math.round(frame.data[i])));
  const pixelBytes = new Uint8Array(pixels.buffer);
  const modality = source.modality.toUpperCase();
  const sopClass = modality === 'MR' ? MR_IMAGE_STORAGE : modality === 'PT' ? PET_IMAGE_STORAGE : CT_IMAGE_STORAGE;
  const meta = source.images[0]?.inst.meta;
  const vm = String.fromCharCode(92);
  const orientation = [...geom.c, ...geom.r].map(ds).join(vm);
  const position = geom.O.map(ds).join(vm);
  const now = new Date();
  const date = now.toISOString().slice(0, 10).replace(/-/g, '');
  const time = now.toISOString().slice(11, 19).replace(/:/g, '');
  return writeDicomFile(sopClass, sopUid, EXPLICIT_LE, [
    { tag: 0x00080005, vr: 'CS', value: 'ISO_IR 192' },
    { tag: 0x00080008, vr: 'CS', value: `DERIVED${vm}SECONDARY` },
    { tag: 0x00080016, vr: 'UI', value: sopClass },
    { tag: 0x00080018, vr: 'UI', value: sopUid },
    { tag: 0x00080020, vr: 'DA', value: anonymize ? date : (study.date || date) },
    { tag: 0x00080021, vr: 'DA', value: date },
    { tag: 0x00080023, vr: 'DA', value: date },
    { tag: 0x00080030, vr: 'TM', value: anonymize ? time : (study.time || time) },
    { tag: 0x00080031, vr: 'TM', value: time },
    { tag: 0x00080060, vr: 'CS', value: source.modality || 'OT' },
    { tag: 0x00080070, vr: 'LO', value: 'Web DICOM Viewer' },
    { tag: 0x0008103e, vr: 'LO', value: `Reformat ${plane}` },
    { tag: 0x00100010, vr: 'PN', value: anonymize ? 'ANONYMOUS' : (meta?.patientName || study.patientName || 'ANONYMOUS') },
    { tag: 0x00100020, vr: 'LO', value: anonymize ? 'ANONYMOUS' : (meta?.patientId || study.patientId || 'UNKNOWN') },
    { tag: 0x00100030, vr: 'DA', value: anonymize ? '' : (meta?.birthDate || study.birthDate || '') },
    { tag: 0x00100040, vr: 'CS', value: anonymize ? '' : (meta?.sex || study.sex || '') },
    { tag: 0x0020000d, vr: 'UI', value: studyUid },
    { tag: 0x0020000e, vr: 'UI', value: seriesUid },
    { tag: 0x00200010, vr: 'SH', value: anonymize ? '' : (meta?.studyId || '') },
    { tag: 0x00200011, vr: 'IS', value: String((source.number || 0) * 10 + (plane === 'axial' ? 1 : plane === 'coronal' ? 2 : 3)) },
    { tag: 0x00200013, vr: 'IS', value: String(index + 1) },
    { tag: 0x00200032, vr: 'DS', value: position },
    { tag: 0x00200037, vr: 'DS', value: orientation },
    { tag: 0x00200052, vr: 'UI', value: frameUid },
    { tag: 0x00201041, vr: 'DS', value: ds(index * (plane === 'axial' ? volume.sz : plane === 'coronal' ? volume.sy : volume.sx)) },
    { tag: 0x00280002, vr: 'US', value: 1 },
    { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
    { tag: 0x00280010, vr: 'US', value: pad(dims.rows) },
    { tag: 0x00280011, vr: 'US', value: pad(dims.cols) },
    { tag: 0x00280030, vr: 'DS', value: `${ds(geom.sy)}${vm}${ds(geom.sx)}` },
    { tag: 0x00280100, vr: 'US', value: 16 },
    { tag: 0x00280101, vr: 'US', value: 16 },
    { tag: 0x00280102, vr: 'US', value: 15 },
    { tag: 0x00280103, vr: 'US', value: 1 },
    { tag: 0x00281052, vr: 'DS', value: '0' },
    { tag: 0x00281053, vr: 'DS', value: '1' },
    { tag: 0x7fe00010, vr: 'OW', value: pixelBytes },
  ]);
}

/** Export all three orthogonal reformats as separate, geometrically consistent DICOM series in a ZIP. */
export async function exportReformatDicom(
  studies: Study[],
  volume: Volume,
  onProgress: (done: number, total: number) => void = () => undefined,
  selectedPlanes: Plane[] = ['axial', 'coronal', 'sagittal'],
  anonymize = false,
  shouldAbort: () => boolean = () => false,
): Promise<Blob> {
  const source = findSeries(studies, volume.seriesUid);
  const study = studies.find((item) => item.uid === source?.studyUid);
  if (!source || !study) throw new Error('The source study is no longer available');
  if (!source.images.length) throw new Error('The source series has no images');
  if (!['CT', 'MR', 'PT'].includes(source.modality.toUpperCase())) {
    throw new Error(`DICOM reformat export is not available for ${source.modality || 'this'} modality yet.`);
  }
  const files: Array<{ name: string; bytes: Uint8Array }> = [];
  const exportStudyUid = anonymize ? newUid() : study.uid;
  const exportFrameUid = anonymize && volume.frameOfRef ? newUid() : volume.frameOfRef;
  const uniquePlanes = [...new Set(selectedPlanes)];
  if (!uniquePlanes.length || uniquePlanes.some((plane) => !['axial', 'coronal', 'sagittal'].includes(plane))) {
    throw new Error('Select at least one valid reformat plane to export.');
  }
  const total = uniquePlanes.reduce((sum, plane) => sum + planeDims(volume, plane).count, 0);
  let done = 0;
  for (const plane of uniquePlanes) {
    const seriesUid = newUid();
    const count = planeDims(volume, plane).count;
    for (let index = 0; index < count; index++) {
      if (shouldAbort()) throw new DOMException('DICOM export cancelled', 'AbortError');
      const file = elementsForImage({ study, source, volume, plane, index, seriesUid, sopUid: newUid(), studyUid: exportStudyUid, frameUid: exportFrameUid, anonymize });
      files.push({ name: `${plane}/image-${String(index + 1).padStart(5, '0')}.dcm`, bytes: new Uint8Array(file) });
      onProgress(++done, total);
      if (done % 8 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }
  if (shouldAbort()) throw new DOMException('DICOM export cancelled', 'AbortError');
  return makeDicomZip(files);
}
