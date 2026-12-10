/**
 * VRT — Volume Rendering Technique.
 *
 * A WebGL2 ray-marcher over the CT volume built for MPR.
 *  - The volume is uploaded as a 16-bit float 3D texture holding real modality values (HU), so a
 *    narrow window such as "Liver" is not quantised. Where R16F is unavailable it falls back to an
 *    8-bit texture remapped over the volume range.
 *  - A 1024-entry RGBA transfer function (colour look-up table + opacity curve) maps value → colour.
 *  - Rendering modes: volume rendering with Blinn-Phong shading (ambient / diffuse / specular /
 *    specular power, head-light) and maximum intensity projection; perspective or parallel camera.
 *  - Scissor cuts voxels out of the volume itself, so cuts survive rotation.
 */
import type { Volume } from './volume';

export type VrtPoint = [number, number, number, number, number]; // value, r, g, b, alpha (colour / alpha 0..1)
type V3 = [number, number, number];

// ---------------------------------------------------------------------------------- presets

export interface VrtPreset {
  id: string;
  name: string;
  note: string;
  /** 'hu': points are in Hounsfield units · 'range': x is a 0..1 fraction of the volume's own value range (MR, PET …) */
  scale: 'hu' | 'range';
  lo: number;
  hi: number;
  points: VrtPoint[];
}

const P = (hu: number, r: number, g: number, b: number, a: number): VrtPoint => [hu, r, g, b, a];

export const VRT_PRESETS: VrtPreset[] = [
  {
    id: 'vascular',
    name: 'Vascular',
    note: 'Contrast-enhanced vessels (CT angiography) in red',
    scale: 'hu',
    lo: -200,
    hi: 1000,
    points: [P(-200, 0.4, 0, 0, 0), P(110, 0.4, 0, 0, 0), P(150, 0.62, 0.04, 0.04, 0.12), P(220, 0.85, 0.12, 0.08, 0.5), P(300, 0.97, 0.3, 0.18, 0.85), P(450, 1, 0.62, 0.45, 1), P(1000, 1, 0.9, 0.8, 1)],
  },
  {
    id: 'vascular-bone',
    name: 'Vascular + bone',
    note: 'Red vessels with ivory bone',
    scale: 'hu',
    lo: -200,
    hi: 1600,
    points: [P(-200, 0.4, 0, 0, 0), P(110, 0.4, 0, 0, 0), P(150, 0.62, 0.04, 0.04, 0.1), P(210, 0.85, 0.12, 0.08, 0.45), P(260, 0.95, 0.2, 0.12, 0.7), P(330, 1, 0.86, 0.76, 0.85), P(500, 0.98, 0.95, 0.88, 0.98), P(1600, 1, 1, 0.95, 1)],
  },
  {
    id: 'bone',
    name: 'Bone',
    note: 'Bone with a faint soft-tissue veil',
    scale: 'hu',
    lo: -1000,
    hi: 2000,
    points: [P(-1000, 0, 0, 0, 0), P(-600, 0, 0, 0, 0), P(-100, 0.7, 0.4, 0.35, 0.03), P(120, 0.9, 0.6, 0.5, 0.12), P(300, 1, 0.93, 0.82, 0.6), P(700, 1, 0.98, 0.95, 0.95), P(2000, 1, 1, 1, 1)],
  },
  {
    id: 'skeleton',
    name: 'Skeleton',
    note: 'Only dense bone, opaque',
    scale: 'hu',
    lo: 100,
    hi: 1800,
    points: [P(100, 0.9, 0.85, 0.75, 0), P(220, 0.92, 0.88, 0.78, 0), P(270, 0.93, 0.9, 0.82, 0.55), P(350, 0.96, 0.94, 0.88, 0.95), P(700, 1, 0.98, 0.95, 1), P(1800, 1, 1, 1, 1)],
  },
  {
    id: 'muscle-bone',
    name: 'Muscle + bone',
    note: 'Translucent red muscle over white bone',
    scale: 'hu',
    lo: -300,
    hi: 1500,
    points: [P(-300, 0.55, 0.2, 0.12, 0), P(-10, 0.55, 0.2, 0.12, 0), P(20, 0.62, 0.2, 0.12, 0.12), P(80, 0.78, 0.28, 0.2, 0.25), P(140, 0.85, 0.4, 0.3, 0.3), P(250, 0.95, 0.85, 0.75, 0.7), P(400, 1, 0.97, 0.92, 1), P(1500, 1, 1, 1, 1)],
  },
  {
    id: 'lung',
    name: 'Lung',
    note: 'Lung parenchyma and airways',
    scale: 'hu',
    lo: -1100,
    hi: 300,
    points: [P(-1100, 0, 0, 0, 0), P(-950, 0, 0, 0, 0), P(-850, 0.55, 0.7, 0.85, 0.06), P(-500, 0.7, 0.8, 0.9, 0.14), P(-200, 0.85, 0.7, 0.65, 0.3), P(0, 0.95, 0.72, 0.66, 0.72), P(300, 1, 1, 1, 1)],
  },
  {
    id: 'liver',
    name: 'Liver',
    note: 'Enhancing parenchyma (about 20–250 HU) in warm brown',
    scale: 'hu',
    lo: -150,
    hi: 500,
    points: [P(-150, 0.4, 0.15, 0.08, 0), P(-20, 0.4, 0.15, 0.08, 0), P(20, 0.55, 0.22, 0.1, 0.06), P(60, 0.72, 0.34, 0.16, 0.28), P(100, 0.86, 0.5, 0.24, 0.5), P(160, 0.95, 0.7, 0.35, 0.75), P(250, 1, 0.88, 0.6, 0.92), P(500, 1, 0.97, 0.88, 1)],
  },
  {
    id: 'soft',
    name: 'Soft tissue',
    note: 'Soft tissue and organs',
    scale: 'hu',
    lo: -1000,
    hi: 800,
    points: [P(-1000, 0, 0, 0, 0), P(-600, 0, 0, 0, 0), P(-120, 0.85, 0.5, 0.45, 0.04), P(0, 0.9, 0.55, 0.5, 0.12), P(60, 0.95, 0.62, 0.56, 0.35), P(150, 1, 0.85, 0.7, 0.75), P(400, 1, 0.97, 0.9, 1), P(800, 1, 1, 1, 1)],
  },
  {
    id: 'skin',
    name: 'Skin',
    note: 'Body surface',
    scale: 'hu',
    lo: -1000,
    hi: 400,
    points: [P(-1000, 0, 0, 0, 0), P(-750, 0, 0, 0, 0), P(-600, 0.95, 0.75, 0.65, 0.02), P(-450, 0.96, 0.78, 0.68, 0.55), P(-200, 0.97, 0.8, 0.7, 0.95), P(0, 0.98, 0.82, 0.75, 1), P(400, 1, 0.95, 0.9, 1)],
  },
  {
    id: 'xray',
    name: 'X-ray',
    note: 'Grayscale, radiograph-like summation',
    scale: 'hu',
    lo: -1000,
    hi: 2000,
    points: [P(-1000, 0, 0, 0, 0), P(-400, 0.2, 0.2, 0.2, 0), P(-100, 0.55, 0.55, 0.55, 0.03), P(50, 0.8, 0.8, 0.8, 0.08), P(300, 0.95, 0.95, 0.95, 0.18), P(1000, 1, 1, 1, 0.35), P(2000, 1, 1, 1, 0.5)],
  },
  {
    id: 'range-gray',
    name: 'Range · gray',
    note: 'Whole value range in gray — for MR and other non-CT data',
    scale: 'range',
    lo: 0,
    hi: 1,
    points: [P(0, 0, 0, 0, 0), P(0.05, 0.1, 0.1, 0.1, 0), P(0.3, 0.5, 0.5, 0.5, 0.15), P(0.7, 0.85, 0.85, 0.85, 0.5), P(1, 1, 1, 1, 0.9)],
  },
  {
    id: 'range-hot',
    name: 'Range · hot',
    note: 'Whole value range in hot iron — for PET and other uptake data',
    scale: 'range',
    lo: 0,
    hi: 1,
    points: [P(0, 0.3, 0, 0, 0), P(0.08, 0.3, 0, 0, 0), P(0.25, 0.8, 0.1, 0, 0.15), P(0.5, 1, 0.5, 0, 0.45), P(0.8, 1, 0.9, 0.2, 0.8), P(1, 1, 1, 1, 1)],
  },
];

