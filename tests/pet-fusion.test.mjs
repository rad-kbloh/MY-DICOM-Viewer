/**
 * PET-CT fusion tests — run against the built single-file app:
 *   npm run build && node tests/pet-fusion.test.mjs
 *
 * playwright must be resolvable from this folder (npm i -D playwright) or pointed at by
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs  node tests/pet-fusion.test.mjs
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
const ck = (n, o, x = '') => console.log((o ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
let fails = 0;
const check = (n, o, x = '') => {
  ck(n, o, x);
  if (!o) fails++;
};

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errs = [];
const track = (page, tag) => {
  page.on('pageerror', (e) => errs.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`${tag} console: ${m.text()}`);
  });
};

const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await ctx.newPage();
track(page, 'desktop');
await page.addInitScript(() => {
  try {
    localStorage.clear();
  } catch {
    /* file:// */
  }
});
await page.goto(APP_URL);
await page.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 90000 });
await page.waitForTimeout(2500);

const st = () => page.evaluate(() => {
  const s = window.__store.getState();
  return {
    studies: s.studies.map((x) => ({ uid: x.uid, series: x.series.map((y) => ({ uid: y.uid, modality: y.modality, description: y.description, n: y.images.length })) })),
    vp: s.viewports[s.activeId],
    activeId: s.activeId,
  };
});
const settle = (ms = 600) => page.waitForTimeout(ms);

const s0 = await st();
const all = s0.studies.flatMap((x) => x.series);
const pet = all.find((x) => x.modality === 'PT');
const spect = all.find((x) => x.modality === 'NM');
const ct = all.find((x) => x.modality === 'CT' && x.n > 40);

console.log('\n— demo study');
check('sample study has a PET series', !!pet, pet?.description);
check('sample study has a SPECT series', !!spect, spect?.description);
check('sample study has a CT series', !!ct, ct?.description);

// ─────────────── detection ───────────────
console.log('\n— automatic detection');
const det = await page.evaluate(() => {
  const s = window.__store.getState();
  const out = {};
  for (const st of s.studies) for (const se of st.series) {
    const q = window.__nuclear.seriesQuant(se);
    out[se.modality + ':' + (se.description || '')] = {
      kind: q.info.kind,
      unit: q.info.unit,
      needsSuv: q.needsSuv,
      display: window.__nuclear.quantUnit(q),
      factor: q.suv ? q.suv.factor : null,
      source: q.suv ? q.suv.source : null,
    };
  }
  return out;
});
console.log(JSON.stringify(det, null, 1).replace(/\n\s*/g, ' '));
const petDet = Object.entries(det).find(([k]) => k.startsWith('PT:'));
const specDet = Object.entries(det).find(([k]) => k.startsWith('NM:'));
const ctDet = Object.entries(det).find(([k]) => k.startsWith('CT:'));
check('PT is detected as PET', petDet?.[1].kind === 'PT', JSON.stringify(petDet?.[1]));
check('PT has a computed SUV factor', petDet?.[1].source === 'computed' && petDet[1].needsSuv, String(petDet?.[1].factor));
check('PT display unit is SUVbw', petDet?.[1].display === 'SUVbw', petDet?.[1].display);
check('NM is detected as SPECT', specDet?.[1].kind === 'NM');
check('SPECT is not quantitative', specDet?.[1].needsSuv === false, specDet?.[1].unit);
check('CT is not nuclear medicine', ctDet?.[1].kind === '', ctDet?.[1].kind);

// ─────────────── fusion + colour scale ───────────────
console.log('\n— fusion and the colour scale');
await page.evaluate((uid) => {
  const s = window.__store.getState();
  s.assignSeries(s.activeId, uid);
}, ct.uid);
await settle(1200);
await page.evaluate((uid) => {
  const s = window.__store.getState();
  s.setFusion(s.activeId, { seriesUid: uid, palette: 'hotiron', opacity: 0.6, wc: 2.5, ww: 5 });
}, pet.uid);
await settle(1800);

const fusion = await page.evaluate(() => {
  const s = window.__store.getState();
  return { cfg: s.viewports[s.activeId].fusion, scale: s.viewports[s.activeId].fusionScale };
});
check('fusion is active with the PET series', !!fusion.cfg);
check('overlay opens at the SUV 2.5 / 5 window', fusion.cfg.wc === 2.5 && fusion.cfg.ww === 5, `${fusion.cfg?.wc}/${fusion.cfg?.ww}`);

