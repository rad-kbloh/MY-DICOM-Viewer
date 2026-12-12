import { useStore } from './store';
import { findSeries } from '../dicom/library';
import { cursorIndex, planeDims } from '../viewer/volume';
import { getViewportCanvas } from '../components/Viewport';
import { normalizeBase, stowSend } from '../dicom/dicomweb';

/** Hooks assigned by <App/> so that the toolbar / keyboard can trigger the hidden file inputs */
export const fileActions: { openFiles: () => void; openFolder: () => void } = {
  openFiles: () => undefined,
  openFolder: () => undefined,
};

export function stackInfo(id: string): { count: number; index: number } {
  const s = useStore.getState();
  const vp = s.viewports[id];
  if (!vp) return { count: 0, index: 0 };
  if (vp.mprPlane) {
    if (!s.mpr?.volume) return { count: 0, index: 0 };
    return { count: planeDims(s.mpr.volume, vp.mprPlane).count, index: cursorIndex(vp.mprPlane, s.mpr.cursor) };
  }
  return { count: findSeries(s.studies, vp.seriesUid)?.images.length ?? 0, index: vp.index };
}

export function cineStep() {
  const s = useStore.getState();
  const id = s.activeId;
  const { count, index } = stackInfo(id);
  if (count < 2) {
    s.setCine({ playing: false });
    return;
  }
  if (s.cine.mode === 'loop') {
    s.setIndex(id, (index + 1) % count);
    return;
  }
  let dir = s.cine.dir;
  let next = index + dir;
  if (next < 0 || next >= count) {
    dir = (dir === 1 ? -1 : 1) as 1 | -1;
    next = index + dir;
    s.setCine({ dir });
  }
  s.setIndex(id, next);
}

export function currentImageKey(id: string): string | null {
  const s = useStore.getState();
  const vp = s.viewports[id];
  if (!vp) return null;
  if (vp.mprPlane) {
    if (!s.mpr?.volume) return null;
    return `mpr:${s.mpr.volume.seriesUid}:${vp.mprPlane}:${cursorIndex(vp.mprPlane, s.mpr.cursor)}`;
  }
  const se = findSeries(s.studies, vp.seriesUid);
  return se?.images[vp.index]?.key ?? null;
}

export function deleteSelected() {
  const s = useStore.getState();
  if (s.selected) s.removeAnn(s.selected.key, s.selected.id);
}

export function clearImageAnnotations() {
  const s = useStore.getState();
  const key = currentImageKey(s.activeId);
  if (key) s.clearAnns(key);
}

export function download(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** Send every object of a study to a DICOMweb server (STOW-RS). */
export async function sendStudy(studyUid: string) {
  const s = useStore.getState();
  const study = s.studies.find((x) => x.uid === studyUid);
  if (!study) return s.toast('Nothing to send', 'error');
  const cfg = s.settings.dicomweb;
  if (!normalizeBase(cfg.baseUrl)) {
    s.openDialog('query');
    return s.toast('Enter the DICOMweb server address first', 'info');
  }
  const files: { name: string; bytes: Uint8Array }[] = [];
  const seen = new Set<string>();
  for (const se of study.series) {
    for (const im of se.images) {
      if (seen.has(im.inst.sopUid)) continue;
      seen.add(im.inst.sopUid);
      files.push({ name: im.inst.fileName || `${im.inst.sopUid}.dcm`, bytes: im.inst.byteArray });
    }
  }
  if (!files.length) return s.toast('This study has no objects to send', 'error');
  s.setBusy({ text: `Sending ${files.length} object(s)…`, progress: 0 });
  try {
    const r = await stowSend(cfg, files, (d, t) => useStore.getState().setBusy({ text: `Sending ${files.length} object(s)…`, progress: t ? d / t : 0 }));
    s.toast(`Sent ${r.sent} object(s) to ${normalizeBase(cfg.baseUrl)}`, 'success');
  } catch (e) {
    s.toast((e as Error).message, 'error');
  } finally {
    useStore.getState().setBusy(null);
  }
}

export async function exportViewport(kind: 'png' | 'jpeg' | 'clipboard') {
  const s = useStore.getState();
  const canvas = getViewportCanvas(s.activeId);
  if (!canvas) return s.toast('Nothing to export', 'error');
  const mime = kind === 'jpeg' ? 'image/jpeg' : 'image/png';
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, mime, 0.95));
  if (!blob) return s.toast('Export failed', 'error');
  if (kind === 'clipboard') {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      s.toast('Image copied to clipboard', 'success');
    } catch {
      s.toast('Clipboard access was denied by the browser', 'error');
    }
    return;
  }
  download(blob, `dicom-export-${Date.now()}.${kind === 'jpeg' ? 'jpg' : 'png'}`);
}
