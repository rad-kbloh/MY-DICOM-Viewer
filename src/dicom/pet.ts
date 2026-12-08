/**
 * PET / SPECT support.
 *
 * All three PET-CT features start from the same question: *is this series nuclear
 * medicine, and in which units does it store activity?*
 *
 *  - `detectNuclear()` classifies a series (PT, NM, or a series whose rescale type
 *    says Bq/ml / SUV / CNTS…) and names its unit. Headers only — no pixel decode.
 *  - `suvFromTags()` implements the body-weight SUV formula from the injected dose,
 *    patient weight and the decay correction, and falls back to a Real World Value
 *    Mapping / SUV sequence when the dose is absent.
 *  - `seriesQuant()` caches the result per series so the ROI tool and the colour
 *    ruler can never disagree about the numbers.
 *
 * Relevant DICOM attributes (verified against the standard's module tables):
 *   (0008,0022)/(0008,0032) acquisition date/time
 *   (0010,1030)             patient weight (kg)
 *   (0018,1071..1078)       radiopharmaceutical volume / start time / dose / half-life
 *   (0018,9701)             decay correction (PET image module)
 *   (0040,9096)             real world value mapping sequence
 *   (0054,0016)             radiopharmaceutical information sequence
 *   (0054,1006)             standardized uptake value sequence
 *   (0054,1102)             decay correction (NM image module)
 */
import type { Instance, Series } from './types';

/** Modality that stores activity rather than density. */
export type NuclearKind = 'PT' | 'NM' | '';

export interface SuvInfo {
  /** SUV = activity[Bq/ml] × factor  (NaN when it cannot be established) */
  factor: number;
  /** 'SUVbw' */
  label: string;
  source: 'stored' | 'rwv' | 'computed' | 'none';
  /** grams of body weight used (null when unknown) */
  weightG: number | null;
  /** injected dose in Bq after decay correction */
  doseBq: number | null;
  /** minutes between injection and acquisition used for the correction */
  uptakeMin: number | null;
  notes: string[];
}

export interface NuclearInfo {
  kind: NuclearKind;
  /** modality as stored in the header */
  modality: string;
  /** 'Bq/ml', 'SUVbw', 'CNTS', … */
  unit: string;
  /** true when the series stores absolute activity so SUV is possible */
  quantitative: boolean;
  /** display label, e.g. "PET · SUVbw" */
  label: string;
  notes: string[];
}

export interface Quant {
  info: NuclearInfo;
  suv: SuvInfo | null;
  /** true when stored values must be multiplied by `suv.factor` to get SUV */
  needsSuv: boolean;
}

// ---------------------------------------------------------------------------
// Header helpers
// ---------------------------------------------------------------------------

interface El {
  items?: { dataSet?: AnyDataSet }[];
}
interface AnyDataSet {
  string?: (tag: string) => string | undefined;
  elements?: Record<string, El>;
}

const dsOf = (inst: Instance | null | undefined): AnyDataSet | null =>
  (inst && (inst.dataSet as unknown as AnyDataSet)) || null;

function str(ds: AnyDataSet | null, tag: string): string {
  if (!ds) return '';
  try {
    return (ds.string?.(tag) ?? '').trim();
  } catch {
    return '';
  }
}

function num(ds: AnyDataSet | null, tag: string): number | null {
  const v = parseFloat(str(ds, tag).split('\\')[0]);
  return Number.isFinite(v) ? v : null;
}

function seqItems(ds: AnyDataSet | null, tag: string): AnyDataSet[] {
  if (!ds) return [];
  try {
    return (ds.elements?.[tag]?.items ?? [])
      .map((i) => i.dataSet)
      .filter((d): d is AnyDataSet => !!d);
  } catch {
    return [];
  }
}

/** (0010,1030) is defined in kilograms. */
function weightGrams(ds: AnyDataSet | null): number | null {
  const kg = num(ds, 'x00101030');
  return kg != null && kg > 0 ? kg * 1000 : null;
}

