/**
 * Smart bone removal for CT volume rendering.
 *
 * A plain threshold cannot separate bone from contrast-filled vessels (both are "bright"), so the
 * volume is classified in four steps instead:
 *
 *  1. Voxels at or above `threshold` are DENSE (cortical bone, or very bright contrast); voxels between
 *     `BONE_LOW_HU` and the threshold form the BAND (marrow, vessels, enhancing organs, the table, and
 *     the thin partial-volume shell around bone).
 *  2. Connected DENSE regions larger than `minSize` mm³ are removed as bone. Smaller dense specks
 *     (calcifications, stents, clips) are kept. Only SUBSTANTIAL bone (≥ 500 mm³: vertebrae, ribs, skull …)
 *     counts when deciding what encloses what in step 3 — a calcified plaque on a vessel wall is removed
 *     if it is bigger than `minSize`, but it does not make the vessel look like bone.
 *  3. The BAND is eroded by ~1.5 mm, which deletes the thin partial-volume shells, and the thick
 *     regions that remain are classified by what lies beyond their surface: from every exposed face a ray
 *     is walked outward for up to `RAY_MM` and records whether it reaches bone before it reaches soft tissue.
 *       - a vertebral body or rib marrow is enclosed by cortex  → almost every ray hits bone → BONE (marrow),
 *       - a vessel, organ or table is bordered by soft tissue   → most rays miss             → PROTECTED
 *         (even a vessel lying flat against bone only has the rays on its bone-facing side hit).
 *  4. Bone cores + marrow are removed, grown by `margin` mm through the unprotected band so the
 *     partial-volume shell goes with them. Protected regions are never grown into.
 *
 * Everything works per axis in millimetres, so thick-slice CT (e.g. 0.8 × 0.8 × 5 mm) is handled; very
 * large volumes are analysed on a decimated grid and the result is expanded back to full resolution.
 * Only voxels ≥ BONE_LOW_HU can ever be removed, so soft tissue is never touched.
 */

export interface BoneVolume {
  data: Int16Array | Float32Array;
  cols: number;
  rows: number;
  depth: number;
  /** voxel size in mm */
  sx: number;
  sy: number;
  sz: number;
  min: number;
  max: number;
}

export interface BoneParams {
  /** HU at and above which a voxel counts as dense bone */
  threshold: number;
  /** how far the removal grows beyond the bone, in mm (takes the partial-volume shell with it) */
  margin: number;
  /** dense objects smaller than this (mm³) are kept: calcifications, stents, clips */
  minSize: number;
}

export interface BoneInfo {
  threshold: number;
  lowHU: number;
  /** removed voxels at full resolution */
  boneVoxels: number;
  /** percentage of all voxels */
  percent: number;
  /** dense bone regions that were removed */
  boneParts: number;
  /** marrow regions (enclosed by cortex) that were removed with them */
  marrowParts: number;
  /** thick bright regions that were protected (vessels, organs, table …) */
  vesselParts: number;
  /** dense specks below the minimum size that were kept */
  smallKept: number;
  /** decimation of the analysis grid (1 = full resolution) */
  step: number;
  ms: number;
}

export interface BoneResult {
  /** one byte per voxel of the volume, 1 = remove */
  mask: Uint8Array;
  info: BoneInfo;
}

export interface BoneOptions {
  onProgress?: (p: number) => void;
  isCancelled?: () => boolean;
  /** analyse on a decimated grid above this many voxels (default 48 million) */
  maxAnalysisVoxels?: number;
  /** called for every thick bright region (≥ 30 voxels) with the share of its outward rays that reach bone */
  onRegion?: (r: { size: number; ratio: number; marrow: boolean }) => void;
}

export const BONE_LOW_HU = 100;
export const BONE_FILL_HU = 40;
export const BONE_DEFAULTS = { margin: 2, minSize: 100 };

const ERODE_MM = 1.5;
/** share of a region's outward rays that must hit bone for it to count as marrow (marrow ≈ 1.0, a vessel pressed against bone ≈ 0.2) */
const ENCLOSE = 0.6;
/** dense regions at least this big count as bone when testing what is enclosed by bone */
const CONTACT_MM3 = 500;
/** how far an outward ray looks for bone, in mm (covers the eroded rim + the partial-volume shell + the cortex) */
const RAY_MM = 6;
const MAX_ANALYSIS = 48_000_000;

