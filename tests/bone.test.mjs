/**
 * Smart bone removal tests — run against the built single-file app:
 *   npm run build && node tests/bone.test.mjs
 *
 * playwright must be resolvable from this folder (npm i -D playwright) or pointed at by
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs  node tests/bone.test.mjs
 */
let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  const alt = process.env.PLAYWRIGHT_MODULE;
  if (!alt) {
    console.error('playwright not found — run `npm i -D playwright` or set PLAYWRIGHT_MODULE to its entry file.');
    process.exit(1);
  }
  ({ chromium } = await import(alt));
}

const APP_URL = process.env.APP_URL ?? new URL('../dist/index.html?debug', import.meta.url).href;
const failures = [];
const ck = (n, o, x = '') => {
  if (!o) failures.push(n);
  console.log((o ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
};
const P = '[data-vrt-panel]';
const setRange = async (label, value) => {
  const input = page.locator(`${P} [aria-label="${label}"]`).first();
  await input.evaluate((el, next) => {
    if (el.disabled) throw new Error(`${label} is disabled; check its automatic-mode setting first`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, String(next));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
};
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errs = [];
const track = (page, tag) => {
  page.on('pageerror', (e) => errs.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`${tag} console: ${m.text()}`);
  });
};
const clearStorage = () => {
  try {
    localStorage.clear();
  } catch {
    /* file:// */
  }
};

// ═════════════════════════════ desktop ═════════════════════════════
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await ctx.newPage();
track(page, 'desktop');
await page.addInitScript(clearStorage);
await page.goto(APP_URL);
await page.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 60000 });
await page.waitForTimeout(2000);

