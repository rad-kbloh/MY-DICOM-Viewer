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

export async function stowSend(
  cfg: DicomWebConfig,
  files: { name: string; bytes: Uint8Array }[],
  onProgress?: (done: number, total: number) => void
): Promise<StowResult> {
  const base = requireBase(cfg);
  if (!files.length) throw new Error('Nothing to send');
  const boundary = 'webdicom-' + Math.random().toString(36).slice(2);
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const f of files) {
    parts.push(enc.encode(`--${boundary}\r\nContent-Type: application/dicom\r\n\r\n`));
    parts.push(f.bytes);
    parts.push(enc.encode('\r\n'));
    onProgress?.(files.indexOf(f), files.length);
  }
  parts.push(enc.encode(`--${boundary}--\r\n`));
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    body.set(p, o);
    o += p.length;
  }
  const h = headers(cfg, 'application/dicom+json');
  h['Content-Type'] = `multipart/related; type="application/dicom"; boundary=${boundary}`;
  let res: Response;
  try {
    res = await fetch(`${base}/studies`, { method: 'POST', headers: h, body: body as unknown as BodyInit });
  } catch (e) {
    return networkError(e);
  }
  const failed: string[] = [];
  if (!res.ok) {
    try {
      const json = (await res.json()) as DicomJson[];
      const seq = (json[0]?.['00081198']?.Value ?? []) as DicomJson[];
      for (const item of seq) failed.push(jstr(item, '00081199') || jstr(item, '00080018') || 'unknown SOP');
    } catch {
      failed.push(`HTTP ${res.status} ${res.statusText}`);
    }
    throw new Error(failed.length ? `Server rejected ${failed.length} object(s): ${failed.slice(0, 3).join(', ')}` : `Send failed: HTTP ${res.status} ${res.statusText}`);
  }
  onProgress?.(files.length, files.length);
  return { sent: files.length, failed };
}