export interface ResolvedPreset {
  lo: number;
  hi: number;
  points: VrtPoint[];
}

/** Colour of the nearest visible control point (used so that raising a transparent point does not turn it black). */
export function nearestVisibleColor(points: VrtPoint[], i: number): [number, number, number] | null {
  for (let d = 1; d < points.length; d++) {
    for (const j of [i - d, i + d]) {
      const q = points[j];
      if (q && q[4] > 0.001) return [q[1], q[2], q[3]];
    }
  }
  return null;
}

/** Fully transparent points carry the colour of their nearest visible neighbour, so ramps never fade through black. */
export function fixTransparentColors(points: VrtPoint[]): VrtPoint[] {
  return points.map((p, i) => {
    if (p[4] > 0.001) return p;
    const c = nearestVisibleColor(points, i);
    return c ? ([p[0], c[0], c[1], c[2], p[4]] as VrtPoint) : p;
  });
}

export function resolvePreset(p: VrtPreset, vol: { min: number; max: number } | null): ResolvedPreset {
  if (p.scale === 'range' && vol) {
    const span = Math.max(vol.max - vol.min, 1e-6);
    return { lo: vol.min, hi: vol.min + span, points: fixTransparentColors(p.points.map(([f, r, g, b, a]) => P(vol.min + f * span, r, g, b, a))) };
  }
  return { lo: p.lo, hi: p.hi, points: fixTransparentColors(p.points.map((q) => [...q] as VrtPoint)) };
}

/** Which preset suits the data when a series is opened. */
export function defaultPresetFor(modality: string, unit: string): string {
  if (modality === 'MR') return 'range-gray';
  if (modality === 'PT' || modality === 'NM') return 'range-hot';
  if (modality === 'CT' || unit === 'HU') return 'bone';
  return 'range-gray';
}

// ---------------------------------------------------------------------------------- transfer function

export const TF_SIZE = 1024;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Colour + alpha of the curve at `hu` (control points must be sorted by value). */
export function sampleCurve(pts: VrtPoint[], hu: number): [number, number, number, number] {
  if (!pts.length) return [0, 0, 0, 0];
  const f = pts[0];
  if (hu <= f[0]) return [f[1], f[2], f[3], f[4]];
  const l = pts[pts.length - 1];
  if (hu >= l[0]) return [l[1], l[2], l[3], l[4]];
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k];
    const b = pts[k + 1];
    if (hu >= a[0] && hu <= b[0]) {
      const t = b[0] === a[0] ? 0 : (hu - a[0]) / (b[0] - a[0]);
      return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t, a[4] + (b[4] - a[4]) * t];
    }
  }
  return [0, 0, 0, 0];
}

/** Build the RGBA table covering [lo, hi]; `opacity` scales the alpha curve. */
export function buildTransferFunction(points: VrtPoint[], lo: number, hi: number, opacity: number): Uint8Array {
  const out = new Uint8Array(TF_SIZE * 4);
  const span = hi - lo || 1;
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < TF_SIZE; i++) {
    const c = sampleCurve(pts, lo + (i / (TF_SIZE - 1)) * span);
    out[i * 4] = Math.round(clamp01(c[0]) * 255);
    out[i * 4 + 1] = Math.round(clamp01(c[1]) * 255);
    out[i * 4 + 2] = Math.round(clamp01(c[2]) * 255);
    out[i * 4 + 3] = Math.round(clamp01(c[3] * opacity) * 255);
  }
  return out;
}

