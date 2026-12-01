import type { ImageRef, Instance, Series, Study } from './types';
import { cross, dot, norm3 } from '../viewer/math';

export function sortImages(images: ImageRef[]): ImageRef[] {
  const first = images[0]?.inst;
  const geometric =
    first &&
    images.every((i) => i.inst.position && i.inst.orientation) &&
    new Set(images.map((i) => (i.inst.position as number[]).join(','))).size > 1;
  if (geometric && first.orientation) {
    const n = norm3(cross(first.orientation[0], first.orientation[1]));
    return [...images].sort((a, b) => {
      const da = dot(a.inst.position!, n);
      const db = dot(b.inst.position!, n);
      if (Math.abs(da - db) > 1e-3) return da - db;
      return a.inst.instanceNumber - b.inst.instanceNumber || a.frame - b.frame;
    });
  }
  return [...images].sort(
    (a, b) =>
      a.inst.instanceNumber - b.inst.instanceNumber ||
      a.frame - b.frame ||
      a.inst.fileName.localeCompare(b.inst.fileName, undefined, { numeric: true })
  );
}

/** Merge instances into the study list (immutably). Returns the new list and the UIDs of touched series. */
export function addInstances(
  studies: Study[],
  instances: Instance[]
): { studies: Study[]; added: number; newSeries: string[] } {
  const map = new Map<string, Study>(studies.map((s) => [s.uid, { ...s, series: [...s.series] }]));
  // sop-based duplicate detector
  const sops = new Set<string>();
  for (const s of studies) for (const se of s.series) for (const im of se.images) sops.add(im.inst.sopUid + ':' + im.frame);

  let added = 0;
  const touched = new Set<string>();
  const newSeries: string[] = [];
  for (const inst of instances) {
    let study = map.get(inst.studyUid);
    if (!study) {
      study = {
        uid: inst.studyUid,
        patientName: inst.meta.patientName,
        patientId: inst.meta.patientId,
        birthDate: inst.meta.birthDate,
        sex: inst.meta.sex,
        date: inst.meta.studyDate,
        time: inst.meta.studyTime,
        description: inst.meta.studyDescription,
        accession: inst.meta.accession,
        series: [],
      };
      map.set(inst.studyUid, study);
    }
    let si = study.series.findIndex((s) => s.uid === inst.seriesUid);
    if (si < 0) {
      study.series.push({
        uid: inst.seriesUid,
        studyUid: inst.studyUid,
        number: parseInt(inst.meta.seriesNumber, 10) || 0,
        modality: inst.meta.modality,
        description: inst.meta.seriesDescription,
        images: [],
        frameOfReference: inst.frameOfReference,
      });
      si = study.series.length - 1;
      newSeries.push(inst.seriesUid);
    }
    const series: Series = study.series[si];
    if (!touched.has(series.uid)) {
      study.series[si] = { ...series, images: [...series.images] };
      touched.add(series.uid);
    }
    const target = study.series[si];
    for (let f = 0; f < inst.numFrames; f++) {
      const dupKey = inst.sopUid + ':' + f;
      if (sops.has(dupKey)) continue;
      sops.add(dupKey);
      target.images.push({ inst, frame: f, key: `${inst.id}:${f}` });
      added++;
    }
  }
  const out: Study[] = [];
  for (const st of map.values()) {
    const series = st.series.map((se) => (touched.has(se.uid) ? { ...se, images: sortImages(se.images) } : se));
    series.sort((a, b) => a.number - b.number);
    out.push({ ...st, series });
  }
  out.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return { studies: out, added, newSeries };
}

export function findSeries(studies: Study[], uid: string | null): Series | null {
  if (!uid) return null;
  for (const st of studies) for (const se of st.series) if (se.uid === uid) return se;
  return null;
}

export function findStudy(studies: Study[], uid: string): Study | null {
  return studies.find((s) => s.uid === uid) ?? null;
}
