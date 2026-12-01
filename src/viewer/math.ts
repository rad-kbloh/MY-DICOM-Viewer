import type { V3 } from '../dicom/types';

export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mulS = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
export const len3 = (a: V3) => Math.sqrt(dot(a, a));
export const norm3 = (a: V3): V3 => {
  const l = len3(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 2x3 affine matrix: x' = a x + c y + e ; y' = b x + d y + f */
export interface Mat {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const translateM = (x: number, y: number): Mat => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });
export const scaleM = (x: number, y: number): Mat => ({ a: x, b: 0, c: 0, d: y, e: 0, f: 0 });
export const rotateM = (rad: number): Mat => {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { a: c, b: s, c: -s, d: c, e: 0, f: 0 };
};

/** m ∘ n : apply n first, then m */
export function mul(m: Mat, n: Mat): Mat {
  return {
    a: m.a * n.a + m.c * n.b,
    b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d,
    d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e,
    f: m.b * n.e + m.d * n.f + m.f,
  };
}

export function inverse(m: Mat): Mat {
  const det = m.a * m.d - m.b * m.c || 1e-12;
  const a = m.d / det;
  const b = -m.b / det;
  const c = -m.c / det;
  const d = m.a / det;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
}

export function apply(m: Mat, x: number, y: number): [number, number] {
  return [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------
// View geometry
// ---------------------------------------------------------------------------

/** Image geometry: size in pixels and spacing in mm (sx between columns, sy between rows) */
export interface Geom {
  cols: number;
  rows: number;
  sx: number;
  sy: number;
}

export interface ViewParams {
  zoom: number;
  panX: number;
  panY: number;
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

export function fitScale(w: number, h: number, g: Geom, rotation: number): number {
  const pw = g.cols * g.sx;
  const ph = g.rows * g.sy;
  const t = (rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(t));
  const s = Math.abs(Math.sin(t));
  const bw = pw * c + ph * s;
  const bh = pw * s + ph * c;
  return Math.min(w / bw, h / bh) * 0.985;
}

/** image pixel coords -> viewport css pixel coords */
export function viewMatrix(w: number, h: number, g: Geom, v: ViewParams): { m: Mat; k: number } {
  const k = fitScale(Math.max(w, 1), Math.max(h, 1), g, v.rotation) * v.zoom;
  let m = translateM(w / 2 + v.panX, h / 2 + v.panY);
  m = mul(m, scaleM(v.flipH ? -1 : 1, v.flipV ? -1 : 1));
  m = mul(m, rotateM((v.rotation * Math.PI) / 180));
  m = mul(m, scaleM(k * g.sx, k * g.sy));
  m = mul(m, translateM(-g.cols / 2, -g.rows / 2));
  return { m, k };
}

function dirLabel(p: V3): string {
  const comps: [string, number][] = [
    [p[0] < 0 ? 'R' : 'L', Math.abs(p[0])],
    [p[1] < 0 ? 'A' : 'P', Math.abs(p[1])],
    [p[2] < 0 ? 'I' : 'S', Math.abs(p[2])],
  ];
  comps.sort((a, b) => b[1] - a[1]);
  let s = '';
  for (let i = 0; i < 3; i++) {
    if (comps[i][1] > (i === 0 ? 0.2 : 0.3)) s += comps[i][0];
    if (s.length >= 2) break;
  }
  return s;
}

/** Patient orientation letters at the left/right/top/bottom edges of the viewport */
export function orientationLabels(
  v: ViewParams,
  orient: { row: V3; col: V3 } | null
): { left: string; right: string; top: string; bottom: string } | null {
  if (!orient) return null;
  const L = mul(
    scaleM(v.flipH ? -1 : 1, v.flipV ? -1 : 1),
    rotateM((v.rotation * Math.PI) / 180)
  );
  const Li = inverse(L);
  const f = (dx: number, dy: number) => {
    const [ix, iy] = apply({ ...Li, e: 0, f: 0 }, dx, dy);
    const p: V3 = [
      ix * orient.row[0] + iy * orient.col[0],
      ix * orient.row[1] + iy * orient.col[1],
      ix * orient.row[2] + iy * orient.col[2],
    ];
    return dirLabel(norm3(p));
  };
  return { left: f(-1, 0), right: f(1, 0), top: f(0, -1), bottom: f(0, 1) };
}

/** Image plane in patient space. Pixel (x, y) (continuous, centers at +0.5) maps to
 * O + (x - 0.5) * sx * r + (y - 0.5) * sy * c */
export interface PlaneGeom {
  O: V3;
  r: V3;
  c: V3;
  sx: number;
  sy: number;
  cols: number;
  rows: number;
}

export function planeNormal(p: PlaneGeom): V3 {
  return norm3(cross(p.r, p.c));
}

/** Intersection of plane `other` with plane `target`, in the pixel coordinates of target, clipped to the image rectangle. */
export function planeIntersection(
  target: PlaneGeom,
  other: PlaneGeom
): [[number, number], [number, number]] | null {
  const n = planeNormal(other);
  const a = dot(n, target.r) * target.sx;
  const b = dot(n, target.c) * target.sy;
  const d = dot(n, sub(target.O, other.O));
  // a (x-0.5) + b (y-0.5) + d = 0
  if (Math.abs(a) < 1e-6 && Math.abs(b) < 1e-6) return null;
  const pts: [number, number][] = [];
  const W = target.cols;
  const H = target.rows;
  const eps = 1e-6;
  if (Math.abs(b) > 1e-9) {
    for (const x of [0, W]) {
      const y = 0.5 - (a * (x - 0.5) + d) / b;
      if (y >= -eps && y <= H + eps) pts.push([x, y]);
    }
  }
  if (Math.abs(a) > 1e-9) {
    for (const y of [0, H]) {
      const x = 0.5 - (b * (y - 0.5) + d) / a;
      if (x >= -eps && x <= W + eps) pts.push([x, y]);
    }
  }
  if (pts.length < 2) return null;
  // choose the two most distant points
  let best: [[number, number], [number, number]] = [pts[0], pts[1]];
  let bd = -1;
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) {
      const dd = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2;
      if (dd > bd) {
        bd = dd;
        best = [pts[i], pts[j]];
      }
    }
  return best;
}
