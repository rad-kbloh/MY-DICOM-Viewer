/**
 * Smart CT bone segmentation with an adaptive margin — the successor to the coarse
 * "threshold + erode + region test" pass in boneRemoval.ts.
 *
 * A fixed HU threshold always leaves a shell of partial-volume voxels behind: the 1–3
 * voxels straddling the bone/soft-tissue boundary average cortex and fat, so they land
 * below the threshold and survive as a grey rind around the skeleton. Raising the
 * threshold instead eats into cortical bone (and into calcified plaque / contrast).
 *
 * The interface between bone and soft tissue is one of the sharpest edges in a CT, so
 * this module finds the edge instead of guessing a number:
 *
 *  1. Seed — voxels at or above `threshold` are cortical bone. Dense connected regions
 *     smaller than `minSize` mm³ are kept (calcifications, clips, stents). A morphological
 *     opening of `vessel` mm then removes bright structures too thin to be bone —
 *     contrast-filled vessels, which are bright like cortical bone but tubular.
 *  2. Grow — the seed is grown through the *band* (lowHU … threshold) but only across
 *     voxels that still look like bone. The test is a local edge score: bone has a high
 *     HU and a high gradient magnitude, because the cortex/soft-tissue transition is
 *     steep. The growth stops at the ridge of that gradient (the margin), which is the
 *     anatomically correct place to stop — no fixed millimetre offset.
 *  3. Close — a small morphological closing closes pinholes in the cortex and the
 *     "gutter" between adjacent bones (ribs, vertebrae) so the removed shell is
 *     contiguous instead of speckled.
 *  4. Leak guard — band-grown regions not connected to real bone (partial-volume shell
 *     bleeding into a vessel or the table) are severed by a flood-fill from the seed; the
 *     seed itself is always preserved.
 *  5. Seal — a morphological closing (dilate then erode, unconstrained by the HU band)
 *     bridges the low-HU gaps in the cortex ring — foramina, vascular channels, air — that
 *     a band-constrained dilation cannot cross. Sealing the ring first makes the marrow
 *     cavity truly enclosed, so the hole-fill below captures it.
 *  6. Fill holes — the marrow cavity (and any enclosed trabecular bone) inside the sealed
 *     cortex is low HU (below the band), so the growth never reaches it. Flooding from the
 *     volume borders through the non-mask voxels marks everything outside; any non-mask
 *     voxel not reached is enclosed by bone and is filled. This captures the **whole bone —
 *     cortex shell plus marrow** — not just the shell.
 *
 * Everything is millimetre-aware, works on a decimated analysis grid for large volumes,
 * and returns a full-resolution byte mask (1 = remove) plus the statistics the UI shows.
 * `step` is exposed so a manual brush can paint at the same resolution when needed.
 */

export interface BoneThresholds {
  /** HU at and above which a voxel is certainly cortical bone */
  threshold: number;
  /** HU below which a voxel is certainly soft tissue (the band is (low, threshold)) */
  lowHU: number;
}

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
  /** +1 when the volume's k axis runs in the stored (increasing) direction, -1 when it is flipped */
  zSign: 1 | -1;
}

export interface SmartBoneParams {
  /** cortical bone threshold (HU) */
  threshold: number;
  /**
   * Edge sensitivity, 0…1. Low accepts only voxels right at the bone edge, high follows
   * the partial-volume shell further out. This is the "fine tuning" the UI exposes.
   */
  edge: number;
  /** hard cap on how far the growth may reach past the seed, in mm */
  margin: number;
  /** dense objects smaller than this (mm³) are kept: calcifications, stents, clips */
  minSize: number;
  /** bridges thinner than this (mm) between bone and bright non-bone are severed */
  bridge: number;
  /** close pinholes / gutters up to this size (mm) */
  close: number;
  /**
   * Vessel rejection radius (mm): contrast-filled vessels are bright (≥ threshold) like
   * cortical bone, so they seed — but they are thin tubes. A morphological opening of this
   * radius removes bright structures thinner than it (vessels, clips) while leaving thick
   * bone intact, before the growth and hole-fill rebuild the skeleton.
   */
  vessel: number;
  /**
   * Seal radius (mm): a morphological closing (dilate then erode) before hole-filling. Real
   * cortex is not a sealed shell — foramina, vascular channels and air pockets punch through
   * it and sit BELOW the band, so a band-constrained dilation cannot bridge them and the
   * border flood leaks into the marrow, marking it "outside". The closing bridges gaps
   * smaller than this radius regardless of their HU (the erode restores the boundary, so
   * soft tissue is not eaten), and also fills the marrow cavity of a tubular bone, which is
   * open at the ends. The dilate never grows into bright (≥ threshold) voxels, so a contrast
   * vessel next to the bone is not swallowed. Larger values fill bigger cavities.
   */
  seal: number;
}

