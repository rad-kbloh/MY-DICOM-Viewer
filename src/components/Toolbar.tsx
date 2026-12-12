import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  Activity, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Blend, Box, ChevronDown, ChevronUp, ChevronsUpDown, Circle, CircleHelp, Contrast, Copy, Crosshair, Cuboid, Database, Download,
  Droplets, Eye, FilePlus2, FileText, Film, FlipHorizontal2, FlipVertical2, FolderOpen, FolderPlus, Image as ImageIcon, Layers, LayoutGrid,
  Link2, Maximize, Minimize, Minus, MousePointer2, Move, MoveUpRight, Palette, PanelLeft, Pause, Pencil, Pentagon, Play, Paintbrush,
  RefreshCw, Rotate3d, RotateCcw, RotateCw, Route, Ruler, Search, Send, Settings, SlidersHorizontal, Spline, Square, Target, Trash2,
  TriangleRight, Type, UserPen, ZoomIn,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useStore } from '../state/store';
import type { ToolId, WheelTool } from '../state/store';
import { Dropdown, MenuHeader, MenuItem, MenuSep } from './ui';
import { WL_PRESETS } from '../viewer/presets';
import { PALETTE_NAMES } from '../viewer/palettes';
import { clearImageAnnotations, currentImageKey, exportViewport, fileActions, sendStudy, stackInfo } from '../state/actions';
import { loadDemo } from '../dicom/loader';
import { findSeries } from '../dicom/library';
import { detectNuclear } from '../dicom/pet';
import { DSA_SHIFT_MAX } from '../viewer/dsa';

// ---------------------------------------------------------------------------
// tool catalogue
// ---------------------------------------------------------------------------

interface ToolDef {
  id: ToolId;
  label: string;
  icon: LucideIcon;
  key?: string;
}

const MOUSE_TOOLS: ToolDef[] = [
  { id: 'wl', label: 'Windowing', icon: Contrast, key: 'W' },
  { id: 'scroll', label: 'Scroll', icon: ChevronsUpDown, key: 'S' },
  { id: 'zoom', label: 'Zoom', icon: ZoomIn, key: 'Z' },
  { id: 'pan', label: 'Pan', icon: Move, key: 'P' },
  { id: 'rotate', label: 'Rotate', icon: RotateCw },
  { id: 'magnify', label: 'Magnifier', icon: Search, key: 'G' },
];

const LENGTH: ToolDef = { id: 'length', label: 'Length', icon: Ruler, key: 'D' };
const ANGLE_TOOLS: ToolDef[] = [
  { id: 'angle', label: 'Angle', icon: TriangleRight, key: 'A' },
  { id: 'cobb', label: 'Cobb angle', icon: Spline, key: 'K' },
];
const ROI_TOOLS: ToolDef[] = [
  { id: 'ellipse', label: 'Ellipse ROI', icon: Circle, key: 'E' },
  { id: 'rect', label: 'Rectangle ROI', icon: Square, key: 'B' },
  { id: 'polygon', label: 'Closed polygon ROI', icon: Pentagon, key: 'O' },
  { id: 'pencil', label: 'Pencil (freehand)', icon: Pencil },
];
const NOTE_TOOLS: ToolDef[] = [
  { id: 'probe', label: 'Pixel probe', icon: Target },
  { id: 'text', label: 'Text annotation', icon: Type, key: 'X' },
  { id: 'arrow', label: 'Arrow', icon: MoveUpRight },
];

const ALL_TOOLS: ToolDef[] = [
  ...MOUSE_TOOLS,
  LENGTH,
  ...ANGLE_TOOLS,
  ...ROI_TOOLS,
  ...NOTE_TOOLS,
  { id: 'crosshair', label: 'MPR crosshair', icon: Crosshair },
  { id: 'bone-brush', label: 'Bone brush', icon: Paintbrush },
];

// ---------------------------------------------------------------------------
// building blocks
// ---------------------------------------------------------------------------

/** true when the toolbar switched to icon-only buttons because the labelled layout does not fit */
const CompactCtx = createContext(false);

/** Which groups are open. Groups collapse to their name and expand on click. */
interface CollapseState {
  expanded: Record<string, boolean>;
  toggle: (label: string) => void;
}
const CollapseCtx = createContext<CollapseState>({ expanded: {}, toggle: () => undefined });

/** All cluster names, used for the default state and persistence. */
const CLUSTER_LABELS = ['File', 'Tools', 'Image', 'Transform', 'Series', '3D · Compare', 'App'];
const EXPANDED_KEY = 'webdicom.toolbar.expanded';

/**
 * A toolbar group. Expanded it shows its buttons (and a chevron that collapses it);
 * collapsed it reduces to a single label button that expands it again.
 */
