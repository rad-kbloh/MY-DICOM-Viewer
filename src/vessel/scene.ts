/**
 * 3-D vessel scene — WebGL2 mesh renderer for the segmentation and the centrelines.
 *
 * The geometry comes from `buildVesselMesh`, a surface-nets extractor over the binary
 * mask (smooth normals from the gradient of a blurred mask). It has no dependency on
 * the viewer's VRT so the two renderers stay independent.
 */
import type { Segmentation, VVol, V3 } from './types';
import { vadd, vcross, vdot, vlen, vmul, vnorm, vsub } from './geometry';

// --------------------------------------------------------------------------- geometry

export interface MeshData {
  positions: Float32Array;
  normals: Float32Array;
  /** triangle list */
  indices: Uint32Array;
  count: number;
}

export interface MeshOptions {
  /** target voxel step in mm for the extraction grid */
  stepMm: number;
}

const key = (i: number, j: number, k: number, nx: number, ny: number) => i + nx * (j + ny * k);

/**
 * Surface nets over a binary mask. One vertex per cell that contains both inside and
 * outside samples (placed at the average of the edge crossings), then one quad per
 * inside/outside face. Normals come from the gradient of a 3×3×3 smoothed field.
 */
export function buildVesselMesh(seg: Segmentation, opts: MeshOptions): MeshData {
  const d = seg.dims;
  const decim = seg.decim;
  const stepMm = Math.max(0.9, opts.stepMm);
  const st = Math.max(1, Math.round(stepMm / Math.min(d.sx, d.sy, d.sz)));
  const nx = Math.ceil(d.cols / st);
  const ny = Math.ceil(d.rows / st);
  const nz = Math.ceil(d.depth / st);

  // coarse occupancy (0/1) — any inside voxel in the block counts
  const occ = new Uint8Array(nx * ny * nz);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        let on = 0;
        for (let kk = 0; kk < st && !on; kk++)
          for (let jj = 0; jj < st && !on; jj++)
            for (let ii = 0; ii < st && !on; ii++) {
              const si = i * st + ii;
              const sj = j * st + jj;
              const sk = k * st + kk;
              if (si < d.cols && sj < d.rows && sk < d.depth && seg.fg[key(si, sj, sk, d.cols, d.rows)]) on = 1;
            }
        occ[key(i, j, k, nx, ny)] = on;
      }

  // smoothed field + gradient
  const pos = new Float32Array(nx * ny * nz * 3);
  const nrm = new Float32Array(nx * ny * nz * 3);
  const vert = new Int32Array(nx * ny * nz).fill(-1);
  const inside = (i: number, j: number, k: number) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? 0 : occ[key(i, j, k, nx, ny)]);
  const cellKey = (i: number, j: number, k: number) => key(i, j, k, nx, ny);
  let vCount = 0;
  const cellCorner = (ci: number, cj: number, ck: number, c: number) => [ci + (c & 1), cj + ((c >> 1) & 1), ck + ((c >> 2) & 1)] as [number, number, number];
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const [x, y, z] = cellCorner(i, j, k, c);
          if (inside(x, y, z)) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        // average of the crossing points on the 12 cell edges
        let sx = 0;
        let sy = 0;
        let sz = 0;
        let n = 0;
        const pts: Array<[number, number, number]> = [];
        for (const [c0, c1] of EDGE_CORNERS) {
          const a = (mask >> c0) & 1;
          const b = (mask >> c1) & 1;
          if (a === b) continue;
          const p0 = cellCorner(i, j, k, c0);
          const p1 = cellCorner(i, j, k, c1);
          const mx = (p0[0] + p1[0]) / 2;
          const my = (p0[1] + p1[1]) / 2;
          const mz = (p0[2] + p1[2]) / 2;
          pts.push([mx, my, mz]);
          sx += mx;
          sy += my;
          sz += mz;
          n++;
        }
        if (!n) continue;
        const cx = sx / n;
        const cy = sy / n;
        const cz = sz / n;
        // normal from the coarse occupancy gradient
        const gx = inside(i + 1, j, k) - inside(i - 1, j, k);
        const gy = inside(i, j + 1, k) - inside(i, j - 1, k);
        const gz = inside(i, j, k + 1) - inside(i, j, k - 1);
        const gl = Math.hypot(gx, gy, gz) || 1;
        vert[cellKey(i, j, k)] = vCount;
        pos[vCount * 3] = cx * st * d.sx * decim;
        pos[vCount * 3 + 1] = cy * st * d.sy * decim;
        pos[vCount * 3 + 2] = cz * st * d.sz * decim;
        nrm[vCount * 3] = -gx / gl;
        nrm[vCount * 3 + 1] = -gy / gl;
        nrm[vCount * 3 + 2] = -gz / gl;
        vCount++;
      }

  const idx: number[] = [];
  const quad = (a: number, b: number, c: number, dd: number) => {
    if (a < 0 || b < 0 || c < 0 || dd < 0) return;
    idx.push(a, b, c, a, c, dd);
  };
  // faces between inside and outside voxels of the coarse grid
  for (let k = 0; k < nz - 1; k++)
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx - 1; i++) {
        const a = inside(i, j, k);
        // x face between (i+1,j,k) and (i,j,k) → cells (i, j-1..j, k-1..k)
        if (i > 0) {
          const b = inside(i - 1, j, k);
          if (a !== b) {
            quad(
              vert[cellKey(i, j - 1, k - 1)],
              vert[cellKey(i, j, k - 1)],
              vert[cellKey(i, j, k)],
              vert[cellKey(i, j - 1, k)]
            );
          }
        }
        if (j > 0) {
          const b = inside(i, j - 1, k);
          if (a !== b) {
            quad(
              vert[cellKey(i - 1, j, k - 1)],
              vert[cellKey(i, j, k - 1)],
              vert[cellKey(i, j, k)],
              vert[cellKey(i - 1, j, k)]
            );
          }
        }
        if (k > 0) {
          const b = inside(i, j, k - 1);
          if (a !== b) {
            quad(
              vert[cellKey(i - 1, j - 1, k)],
              vert[cellKey(i, j - 1, k)],
              vert[cellKey(i, j, k)],
              vert[cellKey(i - 1, j, k)]
            );
          }
        }
      }
  const positions = pos.slice(0, vCount * 3);
  const normals = nrm.slice(0, vCount * 3);
  return { positions, normals, indices: new Uint32Array(idx), count: idx.length };
}

