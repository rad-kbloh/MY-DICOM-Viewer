/**
 * Procedural thorax phantom used to generate a realistic demo study
 * (CT axial + coronal reformat + a plain chest radiograph).
 * Patient coordinates (mm): x → patient left, y → posterior, z → superior.
 */
import { newUid, writeDicomFile } from './writer';
import type { El } from './writer';
import { parseDicom } from './parser';
import type { Instance, V3 } from './types';

/** Example clicks only, never a precomputed path. Key by the actual generated
 * instance so a clinical scan can never trigger them by sharing a name/tag. */
export const phantomSeeds = new WeakMap<Instance, { seed: V3; end: V3 | null }[]>();

interface Prim {
  kind: number; // 0 ellipsoid, 1 capsule, 2 lung
  hu: number;
  clip: boolean;
  cx: number; cy: number; cz: number; rx: number; ry: number; rz: number;
  ax: number; ay: number; az: number; abx: number; aby: number; abz: number; ab2: number; r2: number;
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
}

const blank = (): Prim => ({
  kind: 0, hu: 0, clip: false, cx: 0, cy: 0, cz: 0, rx: 1, ry: 1, rz: 1,
  ax: 0, ay: 0, az: 0, abx: 0, aby: 0, abz: 0, ab2: 1, r2: 1,
  x0: 0, x1: 0, y0: 0, y1: 0, z0: 0, z1: 0,
});

function E(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, hu: number, kind = 0, clip = false): Prim {
  const p = blank();
  Object.assign(p, { kind, hu, clip, cx, cy, cz, rx, ry, rz });
  p.x0 = cx - rx; p.x1 = cx + rx; p.y0 = cy - ry; p.y1 = cy + ry; p.z0 = cz - rz; p.z1 = cz + rz;
  return p;
}

function C(a: number[], b: number[], r: number, hu: number): Prim {
  const p = blank();
  p.kind = 1;
  p.hu = hu;
  p.ax = a[0]; p.ay = a[1]; p.az = a[2];
  p.abx = b[0] - a[0]; p.aby = b[1] - a[1]; p.abz = b[2] - a[2];
  p.ab2 = p.abx * p.abx + p.aby * p.aby + p.abz * p.abz || 1;
  p.r2 = r * r;
  p.x0 = Math.min(a[0], b[0]) - r; p.x1 = Math.max(a[0], b[0]) + r;
  p.y0 = Math.min(a[1], b[1]) - r; p.y1 = Math.max(a[1], b[1]) + r;
  p.z0 = Math.min(a[2], b[2]) - r; p.z1 = Math.max(a[2], b[2]) + r;
  return p;
}

