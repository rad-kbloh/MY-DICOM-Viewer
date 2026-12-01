import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { useStore } from '../state/store';
import { Btn, Dialog } from './ui';
import type { IdentityPatch } from '../dicom/identity';

const raw = (inst: { dataSet: { string: (t: string) => string | undefined } } | null, tag: string) => {
  try {
    return (inst?.dataSet.string(tag) ?? '').trim();
  } catch {
    return '';
  }
};
const toDateInput = (v: string) => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : '');

/** Is the tag present (and non-empty) in this study's files? */
const hasEl = (inst: { dataSet: { elements: Record<string, { length: number } | undefined> } } | null, tag: string) => {
  try {
    const el = inst?.dataSet.elements[tag];
    return !!el && el.length > 0;
  } catch {
    return false;
  }
};

export default function PatientDialog() {
  const close = () => useStore.getState().openDialog(null);
  const payload = useStore((s) => s.ui.dialogPayload);
  const studies = useStore((s) => s.studies);
  const study = studies.find((s) => s.uid === payload) ?? studies[0] ?? null;
  const inst = study?.series[0]?.images[0]?.inst ?? null;

  const [name, setName] = useState(() => raw(inst, 'x00100010'));
  const [pid, setPid] = useState(() => raw(inst, 'x00100020'));
  const [dob, setDob] = useState(() => toDateInput(raw(inst, 'x00100030')));
  const [sex, setSex] = useState(() => raw(inst, 'x00100040'));
  const [acc, setAcc] = useState(() => raw(inst, 'x00080050'));
  const [notes, setNotes] = useState<string[]>([]);

  if (!study || !inst) {
    return (
      <Dialog title="Edit patient identity" onClose={close} width={440} footer={<Btn onClick={close}>Close</Btn>}>
        <p className="text-gray-400">No study loaded.</p>
      </Dialog>
    );
  }

  const apply = () => {
    const patch: IdentityPatch = {};
    if (name !== raw(inst, 'x00100010')) patch.patientName = name;
    if (pid !== raw(inst, 'x00100020')) patch.patientId = pid;
    if (dob.replace(/-/g, '') !== raw(inst, 'x00100030')) patch.birthDate = dob.replace(/-/g, '');
    if (sex !== raw(inst, 'x00100040')) patch.sex = sex;
    if (acc !== raw(inst, 'x00080050')) patch.accession = acc;
    if (!Object.keys(patch).length) {
      setNotes(['Nothing changed']);
      return;
    }
    const r = useStore.getState().updateIdentity(study.uid, patch);
    setNotes(r.notes.length ? r.notes : ['Applied to every image of this study']);
    useStore.getState().toast(r.ok ? 'Patient identity updated in the loaded files' : 'No change could be applied', r.ok ? 'success' : 'error');
  };

  const field = 'h-[27px] w-full rounded-sm border border-[#4a5260] bg-[#1f2329] px-2 text-[13px] text-gray-100 outline-none focus:border-[#3d8bfd]';
  const label = 'text-[11.5px] text-gray-400';

  return (
    <Dialog
      title="Edit patient identity"
      onClose={close}
      width={480}
      footer={
        <>
          <Btn onClick={close}>Cancel</Btn>
          <Btn primary onClick={apply}>
            Apply to study
          </Btn>
        </>
      }
    >
      <div className="mb-3 rounded-sm border border-[#3c434e] bg-[#262b33] px-2.5 py-1.5 text-[11.5px] text-gray-400">
        <div className="truncate text-gray-200">{study.patientName || 'Anonymous'} · {study.patientId || 'no ID'}</div>
        <div>
          {study.date} · {study.series.length} series · {study.series.reduce((n, s) => n + s.images.length, 0)} image(s)
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        <label className={`${label} col-span-2`}>
          Patient's Name (DICOM PN — <code>family^given^middle^suffix</code>)
          <input className={field} value={name} onChange={(e) => setName(e.target.value)} disabled={!hasEl(inst, 'x00100010')} />
        </label>
        <label className={label}>
          Patient ID
          <input className={field} value={pid} onChange={(e) => setPid(e.target.value)} disabled={!hasEl(inst, 'x00100020')} />
        </label>
        <label className={label}>
          Accession number
          <input className={field} value={acc} onChange={(e) => setAcc(e.target.value)} disabled={!hasEl(inst, 'x00080050')} />
        </label>
        <label className={label}>
          Birth date
          <input type="date" className={field} value={dob} onChange={(e) => setDob(e.target.value)} disabled={!hasEl(inst, 'x00100030')} />
        </label>
        <label className={label}>
          Sex
          <select className={field} value={sex} onChange={(e) => setSex(e.target.value)} disabled={!hasEl(inst, 'x00100040')}>
            <option value="">(empty)</option>
            <option value="M">M — male</option>
            <option value="F">F — female</option>
            <option value="O">O — other</option>
          </select>
        </label>
      </div>

      <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-snug text-gray-500">
        <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-500" />
        Greyed-out fields are not present in these files. Only printable ASCII is written (DICOM default character set). Values are patched in place — Study/Series/SOP UIDs are not changed. Use Export or Send afterwards to write the modified files out.
      </p>

      {notes.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-[11.5px] text-amber-300/90">
          {notes.map((n, i) => (
            <li key={i}>• {n}</li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
