/**
 * Synthetic abdominal CTA phantom used by the vessel module ("Load vessel demo").
 *
 * Independent of the viewer's own phantom: it produces a whole CT series (aorta with
 * aneurysm, renal / SMA branches, iliac bifurcation, spine, ribs, liver, kidneys…) so
 * the vessel workflow can be tried without a real CTA study. Patient coordinates in
 * mm, LPS (x = left, y = posterior, z = superior).
 */
import type { PatientMeta, VVol, V3 } from './types';

interface Tube {
  a: V3;
  b: V3;
  r0: number;
  r1: number;
  hu: number;
  /** additional radius (mm) with the given Gaussian sigma along the axis — aneurysms */
  bulge?: { at: number; sigma: number; amp: number };
}

const W = 200;
const H = 200;
const N = 172;
const FOV = 360;
const DZ = 2.0;
const X0 = -FOV / 2;
const Y0 = -FOV / 2;
const Z0 = -194;

export const vesselDemoPatient: PatientMeta = {
  name: 'DEMO^VESSEL',
  id: 'VESSEL-DEMO-01',
  birthDate: '19520318',
  sex: 'M',
  studyDate: '20260417',
  accession: 'VASC-2026-0042',
  studyDesc: 'CT ANGIOGRAM ABDOMINAL AORTA',
  seriesDesc: 'CTA Aorta 2.0 B30f',
  institution: 'WebDICOM Teaching File',
};

function lerp3(a: V3, b: V3, t: number): V3 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function distPointSeg(p: V3, a: V3, b: V3): { d: number; t: number } {
  const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap: V3 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const ab2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / ab2));
  const q = lerp3(a, b, t);
  const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  return { d, t };
}

/** the vessel tree (centre, radius, HU) */
export const DEMO_TUBES: Tube[] = [
  // ---- descending thoracic / abdominal aorta
  { a: [0, 30, 140], b: [0, 32, 60], r0: 12.5, r1: 12, hu: 310 },
  { a: [0, 32, 60], b: [0, 30, -10], r0: 12, r1: 13.8, hu: 310, bulge: { at: 0.55, sigma: 22, amp: 8.2 } }, // aneurysm
  { a: [0, 30, -10], b: [0, 32, -62], r0: 13.8, r1: 8.4, hu: 310 },
  // ---- aortic bifurcation + common iliacs
  { a: [0, 36, -60], b: [-30, 30, -118], r0: 8.2, r1: 5.6, hu: 300 }, // right common iliac
  { a: [0, 36, -60], b: [32, 28, -116], r0: 8.2, r1: 5.4, hu: 300 }, // left common iliac
  { a: [-30, 30, -118], b: [-38, 24, -150], r0: 5.6, r1: 4.2, hu: 280 },
  // ---- visceral branches
  { a: [-42, 66, 72], b: [-12, 34.5, 66], r0: 3.4, r1: 3.2, hu: 268 }, // right renal (≈ 9-10 o'clock)
  { a: [44, 66, 74], b: [12, 34.5, 76], r0: 3.3, r1: 3.1, hu: 265 }, // left renal (≈ 3 o'clock)
  { a: [2, 2, 46], b: [0, 28, 50], r0: 4.4, r1: 4.0, hu: 276 }, // SMA (anterior, 12 o'clock)
  { a: [1, 4, 82], b: [0, 28, 88], r0: 4.0, r1: 3.6, hu: 270 }, // coeliac (anterior, 1 o'clock)
  { a: [2, 44, -88], b: [6, 25, -92], r0: 2.6, r1: 2.2, hu: 252 }, // IMA (posterior, 6 o'clock)
  { a: [-38, 24, -150], b: [-44, 14, -182], r0: 4.2, r1: 3.4, hu: 280 }, // right external iliac
  { a: [32, 28, -116], b: [42, 12, -186], r0: 5.4, r1: 3.2, hu: 280 }, // left external iliac
];

const yAorta = (z: number) => 32 - 0.01 * (z + 60);
/** radius of the aortic lumen along z, mm (aneurysm between z = -10 and z = 60) */
const rAorta = (z: number) => {
  if (z > 140 || z < -60) return 0;
  if (z > 60) return 12 + (12.5 - 12) * ((z - 60) / 80);
  if (z > -10) return 12 + (16.2 - 12) * ((60 - z) / 70) + 5.4 * Math.exp(-(((z + 22) / 22) ** 2));
  // taper the infrarenal aorta down to the bifurcation radius (8.4 mm) over the last 53 mm;
  // ending it abruptly made the phantom's bifurcation a bulb that inflated ostial diameters
  return 16.2 + (8.4 - 16.2) * Math.min(1, (-10 - z) / 53);
};

function inBody(x: number, y: number, z: number): boolean {
  const ry = 108 + 8 * Math.sin(z * 0.012);
  return (x / 142) ** 2 + ((y - 20) / ry) ** 2 <= 1;
}

function fatOrMuscle(x: number, y: number): number {
  const r = Math.hypot(x, y - 20);
  if (r > 100) return -95 + 8 * Math.sin(x * 0.4) * Math.cos(y * 0.3);
  if (r > 70) return 42; // muscle
  return -20 + 30 * Math.sin(x * 0.05 + y * 0.07); // mesenteric fat / soft tissue mix
}

