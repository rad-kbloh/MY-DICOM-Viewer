import { useRef, useState, type PointerEvent } from 'react';
import type { V3 } from '../../dicom/types';
import type { Volume } from '../../viewer/volume';
import { clamp, sub } from '../../viewer/math';
import { toPatient } from '../../viewer/centerline/geometry';
import { dot, label, line, useCanvas, xy } from './canvas';
import { Pane } from './Panes';
import { findingColor, findingValue } from './Profile';
import type { Workspace, Branch } from './useCenterline';

const initial = { yaw: -0.36, tilt: -0.16, zoom: 1 };
const scale = ['#49baff', '#27d6cf', '#75df75', '#ddda49', '#ff9449'];

/** Sweep spheres of the measured equivalent diameter in patient space. A small
 * software depth buffer resolves occlusions, including overlapping branches,
 * without requiring WebGL. Render only on camera/geometry/size changes. */
function model(vol: Volume, branches: Branch[], view: typeof initial, width: number, height: number) {
  const canvas = document.createElement('canvas');
  const ratio = Math.min(2, 1200 / Math.max(width, height));
  const w = canvas.width = Math.round(width * ratio), h = canvas.height = Math.round(height * ratio);
  const g = canvas.getContext('2d')!;
  const visible = branches.filter((b) => b.visible);
  const min = Math.min(...visible.map((b) => b.stats.min));
  const max = Math.max(...visible.map((b) => b.stats.max));
  const c = Math.cos(view.yaw), s = Math.sin(view.yaw), a = Math.cos(view.tilt), b = Math.sin(view.tilt);
  const rotate = ([x, y, z]: V3): V3 => [c * x - s * y, b * (s * x + c * y) - a * z, -a * (s * x + c * y) - b * z];
  const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
  const space = visible.map((branch) => branch.points.map((pt) => {
    const p = toPatient(vol, pt.p);
    const d = pt.lumen?.diameter ?? 0;
    for (let i = 0; i < 3; i++) {
      lo[i] = Math.min(lo[i], p[i] - d / 2);
      hi[i] = Math.max(hi[i], p[i] + d / 2);
    }
    return { p, d };
  }));
  const center = lo.map((x, i) => (x + hi[i]) / 2) as V3;
  const k = 0.92 * Math.min(width, height - 26) * view.zoom / Math.max(...sub(hi, lo));
  const tracks = space.map((points, i) => ({
    branch: visible[i],
    pts: points.map(({ p, d }) => {
      const [x, y, z] = rotate(sub(p, center));
      return { x: width / 2 + x * k, y: height / 2 + 9 + y * k, z: z * k, r: d * k / 2, d };
    }),
  }));
  const gradient = g.createLinearGradient(0, 0, 256, 0);
  scale.forEach((color, i) => gradient.addColorStop(i / (scale.length - 1), color));
  g.fillStyle = gradient;
  g.fillRect(0, 0, 256, 1);
  const palette = g.getImageData(0, 0, 256, 1).data;
  const frame = g.createImageData(w, h);
  const buffer = new Float32Array(w * h).fill(-Infinity);
  for (const { pts } of tracks) {
    for (const q of pts) {
      if (!q.d) continue;
      const color = Math.round((q.d - min) / Math.max(max - min, 0.1) * 255) * 4;
      const x = q.x * ratio, y = q.y * ratio, radius = Math.max(1.5, q.r * ratio);
      for (let j = Math.max(0, Math.ceil(y - radius)); j <= y + radius && j < h; j++) {
        const ny = (j - y) / radius;
        for (let i = Math.max(0, Math.ceil(x - radius)); i <= x + radius && i < w; i++) {
          const nx = (i - x) / radius;
          const r2 = nx * nx + ny * ny;
          if (r2 > 1) continue;
          const nz = Math.sqrt(1 - r2), z = q.z * ratio + nz * radius;
          const at = j * w + i;
          if (z <= buffer[at]) continue;
          buffer[at] = z;
          const light = 0.42 + 0.55 * nz - 0.3 * nx - 0.18 * ny;
          const glint = 38 * Math.max(0, nz - 0.25 * nx - 0.12 * ny) ** 16;
          for (let ch = 0; ch < 3; ch++) frame.data[at * 4 + ch] = palette[color + ch] * light + glint;
          frame.data[at * 4 + 3] = 255;
        }
      }
    }
  }
  g.putImageData(frame, 0, 0);
  return { canvas, tracks, rotate, min, max, width, height, branches, view };
}