function buildPrims(): Prim[] {
  const P: Prim[] = [];
  // abdominal organs (clipped by the abdominal wall)
  P.push(E(-62, -6, -72, 88, 64, 58, 62, 0, true)); // liver
  P.push(E(112, 40, -66, 22, 30, 42, 56, 0, true)); // spleen
  P.push(E(56, -28, -84, 36, 30, 26, 38, 0, true)); // stomach
  P.push(E(54, -40, -72, 14, 10, 10, -650, 0, true)); // gastric gas
  P.push(E(-60, 62, -100, 22, 17, 32, 105, 0, true)); // right kidney
  P.push(E(62, 62, -100, 22, 17, 32, 105, 0, true)); // left kidney
  P.push(C([-20, 48, -125], [-20, 46, -12], 10, 140)); // IVC
  // lungs
  P.push(E(-68, -2, 62, 56, 68, 112, 0, 2));
  P.push(E(72, -2, 60, 50, 68, 110, 0, 2));
  // liver dome pushes up into the thorax again after lungs (diaphragm)
  P.push(E(-62, -6, -72, 88, 64, 58, 62, 0, true));
  P.push(E(112, 40, -66, 22, 30, 42, 56, 0, true));
  // airways
  P.push(C([0, 38, 100], [0, 36, 210], 8.5, -1000));
  P.push(C([0, 38, 100], [-42, 32, 80], 5.5, -1000));
  P.push(C([0, 38, 100], [46, 32, 78], 5, -1000));
  // heart & great vessels
  P.push(E(28, -38, 18, 58, 48, 58, 52));
  P.push(E(40, -30, 8, 24, 22, 32, 190)); // LV blood
  P.push(E(2, -58, 14, 22, 16, 28, 150)); // RV blood
  P.push(E(20, 8, 38, 22, 15, 15, 185)); // LA
  P.push(E(-24, -44, 16, 16, 16, 24, 150)); // RA
  P.push(C([8, -50, 40], [-14, -8, 72], 13, 172)); // pulmonary trunk
  P.push(C([-14, -8, 72], [-58, 6, 66], 9, 168));
  P.push(C([-14, -8, 72], [40, 10, 62], 9, 168));
  P.push(C([6, -24, 50], [-4, -14, 112], 16, 205)); // ascending aorta
  P.push(C([-4, -14, 112], [18, 34, 116], 14, 205)); // arch
  P.push(C([18, 34, 116], [34, 56, 100], 13, 205));
  P.push(C([34, 56, 100], [34, 58, -125], 12, 200)); // descending aorta
  P.push(C([-30, -20, 36], [-28, -14, 160], 8, 160)); // SVC
  P.push(C([-2, -12, 114], [-24, -6, 196], 7, 190));
  P.push(C([4, -6, 114], [14, 0, 205], 6.5, 185));
  P.push(C([6, 62, -125], [2, 56, 100], 5.5, 32)); // oesophagus
  // spine
  for (let zc = -118; zc < 215; zc += 26) {
    P.push(E(0, 70, zc, 22, 17, 10.5, 300));
    P.push(E(0, 92, zc, 26, 8, 9, 280));
    P.push(C([0, 98, zc - 2], [0, 103, zc - 6], 4, 260));
    P.push(C([-14, 88, zc], [-48, 92, zc + 3], 4.5, 280));
    P.push(C([14, 88, zc], [48, 92, zc + 3], 4.5, 280));
  }
  P.push(C([0, 96, -135], [0, 96, 225], 7.2, 15)); // spinal canal
  // sternum, clavicles
  P.push(E(0, -98, 128, 16, 6, 52, 330));
  P.push(E(0, -97, 70, 12, 5, 30, 300));
  P.push(C([-14, -94, 172], [-122, -66, 184], 6, 380));
  P.push(C([14, -94, 172], [122, -66, 184], 6, 380));
  return P;
}

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function lungValue(x: number, y: number, z: number): number {
  const a = Math.sin(0.19 * x + 0.07 * z + 1.1 * Math.sin(0.031 * y));
  const b = Math.sin(0.23 * y - 0.05 * z + 0.7);
  let t = 1 - (a * a + b * b) / 0.22;
  if (t < 0) t = 0;
  const a2 = Math.sin(0.21 * z + 0.09 * y);
  const b2 = Math.sin(0.18 * x - 0.08 * y + 1.0);
  let t2 = 1 - (a2 * a2 + b2 * b2) / 0.15;
  if (t2 < 0) t2 = 0;
  return -840 + 640 * (t > t2 ? t : t2) + 35 * Math.sin(x * 0.07) * Math.sin(z * 0.06) + y * 1.1;
}

function evalAt(P: Prim[], x: number, y: number, z: number, table: boolean): number {
  const k1 = smoothstep(120, 205, z);
  const ax = 158 + 24 * k1;
  const ay = 112 - 14 * k1;
  const nx = x / ax;
  const ny = y / ay;
  const r2 = nx * nx + ny * ny;
  if (r2 > 1) {
    if (table && y > ay + 3 && y < ay + 14 && Math.abs(x) < 168) return 170;
    return -1000;
  }
  if (r2 > 0.98) return 35;
  if (r2 > 0.865) return -92 + 7 * Math.sin(x * 0.2 + z * 0.1);
  let v = 48;
  if (z < -28 && r2 < 0.72) v = 10 + 45 * Math.sin(x * 0.07 + z * 0.03) * Math.sin(y * 0.08 - z * 0.04);
  for (let i = 0; i < P.length; i++) {
    const p = P[i];
    if (x < p.x0 || x > p.x1 || y < p.y0 || y > p.y1 || z < p.z0 || z > p.z1) continue;
    if (p.clip && r2 > 0.72) continue;
    if (p.kind === 1) {
      let t = ((x - p.ax) * p.abx + (y - p.ay) * p.aby + (z - p.az) * p.abz) / p.ab2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = x - (p.ax + t * p.abx);
      const dy = y - (p.ay + t * p.aby);
      const dz = z - (p.az + t * p.abz);
      if (dx * dx + dy * dy + dz * dz <= p.r2) v = p.hu;
    } else {
      const dx = (x - p.cx) / p.rx;
      const dy = (y - p.cy) / p.ry;
      const dz = (z - p.cz) / p.rz;
      if (dx * dx + dy * dy + dz * dz <= 1) v = p.kind === 2 ? lungValue(x, y, z) : p.hu;
    }
  }
  // ribs
  if (r2 > 0.7225 && z > -45 && z < 172 && Math.abs(x) > 38) {
    const th = Math.atan2(ny, nx);
    if (Math.cos(0.25 * z + 6 * th) > 0.8) v = 430;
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

function blur3(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const l = c > 0 ? src[i - 1] : src[i];
      const rr = c < w - 1 ? src[i + 1] : src[i];
      tmp[i] = 0.25 * l + 0.5 * src[i] + 0.25 * rr;
    }
  }
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const u = r > 0 ? tmp[i - w] : tmp[i];
      const d = r < h - 1 ? tmp[i + w] : tmp[i];
      out[i] = 0.25 * u + 0.5 * tmp[i] + 0.25 * d;
    }
  }
  return out;
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const fx = (n: number, d = 4) => String(+n.toFixed(d));