function Cluster({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  const { expanded, toggle } = useContext(CollapseCtx);
  const open = !!expanded[label];
  return (
    <div
      role="group"
      aria-label={label}
      data-cluster={label}
      data-expanded={open ? 'true' : 'false'}
      className={`flex max-w-full shrink-0 flex-col rounded-[3px] border border-[#3b424d] bg-[#2f353e] px-[2px] py-[3px] ${className}`}
    >
      {open ? (
        <div className="flex flex-wrap items-stretch gap-y-[1px]">
          {children}
          <button
            onClick={() => toggle(label)}
            title={`Collapse ${label}`}
            aria-label={`Collapse ${label}`}
            className="flex h-[40px] w-[13px] shrink-0 items-center justify-center rounded-sm text-gray-500 hover:bg-[#3a414c] hover:text-white"
          >
            <ChevronDown size={12} />
          </button>
        </div>
      ) : (
        <button
          onClick={() => toggle(label)}
          title={`Expand ${label}`}
          aria-label={`Expand ${label}`}
          data-cluster-toggle={label}
          className="flex h-[40px] items-center gap-1 whitespace-nowrap rounded-sm px-2 text-[11.5px] font-medium tracking-wide text-gray-300 hover:bg-[#3a414c] hover:text-white"
        >
          {label}
          <ChevronDown size={11} className="-rotate-90 text-gray-500" />
        </button>
      )}
    </div>
  );
}

function TBtn({
  icon: Icon,
  label,
  active,
  onClick,
  onContext,
  title,
  disabled,
  caret,
  badge,
  testId,
}: {
  testId?: string;
  icon: LucideIcon;
  label: string;
  active?: boolean;
  onClick?: () => void;
  onContext?: () => void;
  title?: string;
  disabled?: boolean;
  caret?: boolean;
  badge?: ReactNode;
}) {
  const compact = useContext(CompactCtx);
  const base = title ?? label;
  // icon-only mode hides the text, so make sure the tooltip still names the button
  const tip = compact && !base.toLowerCase().includes(label.toLowerCase()) ? `${base} — ${label}` : base;
  return (
    <button
      title={tip}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
      onContextMenu={(e) => {
        e.preventDefault();
        onContext?.();
      }}
      className={`group relative flex shrink-0 flex-col items-center justify-center rounded-sm leading-none transition-colors disabled:opacity-35 ${
        compact ? 'h-[40px] min-w-[34px] px-1' : 'h-[46px] min-w-[34px] gap-[3px] px-[2px] text-[10px]'
      } ${active ? 'bg-[#3d8bfd]/25 text-white shadow-[inset_0_-2px_0_#3d8bfd]' : 'text-gray-300 hover:bg-[#3a414c] hover:text-white'}`}
    >
      <Icon size={compact ? 20 : 19} strokeWidth={1.7} />
      {compact ? (
        caret && <ChevronDown size={8} className="absolute bottom-[3px] right-[3px] text-gray-500" />
      ) : (
        <span className="flex items-center gap-0.5 whitespace-nowrap">
          {label}
          {caret && <ChevronDown size={9} />}
        </span>
      )}
      {badge}
    </button>
  );
}

/** the small arrow next to a split button */
function Caret({ onClick, title = 'More options' }: { onClick: () => void; title?: string }) {
  const compact = useContext(CompactCtx);
  return (
    <button
      onClick={onClick}
      title={title}
      aria-label={title}
      className={`-ml-1 flex w-2.5 shrink-0 items-end justify-center text-gray-500 hover:text-white ${compact ? 'pb-[5px]' : 'pb-[7px]'}`}
    >
      <ChevronDown size={10} />
    </button>
  );
}

/** Split button for a family of related tools: main part activates, arrow picks a family member. */
function ToolFamily({ label, tools, disabled }: { label: string; tools: ToolDef[]; disabled?: boolean }) {
  const left = useStore((s) => s.tools.left);
  const right = useStore((s) => s.tools.right);
  const setTool = useStore((s) => s.setTool);
  const [last, setLast] = useState<ToolId>(tools[0].id);
  const inFamily = tools.find((t) => t.id === left);
  const current = inFamily ?? tools.find((t) => t.id === last) ?? tools[0];
  const pick = (id: ToolId) => {
    setLast(id);
    setTool('left', id);
  };
  return (
    <Dropdown
      minWidth={230}
      renderButton={({ toggle, open }) => (
        <div className="flex">
          <TBtn
            icon={current.icon}
            label={label}
            active={!!inFamily || open}
            disabled={disabled}
            onClick={() => pick(current.id)}
            onContext={() => setTool('right', current.id)}
            title={`${current.label}${current.key ? ` (${current.key})` : ''} — right-click to assign to the right mouse button`}
            badge={tools.some((t) => t.id === right) ? <span className="absolute right-0.5 top-0.5 rounded-sm bg-[#555e6c] px-[3px] text-[8px] leading-[10px] text-white">R</span> : undefined}
          />
          <Caret onClick={toggle} title={`${label} tools`} />
        </div>
      )}
    >
      {(close) => (
        <>
          <MenuHeader>{label}</MenuHeader>
          {tools.map((t) => (
            <MenuItem
              key={t.id}
              icon={<t.icon size={14} />}
              label={t.label}
              shortcut={t.key}
              radio
              checked={left === t.id}
              onClick={() => {
                pick(t.id);
                close();
              }}
            />
          ))}
        </>
      )}
    </Dropdown>
  );
}

function LayoutPicker({ close }: { close: () => void }) {
  const setLayout = useStore((s) => s.setLayout);
  const cur = useStore((s) => s.layout);
  const [hover, setHover] = useState<{ r: number; c: number } | null>(null);
  const R = 5;
  const C = 5;
  const sel = hover ?? { r: cur.rows, c: cur.cols };
  return (
    <div className="p-2.5">
      <div className="mb-1.5 text-[11px] text-gray-300">
        Viewport layout: <b>{sel.c} × {sel.r}</b>
      </div>
      <div className="inline-grid gap-[3px]" style={{ gridTemplateColumns: `repeat(${C}, 22px)` }} onMouseLeave={() => setHover(null)}>
        {Array.from({ length: R * C }).map((_, i) => {
          const r = Math.floor(i / C) + 1;
          const c = (i % C) + 1;
          const on = r <= sel.r && c <= sel.c;
          return (
            <button
              key={i}
              onMouseEnter={() => setHover({ r, c })}
              onClick={() => {
                setLayout(r, c);
                close();
              }}
              className={`h-[18px] w-[22px] border ${on ? 'border-[#8cb8ff] bg-[#3d8bfd]' : 'border-[#58616f] bg-[#20242a]'}`}
            />
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap gap-1">
        {[
          [1, 1],
          [1, 2],
          [2, 1],
          [2, 2],
          [2, 3],
          [3, 3],
        ].map(([r, c]) => (
          <button
            key={`${r}${c}`}
            onClick={() => {
              setLayout(r, c);
              close();
            }}
            className="rounded-sm border border-[#4a5260] bg-[#363c46] px-1.5 py-0.5 text-[11px] hover:bg-[#4a5260]"
          >
            {c}×{r}
          </button>
        ))}
      </div>
    </div>
  );
}

function MouseAssign() {
  const tools = useStore((s) => s.tools);
  const mprActive = useStore((s) => !!s.mpr);
  const boneReady = useStore((s) => !!(s.mpr && s.bone?.mask && s.bone.seriesUid === s.mpr.seriesUid));
  const setTool = useStore((s) => s.setTool);
  const setWheel = useStore((s) => s.setWheel);
  const sel = 'h-[24px] w-[150px] rounded-sm border border-[#4a5260] bg-[#1f2329] px-1 text-[12px] text-gray-200 outline-none focus:border-[#3d8bfd]';
  const opts = ALL_TOOLS.filter((t) => (t.id !== 'crosshair' || mprActive) && (t.id !== 'bone-brush' || boneReady));
  const row = (label: string, btn: 'left' | 'middle' | 'right') => (
    <label className="flex items-center justify-between gap-3 text-[12px] text-gray-300">
      {label}
      <select className={sel} value={tools[btn]} onChange={(e) => setTool(btn, e.target.value as ToolId)}>
        {opts.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <Dropdown
      minWidth={290}
      renderButton={({ toggle, open }) => <TBtn icon={MousePointer2} label="Mouse" caret active={open} onClick={toggle} title="Assign tools to the mouse buttons and wheel" />}
    >
      {() => (
        <div className="flex flex-col gap-2 p-3">
          <MenuHeader>Mouse buttons</MenuHeader>
          {row('Left button', 'left')}
          {row('Middle button', 'middle')}
          {row('Right button', 'right')}
          <label className="flex items-center justify-between gap-3 text-[12px] text-gray-300">
            Wheel
            <select className={sel} value={tools.wheel} onChange={(e) => setWheel(e.target.value as WheelTool)}>
              <option value="scroll">Scroll</option>
              <option value="zoom">Zoom</option>
              <option value="none">None</option>
            </select>
          </label>
        </div>
      )}
    </Dropdown>
  );
}

/** Contents of the DSA drop-down: switch, mask choice and pixel shift. Pixel-shift controls keep the menu open. */
function DsaMenu({ close }: { close: () => void }) {
  const activeId = useStore((s) => s.activeId);
  const vp = useStore((s) => s.viewports[s.activeId]);
  const st = () => useStore.getState();
  const on = !!vp?.dsa;
  const sh = vp?.dsaShift ?? { x: 0, y: 0 };
  const nudge = (e: React.MouseEvent, dx: number, dy: number) => {
    const k = e.shiftKey ? 5 : 1;
    st().nudgeDsaShift(activeId, dx * k, dy * k);
  };
  const pad = 'flex h-8 w-8 items-center justify-center rounded-sm border border-[#4a5260] bg-[#363c46] text-gray-200 hover:bg-[#4a5260] disabled:opacity-40 pointer-coarse:h-11 pointer-coarse:w-11';
  const fmt = (n: number) => `${n > 0 ? '+' : ''}${n}`;
  return (
    <>
      <MenuHeader>Digital subtraction angiography</MenuHeader>
      <MenuItem
        icon={<Droplets size={14} />}
        label="Enable DSA"
        shortcut="Shift+D"
        checked={on}
        onClick={() => {
          st().toggleDsa(activeId);
          close();
        }}
      />
      <MenuHeader>Mask image</MenuHeader>
      <MenuItem
        label={`Use current image as mask${vp ? ` (Im ${vp.index + 1})` : ''}`}
        disabled={!on}
        onClick={() => {
          if (vp) st().setDsaMask(activeId, vp.index);
          close();
        }}
      />
      <MenuItem
        label="Use first image as mask"
        disabled={!on}
        onClick={() => {
          st().setDsaMask(activeId, 0);
          close();
        }}
      />
      <MenuSep />
      <MenuHeader>Pixel shift — register the mask</MenuHeader>
      <div className={`px-3 pb-2.5 pt-1 ${on ? '' : 'pointer-events-none opacity-40'}`} data-dsa-shift aria-label="Pixel shift">
        <div className="flex items-center gap-3">
          <div className="grid shrink-0 grid-cols-3 gap-1">
            <span />
            <button className={pad} aria-label="Shift mask up" title="Move the mask up (Shift = 5 px)" onClick={(e) => nudge(e, 0, -1)}>
              <ArrowUp size={14} />
            </button>
            <span />
            <button className={pad} aria-label="Shift mask left" title="Move the mask left (Shift = 5 px)" onClick={(e) => nudge(e, -1, 0)}>
              <ArrowLeft size={14} />
            </button>
            <button className={pad} aria-label="Centre mask" title="Back to no shift" onClick={() => st().setDsaShift(activeId, { x: 0, y: 0 })}>
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
            </button>
            <button className={pad} aria-label="Shift mask right" title="Move the mask right (Shift = 5 px)" onClick={(e) => nudge(e, 1, 0)}>
              <ArrowRight size={14} />
            </button>
            <span />
            <button className={pad} aria-label="Shift mask down" title="Move the mask down (Shift = 5 px)" onClick={(e) => nudge(e, 0, 1)}>
              <ArrowDown size={14} />
            </button>
            <span />
          </div>
          <div className="min-w-0 flex-1 space-y-1.5 text-[11.5px] text-gray-300">
            <label className="flex items-center gap-2">
              <span className="w-3 text-gray-400">X</span>
              <input
                type="range"
                aria-label="Pixel shift X"
                min={-DSA_SHIFT_MAX}
                max={DSA_SHIFT_MAX}
                step={1}
                value={sh.x}
                onChange={(e) => st().setDsaShift(activeId, { x: +e.target.value, y: sh.y })}
                className="min-w-0 flex-1 accent-[#3d8bfd]"
              />
              <span className="w-12 text-right tabular-nums text-gray-100" data-shift-x>
                {fmt(sh.x)} px
              </span>
            </label>
            <label className="flex items-center gap-2">
              <span className="w-3 text-gray-400">Y</span>
              <input
                type="range"
                aria-label="Pixel shift Y"
                min={-DSA_SHIFT_MAX}
                max={DSA_SHIFT_MAX}
                step={1}
                value={sh.y}
                onChange={(e) => st().setDsaShift(activeId, { x: sh.x, y: +e.target.value })}
                className="min-w-0 flex-1 accent-[#3d8bfd]"
              />
              <span className="w-12 text-right tabular-nums text-gray-100" data-shift-y>
                {fmt(sh.y)} px
              </span>
            </label>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-[10.5px] leading-snug text-gray-500">Moves the mask over the live image to cancel patient motion. Reset when you pick another mask.</p>
          <button
            className="shrink-0 rounded-sm border border-[#4a5260] bg-[#363c46] px-2 py-1 text-[11.5px] text-gray-200 hover:bg-[#4a5260] disabled:opacity-40"
            aria-label="Reset pixel shift"
            disabled={!sh.x && !sh.y}
            onClick={() => st().setDsaShift(activeId, { x: 0, y: 0 })}
          >
            Reset shift
          </button>
        </div>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// toolbar
// ---------------------------------------------------------------------------

export default function Toolbar() {
  const tools = useStore((s) => s.tools);
  const setTool = useStore((s) => s.setTool);
  const settings = useStore((s) => s.settings);
  const setSettings = useStore((s) => s.setSettings);
  const sync = useStore((s) => s.sync);
  const setSync = useStore((s) => s.setSync);
  const cine = useStore((s) => s.cine);
  const setCine = useStore((s) => s.setCine);
  const mpr = useStore((s) => s.mpr);
  const reformat = useStore((s) => s.reformat);
  const vrt = useStore((s) => s.vrt);
  const panel = useStore((s) => s.ui.panel);
  const activeId = useStore((s) => s.activeId);
  const vp = useStore((s) => s.viewports[s.activeId]);
  const layout = useStore((s) => s.layout);
  const [full, setFull] = useState(false);

  // The whole bar can be folded away to a thin strip; the strip's chevron brings it back.
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem('webdicom.toolbar.hidden') === '1';
    } catch {
      return false;
    }
  });
  const toggleToolbar = () =>
    setHidden((h) => {
      const next = !h;
      try {
        localStorage.setItem('webdicom.toolbar.hidden', next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });

  // Collapsible groups: on wide screens every group starts open; on narrow screens they
  // start collapsed to their name so the bar stays short. The choice is remembered, and on
  // phone widths opening one group closes the others (accordion).
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(EXPANDED_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed as Record<string, boolean>;
      }
    } catch {
      /* file:// or private mode — fall through to the width-based default */
    }
    const wide = typeof window !== 'undefined' && window.innerWidth >= 1250;
    return Object.fromEntries(CLUSTER_LABELS.map((l) => [l, wide]));
  });
  const toggleCluster = (label: string) => {
    setExpanded((prev) => {
      const isOpen = !!prev[label];
      const next: Record<string, boolean> = {};
      if (!isOpen && typeof window !== 'undefined' && window.innerWidth < 900) {
        for (const k of Object.keys(prev)) next[k] = false;
        next[label] = true;
      } else {
        Object.assign(next, prev, { [label]: !isOpen });
      }
      try {
        localStorage.setItem(EXPANDED_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // Auto-compact: measure the natural width of the labelled layout; when it does not fit,
  // switch to icon-only buttons (tooltips keep the names) and switch back once there is room.
  const barRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const naturalW = useRef(0);
  const sigRef = useRef('');
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    // everything that changes how wide the labelled layout is
    const sig = `${mpr ? 1 : 0}|${layout.cols}x${layout.rows}|${JSON.stringify(expanded)}`;
    const check = () => {
      if (!compact) {
        naturalW.current = el.scrollWidth;
        sigRef.current = sig;
        if (el.scrollWidth > el.clientWidth + 1) setCompact(true);
      } else if (sigRef.current !== sig) {
        // the content changed while icon-only, so the labelled width remembered earlier is stale:
        // try the labelled layout again and let the measurement above decide
        naturalW.current = 0;
        sigRef.current = sig;
        setCompact(false);
      } else if (naturalW.current && el.clientWidth >= naturalW.current) {
        setCompact(false);
      }
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact, mpr, layout.cols, layout.rows, expanded, hidden]);

  const st = () => useStore.getState();
  const noImage = !vp?.seriesUid && !vp?.mprPlane;
  const stackOnly = !vp?.seriesUid || !!vp?.mprPlane; // features that work on a plain series, not on MPR planes
  const transformed = !!vp && (vp.flipH || vp.flipV || ((vp.rotation % 360) + 360) % 360 !== 0);
  const studying = useStore((s) => s.studies);
  const comparing = !!(vp?.fusion || vp?.subtract);
  // say "PET", "SPECT" or "Sub" on the button so the fusion is visible without opening the menu
  const compareTag = vp?.fusion
    ? (() => {
        const pe = findSeries(studying, vp.fusion!.seriesUid);
        const k = pe ? detectNuclear(pe).kind : '';
        return k === 'NM' ? 'SPECT' : k === 'PT' ? 'PET' : 'Fusion';
      })()
    : vp?.subtract
      ? 'Sub'
      : 'Compare';

  const activeStudyUid = () => {
    const s = useStore.getState();
    const v = s.viewports[s.activeId];
    const seriesUid = v?.mprPlane ? s.mpr?.seriesUid : v?.seriesUid;
    return findSeries(s.studies, seriesUid ?? null)?.studyUid ?? null;
  };

  const toggleFull = async () => {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen?.();
      setFull(true);
    } else {
      await document.exitFullscreen?.();
      setFull(false);
    }
  };

  const mouseTool = (t: ToolDef) => (
    <TBtn
      key={t.id}
      icon={t.icon}
      label={t.label === 'Windowing' ? 'Window' : t.label === 'Magnifier' ? 'Magnify' : t.label}
      title={`${t.label}${t.key ? ` (${t.key})` : ''} — click: left mouse button · right-click: assign to the right button`}
      active={tools.left === t.id}
      onClick={() => setTool('left', t.id)}
      onContext={() => setTool('right', t.id)}
      badge={tools.right === t.id ? <span className="absolute right-0.5 top-0.5 rounded-sm bg-[#555e6c] px-[3px] text-[8px] leading-[10px] text-white">R</span> : undefined}
    />
  );

  return (
    <CompactCtx.Provider value={compact}>
    <CollapseCtx.Provider value={{ expanded, toggle: toggleCluster }}>
    {hidden ? (
      <div
        role="button"
        tabIndex={0}
        aria-label="Show toolbar"
        title="Show toolbar"
        data-toolbar-strip="true"
        onClick={toggleToolbar}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            toggleToolbar();
          }
        }}
        className="flex h-5 shrink-0 cursor-pointer items-center justify-end border-b border-black bg-[#262b32] px-2 text-gray-400 hover:bg-[#2f353e] hover:text-white"
      >
        <ChevronDown size={13} />
      </div>
    ) : (
    <div
      ref={barRef}
      data-compact={compact ? 'true' : 'false'}
      className={`flex shrink-0 touch-manipulation select-none items-stretch gap-[3px] border-b border-black bg-[#262b32] px-1 py-[5px] ${compact ? 'flex-wrap' : 'flex-nowrap overflow-hidden'}`}
    >
      {/* ───────────── FILE ───────────── */}
      <Cluster label="File">
        <Dropdown renderButton={({ toggle, open }) => <TBtn icon={FolderOpen} label="Open" caret active={open} onClick={toggle} title="Open DICOM files, folders or the sample study" />}>
          {(close) => (
            <>
              <MenuItem icon={<FilePlus2 size={14} />} label="Open DICOM files…" shortcut="Ctrl+O" onClick={() => { close(); fileActions.openFiles(); }} />
              <MenuItem icon={<FolderPlus size={14} />} label="Open folder…" onClick={() => { close(); fileActions.openFolder(); }} />
              <MenuItem icon={<Activity size={14} />} label="Load sample study (CT chest phantom)" onClick={() => { close(); loadDemo(); }} />
              <MenuSep />
              <MenuItem icon={<Trash2 size={14} />} label="Close all studies" onClick={() => { close(); st().clearAll(); }} />
            </>
          )}
        </Dropdown>
        <Dropdown minWidth={270} renderButton={({ toggle, open }) => <TBtn icon={Database} label="Study" caret active={open} onClick={toggle} title="Query/retrieve, send and edit the patient identity of a study" />}>
          {(close) => (
            <>
              <MenuHeader>Network (DICOMweb)</MenuHeader>
              <MenuItem icon={<Search size={14} />} label="Query & retrieve…" onClick={() => { st().openDialog('query'); close(); }} />
              <MenuItem
                icon={<Send size={14} />}
                label="Send active study…"
                disabled={!activeStudyUid()}
                onClick={() => {
                  const uid = activeStudyUid();
                  if (uid) void sendStudy(uid);
                  close();
                }}
              />
              <MenuSep />
              <MenuHeader>Patient</MenuHeader>
              <MenuItem
                icon={<UserPen size={14} />}
                label="Edit patient identity…"
                disabled={!activeStudyUid()}
                onClick={() => {
                  const uid = activeStudyUid();
                  if (uid) st().openDialog('patient', uid);
                  close();
                }}
              />
            </>
          )}
        </Dropdown>
        <Dropdown renderButton={({ toggle, open }) => <TBtn icon={Download} label="Export" caret active={open} onClick={toggle} disabled={noImage && !mpr} title="Export viewport images, DICOM objects or video" />}>
          {(close) => (
            <>
              <MenuItem icon={<ImageIcon size={14} />} label="Save viewport as PNG" onClick={() => { exportViewport('png'); close(); }} />
              <MenuItem icon={<ImageIcon size={14} />} label="Save viewport as JPEG" onClick={() => { exportViewport('jpeg'); close(); }} />
              <MenuItem icon={<Copy size={14} />} label="Copy viewport to clipboard" onClick={() => { exportViewport('clipboard'); close(); }} />
              <MenuSep />
              <MenuItem
                icon={<FileText size={14} />}
                label="Export series as DICOM…"
                onClick={() => {
                  st().openDialog('dicom-export');
                  close();
                }}
                disabled={!activeStudyUid()}
              />
              <MenuItem
                icon={<Film size={14} />}
                label={`Export series as video… (${stackInfo(activeId).count} images)`}
                onClick={() => {
                  st().openDialog('video');
                  close();
                }}
                disabled={stackInfo(activeId).count < 2}
              />
            </>
          )}
        </Dropdown>
      </Cluster>

      {/* ───────────── TOOLS (mouse + measurement) ───────────── */}
      <Cluster label="Tools">
        {MOUSE_TOOLS.filter((t) => t.id !== 'rotate').map(mouseTool)}
        {mpr && (
          <TBtn
            icon={Crosshair}
            label="Crosshair"
            title="MPR crosshair tool — click or drag to position all planes (C toggles the lines)"
            active={tools.left === 'crosshair' && mpr.crosshair}
            onClick={() => {
              setTool('left', 'crosshair');
              st().setMprCrosshair(true);
            }}
            onContext={() => setTool('right', 'crosshair')}
          />
        )}
        <div className="mx-1 w-px self-stretch bg-[#3b424d]" />
        {mouseTool(LENGTH)}
        <ToolFamily label="Angle" tools={ANGLE_TOOLS} />
        <ToolFamily label="ROI" tools={ROI_TOOLS} />
        <ToolFamily label="Annotate" tools={NOTE_TOOLS} />
        <TBtn
          icon={Trash2}
          label="Clear"
          title="Delete all measurements on the current image (Shift+Del)"
          onClick={clearImageAnnotations}
          disabled={!currentImageKey(activeId)}
        />
        <div className="mx-1 w-px self-stretch bg-[#3b424d]" />
        <MouseAssign />
      </Cluster>

      {/* ───────────── IMAGE ───────────── */}
      <Cluster label="Image">
        <Dropdown minWidth={240} renderButton={({ toggle, open }) => <TBtn icon={SlidersHorizontal} label="Presets" caret active={open} onClick={toggle} title="Window / level presets (0–9)" />}>
          {(close) => (
            <>
              <MenuHeader>Window presets</MenuHeader>
              {WL_PRESETS.map((p) => (
                <MenuItem
                  key={p.id}
                  label={p.wc !== undefined ? `${p.name}   (${p.wc} / ${p.ww})` : p.name}
                  shortcut={p.key}
                  onClick={() => {
                    st().applyPreset(p.id);
                    close();
                  }}
                />
              ))}
              <MenuSep />
              <MenuItem label="Custom window / level…" onClick={() => { st().openDialog('wl'); close(); }} />
            </>
          )}
        </Dropdown>
        <TBtn icon={Contrast} label="Invert" title="Invert (I)" active={!!vp?.invert} onClick={() => st().toggleInvert(activeId)} disabled={noImage} />
        <Dropdown renderButton={({ toggle, open }) => <TBtn icon={Palette} label="Color" caret active={open || (vp?.palette ?? 'gray') !== 'gray'} onClick={toggle} title="Colour look-up table" disabled={noImage} />}>
          {(close) => (
            <>
              <MenuHeader>Colour palette</MenuHeader>
              {PALETTE_NAMES.map((p) => (
                <MenuItem key={p.id} label={p.label} checked={(vp?.palette ?? 'gray') === p.id} radio onClick={() => { st().setPalette(activeId, p.id); close(); }} />
              ))}
            </>
          )}
        </Dropdown>
        <div className="mx-1 w-px self-stretch bg-[#3b424d]" />
        <Dropdown minWidth={230} renderButton={({ toggle, open }) => <TBtn icon={Eye} label="Overlay" caret active={open} onClick={toggle} title="Text overlay, ruler, orientation markers" />}>
          {() => (
            <>
              <MenuHeader>Text overlay</MenuHeader>
              {(['full', 'minimal', 'none'] as const).map((l) => (
                <MenuItem key={l} label={l === 'full' ? 'Full' : l === 'minimal' ? 'Minimal' : 'Hidden'} radio checked={settings.overlay === l} onClick={() => setSettings({ overlay: l })} />
              ))}
              <MenuSep />
              <MenuItem label="Scale ruler" checked={settings.ruler} onClick={() => setSettings({ ruler: !settings.ruler })} />
              <MenuItem label="Orientation markers" checked={settings.orientation} onClick={() => setSettings({ orientation: !settings.orientation })} />
              <MenuItem label="Measurements" checked={settings.showAnnotations} onClick={() => setSettings({ showAnnotations: !settings.showAnnotations })} />
              <MenuItem label="Smooth interpolation" checked={settings.smooth} onClick={() => setSettings({ smooth: !settings.smooth })} />
            </>
          )}
        </Dropdown>
        <TBtn icon={FileText} label="Tags" title="Show the DICOM tags of the current image (T)" onClick={() => st().openDialog('tags')} disabled={noImage && !mpr} />
      </Cluster>

      {/* ───────────── TRANSFORM ───────────── */}
      <Cluster label="Transform">
        {mouseTool({ id: 'rotate', label: 'Rotate', icon: RotateCw })}
        <Dropdown
          minWidth={250}
          renderButton={({ toggle, open }) => (
            <TBtn
              icon={Rotate3d}
              label="Transform"
              caret
              active={open || transformed}
              onClick={toggle}
              disabled={noImage}
              title="Flip and rotate the image"
              badge={transformed ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[#3d8bfd]" /> : undefined}
            />
          )}
        >
          {(close) => (
            <>
              <MenuHeader>Flip</MenuHeader>
              <MenuItem icon={<FlipHorizontal2 size={14} />} label="Flip horizontally" shortcut="H" checked={!!vp?.flipH} onClick={() => { st().toggleFlip(activeId, 'h'); close(); }} />
              <MenuItem icon={<FlipVertical2 size={14} />} label="Flip vertically" shortcut="V" checked={!!vp?.flipV} onClick={() => { st().toggleFlip(activeId, 'v'); close(); }} />
              <MenuSep />
              <MenuHeader>Rotate</MenuHeader>
              <MenuItem icon={<RotateCcw size={14} />} label="Rotate 90° left" shortcut="Shift+R" onClick={() => { st().rotateBy(activeId, -90); close(); }} />
              <MenuItem icon={<RotateCw size={14} />} label="Rotate 90° right" shortcut="R" onClick={() => { st().rotateBy(activeId, 90); close(); }} />
              <MenuItem icon={<RefreshCw size={14} />} label="Rotate 180°" onClick={() => { st().rotateBy(activeId, 180); close(); }} />
              <MenuSep />
              <MenuItem
                label="Reset flip & rotation"
                disabled={!transformed}
                onClick={() => {
                  st().patchView(activeId, { rotation: 0, flipH: false, flipV: false });
                  close();
                }}
              />
            </>
          )}
        </Dropdown>
        <TBtn icon={RefreshCw} label="Reset" title="Reset zoom, pan, rotation, flip, window, palette and comparison (Backspace)" onClick={() => st().resetView(activeId)} disabled={noImage} />
        <Dropdown minWidth={210} renderButton={({ toggle, open }) => <TBtn icon={Layers} label="Reformat" caret active={open || reformat?.viewportId === activeId} onClick={toggle} disabled={noImage} title="Change the active series viewing plane" />}>
          {(close) => (
            <>
              <MenuHeader>Reformat active series</MenuHeader>
              {(['axial', 'coronal', 'sagittal'] as const).map((plane) => (
                <MenuItem key={plane} label={plane[0].toUpperCase() + plane.slice(1)} radio checked={reformat?.viewportId === activeId && reformat.plane === plane} onClick={() => { void st().enterReformat(plane); close(); }} />
              ))}
              {reformat?.viewportId === activeId && <><MenuSep /><MenuItem label="Return to source series" onClick={() => { st().exitReformat(); close(); }} /></>}
            </>
          )}
        </Dropdown>
      </Cluster>

      {/* ───────────── SERIES ───────────── */}
      <Cluster label="Series">
        <div className="flex">
          <TBtn icon={cine.playing ? Pause : Play} label="Cine" title="Play / pause cine (Space)" active={cine.playing} onClick={() => setCine({ playing: !cine.playing })} />
          <Dropdown
            minWidth={230}
            renderButton={({ toggle }) => <Caret onClick={toggle} title="Cine speed and mode" />}
          >
            {() => (
              <div className="px-3 py-2">
                <div className="mb-1 flex justify-between text-[11px] text-gray-300">
                  <span>Speed</span>
                  <b>{cine.fps} fps</b>
                </div>
                <input type="range" min={1} max={60} value={cine.fps} onChange={(e) => setCine({ fps: +e.target.value })} className="w-full accent-[#3d8bfd]" />
                <div className="mt-2 flex gap-1">
                  {(['loop', 'bounce'] as const).map((m) => (
                    <button key={m} onClick={() => setCine({ mode: m })} className={`flex-1 rounded-sm border px-2 py-1 text-[11px] ${cine.mode === m ? 'border-[#3d8bfd] bg-[#3d8bfd]/30' : 'border-[#4a5260] bg-[#363c46]'}`}>
                      {m === 'loop' ? 'Loop' : 'Back & forth'}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Dropdown>
        </div>
        <Dropdown minWidth={250} renderButton={({ toggle, open }) => <TBtn icon={Link2} label="Sync" caret active={open || sync.scroll !== 'off' || sync.wl || sync.view} onClick={toggle} title="Synchronise scrolling, window and zoom between viewports" />}>
          {() => (
            <>
              <MenuHeader>Scrolling</MenuHeader>
              <MenuItem label="Off" radio checked={sync.scroll === 'off'} onClick={() => setSync({ scroll: 'off' })} />
              <MenuItem label="By slice position (same frame of reference)" radio checked={sync.scroll === 'position'} onClick={() => setSync({ scroll: 'position' })} />
              <MenuItem label="By image index" radio checked={sync.scroll === 'index'} onClick={() => setSync({ scroll: 'index' })} />
              <MenuSep />
              <MenuHeader>Other</MenuHeader>
              <MenuItem label="Synchronise window / level" checked={sync.wl} onClick={() => setSync({ wl: !sync.wl })} />
              <MenuItem label="Synchronise zoom / pan / rotation" checked={sync.view} onClick={() => setSync({ view: !sync.view })} />
              <MenuSep />
              <MenuItem label="Show reference lines" checked={settings.refLines} onClick={() => setSettings({ refLines: !settings.refLines })} />
            </>
          )}
        </Dropdown>
      </Cluster>

      {/* ───────────── 3D · COMPARE ───────────── */}
      <Cluster label="3D · Compare">
        <TBtn icon={Box} label="MPR" title="Multiplanar reconstruction — linked axial, coronal and sagittal planes plus curved MPR (M)" active={!!mpr} onClick={() => (mpr ? st().exitMpr() : void st().enterMpr())} disabled={noImage && !mpr} />
        <TBtn
          icon={Cuboid}
          label="VRT"
          title="Volume rendering with scissors — 3D view in its own viewport (Shift+V)"
          active={!!vrt}
          onClick={() => (vrt ? st().exitVrt() : st().enterVrt())}
          disabled={noImage && !vrt}
        />
        <TBtn
          icon={Route}
          label="Centerline"
          title="Vessel centerline — CTA tracking, cross sections and straightened CPR (Shift+C)"
          testId="open-centerline"
          onClick={() => void st().enterCenterline()}
          disabled={(noImage && !mpr && !vrt) || vrt?.status === 'loading' || mpr?.status === 'loading'}
        />
        <Dropdown
          minWidth={300}
          renderButton={({ toggle, open }) => (
            <div className="flex">
              <TBtn
                icon={Droplets}
                label="DSA"
                active={!!vp?.dsa || open}
                onClick={() => st().toggleDsa(activeId)}
                disabled={stackOnly}
                title="Digital subtraction angiography — click to switch on / off (Shift+D); arrow: mask and pixel shift"
                badge={vp && (vp.dsaShift?.x || vp.dsaShift?.y) ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[#ffd633]" /> : undefined}
              />
              <Caret onClick={toggle} title="DSA options" />
            </div>
          )}
        >
          {(close) => <DsaMenu close={close} />}
        </Dropdown>
        <Dropdown
          minWidth={300}
          renderButton={({ toggle, open }) => (
            <TBtn
              icon={Layers}
              label={compareTag}
              caret
              active={open || comparing}
              onClick={toggle}
              disabled={stackOnly}
              title="PET-CT fusion and series subtraction"
              badge={comparing ? <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[#3d8bfd]" /> : undefined}
            />
          )}
        >
          {(close) => (
            <>
              <MenuHeader>Second series</MenuHeader>
              <MenuItem icon={<Blend size={14} />} label="Fusion — PET-CT overlay…" shortcut="Shift+F" checked={!!vp?.fusion} onClick={() => { st().openDialog('fusion'); close(); }} />
              <MenuItem icon={<Minus size={14} />} label="Subtraction — pre- vs post-contrast…" checked={!!vp?.subtract} onClick={() => { st().openDialog('fusion', 'subtract'); close(); }} />
              <MenuSep />
              <MenuItem
                icon={<Trash2 size={14} />}
                label="Clear fusion / subtraction"
                disabled={!comparing}
                onClick={() => {
                  if (vp?.fusion) st().setFusion(activeId, null);
                  if (vp?.subtract) st().setSubtract(activeId, null);
                  close();
                }}
              />
            </>
          )}
        </Dropdown>
      </Cluster>

      {/* ───────────── APP ───────────── */}
      <Cluster label="App" className="ml-auto">
        <TBtn icon={PanelLeft} label="Browser" title="Show / hide the study browser (Tab)" active={panel} onClick={st().togglePanel} />
        <Dropdown minWidth={150} renderButton={({ toggle, open }) => <TBtn icon={LayoutGrid} label={`${layout.cols}×${layout.rows}`} caret active={open} onClick={toggle} title="Viewport layout" />}>
          {(close) => <LayoutPicker close={close} />}
        </Dropdown>
        <TBtn icon={full ? Minimize : Maximize} label="Full" title="Toggle full screen (F)" onClick={toggleFull} />
        <TBtn icon={Settings} label="Settings" onClick={() => st().openDialog('settings')} />
        <TBtn icon={CircleHelp} label="Help" title="Keyboard shortcuts and help (F1)" onClick={() => st().openDialog('help')} />
      </Cluster>
      <button
        onClick={toggleToolbar}
        title="Hide toolbar"
        aria-label="Hide toolbar"
        data-toolbar-toggle
        className="flex w-[20px] shrink-0 items-center justify-center rounded-sm text-gray-500 hover:bg-[#3a414c] hover:text-white"
      >
        <ChevronUp size={13} />
      </button>
    </div>
    )}
    </CollapseCtx.Provider>
    </CompactCtx.Provider>
  );
}