export const SMART_BONE_DEFAULTS: SmartBoneParams = {
  threshold: 300,
  edge: 0.5,
  margin: 3,
  minSize: 100,
  bridge: 1.5,
  close: 1,
  vessel: 2,
  seal: 6,
};

export const BONE_LOW_HU = 100;
export const BONE_FILL_HU = 40;

export interface SmartBoneInfo {
  threshold: number;
  lowHU: number;
  edge: number;
  /** removed voxels at full resolution */
  boneVoxels: number;
  /** percentage of all voxels */
  percent: number;
  /** dense regions removed as bone */
  boneParts: number;
  /** dense specks below the minimum size that were kept */
  smallKept: number;
  /** voxels the edge growth added past the plain threshold */
  grownVoxels: number;
  /** decimation of the analysis grid (1 = full resolution) */
  step: number;
  /** mean HU of the removed shell's outer layer — a sanity number for the UI */
  rimHU: number;
  ms: number;
}

export interface SmartBoneResult {
  /** one byte per voxel of the volume, 1 = remove */
  mask: Uint8Array;
  info: SmartBoneInfo;
  /** the analysis grid the mask was built on (for the brush to paint into) */
  grid: { nx: number; ny: number; nz: number; stx: number; sty: number; stz: number };
}

export interface SmartBoneOptions {
  onProgress?: (p: number) => void;
  isCancelled?: () => boolean;
  maxAnalysisVoxels?: number;
}

export class BoneCancelled extends Error {
  constructor() {
    super('Bone segmentation cancelled');
    this.name = 'AbortError';
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const MAX_ANALYSIS = 48_000_000;

// ------------------------------------------------------------------------------------------------
// threshold detection
// ------------------------------------------------------------------------------------------------

/**
 * Cortical-bone threshold from the histogram: Otsu's split of everything brighter than
 * soft tissue. `low` is the bottom of that range; the result is the valley between
 * "bright but not bone" (contrast, marrow, enhancing organs) and cortical bone.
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

/**
 * The soft-tissue ceiling of the band: the HU just above fat/water where the histogram
 * of "not bone" flattens out. Used so a low threshold cannot pull muscle into the band.
 */
export function autoBandLow(vol: BoneVolume): number {
  return Math.max(BONE_LOW_HU, Math.min(180, Math.round(vol.min / 10) * 10 + 160));
}

// ------------------------------------------------------------------------------------------------
// separable morphology on a byte mask
// ------------------------------------------------------------------------------------------------

type Axes = [number, number, number];

function erodeStep(nx: number, ny: number, nz: number, axis: number, src: Uint8Array, dst: Uint8Array, borderZero = false) {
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
        // a missing neighbour: when borderZero, it counts as background (eroded); otherwise
        // it counts as set, so structures leaving the volume are not eaten.
        if (axis === 0) {
          if ((i > 0 ? src[idx - 1] === 0 : borderZero) || (i < nx - 1 ? src[idx + 1] === 0 : borderZero)) keep = 0;
        } else if (axis === 1) {
          if ((j > 0 ? src[idx - nx] === 0 : borderZero) || (j < ny - 1 ? src[idx + nx] === 0 : borderZero)) keep = 0;
        } else if ((k > 0 ? src[idx - nxy] === 0 : borderZero) || (k < nz - 1 ? src[idx + nxy] === 0 : borderZero)) keep = 0;
        dst[idx] = keep;
      }
    }
  }
}