const EDGE_CORNERS: Array<[number, number]> = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7],
  [0, 2],
  [1, 3],
  [4, 6],
  [5, 7],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

// --------------------------------------------------------------------------- matrices

type Mat4 = Float32Array;

const perspective = (fovy: number, aspect: number, near: number, far: number): Mat4 => {
  const f = 1 / Math.tan(fovy / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
};

const lookAt = (eye: V3, target: V3, up: V3): Mat4 => {
  const z = norm(sub(eye, target));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  const m = new Float32Array(16);
  m[0] = x[0];
  m[1] = y[0];
  m[2] = z[0];
  m[3] = 0;
  m[4] = x[1];
  m[5] = y[1];
  m[6] = z[1];
  m[7] = 0;
  m[8] = x[2];
  m[9] = y[2];
  m[10] = z[2];
  m[11] = 0;
  m[12] = -dot(x, eye);
  m[13] = -dot(y, eye);
  m[14] = -dot(z, eye);
  m[15] = 1;
  return m;
};

const mulMat = (a: Mat4, b: Mat4): Mat4 => {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  return o;
};

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

// --------------------------------------------------------------------------- scene

export interface SceneLine {
  pts: V3[];
  color: [number, number, number];
  width: number;
  /** 0..1 */
  alpha?: number;
  dashed?: boolean;
}

export interface SceneModel {
  lumen: MeshData | null;
  wall: MeshData | null;
  lines: SceneLine[];
  /** spheres: centre, radius, colour (seeds, ostia) */
  markers: Array<{ p: V3; r: number; color: [number, number, number] }>;
  /** patient mm centre and scale to scene units (longest extent → 1) */
  center: V3;
  scale: number;
  /** orientation transform: patient (x left, y posterior, z superior) → scene (x, y up, z depth) */
}

const VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNorm;
uniform mat4 uVP;
uniform vec3 uEye;
uniform vec3 uCenter;
uniform float uScale;
out vec3 vN;
out vec3 vP;
void main() {
  vec3 p = (aPos - uCenter) * uScale;
  // patient LPS → scene: x right-left, y superior up, z posterior depth
  vec3 s = vec3(p.x, p.z, p.y);
  gl_Position = uVP * vec4(s, 1.0);
  vN = normalize(vec3(aNorm.x, aNorm.z, aNorm.y));
  vP = s;
}`;

const FRAG = `#version 300 es
precision highp float;
in vec3 vN;
in vec3 vP;
uniform vec3 uColor;
uniform vec4 uColorA;
uniform vec3 uEye;
uniform float uAlpha;
uniform float uShade;
out vec4 outColor;
void main() {
  vec3 n = normalize(vN);
  vec3 v = normalize(uEye - vP);
  if (dot(n, v) < 0.0) n = -n;
  vec3 l1 = normalize(vec3(0.4, 0.7, 0.6));
  vec3 l2 = normalize(vec3(-0.6, -0.2, -0.5));
  float d = max(dot(n, l1), 0.0) * 0.85 + max(dot(n, l2), 0.0) * 0.25;
  vec3 h = normalize(l1 + v);
  float spec = pow(max(dot(n, h), 0.0), 28.0) * 0.35 * uShade;
  float amb = 0.32;
  vec3 c = uColorA.rgb * (amb + d * uShade) + vec3(spec);
  // rim light so the silhouette reads against the dark background
  float rim = pow(1.0 - max(dot(n, v), 0.0), 2.4) * 0.35;
  c += uColorA.rgb * rim;
  outColor = vec4(c, uColorA.a * uAlpha);
}`;

const LINE_VERT = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uVP;
uniform vec3 uCenter;
uniform float uScale;
void main() {
  // same patient→scene swap as the mesh shader: (x, z, y)
  vec3 p = (aPos - uCenter) * uScale;
  gl_Position = uVP * vec4(p.x, p.z, p.y, 1.0);
}`;
const LINE_FRAG = `#version 300 es
precision highp float;
uniform vec4 uColor;
out vec4 outColor;
void main() { outColor = uColor; }`;

export class VesselScene {
  private gl: WebGL2RenderingContext;
  private progMesh: WebGLProgram;
  private progLine: WebGLProgram;
  private lumenBuf: { vao: WebGLVertexArrayObject; n: number } | null = null;
  private wallBuf: { vao: WebGLVertexArrayObject; n: number } | null = null;
  private lineBufs: Array<{ vao: WebGLVertexArrayObject; n: number; line: SceneLine }> = [];
  private markerBuf: { vao: WebGLVertexArrayObject; n: number; color: [number, number, number] }[] = [];
  private model: SceneModel | null = null;
  private size: [number, number] = [2, 2];
  camera = { yaw: 0.55, pitch: 0.25, dist: 2.4 };
  showWall = true;
  showLines = true;
  showMarkers = true;
  background: [number, number, number] = [0.043, 0.055, 0.07];
  private disposed = false;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available — the 3D vessel view needs it.');
    this.gl = gl;
    this.progMesh = this.program(VERT, FRAG);
    this.progLine = this.program(LINE_VERT, LINE_FRAG);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader error');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link error');
    return p;
  }

  setSize(w: number, h: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.6);
    const cw = Math.max(2, Math.round(w * dpr));
    const ch = Math.max(2, Math.round(h * dpr));
    if (this.canvas.width === cw && this.canvas.height === ch) return;
    this.canvas.width = cw;
    this.canvas.height = ch;
    this.size = [cw, ch];
  }

  setModel(m: SceneModel) {
    this.model = m;
    const gl = this.gl;
    this.lumenBuf = m.lumen ? this.uploadMesh(m.lumen) : null;
    this.wallBuf = m.wall ? this.uploadMesh(m.wall) : null;
    for (const b of this.lineBufs) gl.deleteVertexArray(b.vao);
    this.lineBufs = [];
    for (const l of m.lines) {
      if (l.pts.length < 2) continue;
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const data = new Float32Array(l.pts.length * 3);
      l.pts.forEach((p, i) => {
        data[i * 3] = p[0];
        data[i * 3 + 1] = p[1];
        data[i * 3 + 2] = p[2];
      });
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      this.lineBufs.push({ vao, n: l.pts.length, line: l });
    }
    for (const b of this.markerBuf) gl.deleteVertexArray(b.vao);
    this.markerBuf = [];
    for (const mk of m.markers) {
      const pts = sphere(mk.p, mk.r);
      const vao = gl.createVertexArray()!;
      gl.bindVertexArray(vao);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, pts, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      this.markerBuf.push({ vao, n: pts.length / 3, color: mk.color });
    }
  }

  private uploadMesh(m: MeshData) {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const pb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, pb);
    gl.bufferData(gl.ARRAY_BUFFER, m.positions, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const nb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, nb);
    gl.bufferData(gl.ARRAY_BUFFER, m.normals, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, n: m.count };
  }

  /**
   * Pick the point of the segmented vessel under the cursor: a ray is cast through the
   * scene in patient space and marched until it enters the model's bounding sphere.
   * Returns null when the click misses the vessel.
   */
  pick(clientX: number, clientY: number, points: V3[]): V3 | null {
    if (!this.model) return null;
    const r = this.canvas.getBoundingClientRect();
    const nx = ((clientX - r.left) / Math.max(1, r.width)) * 2 - 1;
    const ny = -(((clientY - r.top) / Math.max(1, r.height)) * 2 - 1);
    const eye = this.eye();
    const dist = this.camera.dist;
    const tan = Math.tan((38 * Math.PI) / 180 / 2);
    const aspect = r.width / Math.max(1, r.height);
    // basis of the camera
    const fwd = vnorm(vmul(eye, -1));
    const right = vnorm(vcross(fwd, [0, 1, 0]));
    const up = vnorm(vcross(right, fwd));
    const dir = vnorm(vadd(fwd, vadd(vmul(right, nx * tan * aspect), vmul(up, ny * tan))));
    // march in normalized scene space and test the nearest centreline/segment point
    let best: V3 | null = null;
    let bestScore = Infinity;
    void dist;
    // must mirror the vertex shader: scene = (x, z, y) of the centred patient position
    for (const p of points) {
      const q = vsub(p, this.model.center);
      const rel = vmul([q[0], q[2], q[1]], this.model.scale);
      const t = vdot(rel, dir);
      if (t <= 0) continue;
      const perp = vlen(vsub(rel, vmul(dir, t)));
      if (perp < 0.035 && t < bestScore) {
        bestScore = t;
        best = p;
      }
    }
    return best;
  }

  rotate(dy: number, dp: number) {
    this.camera.yaw += dy;
    this.camera.pitch = Math.max(-1.45, Math.min(1.45, this.camera.pitch + dp));
  }
  zoom(f: number) {
    this.camera.dist = Math.max(0.75, Math.min(7, this.camera.dist * f));
  }
  reset() {
    this.camera = { yaw: 0.55, pitch: 0.25, dist: 2.4 };
  }

  private eye(): V3 {
    const { yaw, pitch, dist } = this.camera;
    return [Math.sin(yaw) * Math.cos(pitch) * dist, Math.sin(pitch) * dist, Math.cos(yaw) * Math.cos(pitch) * dist];
  }

  render() {
    const gl = this.gl;
    if (this.disposed) return;
    const [w, h] = this.size;
    gl.viewport(0, 0, w, h);
    gl.clearColor(this.background[0], this.background[1], this.background[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.model) return;
    const eye = this.eye();
    const proj = perspective((38 * Math.PI) / 180, w / Math.max(h, 1), 0.02, 40);
    const view = lookAt(eye, [0, 0, 0], [0, 1, 0]);
    const vp = mulMat(proj, view);
    const centerLoc = this.model.center;
    const scale = this.model.scale;

    // ---- meshes
    gl.useProgram(this.progMesh);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.progMesh, 'uVP'), false, vp);
    gl.uniform3fv(gl.getUniformLocation(this.progMesh, 'uCenter'), centerLoc);
    gl.uniform1f(gl.getUniformLocation(this.progMesh, 'uScale'), scale);
    gl.uniform3fv(gl.getUniformLocation(this.progMesh, 'uEye'), eye);
    gl.uniform1f(gl.getUniformLocation(this.progMesh, 'uShade'), 1);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    if (this.lumenBuf) {
      gl.uniform4f(gl.getUniformLocation(this.progMesh, 'uColorA'), 0.86, 0.24, 0.16, 1);
      gl.uniform1f(gl.getUniformLocation(this.progMesh, 'uAlpha'), 1);
      gl.bindVertexArray(this.lumenBuf.vao);
      gl.drawElements(gl.TRIANGLES, this.lumenBuf.n, gl.UNSIGNED_INT, 0);
    }
    if (this.wallBuf && this.showWall) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.uniform4f(gl.getUniformLocation(this.progMesh, 'uColorA'), 0.98, 0.74, 0.42, 0.32);
      gl.uniform1f(gl.getUniformLocation(this.progMesh, 'uAlpha'), 1);
      gl.bindVertexArray(this.wallBuf.vao);
      gl.drawElements(gl.TRIANGLES, this.wallBuf.n, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
    }

    // ---- markers (seeds, ostia)
    if (this.showMarkers) {
      gl.useProgram(this.progLine);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progLine, 'uVP'), false, vp);
      gl.uniform3fv(gl.getUniformLocation(this.progLine, 'uCenter'), centerLoc);
      gl.uniform1f(gl.getUniformLocation(this.progLine, 'uScale'), scale);
      gl.disable(gl.CULL_FACE);
      for (const m of this.markerBuf) {
        gl.uniform4f(gl.getUniformLocation(this.progLine, 'uColor'), m.color[0], m.color[1], m.color[2], 1);
        gl.bindVertexArray(m.vao);
        gl.drawArrays(gl.TRIANGLES, 0, m.n);
      }
      gl.enable(gl.CULL_FACE);
    }

    // ---- lines (centreline, branches) — drawn on top
    if (this.showLines) {
      gl.useProgram(this.progLine);
      gl.uniformMatrix4fv(gl.getUniformLocation(this.progLine, 'uVP'), false, vp);
      gl.uniform3fv(gl.getUniformLocation(this.progLine, 'uCenter'), centerLoc);
      gl.uniform1f(gl.getUniformLocation(this.progLine, 'uScale'), scale);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      for (const b of this.lineBufs) {
        gl.uniform4f(gl.getUniformLocation(this.progLine, 'uColor'), b.line.color[0], b.line.color[1], b.line.color[2], b.line.alpha ?? 1);
        gl.bindVertexArray(b.vao);
        gl.drawArrays(gl.LINE_STRIP, 0, b.n);
      }
      gl.disable(gl.BLEND);
      gl.enable(gl.DEPTH_TEST);
    }
    gl.bindVertexArray(null);
  }

  snapshot(): string {
    this.render();
    return this.canvas.toDataURL('image/png');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const b of this.lineBufs) gl.deleteVertexArray(b.vao);
    for (const b of this.markerBuf) gl.deleteVertexArray(b.vao);
    if (this.lumenBuf) gl.deleteVertexArray(this.lumenBuf.vao);
    if (this.wallBuf) gl.deleteVertexArray(this.wallBuf.vao);
    gl.deleteProgram(this.progMesh);
    gl.deleteProgram(this.progLine);
  }
}

