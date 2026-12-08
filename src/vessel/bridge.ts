/**
 * Bridge to the existing WebDICOM viewer.
 *
 * This is the *only* file that imports from the viewer's `state/` and `viewer/` trees.
 * It reads the MPR volume that the viewer already builds (no modification of the viewer
 * code) and returns a plain `VVol` snapshot that the vessel module owns.
 */
import { useStore } from '../state/store';
import { connectDefaultSeries, connectViewerStore } from './session';
import { findSeries } from '../dicom/library';
import type { Study, Series, Instance } from '../dicom/types';
import type { PatientMeta, VVol } from './types';
import { fromViewerVolume } from './segmentation';

export interface SeriesOption {
  study: Study;
  series: Series;
  /** display label for the picker */
  label: string;
  /** 'CT' | 'MR' | other */
  modality: string;
  /** number of slices, for the picker */
  slices: number;
  /** true for any series that can be reconstructed into a volume */
  supported: boolean;
}

/** every series in the loaded studies that could serve as a vessel source */
export function listSeries(): SeriesOption[] {
  const studies = useStore.getState().studies;
  const out: SeriesOption[] = [];
  for (const study of studies) {
    for (const series of study.series) {
      const inst = series.images[0]?.inst;
      const supported = !!inst && series.images.length >= 3 && !!inst.orientation && !!inst.position && inst.samples === 1 && !!inst.pixelSpacing;
      out.push({
        study,
        series,
        label: `${series.description || `Series ${series.number}`} · ${series.modality} · ${series.images.length} img`,
        modality: series.modality,
        slices: series.images.length,
        supported,
      });
    }
  }
  // CT first, then series with more slices
  out.sort((a, b) => (a.modality === 'CT' ? 0 : 1) - (b.modality === 'CT' ? 0 : 1) || b.slices - a.slices);
  return out;
}

/** best default series for a vessel examination */
export function defaultSeries(): SeriesOption | null {
  const all = listSeries().filter((s) => s.supported);
  return all.find((s) => s.modality === 'CT') ?? all[0] ?? null;
}

export function seriesByUid(uid: string | null): SeriesOption | null {
  if (!uid) return null;
  return listSeries().find((s) => s.series.uid === uid) ?? null;
}

export function patientMetaOf(series: Series, study: Study): PatientMeta {
  const meta = (series.images[0]?.inst.meta ?? {}) as Instance['meta'];
  return {
    name: meta.patientName || study.patientName || '',
    id: meta.patientId || study.patientId || '',
    birthDate: meta.birthDate || study.birthDate || '',
    sex: meta.sex || study.sex || '',
    studyDate: meta.studyDate || study.date || '',
    accession: meta.accession || study.accession || '',
    studyDesc: meta.studyDescription || study.description || '',
    seriesDesc: meta.seriesDescription || series.description || '',
    institution: meta.institution || '',
  };
}

/**
 * Build a `VVol` for the vessel module from a viewer series. The viewer's volume
 * builder decodes all frames, handles scaling and reuses the MPR cache — the vessel
 * module never re-implements DICOM decoding.
 */
export async function loadVVol(seriesUid: string, onProgress: (p: number) => void): Promise<VVol> {
  const st = useStore.getState();
  const found = findSeries(st.studies, seriesUid);
  if (!found) throw new Error('Series not found — load a study first.');
  const study = st.studies.find((x) => x.series.some((s) => s.uid === seriesUid));
  if (!study) throw new Error('Study not found.');
  if (found.images.length < 3) throw new Error('At least 3 slices are needed to reconstruct a volume.');
  const first = found.images[0].inst;
  if (!first.orientation || !first.position) throw new Error('The series has no image position / orientation — it cannot be reconstructed in 3D.');
  if (first.samples !== 1) throw new Error('Only grayscale series can be analysed.');

  // dynamic import keeps the vessel module decoupled at build time as well
  const { getVolume } = await import('../viewer/volume');
  const vol = await getVolume(found, onProgress);
  return fromViewerVolume(vol, {
    patient: patientMetaOf(found, study),
    modality: found.modality || first.meta?.modality || 'CT',
  });
}

/** is the current active viewport showing a series we can analyse? */
export function activeSeriesUid(): string | null {
  const st = useStore.getState();
  const vp = st.viewports[st.activeId];
  if (vp?.seriesUid) return vp.seriesUid;
  for (const id of st.gridIds) {
    const v = st.viewports[id];
    if (v?.seriesUid) return v.seriesUid;
  }
  return null;
}

/** toast through the viewer's own toast system (visual consistency, no UI duplication) */
export function toast(text: string, kind: 'info' | 'error' | 'success' = 'info') {
  try {
    useStore.getState().toast(text, kind);
  } catch {
    /* the store is always available, but never let a toast break the workflow */
  }
}

// hand the viewer's store to the vessel session so it can stand MPR / VRT down when
// the vessel workspace opens (read-only access, no study state is taken from here)
connectViewerStore(useStore);
connectDefaultSeries(() => {
  const s = useStore.getState();
  const uid = s.viewports[s.activeId]?.seriesUid;
  return uid ?? defaultSeries()?.series.uid ?? null;
});