function dilateStep(nx: number, ny: number, nz: number, axis: number, src: Uint8Array, dst: Uint8Array, allow?: Uint8Array) {
  const nxy = nx * ny;
  let idx = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, idx++) {
        if (src[idx] !== 0) {
          dst[idx] = 1;
          continue;
        }
        if (allow && allow[idx] === 0) {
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
function morph(op: 'erode' | 'dilate', dims: [number, number, number], a: Uint8Array, b: Uint8Array, steps: Axes, allow?: Uint8Array, borderZero = false) {
  const [nx, ny, nz] = dims;
  let src = a;
  let dst = b;
  for (let axis = 0; axis < 3; axis++) {
    for (let s = 0; s < steps[axis]; s++) {
      if (op === 'erode') erodeStep(nx, ny, nz, axis, src, dst, borderZero);
      else dilateStep(nx, ny, nz, axis, src, dst, allow);
      const t = src;
      src = dst;
      dst = t;
    }
  }
  if (src !== a) a.set(src);
}

// ------------------------------------------------------------------------------------------------
// distance transform
// ------------------------------------------------------------------------------------------------

/**
 * Exact 6-connected distance transform of a byte mask: for every voxel, the distance to
 * the nearest non-mask (background) voxel. Background voxels get 0. Computed with a
 * multi-source BFS from every background voxel. Used to find the "core" of a structure
 * (voxels far enough inside to be certainly thick) without the patchiness that repeated
 * erosion produces on curved, thin shells.
 */
function distTransform(mask: Uint8Array, dims: [number, number, number]): Int32Array {
  const [nx, ny, nz] = dims;
  const n = mask.length;
  const nxy = nx * ny;
  const dt = new Int32Array(n).fill(-1);
  const q = new Int32Array(n);
  let qh = 0;
  let qt = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i]) {
      dt[i] = 0;
      q[qt++] = i;
    }
  }
  while (qh < qt) {
    const p = q[qh++];
    const i = p % nx;
    const t = (p - i) / nx;
    const j = t % ny;
    const k = (t - j) / ny;
    if (i > 0) { const n0 = p - 1; if (dt[n0] === -1) { dt[n0] = dt[p] + 1; q[qt++] = n0; } }
    if (i < nx - 1) { const n0 = p + 1; if (dt[n0] === -1) { dt[n0] = dt[p] + 1; q[qt++] = n0; } }
    if (j > 0) { const n0 = p - nx; if (dt[n0] === -1) { dt[n0] = dt[p] + 1; q[qt++] = n0; } }
    if (j < ny - 1) { const n0 = p + nx; if (dt[n0] === -1) { dt[n0] = dt[p] + 1; q[qt++] = n0; } }
    if (k > 0) { const n0 = p - nxy; if (dt[n0] === -1) { dt[n0] = dt[p] + 1; q[qt++] = n0; } }
    if (k < nz - 1) { const n0 = p + nxy; if (dt[n0] === -1) { dt[n0] = dt[p] + 1; q[qt++] = n0; } }
  }
  return dt;
}

// ------------------------------------------------------------------------------------------------
// the segmentation
// ------------------------------------------------------------------------------------------------

