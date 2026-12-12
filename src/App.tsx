import { useEffect, useRef, useState } from 'react';
import { FolderOpen, FolderPlus, Activity, UploadCloud } from 'lucide-react';
import Toolbar from './components/Toolbar';
import ThumbnailPanel from './components/ThumbnailPanel';
import ViewportGrid from './components/ViewportGrid';
import Dialogs from './components/Dialogs';
import { useStore } from './state/store';
import type { ToolId } from './state/store';
import { filesFromDrop, loadDemo, loadFiles } from './dicom/loader';
import { cineStep, clearImageAnnotations, deleteSelected, fileActions, stackInfo } from './state/actions';
import { WL_PRESETS } from './viewer/presets';

let demoRequested = false;

const TOOL_KEYS: Record<string, ToolId> = {
  w: 'wl',
  s: 'scroll',
  z: 'zoom',
  p: 'pan',
  g: 'magnify',
  d: 'length',
  a: 'angle',
  k: 'cobb',
  e: 'ellipse',
  b: 'rect',
  o: 'polygon',
  x: 'text',
};

export default function App() {
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const centerline = useStore((s) => !!s.centerline);
  const panel = useStore((s) => s.ui.panel);
  const studies = useStore((s) => s.studies);
  const busy = useStore((s) => s.ui.busy);
  const cine = useStore((s) => s.cine);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);

  useEffect(() => {
    fileActions.openFiles = () => fileRef.current?.click();
    fileActions.openFolder = () => folderRef.current?.click();
  }, []);

  // sample study on first load
  useEffect(() => {
    if (demoRequested) return;
    demoRequested = true;
    if (!/[?&]empty\b/.test(window.location.search)) void loadDemo();
  }, []);

  // cine
  useEffect(() => {
    if (!cine.playing) return;
    const t = setInterval(cineStep, 1000 / cine.fps);
    return () => clearInterval(t);
  }, [cine.playing, cine.fps]);

  // keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      const s = useStore.getState();
      if (s.ui.dialog || s.ui.textDialog || s.centerline) return;
      const id = s.activeId;
      const k = e.key;
      const lk = k.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && lk === 'o') {
        e.preventDefault();
        fileActions.openFiles();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (k === 'ArrowUp' || k === 'ArrowLeft') s.scrollBy(id, -1);
      else if (k === 'ArrowDown' || k === 'ArrowRight') s.scrollBy(id, 1);
      else if (k === 'PageUp') s.scrollBy(id, -10);
      else if (k === 'PageDown') s.scrollBy(id, 10);
      else if (k === 'Home') s.setIndex(id, 0);
      else if (k === 'End') s.setIndex(id, Math.max(0, stackInfo(id).count - 1));
      else if (k === ' ') s.setCine({ playing: !s.cine.playing });
      else if (k === 'Escape') {
        if (s.drawing) s.cancelDrawing();
        else if (s.maximized) s.toggleMaximize(s.maximized);
      } else if (k === 'Enter') {
        if (s.drawing) s.finishDrawing();
      } else if (k === 'Delete') {
        if (e.shiftKey) clearImageAnnotations();
        else deleteSelected();
      } else if (k === 'Backspace') s.resetView(id);
      else if (k === 'Tab') s.togglePanel();
      else if (k === 'F1') s.openDialog('help');
      else if (/^[0-9]$/.test(k)) {
        const p = WL_PRESETS.find((x) => x.key === k);
        if (p) void s.applyPreset(p.id);
      } else if (k === 'D') s.toggleDsa(id);
      else if (e.shiftKey && lk === 'v') void (s.vrt ? s.exitVrt() : s.enterVrt());
      else if (k === 'F') s.openDialog('fusion');
      else if (lk === 'i') s.toggleInvert(id);
      else if (lk === 'h') s.toggleFlip(id, 'h');
      else if (lk === 'v') s.toggleFlip(id, 'v');
      else if (lk === 'r') s.rotateBy(id, e.shiftKey ? -90 : 90);
      else if (lk === 't') s.openDialog('tags');
      else if (lk === 'm') void (s.mpr ? s.exitMpr() : s.enterMpr());
      else if (lk === 'c' && e.shiftKey) void s.enterCenterline();
      else if (lk === 'c' && s.mpr) s.setMprCrosshair(!s.mpr.crosshair);
      else if (lk === 'f') {
        if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.();
        else void document.exitFullscreen?.();
      } else if (TOOL_KEYS[lk]) s.setTool('left', TOOL_KEYS[lk]);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // drag & drop of files
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const onDragEnter = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    dragDepth.current++;
    setDragging(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };
  const onDrop = async (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (centerline) return useStore.getState().toast('Exit centerline to open a new series.');
    const files = await filesFromDrop(e.dataTransfer);
    void loadFiles(files);
  };

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    void loadFiles(files);
  };

  return (
    <div
      className="flex h-screen w-screen select-none flex-col overflow-hidden bg-[#1a1d22] text-gray-200"
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDragOver={(e) => hasFiles(e) && e.preventDefault()}
      onDrop={onDrop}
    >
      <input ref={fileRef} type="file" multiple className="hidden" onChange={onPick} />
      <input ref={folderRef} type="file" multiple className="hidden" onChange={onPick} {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} />
      {!centerline && <Toolbar />}
      <div className="flex min-h-0 flex-1">
        {panel && !centerline && <ThumbnailPanel />}
        <main className="relative min-w-0 flex-1">
          <ViewportGrid />
          {studies.length === 0 && !busy && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="pointer-events-auto w-[420px] rounded border border-[#3a414c] bg-[#23272e]/95 p-6 text-center shadow-2xl">
                <UploadCloud size={38} strokeWidth={1.2} className="mx-auto mb-2 text-[#3d8bfd]" />
                <h2 className="text-[16px] font-semibold text-white">Open DICOM images</h2>
                <p className="mt-1 text-[12.5px] text-gray-400">Drag &amp; drop files or folders here, or choose them below. Everything stays in your browser.</p>
                <div className="mt-4 flex justify-center gap-2">
                  <button onClick={() => fileActions.openFiles()} className="flex items-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1.5 text-[12.5px] text-white hover:bg-[#5a9dff]">
                    <FolderOpen size={15} /> Open files
                  </button>
                  <button onClick={() => fileActions.openFolder()} className="flex items-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-3 py-1.5 text-[12.5px] hover:bg-[#4a5260]">
                    <FolderPlus size={15} /> Open folder
                  </button>
                  <button onClick={() => void loadDemo()} className="flex items-center gap-1.5 rounded-sm border border-[#4a5260] bg-[#363c46] px-3 py-1.5 text-[12.5px] hover:bg-[#4a5260]">
                    <Activity size={15} /> Sample study
                  </button>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center bg-[#3d8bfd]/15 backdrop-blur-[1px]">
          <div className="rounded border-2 border-dashed border-[#3d8bfd] bg-[#1a1d22]/90 px-10 py-8 text-center">
            <UploadCloud size={44} className="mx-auto mb-2 text-[#3d8bfd]" strokeWidth={1.2} />
            <div className="text-[15px] font-semibold">Drop DICOM files or folders to open</div>
          </div>
        </div>
      )}
      <Dialogs />
    </div>
  );
}
