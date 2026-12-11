import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Film, Play } from 'lucide-react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import { getFrame } from '../dicom/decode';
import { defaultWindow, renderFrame } from '../viewer/render';
import { planeDims, sliceFrame } from '../viewer/volume';
import { isRotated } from '../viewer/oblique';
import type { EncoderSupport, VideoExportOptions, VideoFormat, VideoExportResult } from '../viewer/videoExport';
import { exportVideo, probeEncoders, videoFileName, videoFormatSupported, VideoExportAborted } from '../viewer/videoExport';
import { Btn, Dialog } from './ui';

const FPS_OPTIONS = Array.from({ length: 30 }, (_, index) => index + 1);
const SIZE_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Native size' },
  { value: 256, label: 'Long side 256 px' },
  { value: 512, label: 'Long side 512 px' },
  { value: 768, label: 'Long side 768 px' },
  { value: 1080, label: 'Long side 1080 px' },
];
const FORMAT_OPTIONS: { value: VideoFormat; title: string; detail: string }[] = [
  { value: 'mp4-h264', title: 'MP4 · H.264', detail: 'widest playback support' },
  { value: 'mp4-h265', title: 'MP4 · H.265', detail: 'smaller files where supported' },
  { value: 'mp4-av1', title: 'MP4 · AV1', detail: 'efficient modern codec' },
  { value: 'webm', title: 'WebM', detail: 'browser-native VP9 / VP8' },
];
const EMPTY_SUPPORT: EncoderSupport = { h264: null, h265: null, av1: null, webm: null };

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
  const [format, setFormat] = useState<VideoFormat>('mp4-h264');
  const [fps, setFps] = useState(15);
  const [quality, setQuality] = useState(75);
  const [maxDim, setMaxDim] = useState(0);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const abortRef = useRef(false);

  useEffect(() => {
    let alive = true;
    probeEncoders().then((result) => {
      if (!alive) return;
      setSupport(result);
      setFormat((current) => {
        if (videoFormatSupported(result, current)) return current;
        return FORMAT_OPTIONS.find((option) => videoFormatSupported(result, option.value))?.value ?? current;
      });
    }).catch(() => {
      if (alive) setSupport(EMPTY_SUPPORT);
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
      const frame = sliceFrame(volume, plane, index, mpr!.slab);
      const imageData = new ImageData(frame.cols, frame.rows);
      renderFrame(frame, imageData, wl ?? { wc: volume.wc, ww: volume.ww }, vp?.invert ?? false, vp?.palette ?? 'gray');
      return { w: frame.cols, h: frame.rows, imageData };
    }
    const ref = series!.images[index];
    const frame = await getFrame(ref);
    const imageData = new ImageData(frame.cols, frame.rows);
    renderFrame(frame, imageData, wl ?? defaultWindow(frame, ref.inst), vp?.invert ?? false, vp?.palette ?? 'gray');
    return { w: frame.cols, h: frame.rows, imageData };
  };

  const start = async () => {
    if (!count || !support || !videoFormatSupported(support, format)) return;
    abortRef.current = false;
    setRunning(true);
    setProgress({ done: 0, total: count });
    try {
      const opts: VideoExportOptions = {
        format,
        fps,
        quality,
        maxDim,
        count,
        getSource,
        onProgress: (done, total) => setProgress({ done, total }),
        shouldAbort: () => abortRef.current,
      };
      const result: VideoExportResult = await exportVideo(opts);
      download(result.blob, videoFileName(`${patientName}_${seriesName}`, fps, result.ext));
      const mb = (result.blob.size / 1048576).toFixed(2);
      const note = result.ext !== (format === 'webm' ? 'webm' : 'mp4') ? ` (saved as ${result.ext.toUpperCase()})` : '';
      useStore.getState().toast(`Saved ${result.ext.toUpperCase()} · ${result.width}×${result.height} · ${result.frames} frames · ${mb} MB · ${result.method}${note}`, 'success');
      close();
    } catch (error) {
      if (!(error instanceof VideoExportAborted) && (error as Error).name !== 'AbortError') {
        useStore.getState().toast(`Video export failed: ${(error as Error).message}`, 'error');
      }
    } finally {
      setRunning(false);
      setProgress(null);
    }
  };

  const download = (blob: Blob, name: string) => {
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 8000);
  };

  const closeOrAbort = () => {
    if (running) abortRef.current = true;
    close();
  };

  const selectedSupport = support && videoFormatSupported(support, format);
  const label = 'text-[11.5px] text-gray-400';
  const selectClass = 'mt-0.5 h-[27px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12.5px] text-gray-100 outline-none focus:border-[#3d8bfd]';
  const selectedChoice = format === 'mp4-h264' ? support?.h264 : format === 'mp4-h265' ? support?.h265 : format === 'mp4-av1' ? support?.av1 : null;

  return (
    <Dialog
      title="Export series as video"
      onClose={closeOrAbort}
      width={500}
      footer={
        <>
          <Btn onClick={closeOrAbort}>{running ? 'Cancel export' : 'Close'}</Btn>
          {!running && (
            <Btn primary onClick={() => void start()} disabled={!count || !selectedSupport}>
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
            <div className="truncate text-gray-200">{patientName} — {seriesName}</div>
            <div>{count} image(s) · {count > 0 ? (count / fps).toFixed(1) : '0'} s at {fps} fps</div>
          </div>
        </div>

        <div>
          <div className={label}>Format</div>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {FORMAT_OPTIONS.map((option) => {
              const available = support ? videoFormatSupported(support, option.value) : true;
              const active = format === option.value;
              return (
                <button
                  key={option.value}
                  disabled={!available}
                  onClick={() => setFormat(option.value)}
                  className={`rounded-sm border px-2 py-1.5 text-left text-[12.5px] disabled:cursor-not-allowed disabled:opacity-45 ${
                    active ? 'border-[#3d8bfd] bg-[#3d8bfd]/20 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'
                  }`}
                >
                  <b>{option.title}</b>
                  <div className="text-[10.5px] text-gray-400">{available ? option.detail : 'not supported by this browser'}</div>
                </button>
              );
            })}
          </div>
          {!support && <p className="mt-1.5 text-[11px] text-gray-500">Checking browser codec support…</p>}
          {support && !selectedSupport && (
            <p className="mt-1.5 flex items-start gap-1.5 text-[11px] leading-snug text-amber-400/90">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              No supported encoder was found. Try a different browser or choose another format.
            </p>
          )}
          {support && selectedChoice?.method === 'mediarecorder' && (
            <p className="mt-1.5 text-[11px] text-gray-500">Using the browser's MediaRecorder encoder for this format.</p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className={label}>
            Frame rate
            <select className={selectClass} value={fps} onChange={(event) => setFps(+event.target.value)}>
              {FPS_OPTIONS.map((value) => <option key={value} value={value}>{value} fps</option>)}
            </select>
          </label>
          <label className={label}>
            Resolution
            <select className={selectClass} value={maxDim} onChange={(event) => setMaxDim(+event.target.value)}>
              {SIZE_OPTIONS.map((size) => <option key={size.value} value={size.value}>{size.label}</option>)}
            </select>
          </label>
        </div>

        <label className={`block ${label}`}>
          <span className="flex items-center justify-between">Quality <span className="tabular-nums text-gray-300">{quality}%</span></span>
          <input
            className="mt-1 w-full accent-[#3d8bfd]"
            type="range"
            min={10}
            max={100}
            step={1}
            value={quality}
            onChange={(event) => setQuality(+event.target.value)}
            aria-label="Video quality"
          />
          <span className="flex justify-between text-[10px] text-gray-500"><span>Smaller file</span><span>Higher quality</span></span>
        </label>

        {running && (
          <div>
            <div className="mb-1 flex justify-between text-[11.5px] text-gray-300">
              <span>{progress && progress.done < progress.total ? `Encoding frame ${progress.done} / ${progress.total}…` : 'Finalising file…'}</span>
              <span className="tabular-nums">{progress ? Math.round((progress.done / Math.max(progress.total, 1)) * 100) : 0}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-[#1b1e23]">
              <div className="h-full bg-[#3d8bfd] transition-all duration-150" style={{ width: `${progress ? (progress.done / Math.max(progress.total, 1)) * 100 : 0}%` }} />
            </div>
          </div>
        )}

        {volume && mpr && isRotated(mpr.frames, volume.zSign) && (
          <p className="text-[11px] leading-snug text-amber-400/90">Oblique orientation is not applied to video export — the orthogonal plane stack is exported.</p>
        )}

        <p className="text-[10.5px] leading-snug text-gray-500">
          Every image of the current stack is encoded with the window/level, palette and orientation currently shown. Quality controls the target bitrate; the browser still decides the final codec implementation.
        </p>
      </div>
    </Dialog>
  );
}