// ───────────────────────── A. the algorithm, on synthetic volumes ─────────────────────────
console.log('— algorithm (synthetic volume: vertebra with cortex + marrow, an aorta pressed against it, calcification, rib, table)');
const A = await page.evaluate(async () => {
  const { computeBoneMask, autoBoneThreshold } = window.__bone;
  const nx = 96, ny = 96, nz = 48, N = nx * ny * nz;
  const I = (i, j, k) => (k * ny + j) * nx + i;
  const f = new Float32Array(N).fill(40);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const r = Math.hypot(i - 30, j - 48);
    if (k >= 8 && k <= 39 && r <= 18) f[I(i, j, k)] = Math.min(18 - r, k - 8, 39 - k) < 3 ? 800 : 260; // vertebra: cortex 800 / marrow 260
    if (Math.hypot(i - 55, j - 48) <= 7) f[I(i, j, k)] = 380; // aorta, its wall touches the vertebra
    if (i >= 70 && i <= 90 && j >= 10 && j <= 16 && k >= 5 && k <= 42) f[I(i, j, k)] = 700; // rib bar
    if (j >= 85 && j <= 91 && i >= 5 && i <= 90) f[I(i, j, k)] = 300; // table
    if (i >= 62 && i <= 64 && j >= 47 && j <= 49 && k >= 23 && k <= 25) f[I(i, j, k)] = 1000; // calcification
  }
  const g = new Float32Array(N); // 3x3x3 box blur: partial volume
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let a = 0, c = 0;
    for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const ii = i + di, jj = j + dj, kk = k + dk;
      if (ii < 0 || jj < 0 || kk < 0 || ii >= nx || jj >= ny || kk >= nz) continue;
      a += f[I(ii, jj, kk)];
      c++;
    }
    g[I(i, j, k)] = a / c;
  }
  let rs = 7;
  const rnd = () => (rs = (rs * 1664525 + 1013904223) >>> 0) / 4294967296;
  const data = new Int16Array(N);
  let mn = 1e9, mx = -1e9;
  for (let i = 0; i < N; i++) {
    data[i] = Math.round(g[i] + (rnd() - 0.5) * 16);
    if (data[i] < mn) mn = data[i];
    if (data[i] > mx) mx = data[i];
  }
  const vol = { data, cols: nx, rows: ny, depth: nz, sx: 0.8, sy: 0.8, sz: 1, min: mn, max: mx };
  const regions = {
    marrow: (i, j, k) => k >= 14 && k <= 33 && Math.hypot(i - 30, j - 48) <= 10,
    cortex: (i, j, k) => k >= 12 && k <= 35 && Math.hypot(i - 30, j - 48) >= 16.5 && Math.hypot(i - 30, j - 48) <= 18,
    aortaCore: (i, j, k) => Math.hypot(i - 55, j - 48) <= 5,
    aortaAll: (i, j, k) => Math.hypot(i - 55, j - 48) <= 7 && i >= 52,
    calc: (i, j, k) => i >= 62 && i <= 64 && j >= 47 && j <= 49 && k >= 23 && k <= 25,
    rib: (i, j, k) => i >= 72 && i <= 88 && j >= 11 && j <= 15 && k >= 8 && k <= 40,
    table: (i, j, k) => j >= 86 && j <= 90 && i >= 8 && i <= 88,
    soft: (i, j, k) => data[I(i, j, k)] < 100,
  };
  const fr = (m) => {
    const o = {};
    for (const [name, pred] of Object.entries(regions)) {
      let n = 0, c = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (pred(i, j, k)) { n++; c += m[I(i, j, k)]; }
      o[name] = { n, removed: c, frac: n ? c / n : 0 };
    }
    return o;
  };
  const run = (params, v = vol, opts) => computeBoneMask(v, params, opts);
  const T = autoBoneThreshold(vol);
  const out = { T, N };
  const base = await run({ threshold: T, margin: 2, minSize: 100 });
  out.base = { info: base.info, fr: fr(base.mask), len: base.mask.length };
  let nA = 0, nB = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (regions.aortaCore(i, j, k)) { nA++; if (data[I(i, j, k)] >= 250) nB++; }
  out.naiveAorta = nB / nA; // what a plain "remove everything ≥ 250 HU" would do to the aorta
  const m0 = await run({ threshold: T, margin: 0, minSize: 100 });
  const m4 = await run({ threshold: T, margin: 4, minSize: 100 });
  const m8 = await run({ threshold: T, margin: 8, minSize: 100 });
  out.margin = { v0: m0.info.boneVoxels, v2: base.info.boneVoxels, v4: m4.info.boneVoxels, v8: m8.info.boneVoxels, aorta8: fr(m8.mask).aortaCore.frac, soft8: fr(m8.mask).soft.removed };
  out.big = fr((await run({ threshold: T, margin: 2, minSize: 5000 })).mask);
  out.zero = fr((await run({ threshold: T, margin: 2, minSize: 0 })).mask);
  const none = await run({ threshold: 2000, margin: 2, minSize: 100 });
  out.none = { voxels: none.info.boneVoxels, sum: none.mask.reduce((a, b) => a + b, 0), len: none.mask.length };
  const low = await run({ threshold: 350, margin: 2, minSize: 100 });
  out.low = fr(low.mask);
  const dec = await run({ threshold: T, margin: 2, minSize: 100 }, vol, { maxAnalysisVoxels: 100000 });
  out.dec = { step: dec.info.step, len: dec.mask.length, fr: fr(dec.mask) };
  out.sweep = {};
  for (const sz of [1, 2, 3, 4, 5, 8]) {
    const regs = [];
    const x = await run({ threshold: T, margin: 2, minSize: 100 }, { ...vol, sz }, { onRegion: (r) => regs.push({ size: r.size, ratio: r.ratio, marrow: r.marrow }) });
    const f = fr(x.mask);
    out.sweep[sz] = { aorta: f.aortaCore.frac, marrow: f.marrow.frac, rib: f.rib.frac, soft: f.soft.removed, regs };
  }
  let name = null;
  try {
    await run({ threshold: T, margin: 2, minSize: 100 }, vol, { isCancelled: () => true });
  } catch (e) {
    name = e.name;
  }
  out.cancel = name;
  const prog = [];
  await run({ threshold: T, margin: 2, minSize: 100 }, vol, { onProgress: (p) => prog.push(p) });
  out.prog = prog;
  out.ms = base.info.ms;
  return out;
});
console.log(`auto threshold ${A.T} HU · analysis ${A.base.info.ms.toFixed(0)} ms · parts: bone ${A.base.info.boneParts}, marrow ${A.base.info.marrowParts}, protected ${A.base.info.vesselParts}, small kept ${A.base.info.smallKept}`);
ck('the automatic threshold falls between the aorta (380) and the cortex / rib (700-800)', A.T > 390 && A.T < 790, `${A.T} HU`);
const b = A.base.fr;
ck('vertebral marrow (enclosed by cortex, 260 HU — below the threshold) is removed with the bone', b.marrow.frac >= 0.99, `${(100 * b.marrow.frac).toFixed(1)} %`);
ck('cortex and rib are removed', b.cortex.frac >= 0.97 && b.rib.frac >= 0.99, `cortex ${(100 * b.cortex.frac).toFixed(1)} %, rib ${(100 * b.rib.frac).toFixed(1)} %`);
ck('the aorta pressed against the vertebra is kept — lumen and wall', b.aortaCore.removed === 0 && b.aortaAll.frac <= 0.01, `core ${b.aortaCore.removed} voxels removed, whole ${(100 * b.aortaAll.frac).toFixed(2)} %`);
ck('a plain threshold at marrow level would have deleted that aorta', A.naiveAorta >= 0.99, `${(100 * A.naiveAorta).toFixed(0)} % of it is ≥ 250 HU`);
ck('an isolated calcification (17 mm³, 1000 HU) is kept', b.calc.removed === 0);
ck('the table (a thick bright slab that does not touch bone) is kept', b.table.removed === 0);
ck('soft tissue is never touched', b.soft.removed === 0, `${b.soft.n} voxels below 100 HU`);
ck('the mask has one byte per voxel', A.base.len === A.N);
console.log('margin:', JSON.stringify(A.margin));
ck('a margin removes the blurred edge of the bone (0 mm removes less than 2 mm)', A.margin.v0 < A.margin.v2, `${A.margin.v0} → ${A.margin.v2} voxels`);
ck('…and it saturates once the partial-volume shell is gone: it only travels through voxels ≥ 100 HU, so it can never eat soft tissue', A.margin.v8 >= A.margin.v2 && A.margin.v8 <= A.margin.v2 * 1.02 && A.margin.soft8 === 0, `2 mm ${A.margin.v2}, 8 mm ${A.margin.v8}, soft tissue removed ${A.margin.soft8}`);
ck('…and an 8 mm margin does not eat the protected aorta either', A.margin.aorta8 <= 0.02, `${(100 * A.margin.aorta8).toFixed(1)} %`);
ck('"Keep small" 5000 mm³ spares the rib bar (3400 mm³) but still removes the vertebra', A.big.rib.frac <= 0.01 && A.big.marrow.frac >= 0.99, `rib ${(100 * A.big.rib.frac).toFixed(1)} %`);
ck('"Keep small" 0 removes even the calcification', A.zero.calc.frac >= 0.9, `${(100 * A.zero.calc.frac).toFixed(0)} %`);
ck('a threshold above everything finds no bone and returns an empty mask', A.none.voxels === 0 && A.none.sum === 0 && A.none.len === A.N);
ck('too low a threshold (350) classes the 380 HU aorta as bone — which is why the slider exists', A.low.aortaCore.frac >= 0.9, `${(100 * A.low.aortaCore.frac).toFixed(0)} % removed`);
ck('a decimated analysis (large volumes) gives the same answer at full resolution', A.dec.step === 2 && A.dec.len === A.N && A.dec.fr.marrow.frac >= 0.9 && A.dec.fr.aortaCore.frac <= 0.05 && A.dec.fr.soft.removed === 0, `step ${A.dec.step}, marrow ${(100 * A.dec.fr.marrow.frac).toFixed(0)} %, aorta ${(100 * A.dec.fr.aortaCore.frac).toFixed(1)} %`);
const sweep = Object.entries(A.sweep);
console.log('slice thickness sweep (mm: aorta removed / marrow removed / vessel-region rays hitting bone / marrow-region rays hitting bone):');
for (const [sz, r] of sweep) {
  const vr = r.regs.filter((q) => !q.marrow).map((q) => q.ratio), mr = r.regs.filter((q) => q.marrow && q.size > 1000).map((q) => q.ratio);
  console.log(`  ${sz} mm: ${(100 * r.aorta).toFixed(1)} % / ${(100 * r.marrow).toFixed(0)} % / ≤ ${Math.max(0, ...vr).toFixed(2)} / ≥ ${Math.min(1, ...mr).toFixed(2)}`);
}
ck('the same separation holds for every slice thickness from 1 to 8 mm', sweep.every(([, r]) => r.aorta <= 0.02 && r.marrow >= 0.95 && r.rib >= 0.95 && r.soft === 0), sweep.map(([sz, r]) => `${sz}mm:${(100 * r.aorta).toFixed(0)}%`).join(' '));
ck('…with a wide safety margin: vessels score ≤ 0.45, marrow ≥ 0.85, the decision boundary is 0.6', sweep.every(([, r]) => r.regs.filter((q) => !q.marrow).every((q) => q.ratio <= 0.45) && r.regs.filter((q) => q.marrow && q.size > 1000).every((q) => q.ratio >= 0.85) && r.regs.some((q) => q.marrow && q.size > 1000)));
ck('the analysis can be cancelled', A.cancel === 'AbortError');
ck('progress is reported monotonically and ends at 100 %', A.prog.length >= 6 && A.prog.every((p, i) => i === 0 || p >= A.prog[i - 1]) && A.prog[A.prog.length - 1] === 1, A.prog.map((p) => p.toFixed(2)).join(' '));

