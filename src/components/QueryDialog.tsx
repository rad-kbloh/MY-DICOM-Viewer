import { useState } from 'react';
import { Database, Download, Search, Send, X } from 'lucide-react';
import { useStore } from '../state/store';
import { qidoFindStudies, retrieveStudy } from '../dicom/dicomweb';
import type { QidoStudy } from '../dicom/dicomweb';
import { Btn, Dialog } from './ui';

const MODALITIES = ['CT', 'MR', 'CR', 'DX', 'DR', 'US', 'PT', 'NM', 'XA', 'MG', 'RT'];

const toDicomDate = (v: string) => v.replace(/-/g, '');
const toDateInput = (v: string) => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '');

export default function QueryDialog() {
  const close = () => useStore.getState().openDialog(null);
  const cfg = useStore((s) => s.settings.dicomweb);
  const setSettings = useStore((s) => s.setSettings);

  const [baseUrl, setBaseUrl] = useState(cfg.baseUrl);
  const [auth, setAuth] = useState(cfg.auth);
  const [patientId, setPatientId] = useState('');
  const [patientName, setPatientName] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [accession, setAccession] = useState('');
  const [mods, setMods] = useState<string[]>([]);
  const [results, setResults] = useState<QidoStudy[] | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<{ busy?: string; progress?: number; error?: string; info?: string }>({});

  const saveCfg = () => setSettings({ dicomweb: { baseUrl: baseUrl.trim(), auth: auth.trim() } });
  const effective = () => {
    saveCfg();
    return { baseUrl: baseUrl.trim(), auth: auth.trim() };
  };

  const search = async () => {
    saveCfg();
    setStatus({ busy: 'Querying…' });
    try {
      const found = await qidoFindStudies(effective(), {
        patientId,
        patientName,
        dateFrom: toDicomDate(dateFrom),
        dateTo: toDicomDate(dateTo),
        accession,
        modalities: mods,
        limit: 200,
      });
      setResults(found);
      setSel(new Set());
      setStatus(found.length ? { info: `${found.length} study(ies) found` } : { info: 'No matching studies' });
    } catch (e) {
      setResults([]);
      setStatus({ error: (e as Error).message });
    }
  };

  const retrieve = async () => {
    const ids = [...sel];
    if (!ids.length) return;
    setStatus({ busy: `Retrieving ${ids.length} study(ies)…`, progress: 0 });
    const c = effective();
    try {
      const all = [];
      const errors: string[] = [];
      let done = 0;
      for (const uid of ids) {
        const r = await retrieveStudy(c, uid, (d, t) => setStatus({ busy: `Retrieving… ${uid.slice(0, 12)}…`, progress: t ? d / t : 0 }));
        all.push(...r.instances);
        errors.push(...r.errors);
        done++;
        setStatus({ busy: `Retrieving study ${done}/${ids.length}…`, progress: done / ids.length });
      }
      if (!all.length) throw new Error(errors[0] ?? 'No instances could be retrieved');
      const res = useStore.getState().ingest(all);
      useStore.getState().toast(
        `Retrieved ${res.added} image(s)${errors.length ? `, ${errors.length} failed` : ''}`,
        errors.length ? 'info' : 'success'
      );
      close();
    } catch (e) {
      setStatus({ error: (e as Error).message });
    }
  };

  const toggleSel = (uid: string) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(uid)) n.delete(uid);
      else n.add(uid);
      return n;
    });

  const field = 'h-[26px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-1.5 text-[12.5px] text-gray-100 outline-none focus:border-[#3d8bfd]';
  const label = 'text-[11px] text-gray-400';

  return (
    <Dialog title="Query & retrieve (QIDO-RS / WADO-RS)" onClose={close} width={940}>
      <div className="space-y-3">
        <div className="rounded-sm border border-[#3c434e] bg-[#262b33] p-2.5">
          <div className="mb-1.5 flex items-center gap-2 text-[11.5px] text-gray-300">
            <Database size={14} /> DICOMweb server
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              className={`${field} min-w-[320px] flex-1`}
              placeholder="http://localhost:8042/dicom-web   ·   https://pacs/…/rs"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
            <input
              className={`${field} w-56`}
              placeholder="credentials: user:pass  or  Bearer token"
              value={auth}
              onChange={(e) => setAuth(e.target.value)}
            />
            <Btn onClick={saveCfg}>Save</Btn>
          </div>
          <p className="mt-1 text-[10.5px] leading-snug text-gray-500">
            Orthanc: <code>…/dicom-web</code> · dcm4chee: <code>…/aets/DCM4CHEE/rs</code> · Google Healthcare: <code>…/dicomWeb</code>. The server must allow CORS from this page. Classic DIMSE-only servers need the bridge in <code>server/</code>.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <label className={label}>
            Patient ID
            <input className={field} value={patientId} onChange={(e) => setPatientId(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
          </label>
          <label className={label}>
            Patient name
            <input className={field} value={patientName} onChange={(e) => setPatientName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} placeholder="family^given or *wild*" />
          </label>
          <label className={label}>
            Accession number
            <input className={field} value={accession} onChange={(e) => setAccession(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
          </label>
          <label className={label}>
            Study date from
            <input type="date" className={field} value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
          </label>
          <label className={label}>
            Study date to
            <input type="date" className={field} value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
          </label>
          <div className={label}>
            Modality
            <div className="mt-0.5 flex flex-wrap gap-1">
              {MODALITIES.map((m) => (
                <button
                  key={m}
                  onClick={() => setMods((s) => (s.includes(m) ? s.filter((x) => x !== m) : [...s, m]))}
                  className={`rounded-sm border px-1.5 py-[2px] text-[11px] ${
                    mods.includes(m) ? 'border-[#3d8bfd] bg-[#3d8bfd]/30 text-white' : 'border-[#4a5260] bg-[#363c46] text-gray-300 hover:bg-[#4a5260]'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={search}
            disabled={!!status.busy}
            className="flex items-center gap-1.5 rounded-sm border border-[#3d8bfd] bg-[#3d8bfd] px-3 py-1 text-[12.5px] text-white hover:bg-[#5a9dff] disabled:opacity-40"
          >
            <Search size={14} /> Search
          </button>
          <button
            onClick={() => {
              setResults(null);
              setSel(new Set());
              setStatus({});
            }}
            className="rounded-sm border border-[#4a5260] bg-[#363c46] px-3 py-1 text-[12.5px] hover:bg-[#4a5260]"
          >
            Clear
          </button>
          <div className="flex-1 text-[11.5px]">
            {status.busy && <span className="text-gray-300">{status.busy}</span>}
            {status.error && <span className="text-red-400">{status.error}</span>}
            {status.info && <span className="text-gray-400">{status.info}</span>}
          </div>
          {!!sel.size && (
            <button
              onClick={retrieve}
              disabled={!!status.busy}
              className="flex items-center gap-1.5 rounded-sm border border-emerald-600 bg-emerald-700 px-3 py-1 text-[12.5px] text-white hover:bg-emerald-600 disabled:opacity-40"
            >
              <Download size={14} /> Retrieve {sel.size}
            </button>
          )}
        </div>

        {status.progress !== undefined && (
          <div className="h-1.5 overflow-hidden rounded bg-[#1b1e23]">
            <div className="h-full bg-[#3d8bfd] transition-all" style={{ width: `${Math.round(status.progress * 100)}%` }} />
          </div>
        )}

        <div className="max-h-[42vh] overflow-auto rounded-sm border border-[#3c434e]">
          {results === null ? (
            <div className="p-6 text-center text-[12px] text-gray-500">Enter search criteria and press Search.</div>
          ) : results.length === 0 ? (
            <div className="p-6 text-center text-[12px] text-gray-500">No matching studies.</div>
          ) : (
            <table className="w-full border-collapse text-[11.5px]">
              <thead className="sticky top-0 bg-[#363c46] text-left text-gray-300">
                <tr>
                  <th className="w-7 px-2 py-1">
                    <input
                      type="checkbox"
                      checked={sel.size === results.length && results.length > 0}
                      onChange={(e) => setSel(e.target.checked ? new Set(results.map((r) => r.studyUid)) : new Set())}
                      className="accent-[#3d8bfd]"
                    />
                  </th>
                  <th className="px-2 py-1 font-medium">Patient</th>
                  <th className="px-2 py-1 font-medium">ID</th>
                  <th className="px-2 py-1 font-medium">Study date</th>
                  <th className="px-2 py-1 font-medium">Description</th>
                  <th className="px-2 py-1 font-medium">Mod</th>
                  <th className="px-2 py-1 font-medium">Se/Im</th>
                  <th className="px-2 py-1 font-medium">Study UID</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => (
                  <tr key={r.studyUid} className={`cursor-pointer ${i % 2 ? 'bg-[#2e343d]' : 'bg-[#292e36]'} ${sel.has(r.studyUid) ? 'ring-1 ring-inset ring-[#3d8bfd]/60' : ''}`} onClick={() => toggleSel(r.studyUid)}>
                    <td className="px-2 py-[3px]" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={sel.has(r.studyUid)} onChange={() => toggleSel(r.studyUid)} className="accent-[#3d8bfd]" />
                    </td>
                    <td className="whitespace-nowrap px-2 py-[3px] text-gray-100">{r.patientName ? r.patientName.replace(/\^/g, ' ').replace(/\s+/g, ' ').trim() : '—'}</td>
                    <td className="whitespace-nowrap px-2 py-[3px] text-gray-300">{r.patientId || '—'}</td>
                    <td className="whitespace-nowrap px-2 py-[3px] text-gray-300">{toDateInput(r.studyDate) || r.studyDate}</td>
                    <td className="max-w-[190px] truncate px-2 py-[3px] text-gray-300" title={r.studyDescription}>
                      {r.studyDescription || '—'}
                    </td>
                    <td className="whitespace-nowrap px-2 py-[3px] text-[#e8dd9a]">{r.modalities.join(',')}</td>
                    <td className="whitespace-nowrap px-2 py-[3px] text-gray-400">
                      {r.seriesCount || '?'}/{r.instanceCount || '?'}
                    </td>
                    <td className="max-w-[170px] truncate px-2 py-[3px] font-mono text-[10.5px] text-[#9cc4ff]" title={r.studyUid}>
                      {r.studyUid}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="flex justify-between text-[10.5px] text-gray-500">
          <span>
            QIDO-RS <code>GET /studies</code> · retrieve <code>GET /studies/&#123;uid&#125;/metadata</code> + WADO-RS instances
          </span>
          <span className="flex items-center gap-1">
            <Send size={11} /> Send is available from the study panel and the toolbar (STOW-RS)
            <X size={11} />
          </span>
        </div>
      </div>
    </Dialog>
  );
}
