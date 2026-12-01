export interface WLPreset {
  id: string;
  name: string;
  wc?: number;
  ww?: number;
  /** special behaviour */
  kind?: 'default' | 'full' | 'auto';
  key?: string;
  ct?: boolean;
}

export const WL_PRESETS: WLPreset[] = [
  { id: 'default', name: 'Default (DICOM)', kind: 'default', key: '0' },
  { id: 'full', name: 'Full dynamic range', kind: 'full', key: '1' },
  { id: 'auto', name: 'Auto (histogram)', kind: 'auto', key: '2' },
  { id: 'abdomen', name: 'CT Abdomen', wc: 60, ww: 400, ct: true, key: '3' },
  { id: 'angio', name: 'CT Angio', wc: 300, ww: 600, ct: true, key: '4' },
  { id: 'bone', name: 'CT Bone', wc: 300, ww: 1500, ct: true, key: '5' },
  { id: 'brain', name: 'CT Brain', wc: 40, ww: 80, ct: true, key: '6' },
  { id: 'lung', name: 'CT Chest / Lung', wc: -600, ww: 1500, ct: true, key: '7' },
  { id: 'mediastinum', name: 'CT Mediastinum', wc: 50, ww: 350, ct: true, key: '8' },
  { id: 'liver', name: 'CT Liver', wc: 80, ww: 150, ct: true, key: '9' },
  { id: 'spine', name: 'CT Spine (soft tissue)', wc: 50, ww: 400, ct: true },
  { id: 'sinus', name: 'CT Paranasal sinuses', wc: 100, ww: 1000, ct: true },
];