// ───────────────────────── B. in the VRT workspace, on the demo phantom ─────────────────────────
console.log('— VRT workspace (demo CT phantom)');
const settle = (ms = 900) => page.waitForTimeout(ms);
await page.keyboard.down('Shift');
await page.keyboard.press('V');
await page.keyboard.up('Shift');
await page.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 60000 });
await settle(2500);
await page.locator('[aria-label="LUT menu"]').click();
await settle(300);
await page.locator('[data-preset="vascular-bone"]').click();
await settle(1500);

const BAR = 'button[aria-label="Bone removal"]';
const meas = () =>
  page.evaluate(() => {
    const c = document.querySelector('[data-vrt-canvas]');
    const t = document.createElement('canvas');
    t.width = c.width;
    t.height = c.height;
    const g = t.getContext('2d');
    g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, t.width, t.height).data;
    let hash = 0, red = 0, bone = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], gg = d[i + 1], bb = d[i + 2];
      if (d[i + 3] > 8) n++;
      if (d[i + 3] > 200) {
        if (r > 120 && gg < 110 && bb < 110 && r - gg > 60) red++;
        else if (r > 190 && gg > 165 && bb > 140) bone++;
      }
      hash = (hash * 31 + r + gg * 3 + bb * 7 + d[i + 3] * 13) >>> 0;
    }
    return { hash, red, bone, n, H: t.height };
  });
