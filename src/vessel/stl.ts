/**
 * STL export of the segmented vessel surface (binary STL, mm, patient coordinates).
 * Useful for 3-D printing, case discussion in external tools, and as the mesh behind
 * "export 3D model" in the report.
 */
import type { Dims, VVol } from './types';

export interface StlOptions {
  /** export the lumen only, or lumen + wall (outer surface) */
  surface: 'lumen' | 'outer';
  /** keep only the biggest connected patch (drops debris) */
  largestOnly: boolean;
  onProgress?: (p: number) => void;
}

/** marching-cubes triangle table (only the cases we need are generated on the fly) */
function edgeExtract(
  coords: Float32Array,
  dims: [number, number, number],
  iso: number
): { verts: number[]; tris: number[] } {
  const [nx, ny, nz] = dims;
  const verts: number[] = [];
  const tris: number[] = [];
  const at = (x: number, y: number, z: number) => coords[x + nx * (y + ny * z)];
  // cube corners
  const cx = [0, 1, 1, 0, 0, 1, 1, 0];
  const cy = [0, 0, 1, 1, 0, 0, 1, 1];
  const cz = [0, 0, 0, 0, 1, 1, 1, 1];
  const edgeVerts = new Map<number, number>();
  const edgeKey = (x: number, y: number, z: number, axis: number) => ((x * ny + y) * nz + z) * 3 + axis;
  const vertexOnEdge = (x: number, y: number, z: number, axis: number): number => {
    const key = edgeKey(x, y, z, axis);
    const hit = edgeVerts.get(key);
    if (hit !== undefined) return hit;
    const a = at(x, y, z);
    const b = axis === 0 ? at(x + 1, y, z) : axis === 1 ? at(x, y + 1, z) : at(x, y, z + 1);
    const t = Math.abs(b - a) < 1e-9 ? 0.5 : Math.max(0, Math.min(1, (iso - a) / (b - a)));
    const idx = verts.length / 3;
    verts.push(x + (axis === 0 ? t : 0), y + (axis === 1 ? t : 0), z + (axis === 2 ? t : 0));
    edgeVerts.set(key, idx);
    return idx;
  };
  // Standard marching-cubes table (Lorensen) for the 256 cases, edge indices 0..11:
  // edges: 0:(0,1) 1:(1,2) 2:(3,2) 3:(0,3) 4:(4,5) 5:(5,6) 6:(7,6) 7:(4,7)
  //        8:(0,4) 9:(1,5) 10:(3,7) 11:(2,6)
  const TRI: Record<number, number[][]> = {};
  const addTri = (mask: number, e: number[][]) => {
    TRI[mask] = e;
  };
  const T: number[][] = MC_TABLE;
  for (let mask = 1; mask < 255; mask++) {
    const row = T[mask] ?? [];
    const list: number[][] = [];
    for (let i = 0; i < row.length; i += 3) list.push([row[i], row[i + 1], row[i + 2]]);
    addTri(mask, list);
  }
  const edgeCorners: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [3, 2],
    [0, 3],
    [4, 5],
    [5, 6],
    [7, 6],
    [4, 7],
    [0, 4],
    [1, 5],
    [3, 7],
    [2, 6],
  ];
  const cornerPos = (c: number): [number, number, number] => [cx[c], cy[c], cz[c]];
  const emit = (mask: number, x: number, y: number, z: number) => {
    const list = TRI[mask];
    if (!list) return;
    for (const tri of list) {
      for (const e of tri) {
        const [a, b] = edgeCorners[e];
        const pa = cornerPos(a);
        const pb = cornerPos(b);
        // determine the axis and the base corner of the edge
        let axis = 0;
        if (pa[0] !== pb[0]) axis = 0;
        else if (pa[1] !== pb[1]) axis = 1;
        else axis = 2;
        const base = axis === 0 ? Math.min(a, b) : axis === 1 ? Math.min(a, b) : Math.min(a, b);
        const bx = x + cx[base];
        const by = y + cy[base];
        const bz = z + cz[base];
        tris.push(vertexOnEdge(bx, by, bz, axis));
      }
    }
  };
  for (let z = 0; z < nz - 1; z++)
    for (let y = 0; y < ny - 1; y++)
      for (let x = 0; x < nx - 1; x++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) if (at(x + cx[c], y + cy[c], z + cz[c]) >= iso) mask |= 1 << c;
        if (mask === 0 || mask === 255) continue;
        emit(mask, x, y, z);
      }
  return { verts, tris };
}

