import { useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import { PLANE_COLORS } from '../../state/store';
import { apply, clamp, inverse, viewMatrix, type Mat } from '../../viewer/math';
import { cursorFromPlane, cursorIndex, cursorInPlane, planeDims, sliceFrame, type Plane } from '../../viewer/volume';
import { toVoxel } from '../../viewer/centerline/geometry';
import { contourRadius, crossSection, straightenedCPR } from '../../viewer/centerline/reformat';
import type { Branch, PaneId, Workspace } from './useCenterline';
import { dot, image, label, line, ruler, tickSpacing, useCanvas, xy } from './canvas';

export function Pane({ ws, id, title, color, tools, children }: {
  ws: Workspace; id: PaneId; title: string; color?: string; tools?: ReactNode; children: ReactNode;
}) {
  const enlarged = ws.max === id;
  const action = enlarged ? 'Restore layout' : `Maximise ${title}`;
  return (
    <div data-centerline-pane={id} hidden={!!ws.max && !enlarged}
      className="group relative min-h-0 min-w-0 overflow-hidden border bg-black text-[11px]"
      style={{ borderColor: color ? `${color}55` : '#30353c' }}
      onDoubleClick={(e) => {
        if (e.target instanceof HTMLCanvasElement && (!color || ws.mode === 'navigate')) ws.toggleMax(id);
      }}>
      {children}
      <span className="pointer-events-none absolute left-1.5 top-1 rounded-sm bg-black/55 px-1.5 py-0.5 font-semibold text-gray-200 max-sm:text-[10px]" style={{ color }}>{title}</span>
      <div className="absolute right-1.5 top-1 flex items-center gap-1 text-[10px] text-gray-200">
        {tools}
        <button aria-label={action} title={action} onClick={() => ws.toggleMax(id)}
          className={`rounded-sm bg-black/65 p-1 hover:text-white ${enlarged ? '' : 'opacity-0 group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100'}`}>
          {enlarged ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
        </button>
      </div>
    </div>
  );
}

const planeNames = { axial: 'Axial', coronal: 'Coronal', sagittal: 'Sagittal' };
const initial = { zoom: 1, panX: 0, panY: 0, rotation: 0, flipH: false, flipV: false };

export function PlanePane({ ws, plane }: { ws: Workspace; plane: Plane }) {
  const { vol, cursor, wl, branches, active, mode } = ws;
  const color = PLANE_COLORS[plane];
  const key = plane === 'axial' ? 'k' : plane === 'coronal' ? 'j' : 'i';
  const dims = planeDims(vol, plane);
  const index = clamp(Math.round(cursorIndex(plane, cursor)), 0, dims.count - 1);
  const [view, setView] = useState(initial);
  const matrix = useRef<Mat | null>(null);
  const drag = useRef<{ button: number; x: number; y: number; view: typeof view } | null>(null);
  const base = useMemo(() => image(sliceFrame(vol, plane, index, { n: 1, mode: 'avg' }), wl), [vol, plane, index, wl]);
  const paths = useMemo(() => branches.filter((b) => b.visible).map((branch) => ({
    branch,
    pts: branch.points.map(({ p }) => {
      const c = toVoxel(vol, p);
      const [x, y] = cursorInPlane(vol, plane, c);
      return { x, y, z: c[key] };
    }),
  })), [branches, plane, key, vol]);

  function scrollTo(i: number) {
    ws.setFree({ ...cursor, [key]: clamp(i, 0, dims.count - 1) });
  }
  const ref = useCanvas((g, w, h) => {
    const { m, k } = viewMatrix(w, h, dims, view);
    matrix.current = m;
    const [left, top] = apply(m, 0, 0), [right, bottom] = apply(m, dims.cols, dims.rows);
    g.drawImage(base, left, top, right - left, bottom - top);
    g.save();
    g.beginPath();
    g.rect(left, top, right - left, bottom - top);
    g.clip();
    for (const { branch, pts } of paths) {
      // Faint full projection, bright only at the displayed slice.
      g.strokeStyle = branch.color;
      g.lineWidth = 1.2;
      g.globalAlpha = 0.35;
      g.beginPath();
      for (const q of pts) g.lineTo(...apply(m, q.x, q.y));
      g.stroke();
      g.globalAlpha = 1;
      for (const q of pts) {
        if (Math.abs(q.z - index) < 0.55) dot(g, ...apply(m, q.x, q.y), 1.75, branch.color);
      }
      if (branch === active && mode === 'end') {
        const [sx, sy] = apply(m, ...cursorInPlane(vol, plane, toVoxel(vol, branch.seed)));
        dot(g, sx, sy, 4, branch.color, true);
        label(g, 'Seed', sx + 7, sy - 5);
      }
    }
    const [x, y] = apply(m, ...cursorInPlane(vol, plane, cursor));
    line(g, left, y, right, y, color + '9c');
    line(g, x, top, x, bottom, color + '9c');
    if (active && !ws.free && active.visible) {
      dot(g, x, y, 6.5, '#14181c99', true);
      dot(g, x, y, 2.5, active.color);
    }
    g.restore();
    label(g, `Im ${index + 1}/${dims.count}`, 7, h - 21);
    label(g, `W ${Math.round(wl.ww)}  L ${Math.round(wl.wc)}`, 7, h - 7);
    ruler(g, w - 10, h - 10, k);
  }, (e) => {
    const step = Math.sign(e.deltaY) * (ws.invertWheel ? -1 : 1);
    if (e.ctrlKey || e.metaKey) {
      const zoom = clamp(view.zoom * Math.exp(-step * 0.15), 0.4, 20);
      const x = e.offsetX - ref.current!.clientWidth / 2, y = e.offsetY - ref.current!.clientHeight / 2;
      setView({ ...view, zoom, panX: x - (x - view.panX) * zoom / view.zoom, panY: y - (y - view.panY) * zoom / view.zoom });
    } else scrollTo(index + step * (e.shiftKey ? 10 : 1));
  });

  function place(px: number, py: number) {
    const m = matrix.current!;
    const [x, y] = apply(inverse(m), px, py);
    if (x < 0 || x >= dims.cols || y < 0 || y >= dims.rows) return;
    if (mode === 'navigate') {
      // A projected track can cross itself; prefer the station closest to the current slice.
      let best = Infinity, pick: { b: Branch; index: number } | null = null;
      for (const { branch, pts } of paths) {
        for (const [i, q] of pts.entries()) {
          const d = Math.hypot((q.x - x) * m.a, (q.y - y) * m.d);
          const score = d + 0.025 * Math.abs(q.z - index);
          if (d < 6 && score < best) { best = score; pick = { b: branch, index: i }; }
        }
      }
      if (pick) return ws.focus(pick.b, pick.index);
    }
    ws.pick(cursorFromPlane(vol, plane, { ...cursor, [key]: index }, x, y));
  }
  function down(e: PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture(e.pointerId);
    const [x, y] = xy(e);
    drag.current = { x, y, view, button: e.shiftKey ? 1 : e.button };
    if (!drag.current.button && mode === 'navigate') place(x, y);
  }
  function move(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    if (!d) return;
    const [x, y] = xy(e);
    if (d.button === 2) setView({ ...d.view, zoom: clamp(d.view.zoom * Math.exp((d.y - y) / 130), 0.4, 20) });
    else if (d.button === 1) setView({ ...d.view, panX: d.view.panX + x - d.x, panY: d.view.panY + y - d.y });
    else if (mode === 'navigate') place(x, y);
  }
  function up(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    drag.current = null;
    if (d?.button === 0 && mode !== 'navigate') place(...xy(e));
  }
  return (
    <Pane ws={ws} id={plane} title={planeNames[plane]} color={color} tools={view !== initial && (
      <button className="rounded-sm bg-black/65 px-1 py-0.5" onClick={() => setView(initial)} aria-label={`Reset ${plane} view`}>reset</button>
    )}>
      <canvas ref={ref} className="block h-full w-full cursor-crosshair touch-none" aria-label={`${planeNames[plane]} CT`}
        title="Click or drag to navigate · wheel to scroll · right drag or Ctrl+wheel to zoom · Shift+drag to pan"
        onContextMenu={(e) => e.preventDefault()} onPointerDown={down} onPointerMove={move} onPointerUp={up}
        onPointerCancel={() => { drag.current = null; }} />
      <input type="range" aria-label={`${planeNames[plane]} slice`} className="absolute bottom-1 left-[15%] hidden w-[70%] accent-blue-400 pointer-coarse:block"
        value={index} max={dims.count - 1} onChange={(e) => scrollTo(+e.target.value)} />
    </Pane>
  );
}

/** Both reformats share a stable field across the branch, so a narrowing
 * appears smaller rather than being automatically magnified. */
function field(b: Branch) {
  return clamp(Math.max(b.stats.mean * 3.5, b.stats.max * 0.8), 12, 70);
}

export function SectionPane({ ws }: { ws: Workspace }) {
  const { vol, wl } = ws;
  const b = ws.active!, point = ws.point!, lumen = point.lumen;
  const [zoom, setZoom] = useState(1);
  const half = field(b) / zoom;
  const src = useMemo(() => image(crossSection(vol, point, half), wl), [vol, point, half, wl]);
  const ref = useCanvas((g, w, h) => {
    const side = Math.min(w, h) - 3, scale = side / (2 * half);
    const x = (w - side) / 2, y = (h - side) / 2;
    const pad = scale * half / (src.width - 1);
    g.drawImage(src, x - pad, y - pad, side + 2 * pad, side + 2 * pad);
    if (lumen) {
      g.beginPath();
      lumen.radii.forEach((r, i) => {
        const a = i * 2 * Math.PI / lumen.radii.length;
        g.lineTo(w / 2 + Math.cos(a) * scale * r, h / 2 + Math.sin(a) * scale * r);
      });
      g.closePath();
      g.strokeStyle = b.color;
      g.lineWidth = 1.25;
      g.stroke();
      label(g, `Ø ${lumen.diameter.toFixed(1)} mm  (${lumen.min.toFixed(1)} × ${lumen.max.toFixed(1)})`, x + 7, h - 23);
      label(g, `Area ${Math.round(lumen.area)} mm²`, x + 7, h - 9);
    } else label(g, 'No closed contour', x + 7, h - 9, '#ffc780');
    ruler(g, x + side - 10, h - 10, scale, 5);
  }, (e) => {
    const step = Math.sign(e.deltaY);
    if (e.ctrlKey || e.metaKey) setZoom(clamp(zoom * Math.exp(-step * 0.15), 0.5, 5));
    else ws.advance(step * (e.shiftKey ? 10 : 1));
  });
  return (
    <Pane ws={ws} id="section" title="Cross-section ⟂ centerline" tools={zoom !== 1 && <button onClick={() => setZoom(1)}>reset</button>}>
      <canvas ref={ref} aria-label="Perpendicular cross-section" className="block h-full w-full" title="Wheel to move along the vessel · Ctrl+wheel to zoom" />
    </Pane>
  );
}

export function CPRPane({ ws }: { ws: Workspace }) {
  const { vol, wl, rotation } = ws;
  const b = ws.active!, current = ws.point!.s;
  const [zoom, setZoom] = useState(1);
  const half = field(b) / zoom;
  const frame = useMemo(() => straightenedCPR(vol, b.points, half, rotation), [vol, b.points, half, rotation]);
  const src = useMemo(() => image(frame, wl), [frame, wl]);
  const transform = useRef({ left: 0, scale: 1 });
  const drag = useRef<{ x: number; s: number } | null>(null);
  const ref = useCanvas((g, w, h) => {
    const scale = h / (half * 2);
    const width = b.stats.length * scale;
    const left = width < w ? (w - width) / 2 : clamp(w / 2 - current * scale, w - width, 0);
    transform.current = { left, scale };
    const dx = width / (src.width - 1), dy = h / (src.height - 1);
    g.drawImage(src, left - dx / 2, -dy / 2, width + dx, h + dy);
    for (const sign of [1, -1]) {
      g.beginPath();
      let drawing = false;
      for (const pt of b.points) {
        const x = left + scale * pt.s;
        if (x < -dx || x > w + dx) continue;
        const r = contourRadius(pt, rotation + (sign < 0 ? 180 : 0));
        if (r === null) { drawing = false; continue; }
        const y = h / 2 + sign * r * scale;
        if (drawing) g.lineTo(x, y); else g.moveTo(x, y);
        drawing = true;
      }
      g.strokeStyle = b.color;
      g.lineWidth = 1.15;
      g.stroke();
    }
    const marker = left + scale * current;
    line(g, marker, 0, marker, h, '#fff');
    const right = marker > w - 65;
    label(g, `${current.toFixed(1)} mm`, right ? marker - 4 : marker + 4, h - 22, '#fff', right ? 'right' : 'left');
    if (marker < w - 200 || marker > 165) {
      const room = marker < w - 200;
      label(g, `rotation ${rotation}°  ·  ±${Math.round(half)} mm`, room ? w - 8 : 8, h - 22, '#eee', room ? 'right' : 'left');
    }
    const tick = tickSpacing(w / scale, w / 30);
    for (let i = 0; i * tick <= b.stats.length; i++) {
      const x = left + scale * i * tick;
      if (x < 0 || x > w) continue;
      line(g, x, h, x, h - (i % 5 === 0 ? 8 : 5), '#ffffffaa');
      if (i % 5 === 0) label(g, `${i * tick}`, x + 2, h - 9, '#eee', 'left', 9);
    }
  }, (e) => {
    const step = Math.sign(e.deltaY);
    if (e.ctrlKey || e.metaKey) setZoom(clamp(zoom * Math.exp(-step * 0.15), 0.5, 5));
    else ws.advance(step * (e.shiftKey ? 10 : 1));
  });
  return (
    <Pane ws={ws} id="cpr" title="Straightened CPR" tools={
      <label className="flex items-center gap-1 rounded-sm bg-black/55 px-1 py-0.5 max-sm:translate-y-6">
        <span className="max-sm:hidden">rotate</span><input aria-label="Rotate straightened CPR" type="range" min={0} max={360} value={rotation} className="w-[72px] accent-[#3d8bfd]"
          onChange={(e) => ws.setRotation(+e.target.value)} />
      </label>
    }>
      <canvas ref={ref} className="block h-full w-full cursor-ew-resize touch-none" aria-label="Straightened CPR"
        title="Click or drag to move along the vessel · Ctrl+wheel to zoom"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const [x] = xy(e);
          drag.current = { x, s: current };
        }}
        onPointerMove={(e) => {
          if (drag.current) ws.seek(drag.current.s + (drag.current.x - xy(e)[0]) / transform.current.scale);
        }}
        onPointerUp={(e) => {
          const [x] = xy(e);
          if (drag.current && Math.abs(x - drag.current.x) < 3) ws.seek((x - transform.current.left) / transform.current.scale);
          drag.current = null;
        }}
        onPointerCancel={() => { drag.current = null; }} />
    </Pane>
  );
}
