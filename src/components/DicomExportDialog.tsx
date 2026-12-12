import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, FileText } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries, findStudy } from '../dicom/library';
import { dicomArchiveFileName, DicomExportAborted, exportDicomArchive } from '../dicom/export';
import type { DicomExportCompression, DicomExportProgress } from '../dicom/export';
import { exportReformatDicom } from '../dicom/reformatExport';
import { planeDims } from '../viewer/volume';
import { Btn, Dialog } from './ui';

type ExportScope = 'series' | 'study';

export default function DicomExportDialog() {
  const close = () => useStore.getState().openDialog(null);
  const studies = useStore((state) => state.studies);
  const activeId = useStore((state) => state.activeId);
  const viewport = useStore((state) => state.viewports[state.activeId]);
  const mpr = useStore((state) => state.mpr);
  const reformat = useStore((state) => state.reformat);
  const reformatActive = !!reformat && reformat.viewportId === activeId && reformat.status === 'ready' && !!reformat.volume;
  const activeSeriesUid = viewport?.mprPlane ? mpr?.seriesUid ?? null : viewport?.seriesUid ?? null;
  const series = findSeries(studies, activeSeriesUid);
  const study = series ? findStudy(studies, series.studyUid) : null;

  const [scope, setScope] = useState<ExportScope>('series');
  const [anonymize, setAnonymize] = useState(true);
  const [compression, setCompression] = useState<DicomExportCompression>('uncompressed');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<DicomExportProgress | null>(null);
  const abortRef = useRef(false);

  const seriesRefs = series?.images ?? [];
  const studyRefs = useMemo(() => study?.series.flatMap((item) => item.images) ?? [], [study]);
  const refs = scope === 'series' ? seriesRefs : studyRefs;
  const reformattedCount = reformatActive && reformat?.volume ? planeDims(reformat.volume, reformat.plane).count : 0;
  const frameCount = reformatActive && scope === 'series' ? reformattedCount : new Set(refs.map((ref) => ref.key)).size;
  const fileCount = reformatActive && scope === 'series' ? reformattedCount : new Set(refs.map((ref) => ref.inst.id)).size;
  const seriesCount = scope === 'series' ? (series ? 1 : 0) : study?.series.length ?? 0;
  const currentLabel = scope === 'series'
    ? reformatActive ? `Reformat ${reformat?.plane}` : series?.description || series?.modality || 'Current series'
    : study?.description || 'Current study';

  useEffect(() => {
    if (reformatActive) {
      setScope('series');
      setCompression('uncompressed');
    }
  }, [reformatActive]);

  const download = (blob: Blob, filename: string) => {
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 12_000);
  };

  const start = async () => {
    if (!refs.length || running) return;
    abortRef.current = false;
    setRunning(true);
    setProgress({ doneFiles: 0, totalFiles: fileCount, doneFrames: 0, totalFrames: frameCount });
    try {
      if (reformatActive && reformat?.volume) {
        const blob = await exportReformatDicom(
          studies,
          reformat.volume,
          (done, total) => setProgress({ doneFiles: done, totalFiles: total, doneFrames: done, totalFrames: total }),
          [reformat.plane],
          anonymize,
          () => abortRef.current,
        );
        download(blob, dicomArchiveFileName(`reformat_${reformat.plane}`, anonymize));
        const mb = (blob.size / 1048576).toFixed(2);
        useStore.getState().toast(`Saved ${reformattedCount} ${reformat.plane} DICOM image(s) · ${mb} MB ZIP`, 'success');
      } else {
        const result = await exportDicomArchive(
          refs,
          { compression, anonymize },
          setProgress,
          () => abortRef.current,
        );
        download(result.blob, dicomArchiveFileName(`${study?.patientName || 'patient'}_${currentLabel}`, anonymize));
        const mb = (result.blob.size / 1048576).toFixed(2);
        useStore.getState().toast(`Saved ${result.files} DICOM object(s) · ${result.frames} frame(s) · ${mb} MB ZIP`, 'success');
      }
      close();
    } catch (error) {
      if (!(error instanceof DicomExportAborted) && (error as Error).name !== 'AbortError') {
        useStore.getState().toast(`DICOM export failed: ${(error as Error).message}`, 'error');
      }
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const closeOrAbort = () => {
    if (running) abortRef.current = true;
    close();
  };

  const radioClass = 'accent-[#3d8bfd]';
  const optionClass = (active: boolean) => `flex cursor-pointer items-start gap-2 rounded-sm border px-2.5 py-2 ${active ? 'border-[#3d8bfd] bg-[#3d8bfd]/15' : 'border-[#4a5260] bg-[#363c46] hover:bg-[#414854]'}`;

  return (
    <Dialog
      title="Export series as DICOM"
      onClose={closeOrAbort}
      width={500}
      footer={
        <>
          <Btn onClick={closeOrAbort}>{running ? 'Cancel export' : 'Close'}</Btn>
          {!running && (
            <Btn primary onClick={() => void start()} disabled={!refs.length || !series || !study}>
              <span className="flex items-center gap-1.5"><Download size={13} /> Export ZIP</span>
            </Btn>
          )}
        </>
      }
    >
      {!series || !study ? (
        <div className="rounded border border-[#4a5260] bg-[#252a31] p-3 text-[12px] text-gray-400">Select a DICOM series before exporting.</div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-start gap-2 rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-1.5 text-[11.5px] text-gray-400">
            <FileText size={15} className="mt-0.5 shrink-0 text-[#8cb8ff]" />
            <div className="min-w-0">
              <div className="truncate text-gray-200">{study.patientName || 'Patient'} · {study.description || currentLabel}</div>
              <div>{seriesCount} series · {fileCount} DICOM object(s) · {frameCount} image frame(s)</div>
            </div>
          </div>

          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-[11.5px] text-gray-400">Export scope</legend>
            <label className={optionClass(scope === 'series')}>
              <input className={`mt-0.5 ${radioClass}`} type="radio" name="dicom-export-scope" checked={scope === 'series'} onChange={() => setScope('series')} />
              <span><b className="text-[12.5px] text-gray-100">Current series</b><span className="mt-0.5 block text-[10.5px] text-gray-400">{reformatActive ? `Reformatted ${reformat?.plane} plane · ${reformattedCount} image(s)` : `${series.description || series.modality || 'Selected series'} · ${series.images.length} frame(s)`}</span></span>
            </label>
            <label className={`${optionClass(scope === 'study')} ${reformatActive ? 'cursor-not-allowed opacity-50' : ''}`}>
              <input className={`mt-0.5 ${radioClass}`} type="radio" name="dicom-export-scope" checked={scope === 'study'} disabled={reformatActive} onChange={() => setScope('study')} />
              <span><b className="text-[12.5px] text-gray-100">Current study</b><span className="mt-0.5 block text-[10.5px] text-gray-400">All {study.series.length} series · {study.series.reduce((sum, item) => sum + item.images.length, 0)} frame(s)</span></span>
            </label>
          </fieldset>

          <fieldset>
            <legend className="mb-1.5 text-[11.5px] text-gray-400">Pixel data</legend>
            <div className="grid grid-cols-2 gap-2">
              {([
                { value: 'uncompressed', title: 'Uncompressed', description: 'Explicit VR Little Endian' },
                { value: 'jpeg-ls', title: 'JPEG-LS Lossless', description: reformatActive ? 'Unavailable for reformatted pixels' : 'Lossless compression' },
              ] as const).map((option) => (
                <label key={option.value} className={optionClass(compression === option.value)}>
                  <input className={`mt-0.5 ${radioClass}`} type="radio" name="dicom-export-compression" checked={compression === option.value} disabled={reformatActive && option.value === 'jpeg-ls'} onChange={() => setCompression(option.value)} />
                  <span><b className="text-[12px] text-gray-100">{option.title}</b><span className="mt-0.5 block text-[10px] text-gray-400">{option.description}</span></span>
                </label>
              ))}
            </div>
            {reformatActive && <p className="mt-1.5 text-[10.5px] text-gray-500">Reformatted pixels are exported uncompressed as a new {reformat?.plane} series.</p>}
          </fieldset>

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-2">
            <span>
              <b className="block text-[12.5px] text-gray-100">Anonymize identifiers</b>
              <span className="text-[10.5px] text-gray-400">Remap UIDs and remove common identifying metadata</span>
            </span>
            <input className="h-4 w-4 shrink-0 accent-[#3d8bfd]" type="checkbox" checked={anonymize} onChange={(event) => setAnonymize(event.target.checked)} />
          </label>

          <p className="flex items-start gap-1.5 text-[10.5px] leading-snug text-amber-400/90">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            Anonymization removes private tags and common identifiers, replaces UIDs, and shifts dates. It cannot detect text burned into pixels or every free-text identifier; review exports before sharing.
          </p>

          {running && (
            <div>
              <div className="mb-1 flex justify-between text-[11px] text-gray-300">
                <span>{progress ? `Encoding ${progress.doneFrames}/${progress.totalFrames} frame(s) · ${progress.doneFiles}/${progress.totalFiles} file(s)…` : 'Preparing DICOM files…'}</span>
                <span className="tabular-nums">{progress ? Math.round((progress.doneFrames / Math.max(progress.totalFrames, 1)) * 100) : 0}%</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded bg-[#1b1e23]">
                <div className="h-full bg-[#3d8bfd] transition-all duration-150" style={{ width: `${progress ? (progress.doneFrames / Math.max(progress.totalFrames, 1)) * 100 : 0}%` }} />
              </div>
            </div>
          )}

          <p className="text-[10.5px] leading-snug text-gray-500">Exports decoded pixel samples and DICOM metadata into a ZIP archive. JPEG-LS is lossless for those decoded samples; it cannot reverse lossy compression already present in the source. Multiframe objects remain multiframe.</p>
        </div>
      )}
    </Dialog>
  );
}