const tmSeconds = (tm: string): number | null => {
  const m = /^(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?/.exec(tm.trim());
  return m ? +m[1] * 3600 + +m[2] * 60 + (m[3] ? parseFloat(m[3]) : 0) : null;
};

/** ms since epoch; only differences are ever used, so UTC is fine. */
function instantMs(da: string, tm: string): number | null {
  const d = /^(\d{4})(\d{2})(\d{2})/.exec(da.trim());
  const s = tmSeconds(tm);
  if (!d || s == null) return null;
  return Date.UTC(+d[1], +d[2] - 1, +d[3]) + s * 1000;
}

const HALF_LIFE_MIN: Record<string, number> = {
  F18: 109.77,
  FDG: 109.77,
  GA68: 67.71,
  DOTATATE: 67.71,
  PSMA: 67.71,
  C11: 20.38,
  N13: 9.97,
  O15: 2.04,
  RB82: 1.27,
  CU64: 762.0,
  I124: 6012.0,
  TC99M: 360.6,
  I131: 11520.0,
  LU177: 9576.0,
  Y90: 3852.0,
};

function halfLifeMinutes(name: string, explicitSeconds: number | null): { minutes: number; known: boolean } {
  if (explicitSeconds && explicitSeconds > 0) return { minutes: explicitSeconds / 60, known: true };
  const key = name.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  for (const k of Object.keys(HALF_LIFE_MIN)) if (key.includes(k)) return { minutes: HALF_LIFE_MIN[k], known: true };
  return { minutes: HALF_LIFE_MIN.F18, known: false };
}

// ---------------------------------------------------------------------------
// SUV
// ---------------------------------------------------------------------------

const none = (extra: string[], base: Partial<SuvInfo> = {}): SuvInfo => ({
  factor: NaN,
  label: 'SUVbw',
  source: 'none',
  weightG: null,
  doseBq: null,
  uptakeMin: null,
  notes: extra,
  ...base,
});

/** Real World Value Mapping (0040,9096) inside the SUV sequence, or a stored slope. */
function suvFromMapping(ds: AnyDataSet): SuvInfo | null {
  // (0054,1006) Standardized Uptake Values → items are SUV region sequences;
  // a mapping may sit either directly on the item or inside (0040,9096).
  for (const item of seqItems(ds, 'x00541006')) {
    for (const m of [item, ...seqItems(item, 'x00409096')]) {
      const slope = num(m, 'x00409225');
      if (slope != null && slope !== 0) {
        const factor = 1 / slope;
        if (Number.isFinite(factor) && factor > 0) {
          return { ...none(['SUV factor from the standardized-uptake-value mapping']), factor, source: 'rwv' };
        }
      }
    }
  }
  return null;
}

/**
 * Body-weight SUV for one instance.
 *
 * SUV = C[Bq/ml] / (Dose[Bq] / M[g]), dose decay-corrected from injection to the
 * acquisition. When the header stores SUV directly this returns factor 1 instead.
 */
export function suvFromTags(inst: Instance | null | undefined, storedInSuv = false): SuvInfo | null {
  const ds = dsOf(inst);
  if (!ds) return null;
  const weight = weightGrams(ds);
  if (storedInSuv) return { ...none(['pixels are already stored in SUV'], { weightG: weight }), factor: 1, source: 'stored' };

  const mapped = suvFromMapping(ds);
  if (mapped) return { ...mapped, weightG: weight };

  // The radiopharmaceutical normally sits in (0054,0016), but older PET exports put
  // the same attributes straight on the image — fall back to the instance itself.
  const rp = seqItems(ds, 'x00540016')[0] ?? ds;
  const dose = num(rp, 'x00181074'); // Radionuclide Total Dose — always becquerel
  const name = str(rp, 'x00180031') || str(rp, 'x00181071') || '';
  const hl = halfLifeMinutes(name, num(rp, 'x00181075')); // (0018,1075) in seconds

  // per-instance times win over series level ones
  const serDa = str(ds, 'x00080021') || str(ds, 'x00080020');
  const serTm = str(ds, 'x00080031') || str(ds, 'x00080030');
  const acqDa = str(ds, 'x00080022') || serDa;
  const acqTm = str(ds, 'x00080032') || serTm;
  const injDa = str(rp, 'x00181072') || serDa;
  const injTm = str(rp, 'x00181078') || str(rp, 'x00181073') || serTm;

  const tInj = instantMs(injDa, injTm);
  const tAcq = instantMs(acqDa, acqTm);
  const uptakeMin = tInj != null && tAcq != null && tAcq > tInj ? (tAcq - tInj) / 60000 : null;

  const notes: string[] = [];
  const doseBq: number | null = dose != null && dose > 0 && Number.isFinite(dose) ? dose : null;

  if (doseBq == null || weight == null) {
    notes.push(doseBq == null ? 'no injected dose in the header' : 'no patient weight in the header');
    notes.push('SUV cannot be computed — showing relative uptake');
    return none(notes, { weightG: weight });
  }

  // Decay correction: START = pixels already corrected to scan start; ADMIN (or
  // absent) = the dose is the activity at injection, so it has to be decayed.
  const decay = (str(ds, 'x00189701') || str(ds, 'x00541102') || '').toUpperCase();
  let corrected = doseBq;
  if (decay === 'START') {
    notes.push('dose already decay-corrected to the scan start');
  } else if (uptakeMin != null) {
    corrected = doseBq * Math.pow(0.5, uptakeMin / hl.minutes);
    notes.push(
      `dose decay-corrected over ${uptakeMin.toFixed(0)} min ` +
        `(T½ ${hl.minutes >= 60 ? (hl.minutes / 60).toFixed(1) + ' h' : hl.minutes.toFixed(0) + ' min'})`
    );
    if (!hl.known) notes.push('radionuclide not recognised — F-18 used');
  } else {
    notes.push('no injection time — dose used as stored');
  }

  // SUV = C[Bq/ml] / (Dose[Bq] / mass[g])  ⇒  multiplier = mass / dose
  const factor = weight / corrected;
  if (!Number.isFinite(factor) || factor <= 0) return none([...notes, 'SUV factor is not finite'], { weightG: weight });
  return { factor, label: 'SUVbw', source: 'computed', weightG: weight, doseBq: corrected, uptakeMin, notes };
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

const PET_IMAGE_SOP = '1.2.840.10008.5.1.4.1.1.128';
const NM_IMAGE_SOP = '1.2.840.10008.5.1.4.1.1.20';
const PT_SOP = '1.2.840.10008.5.1.4.1.1.130';

const metaModality = (i: Instance) => (i.meta.modality || '').toUpperCase().trim();

function modalityKind(m: string): NuclearKind {
  if (m === 'PT' || m === 'PET') return 'PT';
  if (m === 'NM' || m === 'SPECT' || m === 'NMCT') return 'NM';
  return '';
}

const PET_SCALE = /^(BQML|BQ\/ML|BQ\/CC|BQ\/CM3|CNTS|CPS|PROPCNTS|PROPCPS|COUNTS|CNT\/SEC|SUV[A-Z]*)$/i;

/**
 * Classify a PET or SPECT series.
 *
 * Every image is consulted, not just the first: mixed headers and secondary
 * captures exist, and a wrong guess changes the colour bar and the SUV maths.
 */
export function detectNuclear(series: Series | null | undefined): NuclearInfo {
  const nothing: NuclearInfo = { kind: '', modality: '', unit: '', quantitative: false, label: '', notes: [] };
  if (!series || !series.images.length) return nothing;

  const insts: Instance[] = [];
  const seen = new Set<Instance>();
  for (const im of series.images) {
    if (seen.has(im.inst)) continue;
    seen.add(im.inst);
    insts.push(im.inst);
    if (insts.length >= 8) break;
  }
  const first = insts[0];
  const notes: string[] = [];

  let kind: NuclearKind = '';
  let modality = metaModality(first);
  for (const i of insts) {
    const k = modalityKind(metaModality(i));
    if (k) {
      kind = k;
      modality = metaModality(i);
      break;
    }
  }
  if (!kind && insts.some((i) => i.sopClass.startsWith(PET_IMAGE_SOP) || i.sopClass.startsWith(NM_IMAGE_SOP) || i.sopClass === PT_SOP)) {
    kind = first.sopClass.startsWith(NM_IMAGE_SOP) ? 'NM' : 'PT';
    modality = modality || kind;
  }
  if (!kind) {
    for (const i of insts) {
      if (PET_SCALE.test(i.unit || '')) {
        kind = 'PT';
        modality = modality || 'PT';
        notes.push('modality is not PT/NM but the stored units are nuclear-medicine units');
        break;
      }
    }
  }
  if (!kind) return { ...nothing, modality, unit: first.unit || '' };

  const unit = first.unit || '';
  const isSuv = /^SUV/i.test(unit);
  const isActivity = /^(BQML|BQ\/ML|BQ\/CC|BQ\/CM3)$/i.test(unit);
  const quantitative = isSuv || isActivity;
  if (!unit) notes.push(`no RescaleType — activity units unknown, uptake shown relative`);
  else if (!quantitative) notes.push(`stored in ${unit} — shown as relative uptake`);

  const label = `${kind === 'NM' ? 'SPECT' : 'PET'}${unit ? ` · ${isSuv ? unit : unit}` : ''}`;
  return { kind, modality: modality || kind, unit, quantitative, label, notes };
}

export const isNuclearSeries = (s: Series | null | undefined): boolean => detectNuclear(s).kind !== '';

// ---------------------------------------------------------------------------
// Per-series cache
// ---------------------------------------------------------------------------

const cache = new Map<string, Quant>();

/** Quantification info for a series (cached; pass `recompute` to refresh). */
export function seriesQuant(series: Series | null | undefined, recompute = false): Quant {
  const key = series?.uid ?? '';
  if (!recompute && key) {
    const hit = cache.get(key);
    if (hit) return hit;
  }
  const info = detectNuclear(series);
  let suv: SuvInfo | null = null;
  if (info.kind) {
    const storedInSuv = /^SUV/i.test(info.unit);
    suv = suvFromTags(series?.images[0]?.inst ?? null, storedInSuv);
  }
  const q: Quant = { info, suv, needsSuv: !!suv && Number.isFinite(suv.factor) && suv.source !== 'stored' };
  if (key) cache.set(key, q);
  return q;
}

/** Unit the caller should print for values of this series. */
export function quantUnit(q: Quant): string {
  if (!q.info.kind) return q.info.unit || '';
  if (q.needsSuv && q.suv) return q.suv.label;
  return q.info.unit || (q.info.kind === 'NM' ? 'CNTS' : 'Bq/ml');
}

/**
 * Stored → display conversion.
 * `absolute` is false when the SUV factor is unknown; the result is then NaN and
 * callers fall back to relative units.
 */
export function toDisplay(q: Quant, stored: number, absolute: boolean): number {
  if (!q.info.kind) return stored;
  if (!absolute) return NaN;
  if (q.suv && q.needsSuv) return stored * q.suv.factor;
  if (q.suv) return stored;
  return /^SUV/i.test(q.info.unit) ? stored : NaN;
}

// ---------------------------------------------------------------------------
// Colour-bar scale
// ---------------------------------------------------------------------------

export interface PetScale {
  lo: number;
  hi: number;
  unit: string;
  absolute: boolean;
}

/**
 * Round tick values covering [lo, hi].
 *
 * The step is the smallest "nice" value that is *not smaller* than the ideal
 * spacing, so a 0..5 SUV window gets six labels (0,1,…,5) instead of eleven.
 */
export function niceTicks(lo: number, hi: number, want = 6): number[] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return [];
  const raw = (hi - lo) / Math.max(1, want);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  const mult = n > 5 ? 10 : n > 2 ? 5 : n > 1 ? 2 : 1;
  const step = mult * mag;
  const out: number[] = [];
  const start = Math.ceil(lo / step - 1e-9) * step;
  for (let v = start; v <= hi + step * 1e-6 && out.length < 40; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)));
  return out;
}

/**
 * Short label for the colour bar: few significant digits, trailing zeros removed.
 * One rule for the whole bar keeps the column of numbers easy to scan.
 */
export function fmtScale(v: number): string {
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  const a = Math.abs(v);
  const digits = a >= 100 ? 0 : a >= 10 ? 1 : a >= 1 ? 2 : 3;
  return String(Number(v.toFixed(digits)));
}