const statusNum = async () => {
  const t = await page.locator('[data-bone-status]').innerText();
  const m = /Removed ([\d,]+) voxels/.exec(t);
  return m ? +m[1].replace(/,/g, '') : null;
};
const hasBone = () => page.evaluate(() => window.__vrt.hasCut('Bone removal'));
const cutTotals = () => page.evaluate(() => ({ cuts: window.__vrt.cuts, labels: [...window.__vrt.cutLabels] }));

ck('the VRT bar has a "Remove bone" button', (await page.locator(BAR).count()) === 1 && (await page.locator(`${BAR} [data-bone-label]`).innerText()).trim() === 'Remove bone');
ck('the settings panel has a "Bone removal" section with threshold, margin and keep-small controls', (await page.locator(`${P} [aria-label="Remove bone"]`).count()) === 1 && (await page.locator(`${P} [aria-label="Bone threshold"], ${P} [aria-label="Bone margin"], ${P} [aria-label="Keep small objects"], ${P} [aria-label="Auto bone threshold"]`).count()) === 4);
ck('the automatic threshold is shown on the panel', /Auto threshold \(\d+ HU\)/.test(await page.locator(P).innerText()));
const autoShown = +(/Auto threshold \((\d+) HU\)/.exec(await page.locator(P).innerText())[1]);
ck('…and it is a sensible value for the phantom (above the 205 HU vessels, below the 260+ HU bone)', autoShown > 205 && autoShown < 320, `${autoShown} HU`);
const base = await meas();
console.log('before:', JSON.stringify({ red: base.red, bone: base.bone, px: base.n }));
ck('before: the ribs and spine render as bone-coloured volume', base.bone > 3000 && base.red > 3000, `${base.bone} bone px, ${base.red} red px`);

const t0 = Date.now();
await page.locator(BAR).click();
await page.waitForFunction(() => /Analysing/.test(document.querySelector('[data-bone-label]').innerText), null, { timeout: 8000 });
const busy = await page.evaluate(() => ({
  bar: document.querySelector('button[aria-label="Bone removal"]').disabled,
  panel: document.querySelector('[data-vrt-panel] [aria-label="Remove bone"]').disabled,
  overlay: /Removing bone… \d+ %/.test(document.querySelector('[data-vrt]').innerText),
  label: document.querySelector('[data-bone-label]').innerText.trim(),
}));
ck('the button shows progress while it works and cannot be pressed twice (bar and panel)', busy.bar && busy.panel && /^Analysing \d+ %$/.test(busy.label), JSON.stringify(busy));
ck('…with a progress label on the 3D view', busy.overlay);
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
const took = Date.now() - t0;
await settle(1500);
console.log(`analysis + render: ${took} ms`);
ck('bone removal completes in a few seconds', took < 15000, `${took} ms`);
ck('the button becomes "Restore bone" and is pressed', (await page.locator(`${BAR} [data-bone-label]`).innerText()).trim() === 'Restore bone' && (await page.locator(BAR).getAttribute('aria-pressed')) === 'true' && !(await page.locator(BAR).isDisabled()));
ck('the overlay says "Bone removed"', (await page.locator('[data-bone-overlay]').innerText()) === 'Bone removed');
const st = (await page.locator('[data-bone-status]').innerText()).replace(/\s+/g, ' ');
console.log('status:', st);
ck('the panel reports what was removed and what was protected', /Removed [\d,]+ voxels \(\d+\.\d %\)/.test(st) && /vessel \/ organ parts? protected/.test(st), st);
ck('it is recorded as one cut, without inflating the scissor-cut counter', JSON.stringify(await cutTotals()) === '{"cuts":1,"labels":["Bone removal"]}' && (await page.locator('[data-vrt-cuts]').count()) === 0);
const after = await meas();
console.log('after:', JSON.stringify({ red: after.red, bone: after.bone, px: after.n }));
ck('the bone-coloured volume is gone (≥ 90 % less)', after.bone <= base.bone * 0.1, `${base.bone} → ${after.bone}`);
// (the rib edges pass through red on this LUT, so some of the "before" red belonged to bone — the voxel checks below are the exact test)
ck('red vessel colour is still drawn in quantity (≥ 50 % of before)', after.red >= base.red * 0.5, `${base.red} → ${after.red} red px`);

