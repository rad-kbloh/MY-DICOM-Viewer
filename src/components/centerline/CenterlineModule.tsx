import { useEffect } from 'react';
import { Crosshair, Download, FileJson, FileSpreadsheet, Flag, LoaderCircle, MousePointerClick, RefreshCw, X } from 'lucide-react';
import { useStore, type CenterlineState } from '../../state/store';
import { download } from '../../state/actions';
import type { Cursor, Volume } from '../../viewer/volume';
import { PLANES } from '../../viewer/oblique';
import { centerlineCSV, centerlineJSON } from '../../viewer/centerline/export';
import { Btn, Dropdown, MenuHeader, MenuItem } from '../ui';
import { useCenterline, type Workspace } from './useCenterline';
import { CPRPane, PlanePane, SectionPane } from './Panes';
import ModelPane from './ModelPane';
import Profile from './Profile';
import Panel from './Panel';

const tools = [
  { mode: 'navigate', icon: Crosshair, label: 'Navigate', title: 'Move the crosshair or select a path (N)' },
  { mode: 'seed', icon: MousePointerClick, label: 'Seed', title: 'Click in a contrast-filled vessel to track a new branch (S)' },
  { mode: 'end', icon: Flag, label: 'End point', title: 'Trace from the selected seed to a point in the same vessel (E)' },
] as const;

function Export({ ws }: { ws: Workspace }) {
  const { vol, active, branches } = ws;
  return (
    <Dropdown minWidth={240} renderButton={({ toggle }) => (
      <Btn className="flex items-center gap-1.5 max-[880px]:!px-2" onClick={toggle} disabled={!active} title="Download centerline data" ariaLabel="Export">
        <Download size={13} /> <span className="max-[880px]:hidden">Export</span>
      </Btn>
    )}>
      {(close) => active && (
        <>
          <MenuHeader>Centerline data · LPS (mm)</MenuHeader>
          <MenuItem icon={<FileSpreadsheet size={14} />} label={`Branch ${active.id} measurements · CSV`} onClick={() => {
            download(new Blob([centerlineCSV(vol, active)], { type: 'text/csv' }), `centerline-branch-${active.id}.csv`);
            close();
          }} />
          <MenuItem icon={<FileJson size={14} />} label="All branches and findings · JSON" onClick={() => {
            download(new Blob([centerlineJSON(vol, branches)], { type: 'application/json' }), 'centerlines.json');
            close();
          }} />
        </>
      )}
    </Dropdown>
  );
}

function Header({ ws }: { ws: Workspace }) {
  const { vol, wl, active, mode } = ws;
  const windows = [
    { name: 'CTA', ww: 600, wc: 200 },
    { name: 'Angio', ww: 800, wc: 300 },
    { name: 'Soft tissue', ww: 400, wc: 50 },
    { name: 'Bone', ww: 1500, wc: 300 },
    { name: 'DICOM', ww: vol.ww, wc: vol.wc },
  ];
  return (
    <header className="touch-bar flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-black bg-[#2a2f37] px-3 py-[5px] text-[12px] text-gray-300 max-lg:gap-x-1.5 max-lg:px-1.5">
      <b className="text-[12.5px] font-semibold text-white">Centerline</b>
      <span className="min-w-0 max-w-[min(230px,calc(100vw-940px))] truncate text-gray-400 max-[1099px]:hidden" title={vol.description}>{vol.description || 'CT'}{ws.example && ' · Sample'}</span>
      <div className="flex overflow-hidden rounded-sm border border-[#4a5260] max-md:order-last">
        {tools.map((t) => (
          <button key={t.mode} title={t.title} aria-pressed={mode === t.mode} disabled={t.mode === 'end' && !active} onClick={() => ws.setMode(t.mode)}
            className={`flex items-center gap-1.5 px-2.5 py-1 disabled:opacity-40 max-md:px-1.5 ${mode === t.mode ? 'bg-[#3d8bfd] text-white' : 'bg-[#363d47] hover:bg-[#4a5260]'}`}>
            <t.icon size={13} />{t.label}
          </button>
        ))}
      </div>
      <Btn onClick={() => ws.retrack()} disabled={!active} ariaLabel="Re-track" title="Re-track the selected branch using the current tracking limits"
        className="flex items-center gap-1.5 max-[880px]:!px-2"><RefreshCw size={13} /><span className="max-[880px]:hidden">Re-track</span></Btn>
      <select aria-label="Centerline window" className="h-[26px] w-[162px] rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-gray-100 focus:border-[#3d8bfd] max-md:order-last max-md:w-[135px] max-sm:text-[10.5px]"
        value={windows.findIndex((x) => x.ww === wl.ww && x.wc === wl.wc)}
        onChange={(e) => { const { ww, wc } = windows[+e.target.value]; ws.setWL({ ww, wc }); }}>
        {windows.map(({ name, ww, wc }, i) => <option key={name} value={i}>{name} W {Math.round(ww)} · L {Math.round(wc)}</option>)}
      </select>
      <Export ws={ws} />
      <div className="flex-1" />
      <span className="hidden shrink-0 text-[11px] text-gray-400 xl:block" title="Estimated measurements. Not for diagnostic use.">Research only</span>
      <Btn ariaLabel="Panel" pressed={ws.panel} onClick={() => ws.setPanel(!ws.panel)} className={ws.panel ? '!border-[#3d8bfd] !bg-[#3d8bfd]/15' : ''}>Panel</Btn>
      <Btn primary onClick={ws.exit} ariaLabel="Exit centerline" title="Exit centerline (Shift+C)">Exit<span className="max-[880px]:hidden"> centerline</span></Btn>
    </header>
  );
}

