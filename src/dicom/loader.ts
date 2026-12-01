import { parseDicom } from './parser';
import type { Instance } from './types';
import { generateDemoStudy } from './phantom';
import { useStore } from '../state/store';

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** Read, parse and ingest a list of files. */
export async function loadFiles(files: File[]): Promise<void> {
  const st = useStore.getState();
  if (!files.length) return;
  // skip obvious non-DICOM files
  const candidates = files.filter((f) => !/\.(txt|json|xml|html?|png|jpe?g|gif|pdf|zip|md|csv|ini|log|exe|dll|db)$/i.test(f.name) && f.name !== 'DICOMDIR');
  st.setBusy({ text: `Reading ${candidates.length} file(s)…`, progress: 0 });
  const instances: Instance[] = [];
  let failed = 0;
  for (let i = 0; i < candidates.length; i++) {
    try {
      const buf = await candidates[i].arrayBuffer();
      const inst = parseDicom(buf, candidates[i].name);
      if (inst) instances.push(inst);
      else failed++;
    } catch {
      failed++;
    }
    if (i % 10 === 9 || i === candidates.length - 1) {
      useStore.getState().setBusy({ text: `Reading ${candidates.length} file(s)…`, progress: (i + 1) / candidates.length });
      await tick();
    }
  }
  const s = useStore.getState();
  s.setBusy(null);
  if (!instances.length) {
    s.toast('No readable DICOM images found in the selected files', 'error');
    return;
  }
  const r = s.ingest(instances);
  s.toast(`Loaded ${r.added} image(s)${failed ? ` — ${failed} file(s) skipped` : ''}`, 'success');
}

export async function loadDemo(): Promise<void> {
  const s = useStore.getState();
  s.setBusy({ text: 'Generating sample study…', progress: 0 });
  try {
    const insts = await generateDemoStudy((p, label) => useStore.getState().setBusy({ text: label, progress: p }));
    const st = useStore.getState();
    if (st.layout.rows * st.layout.cols < 2 && st.studies.length === 0) st.setLayout(1, 2);
    useStore.getState().ingest(insts);
    useStore.getState().toast('Sample study loaded (synthetic CT chest phantom)', 'success');
  } catch (e) {
    useStore.getState().toast(`Failed to create sample: ${(e as Error).message}`, 'error');
  } finally {
    useStore.getState().setBusy(null);
  }
}

// -------- drag & drop with directory traversal --------

async function readEntry(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    out.push(file);
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await readEntry(e, out);
    }
  }
}

export async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const out: File[] = [];
  const entries: FileSystemEntry[] = [];
  for (const item of Array.from(dt.items ?? [])) {
    const e = item.webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  if (entries.length) {
    for (const e of entries) await readEntry(e, out);
    return out;
  }
  return Array.from(dt.files);
}