// voxel-level truth on the phantom
const V = await page.evaluate(() => {
  const vol = window.__store.getState().vrt.volume, r = window.__vrt, d = vol.data;
  const { cols, rows, depth } = vol;
  const I = (i, j, k) => (k * rows + j) * cols + i;
  const col = (x) => Math.round((x + 200 - 0.390625) / 0.78125);
  const row = (y) => Math.round((y + 200 - 0.390625) / 0.78125);
  const o = { removedPct: 0 };
  let c = 0, hi = 0, hiC = 0, mid = 0, midC = 0, soft = 0, softC = 0;
  for (let k = 0; k < depth; k++) for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const v = d[I(i, j, k)], cut = r.cutIdAt(i, j, k) > 0;
    if (cut) c++;
    if (v >= 400) { hi++; if (cut) hiC++; }
    if (v >= 250 && v < 340 && Math.abs(i - 255) < 14 && Math.abs(j - row(70)) < 12) { mid++; if (cut) midC++; }
    if (v >= 20 && v <= 80) { soft++; if (cut) softC++; }
  }
  o.removedPct = 100 * c / d.length;
  o.ribs = { n: hi, removed: hiC };
  o.spine = { n: mid, removed: midC };
  o.soft = { n: soft, removed: softC };
  const line = (x, y, k0, k1, minHU, rad = 0) => {
    let n = 0, kept = 0;
    for (let k = k0; k <= k1; k++) {
      const i = col(x), j = row(y);
      if (d[I(i, j, k)] >= minHU) { n++; if (!r.cutIdAt(i, j, k)) kept++; }
    }
    return { n, kept };
  };
  o.aorta = line(34, 58, 1, 55, 150);
  o.ivc = line(-20, 48, 1, 15, 110); // 1 mm from the vertebral body
  o.svc = line(-29, -17, 22, 50, 130);
  o.lv = line(40, -30, 14, 25, 150);
  o.rv = line(2, -58, 15, 26, 140);
  o.table = line(0, 120, 0, 40, 150);
  return o;
});
console.log('phantom truth:', JSON.stringify(V));
ck('every rib / clavicle voxel (≥ 400 HU) is removed', V.ribs.n > 20000 && V.ribs.removed === V.ribs.n, `${V.ribs.removed} / ${V.ribs.n}`);
ck('the vertebral bodies are removed', V.spine.n > 5000 && V.spine.removed / V.spine.n >= 0.99, `${V.spine.removed} / ${V.spine.n}`);
ck('soft tissue (20-80 HU, 2.8 M voxels) is untouched', V.soft.n > 1_000_000 && V.soft.removed === 0);
ck('the descending aorta is fully preserved', V.aorta.n >= 30 && V.aorta.kept === V.aorta.n, `${V.aorta.kept} / ${V.aorta.n}`);
ck('the IVC, only 1 mm from the vertebral body, is fully preserved', V.ivc.n >= 8 && V.ivc.kept === V.ivc.n, `${V.ivc.kept} / ${V.ivc.n}`);
ck('the SVC and the heart chambers are preserved', V.svc.n >= 15 && V.svc.kept === V.svc.n && V.lv.kept === V.lv.n && V.rv.kept === V.rv.n && V.lv.n + V.rv.n >= 4, `svc ${V.svc.kept}/${V.svc.n}, lv ${V.lv.kept}/${V.lv.n}, rv ${V.rv.kept}/${V.rv.n}`);
ck('the table is not bone and stays', V.table.n >= 20 && V.table.kept === V.table.n, `${V.table.kept} / ${V.table.n}`);
ck('only about 1.5 % of the volume was removed', V.removedPct > 0.8 && V.removedPct < 3, `${V.removedPct.toFixed(2)} %`);
await page.screenshot({ path: '/tmp/bone_after.png' });

// restore / undo / reset
await page.locator(BAR).click();
await settle(1200);
ck('"Restore bone" brings the bone back — the image is bit-for-bit the original', (await meas()).hash === base.hash && (await hasBone()) === 0 && (await page.locator('[data-bone-overlay]').count()) === 0);
ck('…and the button reads "Remove bone" again', (await page.locator(`${BAR} [data-bone-label]`).innerText()).trim() === 'Remove bone' && (await page.locator(BAR).getAttribute('aria-pressed')) === 'false');
await page.locator(`${P} [aria-label="Remove bone"]`).click();
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
await settle(1200);
ck('the panel button removes it too', (await hasBone()) === 1);
await page.locator('[data-vrt] [aria-label="Undo cut"]').click();
await settle(1100);
ck('Undo takes the bone removal back (it is the last cut) and resets the button', (await hasBone()) === 0 && (await meas()).hash === base.hash && (await page.locator(`${BAR} [data-bone-label]`).innerText()).trim() === 'Remove bone');
await page.locator(BAR).click();
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
await settle(1000);
await page.locator('[data-vrt] [aria-label="Reset cuts"]').click();
await settle(1100);
ck('Reset cuts clears it as well', (await hasBone()) === 0 && (await meas()).hash === base.hash && (await page.locator(`${BAR}`).getAttribute('aria-pressed')) === 'false');

