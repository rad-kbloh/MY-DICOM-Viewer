/** Colour lookup tables (256 entries) packed as little-endian RGBA uint32. */

type Stop = [number, number, number, number]; // pos 0..1, r, g, b

function ramp(stops: Stop[]): Uint8Array {
  const out = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let a = stops[0];
    let b = stops[stops.length - 1];
    for (let s = 0; s < stops.length - 1; s++) {
      if (t >= stops[s][0] && t <= stops[s + 1][0]) {
        a = stops[s];
        b = stops[s + 1];
        break;
      }
    }
    const u = b[0] === a[0] ? 0 : (t - a[0]) / (b[0] - a[0]);
    out[i * 3] = Math.round(a[1] + (b[1] - a[1]) * u);
    out[i * 3 + 1] = Math.round(a[2] + (b[2] - a[2]) * u);
    out[i * 3 + 2] = Math.round(a[3] + (b[3] - a[3]) * u);
  }
  return out;
}

function hsv(h: number, s: number, v: number): [number, number, number] {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  const m = i % 6;
  const rgb = [
    [v, t, p],
    [q, v, p],
    [p, v, t],
    [p, q, v],
    [t, p, v],
    [v, p, q],
  ][m];
  return [rgb[0] * 255, rgb[1] * 255, rgb[2] * 255];
}

const defs: Record<string, () => Uint8Array> = {
  gray: () =>
    ramp([
      [0, 0, 0, 0],
      [1, 255, 255, 255],
    ]),
  hotiron: () =>
    ramp([
      [0, 0, 0, 0],
      [0.33, 255, 0, 0],
      [0.66, 255, 255, 0],
      [1, 255, 255, 255],
    ]),
  hotmetalblue: () =>
    ramp([
      [0, 0, 0, 0],
      [0.15, 0, 0, 100],
      [0.4, 150, 0, 160],
      [0.6, 255, 60, 20],
      [0.8, 255, 200, 40],
      [1, 255, 255, 255],
    ]),
  bone: () =>
    ramp([
      [0, 0, 0, 0],
      [0.375, 84, 84, 116],
      [0.75, 167, 199, 199],
      [1, 255, 255, 255],
    ]),
  pet: () =>
    ramp([
      [0, 0, 0, 0],
      [0.15, 40, 0, 110],
      [0.3, 0, 60, 220],
      [0.45, 0, 200, 200],
      [0.6, 40, 220, 40],
      [0.75, 240, 240, 0],
      [0.9, 255, 110, 0],
      [1, 255, 0, 0],
    ]),
  // PET/SPECT with SUV: deep violet through hot red, tuned so SUV 2-3 reads as
  // clearly "hot" without saturating (the 3mensio / syngo.via default look)
  suv: () =>
    ramp([
      [0, 0, 0, 0],
      [0.06, 20, 0, 90],
      [0.16, 40, 0, 190],
      [0.3, 0, 90, 240],
      [0.44, 0, 200, 210],
      [0.56, 60, 220, 70],
      [0.7, 235, 235, 0],
      [0.84, 255, 120, 0],
      [1, 240, 0, 0],
    ]),
  jet: () =>
    ramp([
      [0, 0, 0, 143],
      [0.125, 0, 0, 255],
      [0.375, 0, 255, 255],
      [0.625, 255, 255, 0],
      [0.875, 255, 0, 0],
      [1, 128, 0, 0],
    ]),
  rainbow: () => {
    const out = new Uint8Array(768);
    for (let i = 0; i < 256; i++) {
      const [r, g, b] = hsv((1 - i / 255) * 0.75, 1, i < 3 ? i / 3 : 1);
      out[i * 3] = r;
      out[i * 3 + 1] = g;
      out[i * 3 + 2] = b;
    }
    return out;
  },
  coolwarm: () =>
    ramp([
      [0, 59, 76, 192],
      [0.5, 221, 221, 221],
      [1, 180, 4, 38],
    ]),
};

export const PALETTE_NAMES: { id: string; label: string }[] = [
  { id: 'gray', label: 'Grayscale' },
  { id: 'hotiron', label: 'Hot Iron' },
  { id: 'hotmetalblue', label: 'Hot Metal Blue' },
  { id: 'bone', label: 'Bone' },
  { id: 'suv', label: 'PET · SUV' },
  { id: 'pet', label: 'PET' },
  { id: 'jet', label: 'Jet' },
  { id: 'rainbow', label: 'Rainbow' },
  { id: 'coolwarm', label: 'Cool / Warm' },
];

const cache = new Map<string, Uint8Array>();
const cache32 = new Map<string, Uint32Array>();

export function getPaletteRGB(name: string): Uint8Array {
  let p = cache.get(name);
  if (!p) {
    p = (defs[name] ?? defs.gray)();
    cache.set(name, p);
  }
  return p;
}

/** packed ABGR (little endian RGBA) palette, optionally inverted */
export function getPalette32(name: string, invert: boolean): Uint32Array {
  const key = name + (invert ? ':i' : '');
  let p = cache32.get(key);
  if (!p) {
    const rgb = getPaletteRGB(name);
    p = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      const j = invert ? 255 - i : i;
      p[i] = (255 << 24) | (rgb[j * 3 + 2] << 16) | (rgb[j * 3 + 1] << 8) | rgb[j * 3];
    }
    cache32.set(key, p);
  }
  return p;
}