/** sphere triangle vertices (64 segments) */
function sphere(center: V3, radius: number): Float32Array {
  const out: number[] = [];
  const seg = 12;
  const rings = 8;
  const p = (i: number, j: number): V3 => {
    const th = (i / seg) * Math.PI * 2;
    const ph = (j / rings) * Math.PI;
    return [center[0] + radius * Math.sin(ph) * Math.cos(th), center[1] + radius * Math.sin(ph) * Math.sin(th), center[2] + radius * Math.cos(ph)];
  };
  for (let j = 0; j < rings; j++)
    for (let i = 0; i < seg; i++) {
      const a = p(i, j);
      const b = p(i + 1, j);
      const c = p(i + 1, j + 1);
      const d = p(i, j + 1);
      out.push(...a, ...b, ...c, ...a, ...c, ...d);
    }
  return new Float32Array(out);
}

/** patient mm centre and scale for the scene (longest patient extent maps to 1) */
export function sceneFrame(vvol: VVol): { center: V3; scale: number; extent: V3 } {
  const ex = vvol.cols * vvol.sx;
  const ey = vvol.rows * vvol.sy;
  const ez = vvol.depth * vvol.sz;
  const center: V3 = [
    vvol.origin[0] + vvol.rowCos[0] * ex * 0.5 + vvol.colCos[0] * ey * 0.5 + vvol.normal[0] * ez * 0.5,
    vvol.origin[1] + vvol.rowCos[1] * ex * 0.5 + vvol.colCos[1] * ey * 0.5 + vvol.normal[1] * ez * 0.5,
    vvol.origin[2] + vvol.rowCos[2] * ex * 0.5 + vvol.colCos[2] * ey * 0.5 + vvol.normal[2] * ez * 0.5,
  ];
  const m = Math.max(ex, ey, ez) || 1;
  return { center, scale: 1 / m, extent: [ex, ey, ez] };
}