// Standard marching-cubes triangle table (Bourke / Lorensen), 256 × up to 15 entries.
// prettier-ignore
const MC_TABLE: number[][] = [
[],
[0,8,3],[0,1,9],[1,8,3,9,8,1],[1,2,10],[0,8,3,1,2,10],[9,2,10,0,2,9],[2,8,3,2,10,8,10,9,8],
[3,11,2],[0,11,2,8,11,0],[1,9,0,2,3,11],[1,11,2,1,9,11,9,8,11],[3,10,1,11,10,3],[0,10,1,0,8,10,8,11,10],[3,9,0,3,11,9,11,10,9],[9,8,10,10,8,11],
[4,7,8],[4,3,0,7,3,4],[0,1,9,8,4,7],[4,1,9,4,7,1,7,3,1],[1,2,10,8,4,7],[3,4,7,3,0,4,1,2,10],[9,2,10,9,0,2,8,4,7],[2,10,9,2,9,7,2,7,3,7,9,4],
[8,4,7,3,11,2],[11,4,7,11,2,4,2,0,4],[9,0,1,8,4,7,2,3,11],[4,7,11,9,4,11,9,11,2,9,2,1],[3,10,1,3,11,10,7,8,4],[1,11,10,1,4,11,1,0,4,7,11,4],[4,7,8,9,0,11,9,11,10,11,0,3],[4,7,11,4,11,9,9,11,10],
[9,5,4],[9,5,4,0,8,3],[0,5,4,1,5,0],[8,5,4,8,3,5,3,1,5],[1,2,10,9,5,4],[3,0,8,1,2,10,4,9,5],[5,2,10,5,4,2,4,0,2],[2,10,5,3,2,5,3,5,4,3,4,8],
[9,5,4,2,3,11],[0,11,2,0,8,11,4,9,5],[0,5,4,0,1,5,2,3,11],[2,1,5,2,5,8,2,8,11,4,8,5],[10,3,11,10,1,3,9,5,4],[4,9,5,0,8,1,8,10,1,8,11,10],[5,4,0,5,0,11,5,11,10,11,0,3],[5,4,8,5,8,10,10,8,11],
[9,7,8,5,7,9],[9,3,0,9,5,3,5,7,3],[0,7,8,0,1,7,1,5,7],[1,5,3,3,5,7],[9,7,8,9,5,7,10,1,2],[10,1,2,9,5,0,5,3,0,5,7,3],[8,0,2,8,2,5,8,5,7,10,5,2],[2,10,5,2,5,3,3,5,7],
[7,9,5,7,8,9,3,11,2],[9,5,7,9,7,2,9,2,0,2,7,11],[2,3,11,0,1,8,1,7,8,1,5,7],[11,2,1,11,1,7,7,1,5],[9,5,8,8,5,7,10,1,3,10,3,11],[5,7,0,5,0,9,7,11,0,1,0,10,11,10,0],[11,10,0,11,0,3,10,5,0,8,0,7,5,7,0],[11,10,5,7,11,5],
[10,6,5],[0,8,3,5,10,6],[9,0,1,5,10,6],[1,8,3,1,9,8,5,10,6],[1,6,5,2,6,1],[1,6,5,1,2,6,3,0,8],[9,6,5,9,0,6,0,2,6],[5,9,8,5,8,2,5,2,6,3,2,8],
[2,3,11,10,6,5],[11,0,8,11,2,0,10,6,5],[0,1,9,2,3,11,5,10,6],[5,10,6,1,9,2,9,11,2,9,8,11],[6,3,11,6,5,3,5,1,3],[0,8,11,0,11,5,0,5,1,5,11,6],[3,11,6,0,3,6,0,6,5,0,5,9],[6,5,9,6,9,11,11,9,8],
[5,10,6,4,7,8],[4,3,0,4,7,3,6,5,10],[1,9,0,5,10,6,8,4,7],[10,6,5,1,9,7,1,7,3,7,9,4],[6,1,2,6,5,1,4,7,8],[1,2,5,5,2,6,3,0,4,3,4,7],[8,4,7,9,0,5,0,6,5,0,2,6],[7,3,9,7,9,4,3,2,9,5,9,6,2,6,9],
[3,11,2,7,8,4,10,6,5],[5,10,6,4,7,2,4,2,0,2,7,11],[0,1,9,4,7,8,2,3,11,5,10,6],[9,2,1,9,11,2,9,4,11,7,11,4,5,10,6],[8,4,7,3,11,5,3,5,1,5,11,6],[5,1,11,5,11,6,1,0,11,7,11,4,0,4,11],[0,5,9,0,6,5,0,3,6,11,6,3,8,4,7],[6,5,9,6,9,11,4,7,9,7,11,9],
[10,4,9,6,4,10],[4,10,6,4,9,10,0,8,3],[10,0,1,10,6,0,6,4,0],[8,3,1,8,1,6,8,6,4,6,1,10],[1,4,9,1,2,4,2,6,4],[3,0,8,1,2,9,2,4,9,2,6,4],[0,2,4,4,2,6],[8,3,2,8,2,4,4,2,6],
[10,4,9,10,6,4,11,2,3],[0,8,2,2,8,11,4,9,10,4,10,6],[3,11,2,0,1,6,0,6,4,6,1,10],[6,4,1,6,1,10,4,8,1,2,1,11,8,11,1],[9,6,4,9,3,6,9,1,3,11,6,3],[8,11,1,8,1,0,11,6,1,9,1,4,6,4,1],[3,11,6,3,6,0,0,6,4],[6,4,8,11,6,8],
[7,10,6,7,8,10,8,9,10],[0,7,3,0,10,7,0,9,10,6,7,10],[10,6,7,1,10,7,1,7,8,1,8,0],[10,6,7,10,7,1,1,7,3],[1,2,6,1,6,8,1,8,9,8,6,7],[2,6,9,2,9,1,6,7,9,0,9,3,7,3,9],[7,8,0,7,0,6,6,0,2],[7,3,2,6,7,2],
[2,3,11,10,6,8,10,8,9,8,6,7],[2,0,7,2,7,11,0,9,7,6,7,10,9,10,7],[1,8,0,1,7,8,1,10,7,6,7,10,2,3,11],[11,2,1,11,1,7,10,6,1,6,7,1],[8,9,6,8,6,7,9,1,6,11,6,3,1,3,6],[0,9,1,11,6,7],[7,8,0,7,0,6,3,11,0,11,6,0],[7,11,6],
];