const swatchCache = new Map<string, string>();
/** CSS gradient showing the colour ramp and opacity of a preset (for the preset gallery). */
export function presetSwatch(p: VrtPreset): string {
  let s = swatchCache.get(p.id);
  if (!s) {
    const r = resolvePreset(p, null);
    const tf = buildTransferFunction(r.points, r.lo, r.hi, 1);
    const stops: string[] = [];
    for (let i = 0; i <= 24; i++) {
      const e = Math.round((i / 24) * (TF_SIZE - 1)) * 4;
      stops.push(`rgba(${tf[e]},${tf[e + 1]},${tf[e + 2]},${(tf[e + 3] / 255).toFixed(2)}) ${Math.round((i / 24) * 100)}%`);
    }
    s = `linear-gradient(90deg, ${stops.join(',')})`;
    swatchCache.set(p.id, s);
  }
  return s;
}

/** Log-scaled, normalised value histogram of the volume (for the opacity-curve editor backdrop). */
export function volumeHistogram(vol: Volume, bins = 256): Float32Array {
  const h = new Float32Array(bins);
  const { data, min, max } = vol;
  const span = Math.max(1e-6, max - min);
  const step = Math.max(1, Math.floor(data.length / 3_000_000));
  const k = (bins - 1) / span;
  for (let i = 0; i < data.length; i += step) h[Math.min(bins - 1, Math.max(0, ((data[i] - min) * k) | 0))]++;
  let m = 0;
  for (let i = 0; i < bins; i++) {
    h[i] = Math.log1p(h[i]);
    if (h[i] > m) m = h[i];
  }
  if (m > 0) for (let i = 0; i < bins; i++) h[i] /= m;
  return h;
}

// ---------------------------------------------------------------------------------- shaders

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG_VOLUME = `#version 300 es
precision highp float;
precision highp sampler3D;
out vec4 outColor;

uniform sampler3D uVol;
uniform sampler2D uTF;
uniform vec3 uCam;
uniform vec3 uTarget;
uniform vec3 uSize;
uniform float uTanHalf;
uniform float uAspect;
uniform vec2 uRes;
uniform float uOrtho;
uniform float uOrthoH;
uniform float uMode;
uniform float uVolLo;
uniform float uVolSpan;
uniform float uTFLo;
uniform float uTFSpan;
uniform float uWinLo;
uniform float uWinSpan;
uniform float uGradRef;
uniform int uSteps;
uniform float uShade;
uniform float uAmb;
uniform float uDif;
uniform float uSpec;
uniform float uPow;

float sampleHU(vec3 uvw) {
  return uVolLo + texture(uVol, uvw).r * uVolSpan;
}

bool hitBox(vec3 ro, vec3 rd, out float t0, out float t1) {
  vec3 inv = 1.0 / rd;
  vec3 ta = (vec3(0.0) - ro) * inv;
  vec3 tb = (uSize - ro) * inv;
  vec3 tn = min(ta, tb);
  vec3 tf = max(ta, tb);
  t0 = max(max(tn.x, tn.y), tn.z);
  t1 = min(min(tf.x, tf.y), tf.z);
  return t1 > max(t0, 0.0);
}

void main() {
  vec2 ndc = (gl_FragCoord.xy / uRes) * 2.0 - 1.0;
  vec3 fwd = normalize(uTarget - uCam);
  vec3 upRef = abs(fwd.y) > 0.995 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
  vec3 right = normalize(cross(fwd, upRef));
  vec3 up = cross(right, fwd);

  vec3 ro = uCam;
  vec3 rd;
  if (uOrtho > 0.5) {
    ro = uCam + right * (ndc.x * uAspect * uOrthoH) + up * (ndc.y * uOrthoH);
    rd = fwd;
  } else {
    rd = normalize(fwd + ndc.x * uAspect * uTanHalf * right + ndc.y * uTanHalf * up);
  }

  float t0;
  float t1;
  if (!hitBox(ro, rd, t0, t1)) { outColor = vec4(0.0); return; }
  t0 = max(t0, 0.0);

  float diag = max(length(uSize), 0.0001);
  float n = clamp(floor((t1 - t0) / diag * float(uSteps)) + 1.0, 16.0, float(uSteps));
  float dt = (t1 - t0) / n;

  // ---- maximum intensity projection: brightness = window of the brightest sample on the ray
  if (uMode > 0.5) {
    float best = -3.0e38;
    for (int i = 0; i < 640; i++) {
      if (float(i) >= n) break;
      float t = t0 + (float(i) + 0.5) * dt;
      best = max(best, sampleHU((ro + rd * t) / uSize));
    }
    float g = clamp((best - uWinLo) / uWinSpan, 0.0, 1.0);
    outColor = vec4(vec3(g), g);
    return;
  }

  // ---- direct volume rendering, front to back
  vec3 eps = 1.5 / vec3(textureSize(uVol, 0));
  vec3 L = normalize(-fwd + up * 0.4 - right * 0.3);   // head-light, slightly above-left of the viewer
  vec3 H = normalize(L - rd);
  vec4 acc = vec4(0.0);

  for (int i = 0; i < 640; i++) {
    if (float(i) >= n) break;
    float t = t0 + (float(i) + 0.5) * dt;
    vec3 uvw = (ro + rd * t) / uSize;
    vec4 s = texture(uTF, vec2((sampleHU(uvw) - uTFLo) / uTFSpan, 0.5));
    if (s.a > 0.003) {
      vec3 c = s.rgb;
      if (uShade > 0.5) {
        vec3 g = vec3(
          sampleHU(uvw + vec3(eps.x, 0.0, 0.0)) - sampleHU(uvw - vec3(eps.x, 0.0, 0.0)),
          sampleHU(uvw + vec3(0.0, eps.y, 0.0)) - sampleHU(uvw - vec3(0.0, eps.y, 0.0)),
          sampleHU(uvw + vec3(0.0, 0.0, eps.z)) - sampleHU(uvw - vec3(0.0, 0.0, eps.z)));
        // shade only where there is a real surface; homogeneous (noisy) regions stay unlit
        float k = smoothstep(20.0 * uGradRef, 160.0 * uGradRef, length(g));
        if (k > 0.0) {
          vec3 nrm = -normalize(g / uSize);
          if (dot(nrm, -rd) < 0.0) nrm = -nrm;
          float dif = max(dot(nrm, L), 0.0);
          float spe = pow(max(dot(nrm, H), 0.0), uPow);
          c = mix(c, c * (uAmb + uDif * dif) + vec3(uSpec * spe), k);
        }
      }
      acc.rgb += (1.0 - acc.a) * s.a * c;
      acc.a += (1.0 - acc.a) * s.a;
      if (acc.a > 0.985) break;
    }
  }
  outColor = acc;
}`;