export class BoneCancelled extends Error {
  constructor() {
    super('Bone removal cancelled');
    this.name = 'AbortError';
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

// ------------------------------------------------------------------------------------------------
// automatic threshold
// ------------------------------------------------------------------------------------------------

/**
 * Dense-bone threshold from the histogram: Otsu's split of everything brighter than soft tissue, i.e.
 * between "bright but not bone" (contrast, marrow, calcified organs) and cortical bone.
 */
export function autoBoneThreshold(vol: BoneVolume, low = BONE_LOW_HU): number {
  const hi = Math.min(vol.max, 3000);
  if (!(hi > low + 100)) return 300;
  const bins = 512;
  const w = (hi - low) / bins;
  const hist = new Float64Array(bins);
  const { data } = vol;
  const n = data.length;
  const stride = Math.max(1, Math.floor(n / 4_000_000));
  let total = 0;
  for (let i = 0; i < n; i += stride) {
    const v = data[i];
    if (v < low || v > hi) continue;
    hist[Math.min(bins - 1, ((v - low) / w) | 0)]++;
    total++;
  }
  if (total < 500) return 300;
  let sumAll = 0;
  for (let b = 0; b < bins; b++) sumAll += b * hist[b];
  let wB = 0;
  let sumB = 0;
  let best = -1;
  let bestBin = 0;
  for (let b = 0; b < bins; b++) {
    wB += hist[b];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += b * hist[b];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestBin = b;
    }
  }
  const t = low + (bestBin + 1) * w;
  return Math.round(Math.min(Math.max(t, 200), Math.max(hi - 10, 200)) / 5) * 5;
}

// ------------------------------------------------------------------------------------------------
// separable morphology on a byte mask
// ------------------------------------------------------------------------------------------------

type Axes = [number, number, number];

function erodeStep(nx: number, ny: number, nz: number, axis: number, src: Uint8Array, dst: Uint8Array) {
  const nxy = nx * ny;
  let idx = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, idx++) {
        if (src[idx] === 0) {
          dst[idx] = 0;
          continue;
        }
        let keep = 1;
        // a missing neighbour (volume border) counts as set, so structures leaving the volume are not eaten
        if (axis === 0) {
          if ((i > 0 && src[idx - 1] === 0) || (i < nx - 1 && src[idx + 1] === 0)) keep = 0;
        } else if (axis === 1) {
          if ((j > 0 && src[idx - nx] === 0) || (j < ny - 1 && src[idx + nx] === 0)) keep = 0;
        } else if ((k > 0 && src[idx - nxy] === 0) || (k < nz - 1 && src[idx + nxy] === 0)) keep = 0;
        dst[idx] = keep;
      }
    }
  }
}

function dilateStep(nx: number, ny: number, nz: number, axis: number, src: Uint8Array, dst: Uint8Array, cls: Uint8Array, allow: Uint8Array) {
  const nxy = nx * ny;
  let idx = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, idx++) {
        if (src[idx] !== 0) {
          dst[idx] = 1;
          continue;
        }
        if (allow[cls[idx]] === 0) {
          dst[idx] = 0;
          continue;
        }
        let on = false;
        if (axis === 0) on = (i > 0 && src[idx - 1] === 1) || (i < nx - 1 && src[idx + 1] === 1);
        else if (axis === 1) on = (j > 0 && src[idx - nx] === 1) || (j < ny - 1 && src[idx + nx] === 1);
        else on = (k > 0 && src[idx - nxy] === 1) || (k < nz - 1 && src[idx + nxy] === 1);
        dst[idx] = on ? 1 : 0;
      }
    }
  }
}

/** Repeated one-voxel passes along each axis; the result always ends up in `a`, `b` is scratch. */
function morph(op: 'erode' | 'dilate', dims: [number, number, number], a: Uint8Array, b: Uint8Array, steps: Axes, cls: Uint8Array, allow: Uint8Array) {
  const [nx, ny, nz] = dims;
  let src = a;
  let dst = b;
  for (let axis = 0; axis < 3; axis++) {
    for (let s = 0; s < steps[axis]; s++) {
      if (op === 'erode') erodeStep(nx, ny, nz, axis, src, dst);
      else dilateStep(nx, ny, nz, axis, src, dst, cls, allow);
      const t = src;
      src = dst;
      dst = t;
    }
  }
  if (src !== a) a.set(src);
}