/** CT value of the phantom at a patient position */
export function demoHU(x: number, y: number, z: number): number {
  if (!inBody(x, y, z)) return -1000;
  const bodyR = (x / 142) ** 2 + ((y - 20) / (108 + 8 * Math.sin(z * 0.012))) ** 2;
  if (bodyR > 0.965) return 36; // skin / muscle rim

  // 1. background organs and fat (drawn first, vessels and bone overwrite)
  let v: number | null = null;
  // liver — right anterior abdomen
  if ((-55) ** 2 / 75 ** 2 + ((y + 38) / 46) ** 2 + ((z + 42) / 58) ** 2 < 1 && x < 30) v = 68;
  // spleen — left posterior
  if (((x - 92) / 32) ** 2 + ((y - 44) / 26) ** 2 + ((z + 46) / 32) ** 2 < 1) v = 80;
  // kidneys
  if (((x + 58) / 22) ** 2 + ((y - 58) / 18) ** 2 + ((z + 8) / 28) ** 2 < 1) v = 96;
  if (((x - 60) / 21) ** 2 + ((y - 56) / 18) ** 2 + ((z - 16) / 28) ** 2 < 1) v = 98;
  // bowel gas
  if (z > -6 && z < 46 && Math.abs(x) < 70 && Math.hypot(x - 34, y + 14) < 20) v = -680;
  if (z > -58 && z < -16 && Math.abs(x) < 52 && Math.hypot(x + 26, y + 26) < 24) v = -640;
  if (v === null) v = fatOrMuscle(x, y);

  // 2. bone
  // vertebral body + canal
  if (Math.abs(x) < 19 && Math.abs(y - 86) < 14 && Math.abs((z % 26) - 13) < 11) {
    v = x * x + (y - 90) ** 2 < 28 ? 24 : 430;
  }
  // ribs
  const ring = Math.hypot(x, y - 20);
  if (ring > 116 && ring < 130) {
    const th = Math.atan2(y - 20, x);
    if (Math.cos(z * 0.1 + 8 * th) > 0.87) v = 520;
  }

  // 3. contrast-filled vessels (highest priority)
  const ra = rAorta(z);
  if (ra > 0 && z < 142 && z > -63) {
    const d = Math.hypot(x, y - yAorta(z));
    if (d < ra) v = 342 + 5 * Math.sin(z * 0.35);
    else if (d < ra + 13) v = 46; // aortic wall / peri-aortic fat
  }
  for (const t of DEMO_TUBES) {
    const { d, t: tt } = distPointSeg([x, y, z], t.a, t.b);
    let r = t.r0 + (t.r1 - t.r0) * tt;
    if (t.bulge) r += t.bulge.amp * Math.exp(-(((tt - t.bulge.at) ** 2) / (2 * t.bulge.sigma ** 2)));
    if (t === DEMO_TUBES[0] || t === DEMO_TUBES[1]) continue; // aorta handled above
    if (d < r) v = t.hu;
    else if (d < r + 2) v = Math.max(v, 55);
  }
  return v;
}

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** build the VVol for the vessel module */
export async function generateVesselDemoVol(onProgress?: (p: number, label: string) => void): Promise<VVol> {
  const data = new Int16Array(W * H * N);
  const rand = mulberry(4242);
  let min = Infinity;
  let max = -Infinity;
  for (let k = 0; k < N; k++) {
    const z = Z0 + k * DZ;
    for (let j = 0; j < H; j++) {
      const y = Y0 + (j + 0.5) * (FOV / H);
      let p = (k * H + j) * W;
      for (let i = 0; i < W; i++, p++) {
        const x = X0 + (i + 0.5) * (FOV / W);
        const noise = (rand() + rand() + rand() - 1.5) * 11;
        const v = Math.round(demoHU(x, y, z) + noise);
        data[p] = v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    onProgress?.(0.1 + (0.85 * (k + 1)) / N, 'Generating synthetic abdominal CTA…');
    if (k % 6 === 5) await new Promise((r) => setTimeout(r, 0));
  }
  onProgress?.(1, 'Done');
  return {
    cols: W,
    rows: H,
    depth: N,
    sx: FOV / W,
    sy: FOV / H,
    sz: DZ,
    data,
    min,
    max,
    wc: 250,
    ww: 600,
    unit: 'HU',
    rowCos: [1, 0, 0],
    colCos: [0, 1, 0],
    normal: [0, 0, 1],
    origin: [X0 + 0.5 * (FOV / W), Y0 + 0.5 * (FOV / H), Z0],
    zSign: -1,
    description: vesselDemoPatient.seriesDesc!,
    modality: 'CT',
    patient: vesselDemoPatient,
    source: 'demo',
  };
}

/** the arc of the aorta centreline between two seeds, for tests */
export function demoAortaSeeds(): { start: [number, number, number]; end: [number, number, number] } {
  const toI = (x: number) => (x - X0) / (FOV / W) - 0.5;
  const toJ = (y: number) => (y - Y0) / (FOV / H) - 0.5;
  const toK = (z: number) => (z - Z0) / DZ;
  return {
    start: [toI(0) + 1, toJ(yAorta(-56)) + 1, toK(-56) + 1],
    end: [toI(0) + 1, toJ(yAorta(120)) + 1, toK(120) + 1],
  };
}