// ---------------------------------------------------------------------------------- math

const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function norm3(a: V3): V3 {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

// ---------------------------------------------------------------------------------- renderer

export interface VrtCamera {
  yaw: number;
  pitch: number;
  dist: number;
}

const FOVY = (40 * Math.PI) / 180;
const DEFAULT_CAMERA: VrtCamera = { yaw: 0.7, pitch: 0.3, dist: 2.05 };

export class VrtRenderer {
  private gl: WebGL2RenderingContext;
  private progVol: WebGLProgram;
  private volTex: WebGLTexture;
  private tfTex: WebGLTexture;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private size: [number, number] = [1, 1];
  readonly world: V3;
  /** true when the volume texture holds real values (16-bit float) instead of the 8-bit fallback */
  readonly half: boolean;
  private volLo = 0;
  private volSpan = 1;
  private tfLo = 0;
  private tfSpan = 1;
  private winLo = 0;
  private winSpan = 1;
  private gradRef = 1;
  private disposed = false;

  // scissors: per voxel, the id of the cut that removed it (0 = intact)
  private src: Int16Array | Float32Array;
  private cutId: Uint8Array;
  private dims: [number, number, number];
  private visThresh = 0;
  private voidValue = 0;
  private u8Lo = 0;
  private u8Span = 1;
  /** number of cuts currently applied */
  cuts = 0;
  /** what produced each cut (index = id − 1): 'Scissor', 'Bone removal' … */
  cutLabels: string[] = [];
  /** value a cut writes into the texture, per cut id: air for scissors, soft tissue for bone removal */
  private cutFill = new Float32Array(256);

  camera: VrtCamera = { ...DEFAULT_CAMERA };
  // rendering options
  mode: 'vr' | 'mip' = 'vr';
  ortho = false;
  shading = true;
  ambient = 0.3;
  diffuse = 0.8;
  specular = 0.2;
  specPower = 24;
  steps = 256;

  constructor(
    private canvas: HTMLCanvasElement,
    vol: Volume
  ) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, depth: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser — VRT needs it.');
    this.gl = gl;

    this.progVol = this.program(VERT, FRAG_VOLUME);

    const { data, min, max, cols, rows, depth, sx, sy, sz } = vol;
    const span = Math.max(1e-6, max - min);
    this.src = data;
    this.dims = [cols, rows, depth];
    this.cutId = new Uint8Array(cols * rows * depth);
    this.visThresh = min + 0.02 * span;
    this.voidValue = min;
    this.cutFill.fill(min);
    this.gradRef = Math.max(1e-4, span / 3000);
    this.u8Lo = min;
    this.u8Span = Math.max(1, max - min);

    // ---- volume texture: real values in 16-bit float, 8-bit remap as a fallback
    let tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, tex);
    this.half = this.uploadHalf(vol);
    if (this.half) {
      this.volLo = 0;
      this.volSpan = 1;
    } else {
      gl.deleteTexture(tex);
      tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_3D, tex);
      this.upload8(vol);
      this.volLo = this.u8Lo;
      this.volSpan = this.u8Span;
    }
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    this.volTex = tex;

    const tf = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tf);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.tfTex = tf;

    // physical aspect, longest axis normalised to 1
    const px = cols * sx;
    const py = rows * sy;
    const pz = depth * sz;
    const s = Math.max(px, py, pz) || 1;
    this.world = [px / s, py / s, pz / s];



    for (const name of ['uVol', 'uTF', 'uCam', 'uTarget', 'uSize', 'uTanHalf', 'uAspect', 'uRes', 'uOrtho', 'uOrthoH', 'uMode', 'uVolLo', 'uVolSpan', 'uTFLo', 'uTFSpan', 'uWinLo', 'uWinSpan', 'uGradRef', 'uSteps', 'uShade', 'uAmb', 'uDif', 'uSpec', 'uPow'])
      this.u[name] = gl.getUniformLocation(this.progVol, name);


    // a neutral look until the caller sets one
    const d = resolvePreset(VRT_PRESETS.find((p) => p.id === 'range-gray')!, vol);
    this.setTransfer(d.points, d.lo, d.hi, 1);
    this.setWindow((d.lo + d.hi) / 2, d.hi - d.lo);
    this.setMipWindow((min + max) / 2, span);
  }

  // ------------------------------------------------------------------ textures

  /** 16-bit float texture holding the real values; false when the platform cannot do it. */
  private uploadHalf(vol: Volume): boolean {
    const gl = this.gl;
    const { cols, rows, depth, data } = vol;
    for (let g = 0; g < 8 && gl.getError() !== gl.NO_ERROR; g++) {
      /* flush stale errors */
    }
    try {
      gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R16F, cols, rows, depth);
      if (gl.getError() !== gl.NO_ERROR) return false;
      const n = cols * rows;
      const slice = new Float32Array(n);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      for (let k = 0; k < depth; k++) {
        const o = k * n;
        for (let i = 0; i < n; i++) slice[i] = data[o + i];
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, k, cols, rows, 1, gl.RED, gl.FLOAT, slice);
      }
      return gl.getError() === gl.NO_ERROR;
    } catch {
      return false;
    }
  }

  private upload8(vol: Volume) {
    const gl = this.gl;
    const { cols, rows, depth, data } = vol;
    const n = cols * rows * depth;
    const u8 = new Uint8Array(n);
    const k = 255 / this.u8Span;
    for (let i = 0; i < n; i++) u8[i] = Math.round((data[i] - this.u8Lo) * k);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, cols, rows, depth, 0, gl.RED, gl.UNSIGNED_BYTE, u8);
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(sh);
        gl.deleteShader(sh);
        throw new Error('Shader compile failed: ' + log);
      }
      return sh;
    };
    const p = gl.createProgram()!;
    const v = compile(gl.VERTEX_SHADER, vs);
    const f = compile(gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.linkProgram(p);
    gl.deleteShader(v);
    gl.deleteShader(f);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Shader link failed: ' + gl.getProgramInfoLog(p));
    return p;
  }

  // ------------------------------------------------------------------ look-up table & window

  /** Upload the colour/opacity table covering [lo, hi]. */
  setTransfer(points: VrtPoint[], lo: number, hi: number, opacity: number) {
    const gl = this.gl;
    const tf = buildTransferFunction(points, lo, hi, opacity);
    gl.bindTexture(gl.TEXTURE_2D, this.tfTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TF_SIZE, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, tf);
  }

  /** Window level / width of the table: the table's [lo, hi] is stretched over [wl − ww/2, wl + ww/2]. */
  setWindow(wl: number, ww: number) {
    this.tfSpan = Math.max(ww, 1e-6);
    this.tfLo = wl - this.tfSpan / 2;
  }

  /** Window used to turn the brightest value on a ray into brightness in MIP mode. */
  setMipWindow(wl: number, ww: number) {
    this.winSpan = Math.max(ww, 1e-6);
    this.winLo = wl - this.winSpan / 2;
  }

  // ------------------------------------------------------------------ camera

  setSize(w: number, h: number) {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const cw = Math.max(2, Math.round(w * dpr));
    const ch = Math.max(2, Math.round(h * dpr));
    if (this.canvas.width === cw && this.canvas.height === ch) return;
    this.canvas.width = cw;
    this.canvas.height = ch;
    this.size = [cw, ch];
  }

  rotate(dyaw: number, dpitch: number) {
    this.camera.yaw += dyaw;
    this.camera.pitch = Math.max(-1.45, Math.min(1.45, this.camera.pitch + dpitch));
  }

  zoom(factor: number) {
    this.camera.dist = Math.max(0.7, Math.min(8, this.camera.dist * factor));
  }

  reset() {
    this.camera = { ...DEFAULT_CAMERA };
  }

  private eye(): V3 {
    const { yaw, pitch, dist } = this.camera;
    const t: V3 = [this.world[0] / 2, this.world[1] / 2, this.world[2] / 2];
    const dir: V3 = [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)];
    return [t[0] + dir[0] * dist, t[1] + dir[1] * dist, t[2] + dir[2] * dist];
  }

  /** Camera basis, identical to the one the fragment shader builds. */
  private basis() {
    const [w, h] = this.size;
    const cam = this.eye();
    const target: V3 = [this.world[0] / 2, this.world[1] / 2, this.world[2] / 2];
    const fwd = norm3(sub3(target, cam));
    const upRef: V3 = Math.abs(fwd[1]) > 0.995 ? [0, 0, 1] : [0, 1, 0];
    const right = norm3(cross3(fwd, upRef));
    const up = cross3(right, fwd);
    return { cam, fwd, right, up, tanHalf: Math.tan(FOVY / 2), aspect: w / Math.max(h, 1) };
  }

  /** Screen position of a world point, in normalised device coordinates (x right, y up). */
  projectPoint(p: V3): [number, number] {
    const { cam, fwd, right, up, tanHalf, aspect } = this.basis();
    const d = sub3(p, cam);
    const z = dot3(d, fwd);
    const x = dot3(d, right);
    const y = dot3(d, up);
    if (this.ortho) {
      const h = this.camera.dist * tanHalf;
      return [x / (h * aspect), y / h];
    }
    return [x / (z * tanHalf * aspect), y / (z * tanHalf)];
  }

  /** Pick the first voxel along a camera ray that satisfies a caller's selection rule. */
  pickVoxelAt(ndcX: number, ndcY: number, accepts: (index: number, value: number) => boolean): { i: number; j: number; k: number } | null {
    const { cam, fwd, right, up, tanHalf, aspect } = this.basis();
    const [wx, wy, wz] = this.world;
    let origin: V3 = cam;
    let direction: V3;
    if (this.ortho) {
      const h = this.camera.dist * tanHalf;
      origin = [cam[0] + right[0] * ndcX * aspect * h + up[0] * ndcY * h, cam[1] + right[1] * ndcX * aspect * h + up[1] * ndcY * h, cam[2] + right[2] * ndcX * aspect * h + up[2] * h];
      direction = fwd;
    } else {
      direction = norm3([
        fwd[0] + right[0] * ndcX * aspect * tanHalf + up[0] * ndcY * tanHalf,
        fwd[1] + right[1] * ndcX * aspect * tanHalf + up[1] * ndcY * tanHalf,
        fwd[2] + right[2] * ndcX * aspect * tanHalf + up[2] * ndcY * tanHalf,
      ]);
    }

    let near = -Infinity;
    let far = Infinity;
    const bounds = [wx, wy, wz];
    for (let axis = 0; axis < 3; axis++) {
      if (Math.abs(direction[axis]) < 1e-9) {
        if (origin[axis] < 0 || origin[axis] > bounds[axis]) return null;
        continue;
      }
      const a = (0 - origin[axis]) / direction[axis];
      const b = (bounds[axis] - origin[axis]) / direction[axis];
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
    }
    near = Math.max(near, 0);
    if (!(far >= near)) return null;

    const [nx, ny, nz] = this.dims;
    const dx = wx / nx;
    const dy = wy / ny;
    const dz = wz / nz;
    const step = Math.max(1e-5, Math.min(dx, dy, dz) * 0.45);
    let last = -1;
    for (let t = near; t <= far + step * 0.25; t += step) {
      const x = origin[0] + direction[0] * t;
      const y = origin[1] + direction[1] * t;
      const z = origin[2] + direction[2] * t;
      const i = Math.max(0, Math.min(nx - 1, Math.floor(x / dx)));
      const j = Math.max(0, Math.min(ny - 1, Math.floor(y / dy)));
      const k = Math.max(0, Math.min(nz - 1, Math.floor(z / dz)));
      const index = (k * ny + j) * nx + i;
      if (index === last) continue;
      last = index;
      if (accepts(index, this.src[index])) return { i, j, k };
    }
    return null;
  }

  // ------------------------------------------------------------------ drawing

  render() {
    if (this.disposed) return;
    const gl = this.gl;
    const [w, h] = this.size;
    if (w < 2 || h < 2) return;
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const eye = this.eye();
    const target: V3 = [this.world[0] / 2, this.world[1] / 2, this.world[2] / 2];
    const tanHalf = Math.tan(FOVY / 2);
    const u = this.u;

    gl.useProgram(this.progVol);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.volTex);
    gl.uniform1i(u.uVol!, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tfTex);
    gl.uniform1i(u.uTF!, 1);
    gl.uniform3fv(u.uCam!, eye);
    gl.uniform3fv(u.uTarget!, target);
    gl.uniform3fv(u.uSize!, this.world);
    gl.uniform1f(u.uTanHalf!, tanHalf);
    gl.uniform1f(u.uAspect!, w / h);
    gl.uniform2f(u.uRes!, w, h);
    gl.uniform1f(u.uOrtho!, this.ortho ? 1 : 0);
    gl.uniform1f(u.uOrthoH!, this.camera.dist * tanHalf);
    gl.uniform1f(u.uMode!, this.mode === 'mip' ? 1 : 0);
    gl.uniform1f(u.uVolLo!, this.volLo);
    gl.uniform1f(u.uVolSpan!, this.volSpan);
    gl.uniform1f(u.uTFLo!, this.tfLo);
    gl.uniform1f(u.uTFSpan!, this.tfSpan);
    gl.uniform1f(u.uWinLo!, this.winLo);
    gl.uniform1f(u.uWinSpan!, this.winSpan);
    gl.uniform1f(u.uGradRef!, this.gradRef);
    gl.uniform1i(u.uSteps!, this.steps);
    gl.uniform1f(u.uShade!, this.shading ? 1 : 0);
    gl.uniform1f(u.uAmb!, this.ambient);
    gl.uniform1f(u.uDif!, this.diffuse);
    gl.uniform1f(u.uSpec!, this.specular);
    gl.uniform1f(u.uPow!, this.specPower);
    gl.drawArrays(gl.TRIANGLES, 0, 3);


  }

  snapshot(): string {
    this.render();
    return this.canvas.toDataURL('image/png');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    gl.deleteTexture(this.volTex);
    gl.deleteTexture(this.tfTex);
    gl.deleteProgram(this.progVol);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }

  // ------------------------------------------------------------------ scissors

  /** Re-upload the slices k0..k1 (inclusive) with the removed voxels blanked out. */
  private uploadSlices(k0: number, k1: number) {
    if (k1 < k0) return;
    const gl = this.gl;
    const [nx, ny] = this.dims;
    const n = nx * ny;
    const src = this.src;
    const cut = this.cutId;
    const fill = this.cutFill;
    gl.bindTexture(gl.TEXTURE_3D, this.volTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (this.half) {
      const slice = new Float32Array(n);
      for (let k = k0; k <= k1; k++) {
        const o = k * n;
        for (let i = 0; i < n; i++) {
          const c = cut[o + i];
          slice[i] = c ? fill[c] : src[o + i];
        }
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, k, nx, ny, 1, gl.RED, gl.FLOAT, slice);
      }
    } else {
      const slice = new Uint8Array(n);
      const k255 = 255 / this.u8Span;
      const fill8 = new Uint8Array(256);
      for (let c = 0; c < 256; c++) fill8[c] = Math.max(0, Math.min(255, Math.round((fill[c] - this.u8Lo) * k255)));
      for (let k = k0; k <= k1; k++) {
        const o = k * n;
        for (let i = 0; i < n; i++) {
          const c = cut[o + i];
          slice[i] = c ? fill8[c] : Math.round((src[o + i] - this.u8Lo) * k255);
        }
        gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, k, nx, ny, 1, gl.RED, gl.UNSIGNED_BYTE, slice);
      }
    }
  }

  /**
   * Scissors. `mask` is the drawn region in screen space (GL orientation: row 0 is the BOTTOM
   * of the view, > 127 means inside). Every voxel is projected through the current camera
   * (perspective or parallel):
   *  - mode 'inside'  removes the voxels whose projection falls inside the region (limited to
   *    the front `depth` fraction of the volume along the view direction),
   *  - mode 'outside' keeps only the voxels inside the region.
   * Returns the number of visible voxels removed, 0 if nothing changed, -1 if the cut limit is hit.
   */
  cut(o: { mask: Uint8Array; mw: number; mh: number; mode: 'inside' | 'outside'; depth: number }): number {
    if (this.cuts >= 255) return -1;
    const [nx, ny, nz] = this.dims;
    const { cam, fwd, right, up, tanHalf, aspect } = this.basis();
    const [wx, wy, wz] = this.world;
    const dx = wx / nx;
    const dy = wy / ny;
    const dz = wz / nz;
    const { mask, mw, mh } = o;
    const outside = o.mode === 'outside';
    const ortho = this.ortho;
    const oH = this.camera.dist * tanHalf;

    // depth of the volume box along the view axis → "front slab" limit for cut-inside
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let c = 0; c < 8; c++) {
      const px = (c & 1 ? wx : 0) - cam[0];
      const py = (c & 2 ? wy : 0) - cam[1];
      const pz = (c & 4 ? wz : 0) - cam[2];
      const z = px * fwd[0] + py * fwd[1] + pz * fwd[2];
      if (z < zMin) zMin = z;
      if (z > zMax) zMax = z;
    }
    const zLimit = outside ? Infinity : zMin + Math.max(0.02, Math.min(1, o.depth)) * (zMax - zMin);

    // bounding box of the region, used to skip whole rows of voxels
    let bx0 = mw;
    let bx1 = -1;
    let by0 = mh;
    let by1 = -1;
    for (let y = 0; y < mh; y++)
      for (let x = 0; x < mw; x++)
        if (mask[y * mw + x] > 127) {
          if (x < bx0) bx0 = x;
          if (x > bx1) bx1 = x;
          if (y < by0) by0 = y;
          if (y > by1) by1 = y;
        }
    if (bx1 < 0) return 0;

    const kx = (0.5 * mw) / (aspect * tanHalf);
    const ky = (0.5 * mh) / tanHalf;
    const kxo = (0.5 * mw) / (aspect * oH);
    const kyo = (0.5 * mh) / oH;
    const hw = mw * 0.5;
    const hh = mh * 0.5;
    const id = this.cuts + 1;
    const cutId = this.cutId;
    const src = this.src;
    const vis = this.visThresh;
    let removed = 0;
    let k0 = nz;
    let k1 = -1;
    const dzi = dx * fwd[0];
    const dri = dx * right[0];
    const dui = dx * up[0];

    for (let k = 0; k < nz; k++) {
      const pz = (k + 0.5) * dz - cam[2];
      for (let j = 0; j < ny; j++) {
        const py = (j + 0.5) * dy - cam[1];
        const vx0 = 0.5 * dx - cam[0];
        let z = vx0 * fwd[0] + py * fwd[1] + pz * fwd[2];
        let r = vx0 * right[0] + py * right[1] + pz * right[2];
        let u = vx0 * up[0] + py * up[1] + pz * up[2];
        const base = (k * ny + j) * nx;

        // a row projects onto a straight segment: if it misses the region's bounding box the
        // whole row is decided at once (kept for cut-inside, removed for cut-outside)
        const zE = z + (nx - 1) * dzi;
        if (z > 1e-4 && zE > 1e-4) {
          const rE = r + (nx - 1) * dri;
          const uE = u + (nx - 1) * dui;
          const ax = ortho ? r * kxo + hw : (r / z) * kx + hw;
          const ay = ortho ? u * kyo + hh : (u / z) * ky + hh;
          const ex = ortho ? rE * kxo + hw : (rE / zE) * kx + hw;
          const ey = ortho ? uE * kyo + hh : (uE / zE) * ky + hh;
          const miss = Math.max(ax, ex) < bx0 || Math.min(ax, ex) > bx1 + 1 || Math.max(ay, ey) < by0 || Math.min(ay, ey) > by1 + 1;
          if (miss) {
            if (!outside) continue;
            for (let i = 0; i < nx; i++) {
              const idx = base + i;
              if (cutId[idx] === 0) {
                cutId[idx] = id;
                if (src[idx] > vis) removed++;
              }
            }
            if (k < k0) k0 = k;
            if (k > k1) k1 = k;
            continue;
          }
        }

        for (let i = 0; i < nx; i++, z += dzi, r += dri, u += dui) {
          const idx = base + i;
          if (cutId[idx] !== 0) continue;
          let inside = false;
          if (z > 1e-4) {
            const fx = ortho ? r * kxo + hw : (r / z) * kx + hw;
            const fy = ortho ? u * kyo + hh : (u / z) * ky + hh;
            if (fx >= 0 && fx < mw && fy >= 0 && fy < mh) inside = mask[(fy | 0) * mw + (fx | 0)] > 127;
          }
          if (outside ? !inside : inside && z <= zLimit) {
            cutId[idx] = id;
            if (src[idx] > vis) removed++;
            if (k < k0) k0 = k;
            if (k > k1) k1 = k;
          }
        }
      }
    }

    if (removed === 0) {
      // nothing visible changed: forget the bookkeeping instead of recording an empty cut
      for (let k = Math.max(0, k0); k <= k1; k++) {
        const o2 = k * nx * ny;
        for (let i = 0; i < nx * ny; i++) if (cutId[o2 + i] === id) cutId[o2 + i] = 0;
      }
      return 0;
    }
    this.cuts = id;
    this.cutLabels.push('Scissor');
    this.cutFill[id] = this.voidValue;
    this.uploadSlices(k0, k1);
    return removed;
  }

  /** Undo the most recent cut. Returns the number of voxels restored. */
  undoCut(): number {
    if (this.cuts === 0) return 0;
    const id = this.cuts--;
    this.cutLabels.pop();
    const [nx, ny, nz] = this.dims;
    let k0 = nz;
    let k1 = -1;
    let n = 0;
    for (let k = 0; k < nz; k++) {
      const o = k * nx * ny;
      for (let i = 0; i < nx * ny; i++) {
        if (this.cutId[o + i] === id) {
          this.cutId[o + i] = 0;
          n++;
          if (k < k0) k0 = k;
          if (k > k1) k1 = k;
        }
      }
    }
    this.uploadSlices(k0, k1);
    return n;
  }

  /** Remove every cut. */
  resetCuts() {
    if (this.cuts === 0) return;
    this.cutId.fill(0);
    this.cuts = 0;
    this.cutLabels = [];
    this.uploadSlices(0, this.dims[2] - 1);
  }

  // ------------------------------------------------------------------ mask based removal (bone removal)

  /** id of the (first) cut with this label, 0 if there is none */
  hasCut(label: string): number {
    const i = this.cutLabels.indexOf(label);
    return i < 0 ? 0 : i + 1;
  }

  /** cut id covering a voxel (0 = intact). Index coordinates. */
  cutIdAt(i: number, j: number, k: number): number {
    const [nx, ny, nz] = this.dims;
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return 0;
    return this.cutId[(k * ny + j) * nx + i];
  }

  /**
   * Replace the voxels covered by an existing named mask cut without changing its position in
   * the cut stack. This keeps Undo ordered correctly when a brushed/re-segmented bone mask is
   * updated after later scissor cuts have been made.
   */
  replaceMask(mask: Uint8Array, label: string, fillHU: number): number {
    const id = this.hasCut(label);
    if (!id) return this.applyMask(mask, label, fillHU);
    const [nx, ny, nz] = this.dims;
    const n = nx * ny;
    if (mask.length !== n * nz) throw new Error('mask size does not match the volume');
    if (!mask.some((value) => value !== 0)) {
      this.removeCut(id);
      return 0;
    }
    const cut = this.cutId;
    const src = this.src;
    const vis = this.visThresh;
    const fill = Math.min(Math.max(fillHU, this.u8Lo), this.u8Lo + this.u8Span);
    const fillChanged = this.cutFill[id] !== fill;
    let removed = 0;
    let k0 = nz;
    let k1 = -1;
    for (let k = 0; k < nz; k++) {
      const o = k * n;
      let touched = false;
      for (let i = 0; i < n; i++) {
        if (cut[o + i] === id) {
          if (mask[o + i] === 0) {
            cut[o + i] = 0;
            touched = true;
          } else if (fillChanged) touched = true;
        } else if (cut[o + i] === 0 && mask[o + i] !== 0) {
          cut[o + i] = id;
          touched = true;
          if (src[o + i] > vis) removed++;
        }
      }
      if (touched) {
        if (k < k0) k0 = k;
        k1 = k;
      }
    }
    this.cutFill[id] = fill;
    if (k1 >= k0) this.uploadSlices(k0, k1);
    return removed;
  }

  /**
   * Remove every still-visible voxel with mask = 1 as one new cut. The removed voxels are replaced by
   * `fillHU` (soft tissue for bone removal, so surfaces look closed rather than hollow).
   * Returns the number of visible voxels removed, 0 if nothing changed, -1 if the cut limit is hit.
   */
  applyMask(mask: Uint8Array, label: string, fillHU: number): number {
    if (this.cuts >= 255) return -1;
    const [nx, ny, nz] = this.dims;
    const n = nx * ny;
    if (mask.length !== n * nz) throw new Error('mask size does not match the volume');
    const id = this.cuts + 1;
    const cut = this.cutId;
    const src = this.src;
    const vis = this.visThresh;
    let removed = 0;
    let k0 = nz;
    let k1 = -1;
    for (let k = 0; k < nz; k++) {
      const o = k * n;
      let touched = false;
      for (let i = 0; i < n; i++) {
        if (mask[o + i] === 0 || cut[o + i] !== 0) continue;
        cut[o + i] = id;
        touched = true;
        if (src[o + i] > vis) removed++;
      }
      if (touched) {
        if (k < k0) k0 = k;
        k1 = k;
      }
    }
    if (removed === 0) {
      for (let k = Math.max(0, k0); k <= k1; k++) {
        const o = k * n;
        for (let i = 0; i < n; i++) if (cut[o + i] === id) cut[o + i] = 0;
      }
      return 0;
    }
    this.cuts = id;
    this.cutLabels.push(label);
    this.cutFill[id] = Math.min(Math.max(fillHU, this.u8Lo), this.u8Lo + this.u8Span);
    this.uploadSlices(k0, k1);
    return removed;
  }

  /**
   * Take one cut back out of the middle of the stack (the cuts above it keep working). Returns the
   * number of voxels brought back.
   */
  removeCut(id: number): number {
    if (id < 1 || id > this.cuts) return 0;
    const [nx, ny, nz] = this.dims;
    const n = nx * ny;
    const cut = this.cutId;
    let k0 = nz;
    let k1 = -1;
    let restored = 0;
    for (let k = 0; k < nz; k++) {
      const o = k * n;
      let touched = false;
      for (let i = 0; i < n; i++) {
        const c = cut[o + i];
        if (c === 0) continue;
        if (c === id) {
          cut[o + i] = 0;
          restored++;
          touched = true;
        } else if (c > id) cut[o + i] = c - 1;
      }
      if (touched) {
        if (k < k0) k0 = k;
        k1 = k;
      }
    }
    this.cutLabels.splice(id - 1, 1);
    for (let c = id; c < this.cuts; c++) this.cutFill[c] = this.cutFill[c + 1];
    this.cuts--;
    this.uploadSlices(k0, k1);
    return restored;
  }
}