// the bar is drawn into the viewport canvas (under the labels), so probe the
// published window it renders and the geometry it reports
const bar = await page.evaluate(() => {
  const ow = window.__fusion && window.__fusion.getOverlayWL ? window.__fusion.getOverlayWL(window.__store.getState().activeId) : null;
  return ow ? { unit: ow.unit, lo: ow.lo, hi: ow.hi, absolute: ow.absolute } : null;
});
check('the colour scale is published for the canvas', !!bar, JSON.stringify(bar));
check('…labelled in SUV', bar?.unit === 'SUVbw', bar?.unit);
check('…spanning the overlay window', Math.abs(bar?.lo - 0) < 1e-9 && Math.abs(bar?.hi - 5) < 1e-9, `${bar?.lo}..${bar?.hi}`);
check('…and marked absolute', bar?.absolute === true);

// the bar must have painted pixels (ramp) and the viewport must show the colour wash
// the ramp must be visible in the viewport canvas, in the left gutter only, and must
// be materially shorter than the viewport (it matches the millimetre ruler's height)
const painted = await page.evaluate(() => {
  const el = [...document.querySelectorAll('main canvas')].find((c) => !c.className.includes('pointer-events-none'));
  if (!el) return { ok: false };
  const g = el.getContext('2d');
  const W = el.width, H = el.height;
  const d = g.getImageData(0, 0, Math.min(80, W), H).data;
  // count saturated (coloured) pixels per row in the left gutter
  let rows = 0, coloured = 0;
  const strip = Math.min(24, W);
  for (let y = 0; y < H; y++) {
    let hit = 0;
    for (let x = 0; x < strip; x++) {
      const i = (y * W + x) * 4;
      if (Math.abs(d[i] - d[i + 2]) > 40) hit++;
    }
    if (hit >= 4) rows++;
    coloured += hit;
  }
  return { ok: true, rows, coloured, H };
});
check('the canvas shows a coloured ramp in the left gutter', painted.ok && painted.coloured > 100, `${painted.coloured} coloured px`);
check('…and it is shorter than the viewport (matches the ruler)', painted.rows > 0 && painted.rows < painted.H * 0.62, `${painted.rows} of ${painted.H} px`);

// ─────────────── window/level link ───────────────
console.log('\n— WC / WW link from the PET series');
await page.evaluate((petUid) => {
  const s = window.__store.getState();
  s.setLayout(1, 2);
  s.assignSeries('v1', petUid);
}, pet.uid);
await page.waitForFunction((petUid) => {
  const vp = window.__store.getState().viewports.v1;
  return vp?.seriesUid === petUid && !!vp.wl;
}, pet.uid);
const link = await page.evaluate((petUid) => {
  const s = window.__store.getState();
  const before = s.viewports.v0.fusion;
  const pet = s.studies.flatMap((study) => study.series).find((series) => series.uid === petUid);
  const factor = window.__nuclear.seriesQuant(pet).suv.factor;
  // Adjust after the async opening window has settled; the overlay window is stored in SUV.
  s.setWL('v1', { wc: 3.5 / factor, ww: 7 / factor });
  const after = window.__store.getState().viewports.v0.fusion;
  return { before, after, factor };
}, pet.uid);
check('windowing the PET series moves the fused overlay', !!link.after && (link.after.wc !== link.before.wc || link.after.ww !== link.before.ww), `${link.before?.wc?.toFixed?.(1)} → ${link.after?.wc?.toFixed?.(1)}`);

const petWl = await page.evaluate(() => {
  const s = window.__store.getState();
  const q = window.__nuclear.seriesQuant(s.studies[0].series.find((x) => x.modality === 'PT'));
  const petView = s.viewports.v1.wl;
  const fused = s.viewports.v0.fusion;
  return { factor: q.suv.factor, petView, fused };
});
// SUV in the PET view × factor must equal the stored window in the fused viewport
const expectWc = petWl.petView ? petWl.petView.wc * petWl.factor : NaN;
check('the overlay window equals the PET window in SUV', Math.abs(expectWc - petWl.fused.wc) < 0.05, `${expectWc?.toFixed(3)} vs ${petWl.fused.wc?.toFixed(3)}`);

