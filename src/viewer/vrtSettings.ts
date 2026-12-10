/** VRT options remembered between sessions (localStorage). */

export interface VrtSettings {
  /** global opacity multiplier of the transfer function */
  opacity: number;
  /** 'vr' = volume rendering, 'mip' = maximum intensity projection */
  mode: 'vr' | 'mip';
  /** parallel (orthographic) instead of perspective projection */
  ortho: boolean;
  shading: boolean;
  ambient: number;
  diffuse: number;
  specular: number;
  specPower: number;
  /** ray-marching samples across the volume diagonal */
  steps: number;
  background: string;
  /** rotate the volume with the cursor ("grab it") instead of orbiting the camera */
  invertMouse: boolean;
  /** smart bone segmentation: use an automatic histogram threshold */
  boneAuto: boolean;
  /** smart bone segmentation parameters */
  boneThreshold: number;
  boneEdge: number;
  boneMargin: number;
  boneMinSize: number;
  boneBridge: number;
  boneClose: number;
  boneVessel: number;
  boneSeal: number;
  /** fine-tuning brush options */
  boneBrushMode: 'add' | 'subtract';
  boneBrushSize: number;
  /** settings panel open */
  panel: boolean;
}

export const VRT_DEFAULTS: VrtSettings = {
  opacity: 1,
  mode: 'vr',
  ortho: false,
  shading: true,
  ambient: 0.3,
  diffuse: 0.8,
  specular: 0.2,
  specPower: 24,
  steps: 256,
  background: '#000000',
  invertMouse: true,
  boneAuto: true,
  boneThreshold: 300,
  boneEdge: 0.5,
  boneMargin: 2,
  boneMinSize: 100,
  boneBridge: 1.5,
  boneClose: 1,
  boneVessel: 2,
  boneSeal: 6,
  boneBrushMode: 'add',
  boneBrushSize: 4,
  panel: true,
};

const KEY = 'webdicom.vrt';

function defaults(): VrtSettings {
  return { ...VRT_DEFAULTS, panel: typeof window === 'undefined' || window.innerWidth >= 1024 };
}

export function loadVrtSettings(): VrtSettings {
  const out = defaults();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return out;
    const o = JSON.parse(raw) as Record<string, unknown>;
    const num = (k: keyof VrtSettings, lo: number, hi: number) => {
      const v = o[k];
      if (typeof v === 'number' && Number.isFinite(v)) (out[k] as number) = Math.min(hi, Math.max(lo, v));
    };
    const bool = (k: keyof VrtSettings) => {
      if (typeof o[k] === 'boolean') (out[k] as boolean) = o[k] as boolean;
    };
    num('opacity', 0.15, 3);
    num('ambient', 0, 1.5);
    num('diffuse', 0, 1.5);
    num('specular', 0, 1.5);
    num('specPower', 1, 128);
    num('steps', 64, 512);
    num('boneThreshold', 150, 3000);
    num('boneEdge', 0, 1);
    num('boneMargin', 0, 8);
    num('boneMinSize', 0, 2000);
    num('boneBridge', 0, 8);
    num('boneClose', 0, 8);
    num('boneVessel', 0, 8);
    num('boneSeal', 0, 12);
    num('boneBrushSize', 1, 10);
    bool('ortho');
    bool('shading');
    bool('invertMouse');
    bool('boneAuto');
    bool('panel');
    if (o.boneBrushMode === 'add' || o.boneBrushMode === 'subtract') out.boneBrushMode = o.boneBrushMode;
    if (o.mode === 'vr' || o.mode === 'mip') out.mode = o.mode;
    if (typeof o.background === 'string' && /^#[0-9a-f]{6}$/i.test(o.background)) out.background = o.background;
  } catch {
    /* unavailable storage or corrupt JSON — keep the defaults */
  }
  return out;
}

export function saveVrtSettings(s: VrtSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}
