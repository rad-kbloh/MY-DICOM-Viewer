/**
 * DICOMweb client (PS3.18) — QIDO-RS query, WADO-RS retrieve, STOW-RS send.
 *
 * Browsers have no TCP socket, so classic DIMSE (C-FIND/C-MOVE/C-STORE/C-ECHO)
 * cannot run in the page. DICOMweb is the HTTP equivalent and is what this
 * client speaks; a server that only speaks DIMSE can be fronted by a small
 * bridge (see server/README.md).
 */
import { parseDicom } from './parser';
import type { Instance } from './types';

export interface DicomWebConfig {
  /** e.g. http://localhost:8042/dicom-web  ·  https://pacs.example.org/dcm4chee-arc/aets/DCM4CHEE/rs */
  baseUrl: string;
  /** "" | "user:password" | "Bearer <token>" */
  auth: string;
}

export const defaultDicomWeb: DicomWebConfig = { baseUrl: '', auth: '' };

export const normalizeBase = (url: string) => url.trim().replace(/\/+$/, '');

function headers(cfg: DicomWebConfig, accept: string): Record<string, string> {
  const h: Record<string, string> = { Accept: accept };
  const a = cfg.auth.trim();
  if (a) {
    if (/^bearer\s+/i.test(a)) h.Authorization = a;
    else if (a.includes(':')) h.Authorization = 'Basic ' + btoa(unescape(encodeURIComponent(a)));
    else h.Authorization = 'Bearer ' + a;
  }
  return h;
}

function requireBase(cfg: DicomWebConfig): string {
  const b = normalizeBase(cfg.baseUrl);
  if (!b) throw new Error('No DICOMweb server address set — open Settings and enter the server URL.');
  return b;
}

async function networkError(e: unknown): Promise<never> {
  if (e instanceof TypeError) {
    throw new Error(
      'Network / CORS error: the browser could not reach the DICOMweb server. Check the URL, that the server is running and that it allows cross-origin requests from this page (Access-Control-Allow-Origin).'
    );
  }
  throw e;
}

// ---------------------------------------------------------------------------
// DICOM JSON helpers
// ---------------------------------------------------------------------------

type DicomJson = Record<string, { vr?: string; Value?: unknown[]; BulkDataURI?: string }>;

function jstr(ds: DicomJson, tag: string): string {
  const v = ds[tag]?.Value?.[0];
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    const o = v as Record<string, string>;
    return o.Alphabetic ?? o.Ideographic ?? o.Phonetic ?? Object.values(o)[0] ?? '';
  }
  return String(v);
}
function jarr(ds: DicomJson, tag: string): string[] {
  const vals = ds[tag]?.Value;
  if (!Array.isArray(vals)) return [];
  return vals.map((v) => (typeof v === 'string' ? v : '')).filter(Boolean);
}

// ---------------------------------------------------------------------------
// QIDO-RS
// ---------------------------------------------------------------------------

export interface QidoQuery {
  patientId?: string;
  patientName?: string;
  dateFrom?: string; // YYYYMMDD
  dateTo?: string;
  accession?: string;
  modalities?: string[];
  limit?: number;
}

export interface QidoStudy {
  studyUid: string;
  patientName: string;
  patientId: string;
  birthDate: string;
  sex: string;
  studyDate: string;
  studyTime: string;
  studyDescription: string;
  accession: string;
  modalities: string[];
  seriesCount: string;
  instanceCount: string;
}