// bone removal + scissors
await page.locator(BAR).click();
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
await settle(1000);
await page.locator('[data-vrt] [aria-label="Scissor tool"]').click();
await page.locator('[data-vrt] [aria-label="Rect"]').click();
await page.locator('[data-vrt] [aria-label="Cut inside"]').click();
await settle(300);
const R = await page.evaluate(() => { const r = document.querySelector('[data-vrt-canvas]').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
await page.mouse.move(R.x + R.w * 0.45, R.y + R.h * 0.25);
await page.mouse.down();
await page.mouse.move(R.x + R.w * 0.55, R.y + R.h * 0.35, { steps: 5 });
await page.mouse.move(R.x + R.w * 0.60, R.y + R.h * 0.45, { steps: 5 });
await page.mouse.up();
await settle(1500);
let tot = await cutTotals();
ck('a scissor cut can be made on top of the bone removal', tot.cuts === 2 && JSON.stringify(tot.labels) === '["Bone removal","Scissor"]');
ck('the scissor-cut chip counts only the scissor cut', (await page.locator('[data-vrt-cuts="1"]').count()) === 1);
const withBoth = await meas();
await page.locator(BAR).click();
await settle(1300);
tot = await cutTotals();
ck('"Restore bone" takes the bone back from the MIDDLE of the stack and keeps the scissor cut', tot.cuts === 1 && JSON.stringify(tot.labels) === '["Scissor"]' && (await hasBone()) === 0, JSON.stringify(tot));
const ribsBack = await page.evaluate(() => {
  const vol = window.__store.getState().vrt.volume, r = window.__vrt, d = vol.data;
  let n = 0, cut = 0;
  for (let k = 0; k < vol.depth; k++) for (let j = 0; j < vol.rows; j++) for (let i = 0; i < vol.cols; i++) if (d[(k * vol.rows + j) * vol.cols + i] >= 400) { n++; if (r.cutIdAt(i, j, k)) cut++; }
  return { n, cut };
});
ck('…so the ribs are visible again (only the small scissor region is still cut)', ribsBack.cut < ribsBack.n * 0.1, `${ribsBack.cut} / ${ribsBack.n} still cut`);
ck('…and the picture changed accordingly', (await meas()).hash !== withBoth.hash);
await page.locator('[data-vrt] [aria-label="Reset cuts"]').click();
await settle(900);
await page.locator('[data-vrt] [aria-label="Rotate tool"]').click();
ck('everything is back to the original after resetting', (await meas()).hash === base.hash);

// live re-apply when a setting changes
await page.locator(BAR).click();
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
await settle(1200);
const v2 = await statusNum();
await page.locator(`${P} [aria-label="Bone margin"]`).scrollIntoViewIfNeeded();
await setRange('Bone margin', 6);
await page.waitForFunction((prev) => { const m = /Removed ([\d,]+) voxels/.exec(document.querySelector('[data-bone-status]').innerText); return !!m && +m[1].replace(/,/g, '') !== prev; }, v2, { timeout: 30000 });
await settle(1000);
const v6 = await statusNum();
ck('raising the margin re-applies the removal automatically and removes more', v6 > v2 && (await cutTotals()).cuts === 1, `${v2} → ${v6} voxels`);
await setRange('Bone margin', 2);
await page.waitForFunction((prev) => { const m = /Removed ([\d,]+) voxels/.exec(document.querySelector('[data-bone-status]').innerText); return !!m && +m[1].replace(/,/g, '') === prev; }, v2, { timeout: 30000 });
ck('…and lowering it back reproduces the original result exactly', (await statusNum()) === v2 && (await cutTotals()).cuts === 1);
await settle(800);

// threshold behaviour
await page.locator(`${P} [aria-label="Bone threshold"]`).scrollIntoViewIfNeeded();
await page.locator(`${P} [aria-label="Auto bone threshold"]`).uncheck();
await setRange('Bone threshold', 350);
await page.waitForFunction((prev) => { const m = /Removed ([\d,]+) voxels/.exec(document.querySelector('[data-bone-status]').innerText); return !!m && +m[1].replace(/,/g, '') !== prev; }, v2, { timeout: 30000 });
await settle(1000);
const v350 = await statusNum();
const sp350 = await page.evaluate(() => {
  const vol = window.__store.getState().vrt.volume, r = window.__vrt, d = vol.data;
  const row = Math.round((70 + 200 - 0.390625) / 0.78125);
  let n = 0, c = 0, ribs = 0, ribsC = 0;
  for (let k = 0; k < vol.depth; k++) for (let j = 0; j < vol.rows; j++) for (let i = 0; i < vol.cols; i++) {
    const v = d[(k * vol.rows + j) * vol.cols + i];
    if (v >= 250 && v < 340 && Math.abs(i - 255) < 14 && Math.abs(j - row) < 12) { n++; if (r.cutIdAt(i, j, k)) c++; }
    if (v >= 400) { ribs++; if (r.cutIdAt(i, j, k)) ribsC++; }
  }
  return { n, c, ribs, ribsC };
});
ck('dragging the threshold turns automatic off and re-applies', (await page.locator(`${P} [aria-label="Auto bone threshold"]`).isChecked()) === false && v350 < v2, `${v2} → ${v350} voxels at 350 HU`);
ck('at 350 HU the cortical ribs still go, but the vertebrae (300 HU, no cortex above the threshold) are left — "lower it if bone is left behind"', sp350.ribsC / sp350.ribs >= 0.95 && sp350.c / sp350.n <= 0.1, `ribs ${sp350.ribsC}/${sp350.ribs}, spine ${sp350.c}/${sp350.n}`);
await setRange('Bone threshold', 600);
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') === 0, null, { timeout: 30000 });
await settle(1000);
const emptyThresholdState = await page.evaluate(() => ({
  cut: window.__vrt.hasCut('Bone removal'),
  pressed: document.querySelector('button[aria-label="Bone removal"]').getAttribute('aria-pressed'),
  label: document.querySelector('[data-bone-label]').innerText.trim(),
  status: document.querySelector('[data-bone-status]').innerText,
}));
ck('a threshold above all bone removes the named cut and switches the control off', emptyThresholdState.cut === 0 && emptyThresholdState.pressed === 'false' && emptyThresholdState.label === 'Remove bone' && /0 voxels/.test(emptyThresholdState.status), JSON.stringify(emptyThresholdState));
await page.locator(`${P} [aria-label="Auto bone threshold"]`).check();
await settle(500);
ck('ticking "Auto" again returns to the histogram value', (await page.locator(`${P} [aria-label="Bone threshold"]`).inputValue()) === String(autoShown));

// MIP, other LUTs
await page.locator(BAR).click();
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
await settle(1000);
await page.locator(`${P} [aria-label="Mode: MIP"]`).click();
await settle(1500);
const mipBone = await meas();
await page.locator(BAR).click();
await settle(1300);
const mipFull = await meas();
ck('it works in MIP mode too (the projection changes when the bone is restored)', mipBone.hash !== mipFull.hash && mipBone.n > 1000);
await page.locator(`${P} [aria-label="Mode: Volume rendering"]`).click();
await settle(1300);
ck('…and returning to volume rendering gives the original picture', (await meas()).hash === base.hash);

// persistence of the settings
await page.locator(`${P} [aria-label="Bone margin"]`).scrollIntoViewIfNeeded();
await setRange('Bone margin', 4);
await setRange('Keep small objects', 250);
await page.locator(`${P} [aria-label="Auto bone threshold"]`).uncheck();
await setRange('Bone threshold', 280);
await settle(700);
const page2 = await ctx.newPage();
track(page2, 'page2');
await page2.goto(APP_URL);
await page2.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 60000 });
await page2.waitForTimeout(1500);
await page2.keyboard.down('Shift');
await page2.keyboard.press('V');
await page2.keyboard.up('Shift');
await page2.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 60000 });
await page2.waitForTimeout(1500);
const saved = await page2.evaluate(() => ({
  margin: document.querySelector('[data-vrt-panel] [aria-label="Bone margin"]').value,
  keep: document.querySelector('[data-vrt-panel] [aria-label="Keep small objects"]').value,
  thr: document.querySelector('[data-vrt-panel] [aria-label="Bone threshold"]').value,
  auto: document.querySelector('[data-vrt-panel] [aria-label="Auto bone threshold"]').checked,
  onAtStart: window.__vrt.hasCut('Bone removal'),
}));
ck('the bone settings are remembered in the next session — but the removal itself is not applied automatically', saved.margin === '4' && saved.keep === '250' && saved.thr === '280' && saved.auto === false && saved.onAtStart === 0, JSON.stringify(saved));
await page2.close();
await page.locator(`${P} [aria-label="Reset rendering settings"]`).click();
await settle(1500);
const defs = await page.evaluate(() => ({
  margin: document.querySelector('[data-vrt-panel] [aria-label="Bone margin"]').value,
  keep: document.querySelector('[data-vrt-panel] [aria-label="Keep small objects"]').value,
  auto: document.querySelector('[data-vrt-panel] [aria-label="Auto bone threshold"]').checked,
}));
ck('"Reset rendering settings" restores the bone settings (2 mm, 100 mm³, auto)', defs.margin === '2' && defs.keep === '100' && defs.auto === true, JSON.stringify(defs));