export async function segmentBone(vol: BoneVolume, params: SmartBoneParams, opts: SmartBoneOptions = {}): Promise<SmartBoneResult> {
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

  // ---- sample the grid once
  const g = new Float32Array(nn);
  if (stx === 1 && sty === 1 && stz === 1) {
    for (let i = 0; i < nn; i++) g[i] = data[i];
  } else {
    let o = 0;
    for (let k = 0; k < nz; k++) {
      const zo = Math.min(depth - 1, k * stz) * rows * cols;
      for (let j = 0; j < ny; j++) {
        const yo = zo + Math.min(rows - 1, j * sty) * cols;
        for (let i = 0; i < nx; i++, o++) g[o] = data[yo + Math.min(cols - 1, i * stx)];
      }
    }
  }
  await phase(0.06);

  // ---- 1. seed: dense bone, keeping small dense objects
  const seed = new Uint8Array(nn);
  let nSeed = 0;
  for (let i = 0; i < nn; i++) {
    if (g[i] >= T) {
      seed[i] = 1;
      nSeed++;
    }
  }
  await phase(0.12);

  // ---- reject thin bright structures (contrast vessels) via a distance-transform prune
  // Contrast-filled vessels are bright (≥ threshold) like cortical bone, so they seed — but
  // they are thin tubes, even when they touch the bone. An opening (erode-then-dilate) would
  // remove them but erodes the bone shell and, on curved or thin cortex, fails to dilate it
  // back, breaking the ring so the marrow flood leaks out. Instead, compute the exact
  // distance transform of the seed: a voxel is a "core" if it lies ≥ vessel-radius inside the
  // structure (certainly thick). Keep only seed voxels within vessel-radius of a core — a
  // thin vessel has no core and is dropped whole, while thick bone (which has a core) is
  // kept exactly as it was.
  const vVox: Axes = [
    Math.min(6, Math.round(params.vessel / ax)),
    Math.min(6, Math.round(params.vessel / ay)),
    Math.min(6, Math.round(params.vessel / az)),
  ];
  let smallKept = 0; // thin bright structures rejected (contrast vessels)
  if (vVox[0] + vVox[1] + vVox[2] > 0) {
    const dt = distTransform(seed, dims);
    const r = Math.max(vVox[0], vVox[1], vVox[2]);
    const core = new Uint8Array(nn);
    for (let i = 0; i < nn; i++) if (dt[i] >= r) core[i] = 1;
    // Dilate the core by just 1 voxel: this keeps the cortex shell (whose edges sit 1 voxel
    // from the core) while excluding a thin vessel that touches the bone — the vessel lies
    // 2+ voxels from the bone's core, so a 1-voxel dilation never reaches it. Dilating by
    // the full vVox would swallow the touching vessel.
    const one: Axes = [1, 1, 1];
    const thick = new Uint8Array(nn);
    const thickScratch = new Uint8Array(nn);
    thick.set(core);
    morph('dilate', dims, thick, thickScratch, one);
    for (let i = 0; i < nn; i++) {
      if (seed[i] && !thick[i]) { seed[i] = 0; smallKept++; }
    }
  }

  // ---- count connected bone parts
  let boneParts = 0;
  {
    const queue = new Int32Array(Math.max(1, nSeed));
    const seen = new Uint8Array(nn);
    for (let s = 0; s < nn; s++) {
      if (seed[s] === 0 || seen[s]) continue;
      let qh = 0;
      let qt = 0;
      queue[qt++] = s;
      seen[s] = 1;
      while (qh < qt) {
        const p = queue[qh++];
        const i = p % nx;
        const t = (p - i) / nx;
        const j = t % ny;
        const k = (t - j) / ny;
        if (i > 0 && seed[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; queue[qt++] = p - 1; }
        if (i < nx - 1 && seed[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; queue[qt++] = p + 1; }
        if (j > 0 && seed[p - nx] && !seen[p - nx]) { seen[p - nx] = 1; queue[qt++] = p - nx; }
        if (j < ny - 1 && seed[p + nx] && !seen[p + nx]) { seen[p + nx] = 1; queue[qt++] = p + nx; }
        if (k > 0 && seed[p - nxy] && !seen[p - nxy]) { seen[p - nxy] = 1; queue[qt++] = p - nxy; }
        if (k < nz - 1 && seed[p + nxy] && !seen[p + nxy]) { seen[p + nxy] = 1; queue[qt++] = p + nxy; }
      }
      boneParts++;
    }
  }
  await phase(0.24);

  // ---- 2. edge score inside the band
  // The bone/soft-tissue edge is the strongest local gradient, so the growth is allowed
  // wherever the gradient magnitude is above a fraction of the strongest edge found in
  // the band. `edge` 0…1 scales that fraction: 0 = only the very ridge, 1 = the whole
  // partial-volume shell.
  const cand = new Uint8Array(nn); // voxel may be removed at all (band or dense)
  let nCand = 0;
  for (let i = 0; i < nn; i++) {
    if (g[i] >= low) {
      cand[i] = 1;
      nCand++;
    }
  }
  const edgeOn = new Uint8Array(nn);
  {
    // forward difference magnitude, normalised per axis so anisotropic voxels compare
    let maxG = 0;
    const mag = new Float32Array(nn);
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        const base = (k * ny + j) * nx;
        for (let i = 0; i < nx; i++) {
          const p = base + i;
          const v = g[p];
          if (v < low) continue;
          const dx = i > 0 ? (v - g[p - 1]) / ax : 0;
          const dy = j > 0 ? (v - g[p - nx]) / ay : 0;
          const dz = k > 0 ? (v - g[p - nxy]) / az : 0;
          const m = Math.sqrt(dx * dx + dy * dy + dz * dz);
          mag[p] = m;
          if (m > maxG) maxG = m;
        }
      }
    }
    // edge = 0 → keep only the top ridge; edge = 1 → keep anything with a real gradient
    const cut = maxG * (0.55 - 0.5 * Math.max(0, Math.min(1, params.edge)));
    for (let i = 0; i < nn; i++) if (cand[i] && (seed[i] || mag[i] >= cut)) edgeOn[i] = 1;
  }
  await phase(0.34);

  // ---- growth: flood the seed through the edge-admitted band, never past `margin` mm
  const grow = new Uint8Array(nn);
  {
    // distance (in mm, 26-connected chamfer) from the seed, capped at margin
    const dist = new Float32Array(nn).fill(Infinity);
    const q = new Int32Array(nn);
    let qh = 0;
    let qt = 0;
    for (let i = 0; i < nn; i++) {
      if (seed[i]) {
        dist[i] = 0;
        q[qt++] = i;
      }
    }
    const cap = Math.max(params.margin, 0.01);
    // 26-neighbour offsets with their physical length
    const off: [number, number, number][] = [];
    for (let dk = -1; dk <= 1; dk++)
      for (let dj = -1; dj <= 1; dj++)
        for (let di = -1; di <= 1; di++) if (di || dj || dk) off.push([di, dj, dk]);
    while (qh < qt) {
      const p = q[qh++];
      const d0 = dist[p];
      const i = p % nx;
      const t = (p - i) / nx;
      const j = t % ny;
      const k = (t - j) / ny;
      for (const [di, dj, dk] of off) {
        const ii = i + di;
        const jj = j + dj;
        const kk = k + dk;
        if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
        const n = (kk * ny + jj) * nx + ii;
        if (!edgeOn[n]) continue;
        if (seed[n]) continue;
        if (g[n] >= T) continue; // never grow into a bright non-seed voxel (a rejected vessel)
        const nd = d0 + Math.sqrt((di * ax) ** 2 + (dj * ay) ** 2 + (dk * az) ** 2);
        if (nd > cap || nd >= dist[n]) continue;
        dist[n] = nd;
        q[qt++] = n;
      }
    }
    for (let i = 0; i < nn; i++) if (dist[i] <= cap) grow[i] = 1;
    for (let i = 0; i < nn; i++) if (seed[i]) grow[i] = 1;
  }
  await phase(0.5);

  // ---- 3. close pinholes and the gutters between adjacent bones
  // A *closing* (dilate then erode) fills pinholes in the cortex and the gutters between
  // ribs/vertebrae so the removed shell is contiguous. It is made extensive — the result
  // is unioned with the grown set — so a thin shell can never be eroded away by the
  // closing itself, which a naive dilate/erode pair would do on a 1-2 voxel cortex.
  const A = new Uint8Array(grow);
  const B = new Uint8Array(nn);
  const closeVox: Axes = [
    Math.min(3, Math.round(params.close / ax)),
    Math.min(3, Math.round(params.close / ay)),
    Math.min(3, Math.round(params.close / az)),
  ];
  if (closeVox[0] + closeVox[1] + closeVox[2] > 0) {
    morph('dilate', dims, A, B, closeVox, cand);
    morph('erode', dims, A, B, closeVox, undefined, true); // borderZero: retract at the border
    for (let i = 0; i < nn; i++) if (grow[i]) A[i] = 1; // extensive: never lose what we grew
  }
  await phase(0.62);

  // ---- 4. leak guard: a band-grown region that is not connected to real bone is a leak
  // (partial-volume shell bleeding into a vessel, the table, or a bright organ). Sever it
  // by keeping only the grown band that touches a large bone component; the seed itself
  // (including small kept calcifications) is always preserved.
  {
    const keep = new Uint8Array(A); // seed voxels are preserved as-is
    // flood from every seed voxel through the closed mask; anything reached stays
    const vis = new Uint8Array(nn);
    const queue = new Int32Array(Math.max(1, nCand));
    let qh = 0;
    let qt = 0;
    for (let i = 0; i < nn; i++) {
      if (seed[i] && !vis[i]) {
        vis[i] = 1;
        queue[qt++] = i;
      }
    }
    while (qh < qt) {
      const p = queue[qh++];
      const i = p % nx;
      const t = (p - i) / nx;
      const j = t % ny;
      const k = (t - j) / ny;
      const neigh: number[] = [];
      if (i > 0) neigh.push(p - 1);
      if (i < nx - 1) neigh.push(p + 1);
      if (j > 0) neigh.push(p - nx);
      if (j < ny - 1) neigh.push(p + nx);
      if (k > 0) neigh.push(p - nxy);
      if (k < nz - 1) neigh.push(p + nxy);
      for (const n of neigh) {
        if (!A[n] || vis[n]) continue;
        vis[n] = 1;
        queue[qt++] = n;
      }
    }
    // keep: seed (always) + band voxels reached from the seed
    for (let i = 0; i < nn; i++) if (!(seed[i] || vis[i])) keep[i] = 0;
    for (let i = 0; i < nn; i++) A[i] = keep[i];
  }
  await phase(0.76);

  // never remove outside the band / dense set
  for (let i = 0; i < nn; i++) if (!cand[i]) A[i] = 0;
  await phase(0.8);

  // ---- 4b. seal the cortex ring (closing), then fill holes
  // Real cortex is not a sealed shell: foramina, vascular channels and air pockets punch
  // through it and sit BELOW the band, so a band-constrained dilation cannot bridge them and
  // the border flood leaks into the marrow, marking it "outside". A morphological CLOSING
  // (dilate then erode) bridges gaps smaller than `seal` mm regardless of their HU: the
  // dilate fills the gap, the erode restores the boundary, so soft tissue is not eaten but
  // small low-HU holes — and the marrow cavity of a tubular bone — are sealed. The result
  // is unioned with the pre-seal mask so no bone is ever lost.
  //
  // The dilate is constrained to never grow into bright voxels (≥ threshold): a contrast
  // vessel sitting next to the bone is bright, and an unconstrained closing would swallow
  // it. Restricting growth to voxels below the threshold lets the closing fill low-HU
  // cavities (marrow, foramina) while leaving vessels untouched.
  //
  // The erode uses borderZero so a missing neighbour at the volume edge counts as
  // background: without it the dilate reaches the edge and the erode (which would treat a
  // missing neighbour as "set") cannot retract it, leaking soft tissue at the border.
  {
    const sealVox: Axes = [
      Math.min(12, Math.round(params.seal / ax)),
      Math.min(12, Math.round(params.seal / ay)),
      Math.min(12, Math.round(params.seal / az)),
    ];
    if (sealVox[0] + sealVox[1] + sealVox[2] > 0) {
      const pre = A.slice(); // keep all bone intact
      const sealAllow = new Uint8Array(nn);
      for (let i = 0; i < nn; i++) sealAllow[i] = g[i] < T ? 1 : 0; // never grow into bright
      morph('dilate', dims, A, B, sealVox, sealAllow); // fill gaps, but not into vessels
      morph('erode', dims, A, B, sealVox, undefined, true); // restore boundary, retract at border
      for (let i = 0; i < nn; i++) if (pre[i]) A[i] = 1; // extensive: never lose bone
    }
  }
  await phase(0.83);

  // ---- 4c. fill holes: the marrow cavity inside the (now sealed) cortex is low HU
  // (below the band) so the growth never reaches it. With the ring sealed, the marrow is
  // fully enclosed by the bone mask, so filling the holes captures the whole bone —
  // cortex shell plus marrow — exactly what the 3D removal should delete. Flood from every
  // border voxel through the non-mask voxels; anything not reached is a hole (enclosed by
  // bone) and gets filled.
  {
    const outside = new Uint8Array(nn);
    const queue = new Int32Array(Math.max(1, nn));
    let qh = 0;
    let qt = 0;
    const push = (p: number) => {
      if (outside[p] || A[p]) return;
      outside[p] = 1;
      queue[qt++] = p;
    };
    // seed the flood from every border voxel not in the mask
    for (let i = 0; i < nx; i++) { push(i); push((ny - 1) * nx + i); }
    for (let j = 0; j < ny; j++) { push(j * nx); push(j * nx + nx - 1); }
    for (let k = 0; k < nz; k++) { push(k * nxy); push(k * nxy + nxy - 1); }
    while (qh < qt) {
      const p = queue[qh++];
      const i = p % nx;
      const t = (p - i) / nx;
      const j = t % ny;
      const k = (t - j) / ny;
      if (i > 0) push(p - 1);
      if (i < nx - 1) push(p + 1);
      if (j > 0) push(p - nx);
      if (j < ny - 1) push(p + nx);
      if (k > 0) push(p - nxy);
      if (k < nz - 1) push(p + nxy);
    }
    // anything not outside and not already bone is an enclosed hole → fill it. Only
    // low-HU voxels are filled: the marrow cavity, foramina and enclosed trabecular bone
    // are all below the threshold, while a bright structure (a contrast vessel the closing
    // happened to enclose) must never be removed as bone.
    for (let i = 0; i < nn; i++) if (!outside[i] && !A[i] && g[i] < T) A[i] = 1;
  }
  await phase(0.86);

  // ---- 5. back to full resolution
  // The grid mask `A` is the single source of truth: the growth respected the band, the
  // leak guard kept only bone-connected regions, and the hole-filling added the enclosed
  // marrow. The expansion must copy `A` to every full-resolution voxel it represents WITHOUT
  // re-checking the HU floor — that check would strip the low-HU marrow the hole-fill just
  // added (it only bites when the volume is large enough to need decimation).
  let mask: Uint8Array;
  let count = 0;
  if (step === 1 && stz === 1) {
    mask = A;
    for (let s = 0; s < nn; s++) count += A[s];
  } else {
    mask = new Uint8Array(N);
    let o = 0;
    for (let k = 0; k < depth; k++) {
      const kz = Math.min(nz - 1, Math.floor(k / stz)) * nxy;
      for (let j = 0; j < rows; j++) {
        const jy = kz + Math.min(ny - 1, Math.floor(j / sty)) * nx;
        for (let i = 0; i < cols; i++, o++) {
          if (A[jy + Math.min(nx - 1, Math.floor(i / stx))] === 1) {
            mask[o] = 1;
            count++;
          }
        }
      }
    }
  }
  await phase(0.94);

  // ---- statistics: mean HU of the removed rim (the outer layer) tells the UI whether the
  // segmentation included the partial-volume shell or stopped short of it
  let rimSum = 0;
  let rimN = 0;
  {
    let o = 0;
    for (let k = 0; k < depth; k++) {
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++, o++) {
          if (!mask[o]) {
            const edge =
              (i > 0 && mask[o - 1]) ||
              (i < cols - 1 && mask[o + 1]) ||
              (j > 0 && mask[o - cols]) ||
              (j < rows - 1 && mask[o + cols]) ||
              (k > 0 && mask[o - rows * cols]) ||
              (k < depth - 1 && mask[o + rows * cols]);
            if (edge) {
              rimSum += data[o];
              rimN++;
            }
          }
        }
      }
    }
  }

  opts.onProgress?.(1);
  return {
    mask,
    grid: { nx, ny, nz, stx, sty, stz },
    info: {
      threshold: T,
      lowHU: low,
      edge: params.edge,
      boneVoxels: count,
      percent: (100 * count) / N,
      boneParts,
      smallKept,
      grownVoxels: Math.max(0, count - Math.round(nSeed * (step === 1 && stz === 1 ? 1 : stx * sty * stz))),
      step,
      rimHU: rimN > 0 ? rimSum / rimN : 0,
      ms: performance.now() - t0,
    },
  };
}