export async function qidoFindStudies(cfg: DicomWebConfig, q: QidoQuery): Promise<QidoStudy[]> {
  const base = requireBase(cfg);
  const p = new URLSearchParams();
  if (q.patientId?.trim()) p.set('PatientID', q.patientId.trim());
  if (q.patientName?.trim()) {
    const n = q.patientName.trim();
    p.set('PatientName', n.includes('*') || n.includes('?') ? n : `*${n}*`);
  }
  if (q.dateFrom || q.dateTo) p.set('StudyDate', `${q.dateFrom ?? ''}-${q.dateTo ?? ''}`);
  if (q.accession?.trim()) p.set('AccessionNumber', q.accession.trim());
  if (q.modalities?.length) p.set('Modality', q.modalities.join(','));
  p.set('limit', String(q.limit ?? 200));
  p.set('includefield', 'all');
  const url = `${base}/studies${p.toString() ? '?' + p.toString() : ''}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: headers(cfg, 'application/dicom+json') });
  } catch (e) {
    return networkError(e);
  }
  if (!res.ok) throw new Error(`Query failed: HTTP ${res.status} ${res.statusText}`);
  const json = (await res.json()) as DicomJson[];
  if (!Array.isArray(json)) return [];
  return json.map((ds) => ({
    studyUid: jstr(ds, '0020000D'),
    patientName: jstr(ds, '00100010'),
    patientId: jstr(ds, '00100020'),
    birthDate: jstr(ds, '00100030'),
    sex: jstr(ds, '00100040'),
    studyDate: jstr(ds, '00080020'),
    studyTime: jstr(ds, '00080030'),
    studyDescription: jstr(ds, '00081030'),
    accession: jstr(ds, '00080050'),
    // study-level QIDO returns ModalitiesInStudy (00080061); some servers send Modality (00080060)
    modalities: jarr(ds, '00080061').length ? jarr(ds, '00080061') : jarr(ds, '00080060'),
    seriesCount: jstr(ds, '00201206'),
    instanceCount: jstr(ds, '00201208'),
  })).filter((s) => s.studyUid);
}

// ---------------------------------------------------------------------------
// WADO-RS retrieve
// ---------------------------------------------------------------------------

async function fetchInstances(cfg: DicomWebConfig, url: string, signal?: AbortSignal): Promise<Instance> {
  const res = await fetch(url, { headers: headers(cfg, 'application/dicom'), signal });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
  const buf = await res.arrayBuffer();
  const name = url.split('/').slice(-1)[0] || 'instance.dcm';
  const inst = parseDicom(buf, name.endsWith('.dcm') ? name : name + '.dcm');
  if (!inst) throw new Error('Server returned data that is not a valid DICOM object');
  return inst;
}

/** Retrieve every instance of a study (metadata + per-instance WADO-RS). */
export async function retrieveStudy(
  cfg: DicomWebConfig,
  studyUid: string,
  onProgress?: (done: number, total: number) => void
): Promise<{ instances: Instance[]; errors: string[] }> {
  const base = requireBase(cfg);
  let res: Response;
  try {
    res = await fetch(`${base}/studies/${studyUid}/metadata`, { headers: headers(cfg, 'application/dicom+json') });
  } catch (e) {
    return networkError(e);
  }
  if (!res.ok) throw new Error(`Metadata request failed: HTTP ${res.status} ${res.statusText}`);
  const meta = (await res.json()) as DicomJson[];
  if (!Array.isArray(meta) || !meta.length) throw new Error('The server returned no instances for this study');

  const jobs = meta
    .map((ds) => {
      const sop = jstr(ds, '00080018');
      const series = jstr(ds, '0020000E');
      const study = jstr(ds, '0020000D') || studyUid;
      if (!sop || !series) return null;
      return `${base}/studies/${study}/series/${series}/instances/${sop}`;
    })
    .filter((u): u is string => !!u);

  const instances: Instance[] = [];
  const errors: string[] = [];
  let done = 0;
  const workers = Array.from({ length: Math.min(4, jobs.length) }, async () => {
    for (;;) {
      const url = jobs.pop();
      if (!url) break;
      try {
        instances.push(await fetchInstances(cfg, url));
      } catch (e) {
        errors.push(`${url.split('/').pop()}: ${(e as Error).message}`);
      }
      done++;
      onProgress?.(done, jobs.length + done);
    }
  });
  await Promise.all(workers);
  instances.sort((a, b) => a.fileName.localeCompare(b.fileName, undefined, { numeric: true }));
  return { instances, errors };
}

// ---------------------------------------------------------------------------
// STOW-RS send
// ---------------------------------------------------------------------------

export interface StowResult {
  sent: number;
  failed: string[];
}

export const STOW_MAX_BATCH_BYTES = 32 * 1024 * 1024;
export const STOW_MAX_BATCH_FILES = 40;

export interface StowOptions {
  /** Maximum encoded request size. An individual larger object is sent on its own. */
  maxBatchBytes?: number;
  /** Maximum number of DICOM objects in one request. */
  maxBatchFiles?: number;
}

const STOW_BOUNDARY_PREFIX = 'webdicom-';
const STOW_BOUNDARY_LENGTH = STOW_BOUNDARY_PREFIX.length + 32;

function stowBoundary(): string {
  const random = new Uint8Array(16);
  crypto.getRandomValues(random);
  return STOW_BOUNDARY_PREFIX + Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function stowBody(files: { name: string; bytes: Uint8Array }[], boundary: string): Blob {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  for (const file of files) {
    parts.push(encoder.encode(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`) as unknown as BlobPart);
    parts.push(file.bytes as unknown as BlobPart);
    parts.push(encoder.encode('\r\n') as unknown as BlobPart);
  }
  parts.push(encoder.encode(`--${boundary}--\r\n`) as unknown as BlobPart);
  return new Blob(parts);
}