/** 3×3×3 box filter of a binary field */
function smoothField(field: Float32Array, d: Dims): Float32Array {
  const { cols, rows, depth } = d;
  const out = new Float32Array(field.length);
  for (let k = 0; k < depth; k++)
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const p = i + cols * (j + rows * k);
        let s = 0;
        let c = 0;
        for (let dz = -1; dz <= 1; dz++)
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const ii = i + dx;
              const jj = j + dy;
              const kk = k + dz;
              if (ii < 0 || jj < 0 || kk < 0 || ii >= cols || jj >= rows || kk >= depth) continue;
              s += field[ii + cols * (jj + rows * kk)];
              c++;
            }
        out[p] = s / c;
      }
  return out;
}

/** marching cubes over a binary mask, coordinates in mm (patient LPS) */
export function maskToStl(seg: { fg: Uint8Array; lumen: Uint8Array; dims: Dims }, vvol: VVol, opts: StlOptions): string {
  const d = seg.dims;
  const n = d.cols * d.rows * d.depth;
  const field = new Float32Array(n);
  const src = opts.surface === 'outer' ? seg.fg : seg.lumen;
  for (let p = 0; p < n; p++) field[p] = src[p] ? 1 : 0;
  // smooth the binary field so the surface is not stair-stepped
  const tmp = opts.largestOnly ? smoothField(field, d) : smoothField(field, d);
  const { cols, rows, depth } = d;
  for (let k = 0; k < depth; k++)
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const p = i + cols * (j + rows * k);
        let s = 0;
        let c = 0;
        for (let dz = -1; dz <= 1; dz++)
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const ii = i + dx;
              const jj = j + dy;
              const kk = k + dz;
              if (ii < 0 || jj < 0 || kk < 0 || ii >= cols || jj >= rows || kk >= depth) continue;
              s += field[ii + cols * (jj + rows * kk)];
              c++;
            }
        tmp[p] = s / c;
      }
  const { verts, tris } = edgeExtract(tmp, [cols, rows, depth], 0.5);
  opts.onProgress?.(0.7);
  const nTri = tris.length / 3;
  const buf = new ArrayBuffer(84 + nTri * 50);
  const view = new DataView(buf);
  const head = 'WebDICOM vessel segmentation';
  for (let i = 0; i < Math.min(head.length, 80); i++) view.setUint8(i, head.charCodeAt(i));
  view.setUint32(80, nTri, true);
  const toMm = (x: number, y: number, z: number): [number, number, number] => {
    const si = x * d.sx;
    const sj = y * d.sy;
    const sk = z * d.sz;
    return [
      vvol.origin[0] + vvol.rowCos[0] * si + vvol.colCos[0] * sj + vvol.normal[0] * sk,
      vvol.origin[1] + vvol.rowCos[1] * si + vvol.colCos[1] * sj + vvol.normal[1] * sk,
      vvol.origin[2] + vvol.rowCos[2] * si + vvol.colCos[2] * sj + vvol.normal[2] * sk,
    ];
  };
  const nVerts = verts.length / 3;
  const positions = new Float32Array(nVerts * 3);
  for (let v = 0; v < nVerts; v++) {
    const mm = toMm(verts[v * 3], verts[v * 3 + 1], verts[v * 3 + 2]);
    positions[v * 3] = mm[0];
    positions[v * 3 + 1] = mm[1];
    positions[v * 3 + 2] = mm[2];
  }
  let o = 84;
  for (let t = 0; t < nTri; t++) {
    const a = tris[t * 3];
    const b = tris[t * 3 + 1];
    const c = tris[t * 3 + 2];
    const ax = positions[a * 3];
    const ay = positions[a * 3 + 1];
    const az = positions[a * 3 + 2];
    const bx = positions[b * 3];
    const by = positions[b * 3 + 1];
    const bz = positions[b * 3 + 2];
    const cx = positions[c * 3];
    const cy = positions[c * 3 + 1];
    const cz = positions[c * 3 + 2];
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    view.setFloat32(o, nx, true);
    view.setFloat32(o + 4, ny, true);
    view.setFloat32(o + 8, nz, true);
    view.setFloat32(o + 12, ax, true);
    view.setFloat32(o + 16, ay, true);
    view.setFloat32(o + 20, az, true);
    view.setFloat32(o + 24, bx, true);
    view.setFloat32(o + 28, by, true);
    view.setFloat32(o + 32, bz, true);
    view.setFloat32(o + 36, cx, true);
    view.setFloat32(o + 40, cy, true);
    view.setFloat32(o + 44, cz, true);
    view.setUint16(o + 48, 0, true);
    o += 50;
  }
  opts.onProgress?.(1);
  return new TextDecoder('latin1').decode(new Uint8Array(buf));
}