// leaving and re-entering VRT
await page.locator(BAR).click();
await page.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 60000 });
await settle(800);
await page.locator('[data-vrt] [aria-label="Exit VRT"]').click();
await settle(600);
await page.keyboard.down('Shift');
await page.keyboard.press('V');
await page.keyboard.up('Shift');
await page.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 60000 });
await settle(1800);
ck('re-entering VRT starts with the bone back (a new renderer) and the button reset', (await hasBone()) === 0 && (await page.locator(`${BAR} [data-bone-label]`).innerText()).trim() === 'Remove bone' && (await page.locator('[data-bone-overlay]').count()) === 0);

// a non-CT series
await page.locator('[data-vrt] [aria-label="Exit VRT"]').click();
await settle(500);
await page.evaluate(() => { const s = window.__store.getState(); const pet = s.studies.flatMap((st) => st.series).find((se) => se.modality === 'PT'); s.assignSeries('v0', pet.uid); });
await settle(600);
await page.keyboard.down('Shift');
await page.keyboard.press('V');
await page.keyboard.up('Shift');
await page.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 60000 });
await settle(1800);
ck('for a PET series (no Hounsfield units) bone removal is disabled and explains why', (await page.locator(BAR).isDisabled()) && (await page.locator(`${P} [aria-label="Remove bone"]`).isDisabled()) && /needs a CT series/.test(await page.locator('[data-bone-status]').innerText()));
ck('…including its sliders', await page.locator(`${P} [aria-label="Bone margin"]`).isDisabled());
await page.locator('[data-vrt] [aria-label="Exit VRT"]').click();
await settle(400);