// ------------------------------------------------------------------------------------------------
// the analysis
// ------------------------------------------------------------------------------------------------

// voxel classes
const BAND = 1;
const DENSE = 2;
const CORE = 3;
/** dense, removed, but too small to count as enclosing bone (calcified plaque, big stent) */
const CORE_S = 4;
const SMALL = 5;
const PROTECT = 6;
const VISIT = 7;

const allowTable = (...classes: number[]) => {
  const t = new Uint8Array(8);
  for (const c of classes) t[c] = 1;
  return t;
};
const ALLOW_ALL = new Uint8Array(8).fill(1);
const ALLOW_BAND = allowTable(BAND);
const ALLOW_GROW = allowTable(BAND, SMALL);

export async function computeBoneMask(vol: BoneVolume, params: BoneParams, opts: BoneOptions = {}): Promise<BoneResult> {
  const t0 = performance.now();
  const check = () => {
    if (opts.isCancelled?.()) throw new BoneCancelled();
  };
  const phase = async (p: number) => {
    opts.onProgress?.(p);
    await tick();
    check();
  };

  const low = BONE_LOW_HU;
  const T = Math.max(params.threshold, low + 10);
  const { cols, rows, depth, data } = vol;
  const N = cols * rows * depth;

  // ---- analysis grid
  const maxV = opts.maxAnalysisVoxels ?? MAX_ANALYSIS;
  let step = 1;
  while (N / (step * step * step) > maxV) step++;
  const stx = step;
  const sty = step;
  const stz = depth / step >= 16 ? step : 1;
  const nx = Math.ceil(cols / stx);
  const ny = Math.ceil(rows / sty);
  const nz = Math.ceil(depth / stz);
  const nn = nx * ny * nz;
  const nxy = nx * ny;
  const ax = vol.sx * stx;
  const ay = vol.sy * sty;
  const az = vol.sz * stz;
  const dims: [number, number, number] = [nx, ny, nz];

  // ---- 1. classify
  const cls = new Uint8Array(nn);
  let nCand = 0;
  if (stx === 1 && sty === 1 && stz === 1) {
    for (let i = 0; i < nn; i++) {
      const v = data[i];
      if (v >= low) {
        cls[i] = v >= T ? DENSE : BAND;
        nCand++;
      }
    }
  } else {
    let o = 0;
    for (let k = 0; k < nz; k++) {
      const zo = Math.min(depth - 1, k * stz) * rows * cols;
      for (let j = 0; j < ny; j++) {
        const yo = zo + Math.min(rows - 1, j * sty) * cols;
        for (let i = 0; i < nx; i++, o++) {
          const v = data[yo + Math.min(cols - 1, i * stx)];
          if (v >= low) {
            cls[o] = v >= T ? DENSE : BAND;
            nCand++;
          }
        }
      }
    }
  }
  await phase(0.08);

  const makeInfo = (over: Partial<BoneInfo>): BoneInfo => ({
    threshold: T,
    lowHU: low,
    boneVoxels: 0,
    percent: 0,
    boneParts: 0,
    marrowParts: 0,
    vesselParts: 0,
    smallKept: 0,
    step,
    ms: performance.now() - t0,
    ...over,
  });

  // ---- 2. dense components → bone cores
  const queue = new Int32Array(Math.max(1, nCand));
  const minVox = Math.max(1, Math.ceil(params.minSize / (ax * ay * az)));
  const contactVox = Math.max(minVox, Math.ceil(CONTACT_MM3 / (ax * ay * az)));
  let nCores = 0;
  let nSmall = 0;
  for (let s = 0; s < nn; s++) {
    if (cls[s] !== DENSE) continue;
    let qh = 0;
    let qt = 0;
    queue[qt++] = s;
    cls[s] = VISIT;
    while (qh < qt) {
      const p = queue[qh++];
      const i = p % nx;
      const t = (p - i) / nx;
      const j = t % ny;
      const k = (t - j) / ny;
      if (i > 0 && cls[p - 1] === DENSE) {
        cls[p - 1] = VISIT;
        queue[qt++] = p - 1;
      }
      if (i < nx - 1 && cls[p + 1] === DENSE) {
        cls[p + 1] = VISIT;
        queue[qt++] = p + 1;
      }
      if (j > 0 && cls[p - nx] === DENSE) {
        cls[p - nx] = VISIT;
        queue[qt++] = p - nx;
      }
      if (j < ny - 1 && cls[p + nx] === DENSE) {
        cls[p + nx] = VISIT;
        queue[qt++] = p + nx;
      }
      if (k > 0 && cls[p - nxy] === DENSE) {
        cls[p - nxy] = VISIT;
        queue[qt++] = p - nxy;
      }
      if (k < nz - 1 && cls[p + nxy] === DENSE) {
        cls[p + nxy] = VISIT;
        queue[qt++] = p + nxy;
      }
    }
    const val = qt >= contactVox ? CORE : qt >= minVox ? CORE_S : SMALL;
    for (let t = 0; t < qt; t++) cls[queue[t]] = val;
    if (val === SMALL) nSmall++;
    else nCores++;
  }
  await phase(0.2);

  if (nCores === 0) {
    return { mask: new Uint8Array(N), info: makeInfo({ smallKept: nSmall }) };
  }

  // ---- 3. classify the thick band regions
  const er: Axes = [Math.min(4, Math.round(ERODE_MM / ax)), Math.min(4, Math.round(ERODE_MM / ay)), Math.min(4, Math.round(ERODE_MM / az))];
  if (er[0] + er[1] + er[2] === 0) {
    er[0] = 1;
    er[1] = 1;
  }
  const A = new Uint8Array(nn);
  const B = new Uint8Array(nn);
  const C = new Uint8Array(nn);
  for (let s = 0; s < nn; s++) A[s] = cls[s] === BAND ? 1 : 0;
  morph('erode', dims, A, B, er, cls, ALLOW_ALL);
  await phase(0.32);

  // outward ray: 1 = reached substantial bone, 0 = reached soft tissue / air / ran out of reach, -1 = left the volume
  const Lx = Math.max(1, Math.ceil(RAY_MM / ax));
  const Ly = Math.max(1, Math.ceil(RAY_MM / ay));
  const Lz = Math.max(1, Math.ceil(RAY_MM / az));
  const ray = (start: number, i0: number, j0: number, k0: number, dx: number, dy: number, dz: number, L: number): number => {
    let p = start;
    let i = i0;
    let j = j0;
    let k = k0;
    const dp = dx + dy * nx + dz * nxy;
    for (let step = 0; step < L; step++) {
      const c = cls[p];
      if (c === CORE) return 1;
      if (c === 0) return 0;
      i += dx;
      j += dy;
      k += dz;
      if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
      p += dp;
    }
    return 0;
  };

  // A: 1 = unvisited core voxel  →  2 = protected region, 3 = marrow
  let vesselParts = 0;
  let marrowParts = 0;
  for (let s = 0; s < nn; s++) {
    if (A[s] !== 1) continue;
    let qh = 0;
    let qt = 0;
    queue[qt++] = s;
    A[s] = 4;
    while (qh < qt) {
      const p = queue[qh++];
      const i = p % nx;
      const t = (p - i) / nx;
      const j = t % ny;
      const k = (t - j) / ny;
      if (i > 0 && A[p - 1] === 1) {
        A[p - 1] = 4;
        queue[qt++] = p - 1;
      }
      if (i < nx - 1 && A[p + 1] === 1) {
        A[p + 1] = 4;
        queue[qt++] = p + 1;
      }
      if (j > 0 && A[p - nx] === 1) {
        A[p - nx] = 4;
        queue[qt++] = p - nx;
      }
      if (j < ny - 1 && A[p + nx] === 1) {
        A[p + nx] = 4;
        queue[qt++] = p + nx;
      }
      if (k > 0 && A[p - nxy] === 1) {
        A[p - nxy] = 4;
        queue[qt++] = p - nxy;
      }
      if (k < nz - 1 && A[p + nxy] === 1) {
        A[p + nxy] = 4;
        queue[qt++] = p + nxy;
      }
    }
    // walk an outward ray from every exposed face: does it reach bone before soft tissue?
    let exposed = 0;
    let hits = 0;
    for (let t = 0; t < qt; t++) {
      const p = queue[t];
      const i = p % nx;
      const u = (p - i) / nx;
      const j = u % ny;
      const k = (u - j) / ny;
      let r: number;
      if (i > 0 && A[p - 1] === 0 && (r = ray(p - 1, i - 1, j, k, -1, 0, 0, Lx)) >= 0) {
        exposed++;
        hits += r;
      }
      if (i < nx - 1 && A[p + 1] === 0 && (r = ray(p + 1, i + 1, j, k, 1, 0, 0, Lx)) >= 0) {
        exposed++;
        hits += r;
      }
      if (j > 0 && A[p - nx] === 0 && (r = ray(p - nx, i, j - 1, k, 0, -1, 0, Ly)) >= 0) {
        exposed++;
        hits += r;
      }
      if (j < ny - 1 && A[p + nx] === 0 && (r = ray(p + nx, i, j + 1, k, 0, 1, 0, Ly)) >= 0) {
        exposed++;
        hits += r;
      }
      if (k > 0 && A[p - nxy] === 0 && (r = ray(p - nxy, i, j, k - 1, 0, 0, -1, Lz)) >= 0) {
        exposed++;
        hits += r;
      }
      if (k < nz - 1 && A[p + nxy] === 0 && (r = ray(p + nxy, i, j, k + 1, 0, 0, 1, Lz)) >= 0) {
        exposed++;
        hits += r;
      }
    }
    const ratio = exposed > 0 ? hits / exposed : 0;
    const marrow = ratio >= ENCLOSE;
    const val = marrow ? 3 : 2;
    for (let t = 0; t < qt; t++) A[queue[t]] = val;
    if (qt >= 30) {
      if (marrow) marrowParts++;
      else vesselParts++;
      opts.onRegion?.({ size: qt, ratio, marrow });
    }
  }
  await phase(0.6);

  // ---- 4. rebuild the regions at their original extent, then grow the removal
  const rc: Axes = [er[0] > 0 ? er[0] + 1 : 0, er[1] > 0 ? er[1] + 1 : 0, er[2] > 0 ? er[2] + 1 : 0];
  for (let s = 0; s < nn; s++) B[s] = A[s] === 2 ? 1 : 0;
  morph('dilate', dims, B, C, rc, cls, ALLOW_BAND); // B = protected set
  for (let s = 0; s < nn; s++) A[s] = A[s] === 3 ? 1 : 0;
  morph('dilate', dims, A, C, rc, cls, ALLOW_BAND); // A = marrow set
  await phase(0.76);

  for (let s = 0; s < nn; s++) {
    const c = cls[s];
    C[s] = c === CORE || c === CORE_S || (A[s] === 1 && B[s] === 0) ? 1 : 0;
    if (B[s] === 1 && c === BAND) cls[s] = PROTECT;
  }
  const grow = (mm: number, a: number) => (mm <= 0 ? 0 : Math.max(Math.round(mm / a), a <= 2 * mm ? 1 : 0));
  morph('dilate', dims, C, B, [grow(params.margin, ax), grow(params.margin, ay), grow(params.margin, az)], cls, ALLOW_GROW);
  await phase(0.9);

  // ---- 5. back to full resolution
  let mask: Uint8Array;
  let count = 0;
  if (step === 1 && stz === 1) {
    mask = C;
    for (let s = 0; s < nn; s++) count += C[s];
  } else {
    mask = new Uint8Array(N);
    let o = 0;
    for (let k = 0; k < depth; k++) {
      const kz = Math.min(nz - 1, Math.floor(k / stz)) * nxy;
      for (let j = 0; j < rows; j++) {
        const jy = kz + Math.min(ny - 1, Math.floor(j / sty)) * nx;
        for (let i = 0; i < cols; i++, o++) {
          if (C[jy + Math.min(nx - 1, Math.floor(i / stx))] === 1 && data[o] >= low) {
            mask[o] = 1;
            count++;
          }
        }
      }
    }
  }
  opts.onProgress?.(1);
  return {
    mask,
    info: makeInfo({ boneVoxels: count, percent: (100 * count) / N, boneParts: nCores, marrowParts, vesselParts, smallKept: nSmall }),
  };
}