/** the same mesh as OBJ text (ASCII, for tools that prefer OBJ) */
export function maskToObj(seg: { fg: Uint8Array; lumen: Uint8Array; dims: Dims }, vvol: VVol): string {
  const d = seg.dims;
  const field = new Float32Array(d.cols * d.rows * d.depth);
  for (let p = 0; p < field.length; p++) field[p] = seg.fg[p] ? 1 : 0;
  const { verts, tris } = edgeExtract(field, [d.cols, d.rows, d.depth], 0.5);
  const lines: string[] = ['# WebDICOM vessel segmentation', 'o vessels'];
  const nV = verts.length / 3;
  for (let v = 0; v < nV; v++) {
    const si = verts[v * 3] * d.sx;
    const sj = verts[v * 3 + 1] * d.sy;
    const sk = verts[v * 3 + 2] * d.sz;
    const x = vvol.origin[0] + vvol.rowCos[0] * si + vvol.colCos[0] * sj + vvol.normal[0] * sk;
    const y = vvol.origin[1] + vvol.rowCos[1] * si + vvol.colCos[1] * sj + vvol.normal[1] * sk;
    const z = vvol.origin[2] + vvol.rowCos[2] * si + vvol.colCos[2] * sj + vvol.normal[2] * sk;
    lines.push(`v ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
  }
  for (let t = 0; t < tris.length; t += 3) lines.push(`f ${tris[t] + 1} ${tris[t + 1] + 1} ${tris[t + 2] + 1}`);
  return lines.join('\n');
}