// ------------------------------------------------------------------------------------------------
// manual brush
// ------------------------------------------------------------------------------------------------

export type BrushMode = 'add' | 'subtract';

/**
 * Extract the 2D bone-mask slice that an MPR plane displays, in the frame's row/col order.
 *
 * The mask is stored in volume order (k → j → i). A plane shows a slab centred on a slice
 * index; for the plain (non-oblique) case the displayed slice is a single k / j / i index
 * and the mask is a direct 2D read. Returns null if the indices are out of range.
 */
export function boneSlice(
  vol: BoneVolume,
  mask: Uint8Array,
  plane: 'axial' | 'coronal' | 'sagittal',
  index: number
): Uint8Array | null {
  const { cols, rows, depth, zSign } = vol;
  if (plane === 'axial') {
    if (index < 0 || index >= depth) return null;
    const out = new Uint8Array(rows * cols);
    const base = index * rows * cols;
    for (let i = 0; i < rows * cols; i++) out[i] = mask[base + i];
    return out;
  }
  if (plane === 'coronal') {
    if (index < 0 || index >= rows) return null;
    const out = new Uint8Array(depth * cols);
    for (let py = 0; py < depth; py++) {
      // sliceFrame flips the k axis when zSign === -1; the mask must match that orientation
      const zIdx = zSign === 1 ? py : depth - 1 - py;
      const src = (zIdx * rows + index) * cols;
      for (let i = 0; i < cols; i++) out[py * cols + i] = mask[src + i];
    }
    return out;
  }
  // sagittal
  if (index < 0 || index >= cols) return null;
  const out = new Uint8Array(depth * rows);
  for (let py = 0; py < depth; py++) {
    const zIdx = zSign === 1 ? py : depth - 1 - py;
    for (let j = 0; j < rows; j++) out[py * rows + j] = mask[(zIdx * rows + j) * cols + index];
  }
  return out;
}

