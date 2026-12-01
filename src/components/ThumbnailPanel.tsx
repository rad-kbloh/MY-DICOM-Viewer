import { useEffect, useRef } from 'react';
import { FolderOpen, Pencil, Search, Send, X } from 'lucide-react';
import { useStore } from '../state/store';
import type { Series, Study } from '../dicom/types';
import { getFrame } from '../dicom/decode';
import { defaultWindow, renderThumbnail } from '../viewer/render';
import { fileActions, sendStudy } from '../state/actions';

function SeriesThumb({ series, state }: { series: Series; state: 'active' | 'shown' | 'none' }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const assign = useStore((s) => s.assignSeries);
  const activeId = useStore((s) => s.activeId);
  const mprActive = useStore((s) => !!s.mpr);

  useEffect(() => {
    let cancelled = false;
    const mid = series.images[Math.floor(series.images.length / 2)];
    getFrame(mid)
      .then((f) => {
        if (cancelled || !ref.current) return;
        const t = renderThumbnail(f, defaultWindow(f, mid.inst), 104);
        ref.current.getContext('2d')!.drawImage(t, 0, 0);
      })
      .catch(() => {
        if (!cancelled && ref.current) {
          const c = ref.current.getContext('2d')!;
          c.fillStyle = '#1b1e23';
          c.fillRect(0, 0, 104, 104);
          c.fillStyle = '#d66';
          c.font = '11px Arial';
          c.textAlign = 'center';
          c.fillText('Cannot decode', 52, 54);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [series.uid, series.images.length]);

  const load = () => {
    const s = useStore.getState();
    if (mprActive) return s.toast('Exit MPR mode to change the displayed series');
    const target = s.activeId.startsWith('v') ? activeId : s.gridIds[0];
    assign(target, series.uid);
  };

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-series', series.uid);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={load}
      onDoubleClick={load}
      title={`${series.description || 'Series'} — click to show in the active viewport, drag to any viewport`}
      className={`cursor-pointer rounded-sm border p-[3px] transition-colors ${
        state === 'active' ? 'border-[#3d8bfd] bg-[#3d8bfd]/15' : state === 'shown' ? 'border-[#5b6a80] bg-[#2d333c]' : 'border-transparent hover:border-[#4a5260] hover:bg-[#2d333c]'
      }`}
    >
      <div className="relative">
        <canvas ref={ref} width={104} height={104} className="block aspect-square w-full bg-black" />
        <span className="absolute left-0.5 top-0.5 rounded-sm bg-black/70 px-1 text-[9.5px] font-semibold text-[#e8dd9a]">{series.modality || '--'}</span>
        <span className="absolute right-0.5 top-0.5 rounded-sm bg-black/70 px-1 text-[9.5px] text-gray-200">S{series.number || '-'}</span>
        <span className="absolute bottom-0.5 right-0.5 rounded-sm bg-black/70 px-1 text-[9.5px] text-gray-200">{series.images.length}</span>
      </div>
      <div className="mt-0.5 truncate px-0.5 text-[10.5px] leading-tight text-gray-300">{series.description || 'Series'}</div>
    </div>
  );
}

function StudyBlock({ study }: { study: Study }) {
  const viewports = useStore((s) => s.viewports);
  const activeId = useStore((s) => s.activeId);
  const gridIds = useStore((s) => s.gridIds);
  const activeUid = viewports[activeId]?.seriesUid;
  const shown = new Set(gridIds.map((id) => viewports[id]?.seriesUid));
  const mods = Array.from(new Set(study.series.map((s) => s.modality).filter(Boolean))).join(', ');
  return (
    <div className="border-b border-black/60 pb-1.5">
      <div className="bg-[#333a45] px-2 py-1.5">
        <div className="truncate text-[12px] font-semibold text-gray-100">{study.patientName || 'Anonymous'}</div>
        <div className="truncate text-[10.5px] text-gray-400">
          {study.patientId && <>ID {study.patientId} · </>}
          {study.birthDate && <>{study.birthDate} · </>}
          {study.sex}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-1 text-[10.5px] text-gray-300">
          <span className="truncate">{study.description || 'Study'}</span>
          <span className="shrink-0 rounded-sm bg-[#4a5260] px-1 text-[9.5px] text-white">{mods}</span>
        </div>
        <div className="text-[10.5px] text-gray-400">{study.date} {study.time}</div>
        <div className="mt-1 flex gap-1">
          <button
            onClick={(e) => {
              e.stopPropagation();
              useStore.getState().openDialog('patient', study.uid);
            }}
            title="Edit patient identity (name, ID, birth date, sex, accession)"
            className="flex flex-1 items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#3a414c] py-[2px] text-[10px] text-gray-200 hover:bg-[#4a5260]"
          >
            <Pencil size={10} /> Edit ID
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              void sendStudy(study.uid);
            }}
            title="Send this study to a DICOMweb server (STOW-RS)"
            className="flex flex-1 items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#3a414c] py-[2px] text-[10px] text-gray-200 hover:bg-[#4a5260]"
          >
            <Send size={10} /> Send
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              useStore.getState().openDialog('query');
            }}
            title="Query a DICOMweb server (QIDO-RS)"
            className="flex flex-1 items-center justify-center gap-1 rounded-sm border border-[#4a5260] bg-[#3a414c] py-[2px] text-[10px] text-gray-200 hover:bg-[#4a5260]"
          >
            <Search size={10} /> Query
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1 p-1.5">
        {study.series.map((se) => (
          <SeriesThumb key={se.uid} series={se} state={se.uid === activeUid ? 'active' : shown.has(se.uid) ? 'shown' : 'none'} />
        ))}
      </div>
    </div>
  );
}

export default function ThumbnailPanel() {
  const studies = useStore((s) => s.studies);
  const toggle = useStore((s) => s.togglePanel);
  return (
    <aside className="flex w-[218px] shrink-0 flex-col border-r border-black bg-[#23272e]">
      <div className="flex items-center justify-between border-b border-black bg-[#2a2f37] px-2 py-1">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400">Studies</span>
        <button onClick={toggle} className="rounded p-0.5 text-gray-500 hover:bg-[#3a414c] hover:text-white" title="Hide panel">
          <X size={14} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-width:thin]">
        {studies.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-5 text-center text-[12px] text-gray-500">
            <FolderOpen size={30} strokeWidth={1.3} />
            <p>No studies loaded.</p>
            <p className="text-[11px]">Drop DICOM files or folders anywhere in this window.</p>
            <div className="flex flex-col gap-2">
              <button onClick={() => fileActions.openFiles()} className="rounded-sm border border-[#4a5260] bg-[#363c46] px-3 py-1 text-gray-200 hover:bg-[#4a5260]">
                Open files…
              </button>
              <button
                onClick={() => useStore.getState().openDialog('query')}
                className="flex items-center justify-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd]/20 px-3 py-1 text-[#cfe4ff] hover:bg-[#3d8bfd]/35"
              >
                <Search size={13} /> Query a PACS…
              </button>
            </div>
          </div>
        ) : (
          studies.map((st) => <StudyBlock key={st.uid} study={st} />)
        )}
      </div>
    </aside>
  );
}