async function stowFailure(res: Response): Promise<string> {
  try {
    const payload = (await res.json()) as DicomJson | DicomJson[];
    const dataset = Array.isArray(payload) ? payload[0] : payload;
    const sequence = dataset?.['00081198']?.Value ?? [];
    const failed = (sequence as DicomJson[]).map((item) => {
      const sop = jstr(item, '00081155') || jstr(item, '00080018') || 'unknown SOP';
      const reason = jstr(item, '00081197');
      return reason ? `${sop} (reason ${reason})` : sop;
    });
    if (failed.length) return `Server rejected ${failed.length} object(s): ${failed.slice(0, 3).join(', ')}`;
  } catch {
    // The server may return an HTML or empty error response instead of DICOM JSON.
  }
  return `HTTP ${res.status} ${res.statusText}`;
}

export async function stowSend(
  cfg: DicomWebConfig,
  files: { name: string; bytes: Uint8Array }[],
  onProgress: (done: number, total: number) => void = () => undefined,
  options: StowOptions = {},
): Promise<StowResult> {
  const base = requireBase(cfg);
  if (!files.length) throw new Error('Nothing to send');
  const maxBytes = Number.isFinite(options.maxBatchBytes)
    ? Math.max(1, Math.floor(options.maxBatchBytes!))
    : STOW_MAX_BATCH_BYTES;
  const maxFiles = Number.isFinite(options.maxBatchFiles)
    ? Math.max(1, Math.floor(options.maxBatchFiles!))
    : STOW_MAX_BATCH_FILES;
  const encoder = new TextEncoder();
  const sizedBoundary = STOW_BOUNDARY_PREFIX + '0'.repeat(STOW_BOUNDARY_LENGTH - STOW_BOUNDARY_PREFIX.length);
  const closingLength = encoder.encode(`--${sizedBoundary}--\r\n`).length;
  const partHeaderLength = encoder.encode(`--${sizedBoundary}\r\nContent-Type: application/dicom\r\n\r\n`).length;
  let batch: typeof files = [];
  let batchBytes = closingLength;
  let sent = 0;

  const sendBatch = async (items: typeof files) => {
    const boundary = stowBoundary();
    const body = stowBody(items, boundary);
    const requestHeaders = headers(cfg, 'application/dicom+json');
    requestHeaders['Content-Type'] = `multipart/related; type="application/dicom"; boundary=${boundary}`;
    let res: Response;
    try {
      res = await fetch(`${base}/studies`, { method: 'POST', headers: requestHeaders, body });
    } catch (e) {
      try {
        await networkError(e);
      } catch (network) {
        const prefix = sent ? `Sent ${sent} of ${files.length} object(s) before the network error. ` : '';
        throw new Error(prefix + (network as Error).message);
      }
    }
    if (!res!.ok) {
      const detail = await stowFailure(res!);
      const prefix = sent ? `Sent ${sent} of ${files.length} object(s) before this batch failed. ` : '';
      throw new Error(`${prefix}Send failed: ${detail}`);
    }
    sent += items.length;
    onProgress(sent, files.length);
  };

  for (const file of files) {
    const partLength = partHeaderLength + file.bytes.byteLength + 2;
    if (batch.length && (batch.length >= maxFiles || batchBytes + partLength > maxBytes)) {
      await sendBatch(batch);
      batch = [];
      batchBytes = closingLength;
    }
    batch.push(file);
    batchBytes += partLength;
  }
  if (batch.length) await sendBatch(batch);
  return { sent, failed: [] };
}