/**
 * Paint a physical-mm sphere into the full-resolution mask. The automatic segmentation may
 * use a decimated analysis grid for speed, but interactive edits always hit real voxels.
 * `add` is limited to values at or above the low-HU threshold; `subtract` only clears
 * voxels that were already segmented.
 *
 * Returns the number of full-resolution voxels that changed.
 */
export function brushMask(
  vol: BoneVolume,
  mask: Uint8Array,
  _grid: { nx: number; ny: number; nz: number; stx: number; sty: number; stz: number },
  seed: { i: number; j: number; k: number },
  radiusMm: number,
  mode: BrushMode
): { changed: number; dirty: { k0: number; k1: number } } {
  const { cols, rows, depth, data } = vol;
  if (mask.length !== cols * rows * depth || !Number.isFinite(radiusMm) || radiusMm <= 0) {
    return { changed: 0, dirty: { k0: 0, k1: 0 } };
  }

  // The interactive tools hand us continuous full-resolution volume coordinates. The
  // previous implementation treated them as analysis-grid indices and then painted only
  // one sampled voxel per grid cell; on a decimated volume the brush could miss entirely,
  // and on a normal volume it was effectively a one-voxel dot. The returned mask is always
  // full resolution, so paint that mask directly in physical millimetres.
  const rx = Math.ceil(radiusMm / Math.max(vol.sx, 1e-6));
  const ry = Math.ceil(radiusMm / Math.max(vol.sy, 1e-6));
  const rz = Math.ceil(radiusMm / Math.max(vol.sz, 1e-6));
  const ci = Math.min(cols - 1, Math.max(0, seed.i));
  const cj = Math.min(rows - 1, Math.max(0, seed.j));
  const ck = Math.min(depth - 1, Math.max(0, seed.k));
  const i0 = Math.max(0, Math.floor(ci - rx));
  const i1 = Math.min(cols - 1, Math.ceil(ci + rx));
  const j0 = Math.max(0, Math.floor(cj - ry));
  const j1 = Math.min(rows - 1, Math.ceil(cj + ry));
  const k0 = Math.max(0, Math.floor(ck - rz));
  const k1 = Math.min(depth - 1, Math.ceil(ck + rz));
  const r2 = radiusMm * radiusMm;
  let changed = 0;

  for (let k = k0; k <= k1; k++) {
    const dz = (k - ck) * vol.sz;
    for (let j = j0; j <= j1; j++) {
      const dy = (j - cj) * vol.sy;
      for (let i = i0; i <= i1; i++) {
        const dx = (i - ci) * vol.sx;
        if (dx * dx + dy * dy + dz * dz > r2) continue;
        const idx = (k * rows + j) * cols + i;
        const want = mode === 'add' ? data[idx] >= BONE_LOW_HU : mask[idx] !== 0;
        if (!want) continue;
        const next = mode === 'add' ? 1 : 0;
        if (mask[idx] !== next) {
          mask[idx] = next;
          changed++;
        }
      }
    }
  }
  return { changed, dirty: { k0, k1 } };
}