interface Common {
  studyUid: string;
  frameUid: string;
}

function patientElements(): El[] {
  return [
    { tag: 0x00080005, vr: 'CS', value: 'ISO_IR 100' },
    { tag: 0x00080050, vr: 'SH', value: 'ACC2024031501' },
    { tag: 0x00080070, vr: 'LO', value: 'WebDICOM Medical Systems' },
    { tag: 0x00080080, vr: 'LO', value: 'DEMO GENERAL HOSPITAL' },
    { tag: 0x00080090, vr: 'PN', value: 'SMITH^ALAN^DR' },
    { tag: 0x00100010, vr: 'PN', value: 'DOE^JANE' },
    { tag: 0x00100020, vr: 'LO', value: 'PID-0042-7781' },
    { tag: 0x00100030, vr: 'DA', value: '19680412' },
    { tag: 0x00100040, vr: 'CS', value: 'F' },
    { tag: 0x00101010, vr: 'AS', value: '055Y' },
    { tag: 0x00200010, vr: 'SH', value: 'STD1' },
  ];
}

/** Generate the demo study as parsed DICOM instances. */
export async function generateDemoStudy(onProgress?: (p: number, label: string) => void): Promise<Instance[]> {
  const P = buildPrims();
  const rand = mulberry(1234);
  const out: Instance[] = [];
  const ctStudy: Common = { studyUid: newUid(), frameUid: newUid() };
  const crStudyUid = newUid();

  const W = 512;
  const FOV = 400;
  const dx = FOV / W;
  const nAx = 57;
  const nCor = 40;
  const total = nAx + nCor + 1 + 18 + 12;
  let done = 0;

  // ---------------- Axial CT ----------------
  const axSeriesUid = newUid();
  const slice = new Float32Array(W * W);
  for (let k = 0; k < nAx; k++) {
    const z = -90 + 5 * k;
    const sub = P.filter((p) => z >= p.z0 && z <= p.z1);
    for (let r = 0; r < W; r++) {
      const y = -FOV / 2 + dx / 2 + r * dx;
      const sub2 = sub.filter((p) => y >= p.y0 && y <= p.y1);
      for (let c = 0; c < W; c++) {
        slice[r * W + c] = evalAt(sub2, -FOV / 2 + dx / 2 + c * dx, y, z, true);
      }
    }
    const bl = blur3(slice, W, W);
    const px = new Uint16Array(W * W);
    for (let i = 0; i < px.length; i++) {
      const n = (rand() + rand() + rand() - 1.5) * 14;
      const v = Math.round(bl[i] + n + 1024);
      px[i] = v < 0 ? 0 : v > 4095 ? 4095 : v;
    }
    const sop = newUid();
    const els: El[] = [
      ...patientElements(),
      { tag: 0x00080008, vr: 'CS', value: 'ORIGINAL\\PRIMARY\\AXIAL' },
      { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.2' },
      { tag: 0x00080018, vr: 'UI', value: sop },
      { tag: 0x00080020, vr: 'DA', value: '20240315' },
      { tag: 0x00080021, vr: 'DA', value: '20240315' },
      { tag: 0x00080022, vr: 'DA', value: '20240315' },
      { tag: 0x00080030, vr: 'TM', value: '101532' },
      { tag: 0x00080031, vr: 'TM', value: '102210' },
      { tag: 0x00080032, vr: 'TM', value: '102214' },
      { tag: 0x00080060, vr: 'CS', value: 'CT' },
      { tag: 0x00081030, vr: 'LO', value: 'CT CHEST WITH CONTRAST' },
      { tag: 0x0008103e, vr: 'LO', value: 'Chest 5.0 B40f Axial' },
      { tag: 0x00081090, vr: 'LO', value: 'Virtual CT 128' },
      { tag: 0x00180015, vr: 'CS', value: 'CHEST' },
      { tag: 0x00180050, vr: 'DS', value: '5' },
      { tag: 0x00180060, vr: 'DS', value: '120' },
      { tag: 0x00181030, vr: 'LO', value: 'CHEST ROUTINE' },
      { tag: 0x00181100, vr: 'DS', value: '400' },
      { tag: 0x00181150, vr: 'IS', value: '500' },
      { tag: 0x00181151, vr: 'IS', value: '220' },
      { tag: 0x00181152, vr: 'IS', value: '110' },
      { tag: 0x00181210, vr: 'SH', value: 'B40f' },
      { tag: 0x00185100, vr: 'CS', value: 'HFS' },
      { tag: 0x0020000d, vr: 'UI', value: ctStudy.studyUid },
      { tag: 0x0020000e, vr: 'UI', value: axSeriesUid },
      { tag: 0x00200011, vr: 'IS', value: '2' },
      { tag: 0x00200012, vr: 'IS', value: '1' },
      { tag: 0x00200013, vr: 'IS', value: String(k + 1) },
      { tag: 0x00200032, vr: 'DS', value: `${fx(-FOV / 2 + dx / 2)}\\${fx(-FOV / 2 + dx / 2)}\\${fx(z)}` },
      { tag: 0x00200037, vr: 'DS', value: '1\\0\\0\\0\\1\\0' },
      { tag: 0x00200052, vr: 'UI', value: ctStudy.frameUid },
      { tag: 0x00201041, vr: 'DS', value: fx(z) },
      { tag: 0x00280002, vr: 'US', value: 1 },
      { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
      { tag: 0x00280010, vr: 'US', value: W },
      { tag: 0x00280011, vr: 'US', value: W },
      { tag: 0x00280030, vr: 'DS', value: `${fx(dx)}\\${fx(dx)}` },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 12 },
      { tag: 0x00280102, vr: 'US', value: 11 },
      { tag: 0x00280103, vr: 'US', value: 0 },
      { tag: 0x00281050, vr: 'DS', value: '50' },
      { tag: 0x00281051, vr: 'DS', value: '350' },
      { tag: 0x00281052, vr: 'DS', value: '-1024' },
      { tag: 0x00281053, vr: 'DS', value: '1' },
      { tag: 0x00281054, vr: 'LO', value: 'HU' },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ];
    const inst = parseDicom(writeDicomFile('1.2.840.10008.5.1.4.1.1.2', sop, '1.2.840.10008.1.2.1', els), `CT_axial_${k + 1}.dcm`);
    if (inst) out.push(inst);
    done++;
    onProgress?.(done / total, 'Generating axial CT series…');
    await tick();
  }

  // SVC and aortic arch, in mm from the centre of voxel (0,0,0).
  const mm = (x: number, y: number, z: number): V3 => [x + FOV / 2 - dx / 2, y + FOV / 2 - dx / 2, z + 90];
  if (out.length === nAx) phantomSeeds.set(out[0], [
    { seed: mm(-29, -16, 105), end: null },
    { seed: mm(34, 58, -75), end: mm(6, -23, 52) },
  ]);

  // ---------------- Coronal reformat ----------------
  const corSeriesUid = newUid();
  const CW = 256;
  const dc = FOV / CW;
  const CH = 183;
  const zTop = 195;
  const cslice = new Float32Array(CW * CH);
  for (let s = 0; s < nCor; s++) {
    const y = -120 + 6.25 * s;
    const sub = P.filter((p) => y >= p.y0 && y <= p.y1);
    for (let r = 0; r < CH; r++) {
      const z = zTop - r * dc;
      const sub2 = sub.filter((p) => z >= p.z0 && z <= p.z1);
      for (let c = 0; c < CW; c++) cslice[r * CW + c] = evalAt(sub2, -FOV / 2 + dc / 2 + c * dc, y, z, false);
    }
    const bl = blur3(cslice, CW, CH);
    const px = new Uint16Array(CW * CH);
    for (let i = 0; i < px.length; i++) {
      const n = (rand() + rand() + rand() - 1.5) * 10;
      const v = Math.round(bl[i] + n + 1024);
      px[i] = v < 0 ? 0 : v > 4095 ? 4095 : v;
    }
    const sop = newUid();
    const els: El[] = [
      ...patientElements(),
      { tag: 0x00080008, vr: 'CS', value: 'DERIVED\\SECONDARY\\REFORMATTED' },
      { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.2' },
      { tag: 0x00080018, vr: 'UI', value: sop },
      { tag: 0x00080020, vr: 'DA', value: '20240315' },
      { tag: 0x00080030, vr: 'TM', value: '101532' },
      { tag: 0x00080060, vr: 'CS', value: 'CT' },
      { tag: 0x00081030, vr: 'LO', value: 'CT CHEST WITH CONTRAST' },
      { tag: 0x0008103e, vr: 'LO', value: 'Coronal MPR 6.0' },
      { tag: 0x00180015, vr: 'CS', value: 'CHEST' },
      { tag: 0x00180050, vr: 'DS', value: '6.25' },
      { tag: 0x00180060, vr: 'DS', value: '120' },
      { tag: 0x00181151, vr: 'IS', value: '220' },
      { tag: 0x0020000d, vr: 'UI', value: ctStudy.studyUid },
      { tag: 0x0020000e, vr: 'UI', value: corSeriesUid },
      { tag: 0x00200011, vr: 'IS', value: '3' },
      { tag: 0x00200013, vr: 'IS', value: String(s + 1) },
      { tag: 0x00200032, vr: 'DS', value: `${fx(-FOV / 2 + dc / 2)}\\${fx(y)}\\${fx(zTop)}` },
      { tag: 0x00200037, vr: 'DS', value: '1\\0\\0\\0\\0\\-1' },
      { tag: 0x00200052, vr: 'UI', value: ctStudy.frameUid },
      { tag: 0x00201041, vr: 'DS', value: fx(y) },
      { tag: 0x00280002, vr: 'US', value: 1 },
      { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
      { tag: 0x00280010, vr: 'US', value: CH },
      { tag: 0x00280011, vr: 'US', value: CW },
      { tag: 0x00280030, vr: 'DS', value: `${fx(dc)}\\${fx(dc)}` },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 12 },
      { tag: 0x00280102, vr: 'US', value: 11 },
      { tag: 0x00280103, vr: 'US', value: 0 },
      { tag: 0x00281050, vr: 'DS', value: '50' },
      { tag: 0x00281051, vr: 'DS', value: '350' },
      { tag: 0x00281052, vr: 'DS', value: '-1024' },
      { tag: 0x00281053, vr: 'DS', value: '1' },
      { tag: 0x00281054, vr: 'LO', value: 'HU' },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ];
    const inst = parseDicom(writeDicomFile('1.2.840.10008.5.1.4.1.1.2', sop, '1.2.840.10008.1.2.1', els), `CT_coronal_${s + 1}.dcm`);
    if (inst) out.push(inst);
    done++;
    onProgress?.(done / total, 'Generating coronal reformat…');
    await tick();
  }

  // ---------------- PET series (registered with the CT — for fusion demos) ----------------
  const ptSeriesUid = newUid();
  const PW = 128;
  const pdx = FOV / PW;
  // focal uptake: organ background + one hot lesion
  const HOT: { c: [number, number, number]; r: [number, number, number]; up: number }[] = [
    { c: [-62, -6, -72], r: [80, 55, 50], up: 1.7 }, // liver
    { c: [112, 40, -66], r: [20, 28, 38], up: 1.3 }, // spleen
    { c: [-60, 62, -100], r: [18, 14, 26], up: 2.6 }, // right kidney
    { c: [62, 62, -100], r: [18, 14, 26], up: 2.6 }, // left kidney
    { c: [28, -38, 18], r: [52, 44, 52], up: 2.2 }, // heart
    { c: [0, -40, -128], r: [22, 18, 22], up: 4.5 }, // bladder
    { c: [-58, -14, 46], r: [9, 9, 9], up: 3.9 }, // hot nodule
  ];
  const inBody = (x: number, y: number, z: number) => {
    const k1 = smoothstep(120, 205, z);
    const ax = 158 + 24 * k1;
    const ay = 112 - 14 * k1;
    return (x / ax) ** 2 + (y / ay) ** 2 <= 1;
  };
  for (let k = 0; k < nAx; k++) {
    const z = -90 + 5 * k;
    const px = new Uint16Array(PW * PW);
    for (let r = 0; r < PW; r++) {
      const y = -FOV / 2 + pdx / 2 + r * pdx;
      for (let c = 0; c < PW; c++) {
        const x = -FOV / 2 + pdx / 2 + c * pdx;
        let up = inBody(x, y, z) ? 0.55 : 0.06;
        for (const h of HOT) {
          const d = ((x - h.c[0]) / h.r[0]) ** 2 + ((y - h.c[1]) / h.r[1]) ** 2 + ((z - h.c[2]) / h.r[2]) ** 2;
          if (d < 1) up = Math.max(up, h.up * Math.min(1, (1 - d) * 4));
        }
        up += (rand() - 0.5) * 0.14;
        // store Bq/ml: 1 SUV ≈ 3618 Bq/ml for 370 MBq in 70 kg (the SUV chain below
        // recomputes the exact factor from dose, weight and decay)
        const v = Math.round(up * 3618);
        px[r * PW + c] = v < 0 ? 0 : v > 65535 ? 65535 : v;
      }
    }
    const sop = newUid();
    const els: El[] = [
      ...patientElements(),
      { tag: 0x00080008, vr: 'CS', value: 'ORIGINAL\\PRIMARY\\STATIC' },
      { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.128' },
      { tag: 0x00080018, vr: 'UI', value: sop },
      { tag: 0x00080020, vr: 'DA', value: '20240315' },
      { tag: 0x00080030, vr: 'TM', value: '101532' },
      { tag: 0x00080060, vr: 'CS', value: 'PT' },
      { tag: 0x00081030, vr: 'LO', value: 'CT CHEST WITH CONTRAST' },
      { tag: 0x0008103e, vr: 'LO', value: 'PET WB AC' },
      { tag: 0x00180015, vr: 'CS', value: 'CHEST' },
      { tag: 0x00181030, vr: 'LO', value: 'PET CT WB' },
      { tag: 0x0020000d, vr: 'UI', value: ctStudy.studyUid },
      { tag: 0x0020000e, vr: 'UI', value: ptSeriesUid },
      { tag: 0x00200011, vr: 'IS', value: '4' },
      { tag: 0x00200013, vr: 'IS', value: String(k + 1) },
      { tag: 0x00200032, vr: 'DS', value: `${fx(-FOV / 2 + pdx / 2)}\\${fx(-FOV / 2 + pdx / 2)}\\${fx(z)}` },
      { tag: 0x00200037, vr: 'DS', value: '1\\0\\0\\0\\1\\0' },
      { tag: 0x00200052, vr: 'UI', value: ctStudy.frameUid },
      { tag: 0x00201041, vr: 'DS', value: fx(z) },
      { tag: 0x00280002, vr: 'US', value: 1 },
      { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
      { tag: 0x00280010, vr: 'US', value: PW },
      { tag: 0x00280011, vr: 'US', value: PW },
      { tag: 0x00280030, vr: 'DS', value: `${fx(pdx)}\\${fx(pdx)}` },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 16 },
      { tag: 0x00280102, vr: 'US', value: 15 },
      { tag: 0x00280103, vr: 'US', value: 0 },
      { tag: 0x00281050, vr: 'DS', value: '9045' },
      { tag: 0x00281051, vr: 'DS', value: '18090' },
      { tag: 0x00281052, vr: 'DS', value: '0' },
      { tag: 0x00281053, vr: 'DS', value: '1' },
      // ---- SUV chain: 370 MBq F-18 at 08:00, scanned at 09:00, 70 kg patient ----
      { tag: 0x00080032, vr: 'TM', value: '090000' },
      { tag: 0x00101030, vr: 'DS', value: '70' },
      { tag: 0x00181071, vr: 'DS', value: '370' },
      { tag: 0x00181072, vr: 'DA', value: '20240315' },
      { tag: 0x00181073, vr: 'TM', value: '080000' },
      { tag: 0x00181074, vr: 'DS', value: '370000000' },
      { tag: 0x00181075, vr: 'DS', value: '6586.2' },
      { tag: 0x00189701, vr: 'CS', value: 'ADMIN' },
      { tag: 0x00281054, vr: 'LO', value: 'BQML' },
      { tag: 0x00541001, vr: 'CS', value: 'BQML' },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ];
    const inst = parseDicom(writeDicomFile('1.2.840.10008.5.1.4.1.1.128', sop, '1.2.840.10008.1.2.1', els), `PET_WB_${k + 1}.dcm`);
    if (inst) out.push(inst);
    done++;
    onProgress?.(done / total, 'Generating PET series…');
    await tick();
  }

  // ---------------- SPECT series (99mTc bone scan, coarse grid, for auto-detection) ----------------
  // Deliberately stored in counts (RescaleType CNTS) with a 64 x 64 matrix and a
  // different slice count: it exercises "detected as nuclear medicine, no SUV".
  const spectSeriesUid = newUid();
  const SW = 64;
  const sdx = FOV / SW;
  for (let k = 0; k < 12; k++) {
    const z = -70 + 12 * k;
    const px = new Uint16Array(SW * SW);
    for (let r = 0; r < SW; r++) {
      const y = -FOV / 2 + sdx / 2 + r * sdx;
      for (let c = 0; c < SW; c++) {
        const x = -FOV / 2 + sdx / 2 + c * sdx;
        let v = inBody(x, y, z) ? 40 : 2;
        // spine + pelvis uptake
        if (Math.abs(x) < 26 && y > 40) v += 120 * Math.exp(-((x / 26) ** 2));
        if (!inBody(x, y, z)) v = 2;
        v += (rand() - 0.5) * 18;
        px[r * SW + c] = Math.max(0, Math.min(65535, Math.round(v)));
      }
    }
    const sop = newUid();
    const els: El[] = [
      ...patientElements(),
      { tag: 0x00080008, vr: 'CS', value: 'ORIGINAL\\PRIMARY\\STATIC' },
      { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.20' },
      { tag: 0x00080018, vr: 'UI', value: sop },
      { tag: 0x00080020, vr: 'DA', value: '20240315' },
      { tag: 0x00080021, vr: 'DA', value: '20240315' },
      { tag: 0x00080022, vr: 'DA', value: '20240315' },
      { tag: 0x00080030, vr: 'TM', value: '133000' },
      { tag: 0x00080031, vr: 'TM', value: '133000' },
      { tag: 0x00080032, vr: 'TM', value: '133000' },
      { tag: 0x00080060, vr: 'CS', value: 'NM' },
      { tag: 0x00081030, vr: 'LO', value: 'BONE SCAN' },
      { tag: 0x0008103e, vr: 'LO', value: 'Bone Scan ANT/POST' },
      { tag: 0x00180015, vr: 'CS', value: 'BONE' },
      { tag: 0x00181030, vr: 'LO', value: 'NM BONE' },
      { tag: 0x00185100, vr: 'CS', value: 'HFS' },
      { tag: 0x0020000d, vr: 'UI', value: ctStudy.studyUid },
      { tag: 0x0020000e, vr: 'UI', value: spectSeriesUid },
      { tag: 0x00200011, vr: 'IS', value: '5' },
      { tag: 0x00200013, vr: 'IS', value: String(k + 1) },
      { tag: 0x00200032, vr: 'DS', value: `${fx(-FOV / 2 + sdx / 2)}\\${fx(-FOV / 2 + sdx / 2)}\\${fx(z)}` },
      { tag: 0x00200037, vr: 'DS', value: '1\\0\\0\\0\\1\\0' },
      { tag: 0x00200052, vr: 'UI', value: ctStudy.frameUid },
      { tag: 0x00201041, vr: 'DS', value: fx(z) },
      { tag: 0x00280002, vr: 'US', value: 1 },
      { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
      { tag: 0x00280010, vr: 'US', value: SW },
      { tag: 0x00280011, vr: 'US', value: SW },
      { tag: 0x00280030, vr: 'DS', value: `${fx(sdx)}\\${fx(sdx)}` },
      { tag: 0x00280100, vr: 'US', value: 16 },
      { tag: 0x00280101, vr: 'US', value: 16 },
      { tag: 0x00280102, vr: 'US', value: 15 },
      { tag: 0x00280103, vr: 'US', value: 0 },
      { tag: 0x00281050, vr: 'DS', value: '60' },
      { tag: 0x00281051, vr: 'DS', value: '120' },
      { tag: 0x00281052, vr: 'DS', value: '0' },
      { tag: 0x00281053, vr: 'DS', value: '1' },
      { tag: 0x00281054, vr: 'LO', value: 'CNTS' },
      { tag: 0x00541001, vr: 'CS', value: 'CNTS' },
      { tag: 0x7fe00010, vr: 'OW', value: px },
    ];
    const inst = parseDicom(writeDicomFile('1.2.840.10008.5.1.4.1.1.20', sop, '1.2.840.10008.1.2.1', els), `SPECT_bone_${k + 1}.dcm`);
    if (inst) out.push(inst);
    done++;
    onProgress?.(done / total, 'Generating SPECT series…');
    await tick();
  }

  // ---------------- Chest radiograph (prior study) ----------------
  const RW = 512;
  const RH = 420;
  const rz0 = 218;
  const ys: number[] = [];
  for (let y = -124; y <= 124; y += 8) ys.push(y);
  const att = new Float32Array(RW * RH);
  for (let r = 0; r < RH; r++) {
    const z = rz0 - r * dx;
    const sub = P.filter((p) => z >= p.z0 && z <= p.z1);
    for (let c = 0; c < RW; c++) {
      const x = -FOV / 2 + dx / 2 + c * dx;
      let sum = 0;
      for (let i = 0; i < ys.length; i++) {
        const hu = evalAt(sub, x, ys[i] + rand() * 8, z, false);
        let mu = (hu + 1000) / 1000;
        if (mu < 0) mu = 0;
        if (hu > 150) mu += ((hu - 150) / 1000) * 1.8;
        sum += mu * 8;
      }
      att[r * RW + c] = sum;
    }
    if (r % 40 === 0) await tick();
  }
  const bl = blur3(att, RW, RH);
  const T = new Float32Array(bl.length);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < bl.length; i++) {
    T[i] = 1 - Math.exp(-0.0036 * bl[i]);
    if (T[i] < lo) lo = T[i];
    if (T[i] > hi) hi = T[i];
  }
  const px = new Uint16Array(RW * RH);
  for (let i = 0; i < px.length; i++) {
    let b = (T[i] - lo) / (hi - lo || 1);
    b = Math.pow(Math.max(0, b), 1.15);
    const n = (rand() - 0.5) * 0.03;
    const v = Math.round((b + n) * 4095);
    px[i] = v < 0 ? 0 : v > 4095 ? 4095 : v;
  }
  const crSop = newUid();
  const els: El[] = [
    ...patientElements(),
    { tag: 0x00080008, vr: 'CS', value: 'ORIGINAL\\PRIMARY' },
    { tag: 0x00080016, vr: 'UI', value: '1.2.840.10008.5.1.4.1.1.1' },
    { tag: 0x00080018, vr: 'UI', value: crSop },
    { tag: 0x00080020, vr: 'DA', value: '20230902' },
    { tag: 0x00080030, vr: 'TM', value: '083012' },
    { tag: 0x00080050, vr: 'SH', value: 'ACC2023090201' },
    { tag: 0x00080060, vr: 'CS', value: 'CR' },
    { tag: 0x00081030, vr: 'LO', value: 'CHEST PA' },
    { tag: 0x0008103e, vr: 'LO', value: 'PA Upright' },
    { tag: 0x00180015, vr: 'CS', value: 'CHEST' },
    { tag: 0x00180060, vr: 'DS', value: '120' },
    { tag: 0x00181151, vr: 'IS', value: '320' },
    { tag: 0x00181152, vr: 'IS', value: '4' },
    { tag: 0x00181164, vr: 'DS', value: `${fx(dx)}\\${fx(dx)}` },
    { tag: 0x00185101, vr: 'CS', value: 'PA' },
    { tag: 0x0020000d, vr: 'UI', value: crStudyUid },
    { tag: 0x0020000e, vr: 'UI', value: newUid() },
    { tag: 0x00200011, vr: 'IS', value: '1' },
    { tag: 0x00200013, vr: 'IS', value: '1' },
    { tag: 0x00280002, vr: 'US', value: 1 },
    { tag: 0x00280004, vr: 'CS', value: 'MONOCHROME2' },
    { tag: 0x00280010, vr: 'US', value: RH },
    { tag: 0x00280011, vr: 'US', value: RW },
    { tag: 0x00280100, vr: 'US', value: 16 },
    { tag: 0x00280101, vr: 'US', value: 12 },
    { tag: 0x00280102, vr: 'US', value: 11 },
    { tag: 0x00280103, vr: 'US', value: 0 },
    { tag: 0x00281050, vr: 'DS', value: '2200' },
    { tag: 0x00281051, vr: 'DS', value: '3800' },
    { tag: 0x7fe00010, vr: 'OW', value: px },
  ] as El[];
  // later duplicate tag (accession) replaces the CT one for this study
  const dedup = new Map<number, El>();
  for (const e of els) dedup.set(e.tag, e);
  const crInst = parseDicom(
    writeDicomFile('1.2.840.10008.5.1.4.1.1.1', crSop, '1.2.840.10008.1.2.1', [...dedup.values()]),
    'CR_chest_PA.dcm'
  );
  if (crInst) out.push(crInst);
  onProgress?.(1, 'Done');
  return out;
}