// ─────────────── SUV in the ROI tool ───────────────
console.log('\n— SUV in the ROI tool');
const roi = await page.evaluate(() => {
  const s = window.__store.getState();
  s.setLayout(1, 1);
  s.assignSeries('v0', s.studies[0].series.find((x) => x.modality === 'PT').uid);
  return true;
});
await settle(1500);
await page.evaluate(() => window.__store.getState().setTool('left', 'ellipse'));
const vpBox = await page.evaluate(() => {
  const c = [...document.querySelectorAll('main canvas')].find((x) => !x.className.includes('pointer-events-none'));
  const r = c.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
await page.mouse.move(vpBox.x + vpBox.w * 0.45, vpBox.y + vpBox.h * 0.45);
await page.mouse.down();
await page.mouse.move(vpBox.x + vpBox.w * 0.55, vpBox.y + vpBox.h * 0.55, { steps: 8 });
await page.mouse.up();
await settle(900);

const anns = await page.evaluate(() => {
  const s = window.__store.getState();
  return Object.values(s.annotations).flat().map((a) => ({ type: a.type, n: a.points.length }));
});
check('an ellipse ROI was drawn on the PET', anns.some((a) => a.type === 'ellipse'), JSON.stringify(anns));

// read the ROI label the canvas would print
const label = await page.evaluate(() => {
  const s = window.__store.getState();
  const keys = Object.keys(s.annotations).filter((k) => s.annotations[k].length);
  const key = keys[keys.length - 1];
  const ann = s.annotations[key][s.annotations[key].length - 1];
  const se = s.studies[0].series.find((x) => x.modality === 'PT');
  const q = window.__nuclear.seriesQuant(se);
  return { key, type: ann.type, factor: q.suv.factor, unit: window.__nuclear.quantUnit(q), needsSuv: q.needsSuv };
});
check('the ROI sits on a series with a SUV factor', label.needsSuv && label.factor > 0, `factor ${label.factor}`);

// the same maths the label uses: mean of the frame inside the ROI × factor
const suv = await page.evaluate(async () => {
  const s = window.__store.getState();
  const se = s.studies[0].series.find((x) => x.modality === 'PT');
  const q = window.__nuclear.seriesQuant(se);
  const ann = Object.values(s.annotations).flat().find((a) => a.type === 'ellipse');
  const ref = se.images[s.viewports.v0.index];
  const f = await window.__getFrame(ref);
  const [a, b] = ann.points;
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x))), x1 = Math.min(f.cols - 1, Math.ceil(Math.max(a.x, b.x)));
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y))), y1 = Math.min(f.rows - 1, Math.ceil(Math.max(a.y, b.y)));
  let n = 0, sum = 0, mx = -1e9;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const v = f.data[y * f.cols + x] * f.slope + f.intercept;
    n++; sum += v; if (v > mx) mx = v;
  }
  return { mean: (sum / n) * q.suv.factor, max: mx * q.suv.factor, n };
});
console.log(`ROI on the PET: ${suv.n} px, SUVmean ${suv.mean.toFixed(2)}, SUVmax ${suv.max.toFixed(2)}`);
check('SUVmean is a plausible number', suv.mean > 0.2 && suv.mean < 20, suv.mean.toFixed(2));
check('SUVmax ≥ SUVmean', suv.max >= suv.mean, `${suv.max.toFixed(2)} ≥ ${suv.mean.toFixed(2)}`);

// ─────────────── relative when there is no factor ───────────────
console.log('\n— SPECT without a SUV factor');
await page.evaluate((uid) => {
  const s = window.__store.getState();
  s.assignSeries('v0', uid);
}, spect.uid);
await settle(1200);
const rel = await page.evaluate((uid) => {
  const s = window.__store.getState();
  const se = s.studies[0].series.find((x) => x.uid === uid);
  const q = window.__nuclear.seriesQuant(se);
  return { kind: q.info.kind, needsSuv: q.needsSuv, unit: window.__nuclear.quantUnit(q), wl: s.viewports.v0.wl };
}, spect.uid);
check('the SPECT is still detected', rel.kind === 'NM');
check('…and is not treated as SUV', rel.needsSuv === false, rel.unit);
check('…so it gets a percentile window, not a SUV one', !!rel.wl && rel.wl.ww > 10, JSON.stringify(rel.wl));

// ─────────────── regression: subtraction + vessel still reachable ───────────────
console.log('\n— existing features');
await page.locator('[data-cluster="3D · Compare"] button[title="PET-CT fusion and series subtraction"]').click();
await settle(250);
const cmp = await page.locator('div[class*="z-[60]"]').last().innerText();
check('Compare menu still offers Fusion and Subtraction', ['Fusion', 'Subtraction'].every((t) => cmp.includes(t)), cmp.replace(/\n/g, ' ').slice(0, 80));
const vbtn = await page.locator('[data-testid="open-vessel-analysis"]').count();
check('the vessel analysis button is removed from 3D · Compare', vbtn === 0);

console.log(`\n${errs.length ? 'PAGE ERRORS:' : 'no page errors'}${errs.length ? '\n' + errs.join('\n') : ''}`);
check('no console errors', errs.length === 0);
console.log(fails ? `\n${fails} FAILURE(S)` : '\nall checks passed');
await browser.close();
process.exit(fails ? 1 : 0);