export default function ModelPane({ ws }: { ws: Workspace }) {
  const [view, setView] = useState(initial);
  const drag = useRef<{ x: number; y: number; view: typeof view } | null>(null);
  const scene = useRef<ReturnType<typeof model> | null>(null);
  const ref = useCanvas((g, w, h) => {
    const prev = scene.current;
    if (!prev || prev.width !== w || prev.height !== h || prev.view !== view || prev.branches !== ws.branches) {
      scene.current = model(ws.vol, ws.branches, view, w, h);
    }
    const { canvas, tracks, min, max, rotate } = scene.current!;
    if (!tracks.length) { label(g, 'All branches hidden', w / 2, h / 2, '#a3aebb', 'center', 12); return; }
    g.imageSmoothingQuality = 'high';
    g.drawImage(canvas, 0, 0, w, h);
    const labels: [number, number][] = [];
    for (const { branch, pts } of tracks) {
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i];
        if (!p.d || !q.d) line(g, p.x, p.y, q.x, q.y, '#b0bed7a0');
      }
      for (const f of branch.findings) {
        const q = pts[f.index], color = findingColor(f);
        dot(g, q.x, q.y, 2.5, color);
        if (labels.some(([x, y]) => Math.abs(q.x - x) < 32 && Math.abs(q.y - y) < 10)) continue;
        label(g, findingValue(f), q.x + q.r + 5, q.y + 3, color);
        labels.push([q.x, q.y]);
      }
      if (branch === ws.active && ws.point) {
        const q = pts[branch.points.indexOf(ws.point)];
        dot(g, q.x, q.y, 3.4, branch.color, true);
      }
    }
    // LPS compass in the same camera frame as the tube.
    for (let i = 0; i < 3; i++) {
      const [x, y] = rotate([+(i === 0), +(i === 1), +(i === 2)]);
      const r = Math.min(21, w * 0.065);
      const cx = r + 15, cy = h - r - 14;
      line(g, cx - x * r, cy - y * r, cx + x * r, cy + y * r, '#acb4c3');
      label(g, 'LPS'[i], cx + x * (r + 7), cy + y * (r + 7) + 3, '#e6ecf5', 'center', 10);
      label(g, 'RAI'[i], cx - x * (r + 7), cy - y * (r + 7) + 3, '#8996a9', 'center', 10);
    }
    const ramp = g.createLinearGradient(w - 104, 0, w - 16, 0);
    scale.forEach((color, i) => ramp.addColorStop(i / (scale.length - 1), color));
    g.fillStyle = ramp;
    g.fillRect(w - 104, h - 18, 88, 6);
    label(g, min.toFixed(1), w - 104, h - 21, '#fff', 'left', 9);
    label(g, `${max.toFixed(1)} mm Ø`, w - 16, h - 21, '#fff', 'right', 9);
  }, (e) => setView({ ...view, zoom: clamp(view.zoom * Math.exp(-Math.sign(e.deltaY) * 0.15), 0.35, 7) }));

  function up(e: PointerEvent<HTMLCanvasElement>) {
    const d = drag.current;
    drag.current = null;
    const [x, y] = xy(e);
    if (!d || Math.hypot(d.x - x, d.y - y) > 4) return;
    let best = Infinity, hit: { branch: Branch; i: number } | null = null;
    for (const { branch, pts } of scene.current!.tracks) {
      for (const [i, q] of pts.entries()) {
        const dist = Math.hypot(x - q.x, y - q.y);
        const score = dist - 0.015 * q.z;
        if (dist < q.r + 7 && score < best) { best = score; hit = { branch, i }; }
      }
    }
    if (hit) ws.focus(hit.branch, hit.i);
  }
  return (
    <Pane ws={ws} id="model" title="3D vessel model" tools={
      <button className="rounded-sm bg-black/50 px-1 py-0.5 hover:bg-white/10" aria-label="Reset vessel model" onClick={() => setView(initial)}>reset</button>
    }>
      <canvas ref={ref} aria-label="3D vessel model" className="block h-full w-full cursor-grab touch-none bg-[#0b0d11] active:cursor-grabbing"
        title="Equivalent-diameter tube · drag to rotate · wheel to zoom · click to navigate"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          const [x, y] = xy(e);
          drag.current = { x, y, view };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const [x, y] = xy(e);
          setView({ ...view, yaw: d.view.yaw + (x - d.x) * 0.012, tilt: d.view.tilt + (y - d.y) * 0.012 });
        }}
        onPointerUp={up} onPointerCancel={() => { drag.current = null; }} />
    </Pane>
  );
}