function WorkspaceView({ vol, cursor }: { vol: Volume; cursor: Cursor }) {
  const ws = useCenterline(vol, cursor);
  const help = ws.mode === 'end' ? 'Click the desired end point in the same vessel.' :
    ws.mode === 'seed' ? 'Click inside a contrast-filled vessel in any plane to start a branch.' : 'Choose Seed to track a new branch.';
  const grid = ws.max ? 'grid-cols-1 grid-rows-1' : ws.active ? 'grid-cols-2 grid-rows-3 md:grid-cols-3 md:grid-rows-2' : 'grid-cols-1 grid-rows-3 md:grid-cols-3 md:grid-rows-1';
  return (
    <div className="relative flex h-full min-h-0 flex-col bg-[#0a0c0f]" aria-busy={ws.busy}>
      <div className="flex min-h-0 flex-1 flex-col" inert={ws.busy}>
        <Header ws={ws} />
        <div className="relative flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className={`grid min-h-0 flex-1 gap-px p-px ${grid}`}>
              {PLANES.map((plane) => <PlanePane ws={ws} plane={plane} key={plane} />)}
              {ws.active && <><ModelPane ws={ws} /><SectionPane ws={ws} /><CPRPane ws={ws} /></>}
            </div>
            {ws.error ? (
              <div role="alert" className="flex shrink-0 items-center justify-center gap-2 border-t border-red-400/30 bg-[#3b262a] px-3 py-1.5 text-[12px] text-red-100">
                {ws.error}
                <button onClick={ws.clearError} aria-label="Dismiss error" className="p-1"><X size={14} /></button>
              </div>
            ) : (!ws.active || ws.mode !== 'navigate') && !ws.busy && (
              <div className="flex shrink-0 items-center justify-center gap-2 border-t border-[#3a424d] bg-[#222832] px-3 py-2 text-[12px] text-blue-100">
                <MousePointerClick size={15} className="shrink-0 text-blue-400" />{help}
              </div>
            )}
            {ws.active && <Profile ws={ws} />}
          </div>
          {ws.panel && (
            <>
              <button aria-label="Close panel" className="absolute inset-0 bg-black/40 min-[980px]:hidden" onClick={() => ws.setPanel(false)} />
              <Panel ws={ws} />
            </>
          )}
        </div>
      </div>
      {ws.busy && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/30">
          <div role="status" className="flex items-center gap-3 rounded border border-[#4a5260] bg-[#23272e] p-3 text-[13px] text-gray-100 shadow-xl">
            <LoaderCircle size={16} className="animate-spin text-blue-400" /> Tracking centerline…
            <Btn onClick={ws.cancel}>Cancel</Btn>
          </div>
        </div>
      )}
    </div>
  );
}

export default function CenterlineModule({ state }: { state: CenterlineState }) {
  const exit = useStore((s) => s.exitCenterline);
  useEffect(() => {
    if (state.volume) return;
    const cancel = (e: KeyboardEvent) => { if (e.key === 'Escape') exit(); };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [exit, state.volume]);
  return (
    <section className="h-full" aria-label="Vessel centerline" data-centerline>
      {state.volume ? <WorkspaceView key={state.seriesUid} vol={state.volume} cursor={state.cursor} /> : (
        <div className="flex h-full flex-col items-center justify-center gap-3 bg-[#0b0d10] text-sm">
          Building centerline volume…
          <progress value={state.progress} className="h-1.5 w-64 accent-[#3d8bfd]" />
          <Btn onClick={exit}>Exit centerline</Btn>
        </div>
      )}
    </section>
  );
}
