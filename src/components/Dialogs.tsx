import { useMemo, useState } from 'react';
import { useStore } from '../state/store';
import { findSeries } from '../dicom/library';
import { listTags } from '../dicom/tags';
import { transferSyntaxName } from '../dicom/decode';
import { Btn, Dialog, Toggle } from './ui';
import QueryDialog from './QueryDialog';
import PatientDialog from './PatientDialog';
import VideoExportDialog from './VideoExportDialog';
import DicomExportDialog from './DicomExportDialog';
import FusionDialog from './FusionDialog';
import { getViewportWL } from './Viewport';
import { CheckCircle2, AlertTriangle, Info as InfoIcon } from 'lucide-react';

function TagsDialog() {
  const close = () => useStore.getState().openDialog(null);
  const inst = useStore((s) => {
    const vp = s.viewports[s.activeId];
    if (!vp) return null;
    const se = vp.mprPlane ? findSeries(s.studies, s.mpr?.seriesUid ?? null) : findSeries(s.studies, vp.seriesUid);
    return se?.images[vp.mprPlane ? 0 : vp.index]?.inst ?? null;
  });
  const [q, setQ] = useState('');
  const rows = useMemo(() => (inst ? listTags(inst.dataSet) : []), [inst]);
  const f = q.trim().toLowerCase();
  const shown = f ? rows.filter((r) => r.tag.toLowerCase().includes(f) || r.name.toLowerCase().includes(f) || r.value.toLowerCase().includes(f)) : rows;
  return (
    <Dialog title="DICOM tags" onClose={close} width={980} footer={<Btn onClick={close}>Close</Btn>}>
      {!inst ? (
        <p className="text-gray-400">No image selected.</p>
      ) : (
        <>
          <div className="mb-2 flex items-center gap-3">
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Filter by tag, name or value…"
              className="w-72 rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 py-1 text-[12.5px] outline-none focus:border-[#3d8bfd]"
            />
            <span className="truncate text-[11.5px] text-gray-400">
              {inst.fileName} · {transferSyntaxName(inst.transferSyntax)} · {shown.length} / {rows.length} elements
            </span>
          </div>
          <div className="max-h-[62vh] overflow-auto rounded-sm border border-[#3c434e]">
            <table className="w-full border-collapse text-[11.5px]">
              <thead className="sticky top-0 bg-[#363c46] text-left text-gray-300">
                <tr>
                  <th className="px-2 py-1 font-medium">Tag</th>
                  <th className="px-2 py-1 font-medium">VR</th>
                  <th className="px-2 py-1 font-medium">Len</th>
                  <th className="px-2 py-1 font-medium">Description</th>
                  <th className="px-2 py-1 font-medium">Value</th>
                </tr>
              </thead>
              <tbody>
                {shown.slice(0, 4000).map((r, i) => (
                  <tr key={r.key + i} className={i % 2 ? 'bg-[#2e343d]' : 'bg-[#292e36]'}>
                    <td className="whitespace-nowrap px-2 py-[3px] font-mono text-[#9cc4ff]">{r.tag}</td>
                    <td className="px-2 py-[3px] font-mono text-gray-400">{r.vr}</td>
                    <td className="px-2 py-[3px] font-mono text-gray-400">{r.length < 0 ? '-' : r.length}</td>
                    <td className="whitespace-nowrap px-2 py-[3px] text-gray-200" style={{ paddingLeft: 8 + r.depth * 14 }}>
                      {r.name}
                    </td>
                    <td className="max-w-[420px] break-words px-2 py-[3px] font-mono text-[#e6dca0]">{r.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Dialog>
  );
}

function WLDialog() {
  const st = useStore.getState();
  const close = () => st.openDialog(null);
  const cur = getViewportWL(st.activeId) ?? { wc: 128, ww: 256 };
  const [wc, setWc] = useState(String(+cur.wc.toFixed(2)));
  const [ww, setWw] = useState(String(+cur.ww.toFixed(2)));
  const apply = () => {
    const c = parseFloat(wc);
    const w = parseFloat(ww);
    if (Number.isFinite(c) && Number.isFinite(w) && w > 0) {
      useStore.getState().setWL(st.activeId, { wc: c, ww: w });
      close();
    }
  };
  const inp = 'w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 py-1 text-[13px] outline-none focus:border-[#3d8bfd]';
  return (
    <Dialog
      title="Window / Level"
      onClose={close}
      width={340}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn primary onClick={apply}>
            Apply
          </Btn>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <label className="text-gray-300">
          Window center
          <input className={inp} value={wc} onChange={(e) => setWc(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && apply()} autoFocus />
        </label>
        <label className="text-gray-300">
          Window width
          <input className={inp} value={ww} onChange={(e) => setWw(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && apply()} />
        </label>
      </div>
    </Dialog>
  );
}

const SHORTCUTS: [string, string][] = [
  ['↑ ↓  /  PgUp PgDn', 'Scroll images (PgUp/PgDn: 10 images)'],
  ['Home / End', 'First / last image'],
  ['Mouse wheel', 'Scroll (Ctrl + wheel: zoom)'],
  ['Space', 'Play / pause cine'],
  ['W  S  Z  P  G', 'Windowing, Scroll, Zoom, Pan, Magnifier on the left button'],
  ['D  A  K  E  B  O  X', 'Length, Angle, Cobb, Ellipse, Rectangle, Polygon, Text'],
  ['0 … 9', 'Window presets (0 default, 1 full range, 2 auto, 3-9 CT presets)'],
  ['I', 'Invert'],
  ['H  /  V', 'Flip horizontally / vertically'],
  ['R  /  Shift+R', 'Rotate 90° clockwise / counter-clockwise'],
  ['Backspace', 'Reset the active viewport'],
  ['Delete', 'Delete the selected measurement (Shift+Delete: all on this image)'],
  ['Enter / Esc', 'Finish / cancel a polygon, angle or Cobb measurement'],
  ['T', 'DICOM tags of the current image'],
  ['M', 'Multiplanar reconstruction (MPR)'],
  ['Toolbar · Vessel', 'Vessel analysis — CPR / diameter profile, findings and stent planning (demo or traced centerline)'],
  ['Shift+D', 'Toggle DSA (arrow beside the DSA button: mask choice and pixel shift)'],
  ['MPR ▸ Oblique', 'Drag a crosshair line to tilt the other planes (Shift = 5° steps); Reset oblique restores them'],
  ['Shift+V', 'VRT — 3D volume rendering: LUT presets, shading, MIP, scissors (right / middle drag still rotates)'],
  ['C', 'MPR: show / hide the crosshair'],
  ['VRT ▸ Remove bone', 'Smart bone removal: strips the skeleton, keeps contrast-filled vessels (Restore bone / Undo bring it back)'],
  ['Shift+F', 'Fusion / subtraction dialog (PET-CT, pre- vs post-contrast)'],
  ['Tab', 'Show / hide the study browser'],
  ['F', 'Full screen'],
  ['Ctrl + O', 'Open DICOM files'],
  ['Triangle, top right', 'Hide the whole toolbar · click the strip to show it again'],
  ['Double click', 'Maximise / restore a viewport or an MPR plane'],
];

function HelpDialog() {
  const close = () => useStore.getState().openDialog(null);
  return (
    <Dialog
      title="Help & keyboard shortcuts"
      onClose={close}
      width={720}
      footer={
        <>
          <Btn onClick={() => useStore.getState().openDialog('about')}>About</Btn>
          <Btn onClick={close}>Close</Btn>
        </>
      }
    >
      <div className="mb-3 space-y-1.5 text-gray-300">
        <p>
          <b className="text-white">Mouse:</b> every mouse button (left, middle, right and the wheel) can be assigned to a tool from the <i>Mouse</i> menu in the <i>Tools</i> group. Right-click any tool button to assign it to the
          right mouse button. Defaults: left = Windowing, middle = Pan, right = Zoom, wheel = Scroll.
        </p>
        <p>
          <b className="text-white">Measurements:</b> drag for Length / Ellipse / Rectangle / Arrow / Pencil; click points for Angle (3), Cobb (4) and Polygon (double-click to close). Click a measurement with a measurement tool active to select, move
          or reshape it.
        </p>
        <p>
          <b className="text-white">Series:</b> click or drag a thumbnail from the Studies panel to a viewport. Drop DICOM files or folders anywhere on the window to open them.
        </p>
      </div>
      <table className="w-full text-[12.5px]">
        <tbody>
          {SHORTCUTS.map(([k, d]) => (
            <tr key={k} className="border-t border-[#3a414c]">
              <td className="whitespace-nowrap py-1 pr-4 font-mono text-[#9cc4ff]">{k}</td>
              <td className="py-1 text-gray-300">{d}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}

function SettingsDialog() {
  const settings = useStore((s) => s.settings);
  const set = useStore((s) => s.setSettings);
  const close = () => useStore.getState().openDialog(null);
  return (
    <Dialog title="Settings" onClose={close} width={420} footer={<Btn onClick={close}>Close</Btn>}>
      <div className="divide-y divide-[#3a414c]">
        <label className="flex items-center justify-between gap-4 py-1.5">
          <span>Text overlay</span>
          <select value={settings.overlay} onChange={(e) => set({ overlay: e.target.value as 'full' | 'minimal' | 'none' })} className="rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 py-1 text-[12.5px]">
            <option value="full">Full</option>
            <option value="minimal">Minimal</option>
            <option value="none">Hidden</option>
          </select>
        </label>
        <label className="flex items-center justify-between gap-4 py-1.5">
          <span>Overlay font size: {settings.fontSize}px</span>
          <input type="range" min={9} max={20} value={settings.fontSize} onChange={(e) => set({ fontSize: +e.target.value })} className="w-40 accent-[#3d8bfd]" />
        </label>
        <Toggle label="Scale ruler" checked={settings.ruler} onChange={(v) => set({ ruler: v })} />
        <Toggle label="Orientation markers" checked={settings.orientation} onChange={(v) => set({ orientation: v })} />
        <Toggle label="Reference lines between series" checked={settings.refLines} onChange={(v) => set({ refLines: v })} />
        <Toggle label="Show measurements" checked={settings.showAnnotations} onChange={(v) => set({ showAnnotations: v })} />
        <Toggle label="Smooth (bilinear) image interpolation" checked={settings.smooth} onChange={(v) => set({ smooth: v })} />
        <Toggle label="Invert mouse wheel scrolling direction" checked={settings.invertWheel} onChange={(v) => set({ invertWheel: v })} />
      </div>
    </Dialog>
  );
}

function AboutDialog() {
  const close = () => useStore.getState().openDialog(null);
  return (
    <Dialog title="About" onClose={close} width={520} footer={<Btn onClick={close}>Close</Btn>}>
      <div className="space-y-2 text-gray-300">
        <p className="text-[15px] font-semibold text-white">WebDICOM Viewer</p>
        <p>
          A fast, fully client-side DICOM viewer inspired by the RadiAnt DICOM Viewer workflow. Your images never leave the browser — files are parsed and rendered locally.
        </p>
        <ul className="list-disc space-y-0.5 pl-5 text-[12.5px]">
          <li>Study browser with series thumbnails, multi-viewport layouts, drag &amp; drop</li>
          <li>Windowing, presets, invert, colour palettes, zoom, pan, rotate, flip, magnifier</li>
          <li>Length, angle, Cobb, ellipse / rectangle / polygon ROI statistics, pixel probe, text and arrows</li>
          <li>Cine, synchronised scrolling by slice position, reference lines</li>
          <li>MPR (axial / coronal / sagittal) with crosshair, average / MIP / MinIP slab</li>
          <li>Vessel analysis: straightened CPR, diameter profile, cross-section, findings and stent planning</li>
          <li>DICOM tag browser, DICOM series/study ZIP export, PNG / JPEG export, clipboard copy</li>
          <li>Transfer syntaxes: Implicit / Explicit LE &amp; BE, RLE, JPEG baseline / lossless, JPEG-LS, JPEG 2000</li>
        </ul>
        <p className="text-[11.5px] text-gray-500">Not a medical device. Not intended for diagnostic use. The built-in sample is a synthetic phantom.</p>
      </div>
    </Dialog>
  );
}

function TextDialog() {
  const td = useStore((s) => s.ui.textDialog)!;
  const [text, setText] = useState('');
  const close = () => useStore.getState().setTextDialog(null);
  const ok = () => {
    const t = text.trim();
    const s = useStore.getState();
    if (t) {
      const id = s.addAnn(td.key, { type: 'text', points: [{ x: td.x, y: td.y }], text: t });
      s.selectAnn({ key: td.key, id });
    }
    close();
  };
  return (
    <Dialog
      title="Text annotation"
      onClose={close}
      width={380}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn primary onClick={ok}>
            OK
          </Btn>
        </>
      }
    >
      <input
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && ok()}
        placeholder="Enter annotation text"
        className="w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 py-1.5 text-[13px] outline-none focus:border-[#3d8bfd]"
      />
    </Dialog>
  );
}

function Busy() {
  const busy = useStore((s) => s.ui.busy);
  if (!busy) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-black/45">
      <div className="w-80 rounded border border-[#4a5260] bg-[#2a2f37] p-4 shadow-2xl">
        <div className="mb-2 text-[13px] text-gray-200">{busy.text}</div>
        <div className="h-1.5 overflow-hidden rounded bg-[#1b1e23]">
          <div className="h-full bg-[#3d8bfd] transition-all duration-150" style={{ width: `${Math.round(busy.progress * 100)}%` }} />
        </div>
        <div className="mt-1 text-right text-[11px] text-gray-500">{Math.round(busy.progress * 100)}%</div>
      </div>
    </div>
  );
}

function Toast() {
  const t = useStore((s) => s.ui.toast);
  if (!t) return null;
  const Icon = t.kind === 'error' ? AlertTriangle : t.kind === 'success' ? CheckCircle2 : InfoIcon;
  const color = t.kind === 'error' ? 'text-red-400' : t.kind === 'success' ? 'text-emerald-400' : 'text-sky-400';
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[90] -translate-x-1/2">
      <div className="flex max-w-[80vw] items-center gap-2 rounded border border-[#4a5260] bg-[#2a2f37]/95 px-3.5 py-2 text-[12.5px] text-gray-100 shadow-xl">
        <Icon size={16} className={color} />
        {t.text}
      </div>
    </div>
  );
}

export default function Dialogs() {
  const dialog = useStore((s) => s.ui.dialog);
  const textDialog = useStore((s) => s.ui.textDialog);
  return (
    <>
      {dialog === 'tags' && <TagsDialog />}
      {dialog === 'wl' && <WLDialog />}
      {dialog === 'help' && <HelpDialog />}
      {dialog === 'settings' && <SettingsDialog />}
      {dialog === 'about' && <AboutDialog />}
      {dialog === 'query' && <QueryDialog />}
      {dialog === 'patient' && <PatientDialog />}
      {dialog === 'video' && <VideoExportDialog />}
      {dialog === 'dicom-export' && <DicomExportDialog />}
      {dialog === 'fusion' && <FusionDialog />}
      {textDialog && <TextDialog />}
      <Busy />
      <Toast />
    </>
  );
}