// other workspaces unaffected
await page.evaluate(() => { const s = window.__store.getState(); const ct = s.studies.flatMap((st) => st.series).find((se) => se.modality === 'CT' && se.images.length === 57); s.assignSeries('v0', ct.uid); });
await settle(500);
await page.keyboard.press('m');
await page.waitForFunction(() => window.__store.getState().mpr?.status === 'ready', null, { timeout: 30000 });
await settle(700);
ck('MPR opens with its three planes and curved pane (the shared volume is never modified)', (await page.locator('[data-mpr-plane], [data-curved-mpr]').count()) === 4 && (await page.locator('[data-curved-mpr]').count()) === 1);
const untouched = await page.evaluate(() => {
  const v = window.__store.getState().mpr.volume, d = v.data;
  let ribs = 0;
  for (let i = 0; i < d.length; i += 7) if (d[i] >= 400) ribs++;
  return ribs;
});
ck('…and the bone is still in the MPR volume', untouched > 2000, `${untouched} sampled bone voxels`);
await page.keyboard.press('m');
await settle(400);

// ═════════════════════════════ phone ═════════════════════════════
console.log('— phone');
const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const ph = await pctx.newPage();
track(ph, 'phone');
await ph.addInitScript(clearStorage);
await ph.goto(APP_URL);
await ph.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 90000 });
await ph.waitForTimeout(2500);
await ph.locator('[data-cluster="3D · Compare"] button[aria-label="Expand 3D · Compare"]').tap();
await ph.waitForTimeout(300);
await ph.locator('[data-cluster="3D · Compare"] button[aria-label="VRT"]').tap();
await ph.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 90000 });
await ph.waitForTimeout(2500);
const barBtn = await ph.evaluate(() => { const b = document.querySelector('button[aria-label="Bone removal"]'); const r = b.getBoundingClientRect(); return { h: Math.round(r.height), inside: r.right <= window.innerWidth + 1 && r.left >= 0 }; });
ck('the Remove bone button is finger sized and on screen on a phone', barBtn.h >= 38 && barBtn.inside, JSON.stringify(barBtn));
await ph.locator('[data-vrt] [aria-label="Toggle VRT settings"]').tap();
await ph.waitForTimeout(700);
await ph.locator(`${P} [aria-label="Bone margin"]`).scrollIntoViewIfNeeded();
const sec = await ph.evaluate(() => {
  const el = document.querySelector('[data-vrt-panel]');
  const ctl = [...el.querySelectorAll('[aria-label="Remove bone"], [aria-label="Bone threshold"], [aria-label="Bone margin"], [aria-label="Keep small objects"]')];
  return { sizes: ctl.map((c) => Math.round(c.getBoundingClientRect().height)), docW: document.documentElement.scrollWidth };
});
ck('the panel controls are finger sized and nothing overflows', Math.min(...sec.sizes) >= 26 && sec.docW <= 390 && sec.sizes.length === 4, JSON.stringify(sec));
await ph.locator(`${P} [aria-label="Close VRT settings"]`).tap();
await ph.waitForTimeout(500);
await ph.locator('button[aria-label="Bone removal"]').tap();
await ph.waitForFunction(() => window.__vrt.hasCut('Bone removal') > 0, null, { timeout: 90000 });
await ph.waitForTimeout(1200);
ck('one tap removes the bone on a phone', (await ph.evaluate(() => window.__vrt.hasCut('Bone removal'))) === 1 && /Restore bone/.test(await ph.locator('[data-bone-label]').innerText()));
await ph.locator('button[aria-label="Bone removal"]').tap();
await ph.waitForTimeout(1200);
ck('and a second tap restores it', (await ph.evaluate(() => window.__vrt.hasCut('Bone removal'))) === 0);
const overflow = await ph.evaluate(() => document.documentElement.scrollWidth);
ck('no horizontal overflow on the phone', overflow <= 390, `${overflow} px`);

console.log(errs.length ? '\nERRORS:\n' + errs.slice(0, 10).join('\n') : '\nno console errors');
await browser.close();
if (failures.length) {
  console.error(`\n${failures.length} browser check(s) failed:\n${failures.map((name) => `- ${name}`).join('\n')}`);
  process.exitCode = 1;
}
