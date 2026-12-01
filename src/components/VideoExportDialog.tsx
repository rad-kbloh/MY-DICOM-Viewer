import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Film, Play } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import { getFrame } from '../dicom/decode';
import { defaultWindow, renderFrame } from '../viewer/render';
import { planeDims, sliceFrame } from '../viewer/volume';
import { isRotated } from '../viewer/oblique';
import type { EncoderSupport, VideoExportOptions, VideoFormat, VideoExportResult } from '../viewer/videoExport';
import { exportVideo, probeEncoders, videoFileName, VideoExportAborted } from '../viewer/videoExport';
import { Btn, Dialog } from './ui';

const FPS_OPTIONS = [5, 10, 12, 15, 25, 30];
const SIZE_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Native size' },
  { value: 256, label: 'Long side 256 px' },
  { value: 512, label: 'Long side 512 px' },
  { value: 768, label: 'Long side 768 px' },
  { value: 1080, label: 'Long side 1080 px' },
];

export default function VideoExportDialog() {
  const close = () => useStore.getState().openDialog(null);
  const studies = useStore((s) => s.studies);
  const vp = useStore((s) => s.viewports[s.activeId]);
  const mpr = useStore((s) => s.mpr);

  const plane = vp?.mprPlane ?? null;
  const series = plane ? null : findSeries(studies, vp?.seriesUid ?? null);
  const volume = plane && mpr?.status === 'ready' ? mpr.volume : null;
  const count = volume && plane ? planeDims(volume, plane).count : series?.images.length ?? 0;

  const [support, setSupport] = useState<EncoderSupport | null>(null);
  const [format, setFormat] = useState<VideoFormat>('mp4');
  const [fps, setFps] = useState(15);
  const [maxDim, setMaxDim] = useState(0);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const abortRef = useRef(false);

  useEffect(() => {
    let alive = true;
    probeEncoders().then((s) => {
      if (!alive) return;
      setSupport(s);
      if (!s.mp4 && s.webm) setFormat('webm');
    });
    return () => {
      alive = false;
    };
  }, []);

  const seriesName = plane
    ? `MPR ${plane}`
    : [series?.images[0]?.inst.meta.seriesDescription || series?.description || 'series', series?.images[0]?.inst.meta.modality].filter(Boolean).join('_');
  const patientName = series?.images[0]?.inst.meta.patientName || mpr?.volume?.description || 'study';

  const getSource: VideoExportOptions['getSource'] = async (index) => {
    const wl = vp?.wl;
    if (volume && plane) {
      const f = sliceFrame(volume, plane, index, mpr!.slab);
      const data = new ImageData(f.cols, f.rows);
      renderFrame(f, data, wl ?? { wc: volume.wc, ww: volume.ww }, vp?.invert ?? false, vp?.palette ?? 'gray');
      return { w: f.cols, h: f.rows, imageData: data };
    }
    const ref = series!.images[index];
    const f = await getFrame(ref);
    const data = new ImageData(f.cols, f.rows);
    renderFrame(f, data, wl ?? defaultWindow(f, ref.inst), vp?.invert ?? false, vp?.palette ?? 'gray');
    return { w: f.cols, h: f.rows, imageData: data };
  };

  const start = async () => {
    if (!count) return;
    abortRef.current = false;
    setRunning(true);
    setProgress({ done: 0, total: count });
    try {
      const opts: VideoExportOptions = {
        format,
        fps,
        maxDim,
        count,
        getSource,
        onProgress: (done, total) => setProgress({ done, total }),
        shouldAbort: () => abortRef.current,
      };
      const res: VideoExportResult = await exportVideo(opts);
      download(res.blob, videoFileName(`${patientName}_${seriesName}`, fps, res.ext));
      const mb = (res.blob.size / 1048576).toFixed(2);
      const note = res.ext !== format ? ` (MP4 encoding is not supported here — saved as ${res.ext.toUpperCase()})` : '';
      useStore.getState().toast(`Saved ${res.ext.toUpperCase()} · ${res.width}×${res.height} · ${res.frames} frames · ${mb} MB · ${res.method}${note}`, 'success');
      close();
    } catch (e) {
      if (!(e instanceof VideoExportAborted) && (e as Error).name !== 'AbortError') {
        useStore.getState().toast(`Video export failed: ${(e as Error).message}`, 'error');
      }
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const download = (blob: Blob, name: string) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 8000);
  };

  const closeOrAbort = () => {
    if (running) abortRef.current = true;
    close();
  };

  const mp4Unavailable = support && !support.mp4;
  const label = 'text-[11.5px] text-gray-400';
  const sel = 'mt-0.5 h-[27px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12.5px] text-gray-100 outline-none focus:border-[#3d8bfd]';

  return (
    <Dialog
      title="Export series as video"
      onClose={closeOrAbort}
      width={460}
      footer={
        <>
          <Btn onClick={closeOrAbort}>{running ? 'Cancel' : 'Close'}</Btn>
          {!running && (
            <Btn primary onClick={() => void start()} disabled={!count}>
              <span className="flex items-center gap-1.5">
                <Play size={13} /> Export
              </span>
            </Btn>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-2 rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-1.5 text-[11.5px] text-gray-400">
          <Film size={15} className="mt-0.5 shrink-0 text-[#8cb8ff]" />
          <div className="min-w-0">
            <div className="truncate text-gray-200">
              {patientName} — {seriesName}
            </div>
            <div>
              {count} image(s) · {count > 0 && fps > 0 ? (count / fps).toFixed(1) : '0'} s at {fps} fps
            </div>
          </div>
        </div>

        <div>
          <div className={label}>Format</div>
          <div className="mt-1 flex gap-2">
            <button
              disabled={!!mp4Unavailable}
              onClick={() => setFormat('mp4')}
              className={`flex-1 rounded-sm border px-2 py-1.5 text-left text-[12.5px] disabled:cursor-not-allowed disabled:opacity-45 ${
                format === 'mp4' ? 'border-[#3d8bfd] bg-[#3d8bfd]/20 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'
              }`}
            >
              <b>MP4</b> · H.264
              <div className="text-[10.5px] text-gray-400">plays everywhere</div>
            </button>
            <button
              disabled={!support?.webm}
              onClick={() => setFormat('webm')}
              className={`flex-1 rounded-sm border px-2 py-1.5 text-left text-[12.5px] disabled:cursor-not-allowed disabled:opacity-45 ${
                format === 'webm' ? 'border-[#3d8bfd] bg-[#3d8bfd]/20 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'
              }`}
            >
              <b>WebM</b> · VP9
              <div className="text-[10.5px] text-gray-400">fallback, smaller files</div>
            </button>
          </div>
          {mp4Unavailable && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-amber-400/90">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              This browser cannot encode H.264/MP4 — WebM will be used. Chrome or Edge on desktop will offer MP4.
            </p>
          )}
          {support && !support.webm && (
            <p className="mt-1.5 text-[11px] text-amber-400/90">No MediaRecorder support found in this browser.</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className={label}>
            Frame rate
            <select className={sel} value={fps} onChange={(e) => setFps(+e.target.value)}>
              {FPS_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {f} fps
                </option>
              ))}
            </select>
          </label>
          <label className={label}>
            Resolution
            <select className={sel} value={maxDim} onChange={(e) => setMaxDim(+e.target.value)}>
              {SIZE_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {running && (
          <div>
            <div className="mb-1 flex justify-between text-[11.5px] text-gray-300">
              <span>{progress && progress.done < progress.total ? `Encoding frame ${progress.done} / ${progress.total}…` : 'Finalising file…'}</span>
              <span className="tabular-nums">
                {progress ? Math.round((progress.done / Math.max(progress.total, 1)) * 100) : 0}%
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-[#1b1e23]">
              <div
                className="h-full bg-[#3d8bfd] transition-all duration-150"
                style={{ width: `${progress ? (progress.done / Math.max(progress.total, 1)) * 100 : 0}%` }}
              />
            </div>
          </div>
        )}

        {volume && mpr && isRotated(mpr.frames, volume.zSign) && (

          <p className="text-[11px] leading-snug text-amber-400/90">Oblique orientation is not applied to video export — the orthogonal plane stack is exported.</p>

        )}

        <p className="text-[10.5px] leading-snug text-gray-500">
          Every image of the current series is encoded with the window/level, palette and orientation currently shown. MP4 uses H.264 via WebCodecs (fast); when that is unavailable the export falls back to MediaRecorder.
        </p>
      </div>
    </Dialog>
  );
}
