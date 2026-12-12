/**
 * DSA (primary button, pixel shift) and oblique MPR tests — run against the built single-file app:
 *   npm run build && node tests/dsa-oblique.test.mjs
 *
 * playwright must be resolvable from this folder (npm i -D playwright) or pointed at by
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs  node tests/dsa-oblique.test.mjs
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
const D2R = Math.PI / 180;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const errs = [];
const track = (page, tag) => {
  page.on('pageerror', (e) => errs.push(`${tag} pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errs.push(`${tag} console: ${m.text()}`);
  });
};

// ═════════════════════════════ desktop ═════════════════════════════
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
await page.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 60000 });
await page.waitForTimeout(2200);

const CL = '[data-cluster="3D · Compare"]';
const menu = () => page.locator('div[class*="z-[60]"]').last();
const vp = () => page.evaluate(() => { const s = window.__store.getState(); return s.viewports[s.activeId]; });
const settle = (ms = 700) => page.waitForTimeout(ms);

// uniform = a single grey level; counts the colours in the middle of the first viewport
const colours = () =>
  page.evaluate(() => {
    const c = document.querySelectorAll('main canvas')[0];
    const t = document.createElement('canvas');
    t.width = c.width;
    t.height = c.height;
    const g = t.getContext('2d');
    g.drawImage(c, 0, 0);
    const x0 = Math.floor(c.width * 0.3), y0 = Math.floor(c.height * 0.32);
    const w = Math.floor(c.width * 0.3), h = Math.floor(c.height * 0.3);
    const d = g.getImageData(x0, y0, w, h).data;
    const set = new Set();
    let hash = 0;
    for (let i = 0; i < d.length; i += 4) {
      set.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      hash = (hash * 33 + d[i] + d[i + 1] * 3 + d[i + 2] * 7) >>> 0;
    }
    return { unique: set.size, hash };
  });

// ───────────────────────── A. toolbar structure ─────────────────────────
console.log('— toolbar');
const order = await page.evaluate((sel) => [...document.querySelectorAll(`${sel} button`)].map((b) => b.getAttribute('aria-label')).filter((l) => l && !l.startsWith('Collapse')), CL);
console.log('3D · Compare:', order.join(' · '));
ck('Centerline precedes the DSA controls in the 3D · Compare cluster', JSON.stringify(order) === JSON.stringify(['MPR', 'VRT', 'Centerline', 'DSA', 'DSA options', 'Compare']), order.join(','));
await page.locator(`${CL} button[aria-label="Compare"]`).click();
await settle(300);
const cmp = await menu().innerText();
console.log('Compare menu:', cmp.replace(/\n+/g, ' · '));
ck('the Compare menu no longer contains DSA', !/DSA|mask|subtraction angiography/i.test(cmp.replace(/Subtraction — pre- vs post-contrast/i, '')), '');
ck('…and still offers Fusion, Subtraction and Clear', ['Fusion', 'Subtraction', 'Clear fusion / subtraction'].every((t) => cmp.includes(t)));
await page.keyboard.press('Escape');
await settle(250);
const modeInfo = await page.evaluate(() => {
  const bar = document.querySelector('[data-compact]');
  const cs = [...document.querySelectorAll('[data-cluster]')];
  return { mode: bar.dataset.compact, rows: new Set(cs.map((c) => Math.round(c.getBoundingClientRect().top))).size, over: bar.scrollWidth > bar.clientWidth + 1 };
});
ck('the extra button keeps the labelled single-row toolbar at 1600 px', modeInfo.mode === 'false' && modeInfo.rows === 1 && !modeInfo.over, JSON.stringify(modeInfo));

// ───────────────────────── B. DSA ─────────────────────────
console.log('— DSA');
ck('DSA starts off', (await vp()).dsa === false);
await page.locator(`${CL} button[aria-label="DSA"]`).click();
await settle(900);
let v = await vp();
ck('clicking the DSA button toggles subtraction on', v.dsa === true && v.dsaMask === 0 && v.wl && v.wl.wc === 0 && v.wl.ww === 300, JSON.stringify({ dsa: v.dsa, mask: v.dsaMask, wl: v.wl }));
ck('…and the button shows its active state', ((await page.locator(`${CL} button[aria-label="DSA"]`).getAttribute('class')) || '').includes('shadow-[inset'));

await page.locator(`${CL} button[aria-label="DSA options"]`).click();
await settle(350);
const dm = await menu().innerText();
console.log('DSA menu:', dm.replace(/\n+/g, ' · ').slice(0, 220));
ck('the DSA menu offers enable, mask choice and pixel shift', ['enable dsa', 'use current image as mask', 'use first image as mask', 'pixel shift'].every((t) => dm.toLowerCase().includes(t)));
ck('…with arrows, X / Y sliders and a reset', (await page.locator('[aria-label="Shift mask up"], [aria-label="Shift mask down"], [aria-label="Shift mask left"], [aria-label="Shift mask right"]').count()) === 4 && (await page.locator('[aria-label="Pixel shift X"], [aria-label="Pixel shift Y"]').count()) === 2 && (await page.locator('[aria-label="Reset pixel shift"]').count()) === 1);
await menu().getByText('Use current image as mask').click();
await settle(900);
const zero = await colours();
ck('mask = current image gives an exactly uniform difference image', zero.unique <= 3, `${zero.unique} colour(s)`);
ck('the shift starts at 0, 0', JSON.stringify((await vp()).dsaShift) === '{"x":0,"y":0}');

await page.locator(`${CL} button[aria-label="DSA options"]`).click();
await settle(300);
await page.locator('[aria-label="Shift mask right"]').click();
await settle(700);
ck('the right arrow shifts the mask by +1 px', JSON.stringify((await vp()).dsaShift) === '{"x":1,"y":0}');
ck('the menu stays open for repeated nudging', (await page.locator('[aria-label="Shift mask right"]').count()) === 1);
for (let i = 0; i < 3; i++) await page.locator('[aria-label="Shift mask right"]').click();
await page.locator('[aria-label="Shift mask down"]').click();
await page.locator('[aria-label="Shift mask up"]').click();
await page.locator('[aria-label="Shift mask left"]').click();
await settle(900);
ck('arrows accumulate (right ×4, left ×1 → x = 3, y = 0)', JSON.stringify((await vp()).dsaShift) === '{"x":3,"y":0}', JSON.stringify((await vp()).dsaShift));
const shifted = await colours();
ck('a shifted mask no longer cancels the image (the difference is not uniform)', shifted.unique > 8 && shifted.hash !== zero.hash, `${zero.unique} → ${shifted.unique} colours`);
ck('the X readout follows the shift', (await page.locator('[data-shift-x]').innerText()).includes('+3'));
ck('the shifted DSA button carries a marker dot', (await page.locator(`${CL} button[aria-label="DSA"] span.rounded-full`).count()) === 1);
await page.locator('[aria-label="Shift mask right"]').click({ modifiers: ['Shift'] });
await settle(300);
ck('Shift + arrow moves 5 px', (await vp()).dsaShift.x === 8, JSON.stringify((await vp()).dsaShift));
await page.locator('[aria-label="Pixel shift Y"]').fill('-7');
await page.locator('[aria-label="Pixel shift X"]').fill('12');
await settle(500);
ck('the sliders set X and Y directly', JSON.stringify((await vp()).dsaShift) === '{"x":12,"y":-7}', JSON.stringify((await vp()).dsaShift));
await page.locator('[aria-label="Reset pixel shift"]').click();
await settle(900);
const back = await colours();
ck('Reset shift restores the exact zero-difference image', JSON.stringify((await vp()).dsaShift) === '{"x":0,"y":0}' && back.hash === zero.hash && back.unique <= 3);
ck('Reset shift is disabled at 0, 0', await page.locator('[aria-label="Reset pixel shift"]').isDisabled());
await page.evaluate(() => { const s = window.__store.getState(); s.setDsaShift(s.activeId, { x: 500, y: -500 }); });
ck('the shift is limited to ±64 px', JSON.stringify((await vp()).dsaShift) === '{"x":64,"y":-64}', JSON.stringify((await vp()).dsaShift));
await page.evaluate(() => { const s = window.__store.getState(); s.setDsaShift(s.activeId, { x: 3, y: 3 }); });
await menu().getByText('Use first image as mask').click();
await settle(900);
v = await vp();
ck('choosing another mask resets the shift', JSON.stringify(v.dsaShift) === '{"x":0,"y":0}' && v.dsaMask === 0);
await page.evaluate(() => { const s = window.__store.getState(); s.setDsaShift(s.activeId, { x: 5, y: 5 }); });
await page.keyboard.down('Shift');
await page.keyboard.press('D');
await page.keyboard.up('Shift');
await settle(600);
v = await vp();
ck('Shift+D still switches DSA off — and clears the shift', v.dsa === false && JSON.stringify(v.dsaShift) === '{"x":0,"y":0}');
await page.keyboard.down('Shift');
await page.keyboard.press('D');
await page.keyboard.up('Shift');
await settle(400);
ck('Shift+D switches it on again', (await vp()).dsa === true);
await page.locator(`${CL} button[aria-label="DSA"]`).click();
await settle(500);
ck('clicking the DSA button again switches it off', (await vp()).dsa === false);
await page.locator(`${CL} button[aria-label="DSA options"]`).click();
await settle(300);
const blocked = await page.locator('[data-dsa-shift]').evaluate((e) => getComputedStyle(e).pointerEvents);
ck('with DSA off the pixel-shift controls are inert', blocked === 'none');
await page.keyboard.press('Escape');
await settle(250);

// helper behind the shift: direction, edge handling, types, round trip
const sh = await page.evaluate(() => {
  const { shiftImage } = window.__mpr;
  const W = 9, H = 7;
  const src = new Int16Array(W * H);
  for (let i = 0; i < src.length; i++) src[i] = i * 3 - 20;
  const out = shiftImage(src, W, H, 2, 1);
  let moved = true, edge = true;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const rx = Math.min(W - 1, Math.max(0, x - 2)), ry = Math.min(H - 1, Math.max(0, y - 1));
    if (out[y * W + x] !== src[ry * W + rx]) moved = false;
  }
  for (let y = 0; y < H; y++) if (out[y * W] !== out[y * W + 1] || out[y * W + 1] !== src[Math.max(0, y - 1) * W]) edge = false;
  const id = shiftImage(src, W, H, 0, 0);
  let same = true;
  for (let i = 0; i < src.length; i++) if (id[i] !== src[i]) same = false;
  const rt = shiftImage(shiftImage(src, W, H, 3, -2), W, H, -3, 2);
  let roundTrip = true;
  for (let y = 2; y < H; y++) for (let x = 0; x < W - 3; x++) if (rt[y * W + x] !== src[y * W + x] && y < H - 2 && x >= 3) roundTrip = false;
  const f = shiftImage(new Float32Array(src), W, H, 1, 1);
  return { moved, edge, same, roundTrip, typed: out instanceof Int16Array && f instanceof Float32Array, pos: out[1 * W + 2] === src[0] };
});
ck('shiftImage: out[x, y] = in[x − dx, y − dy] (positive dx moves content right, dy down)', sh.moved && sh.pos);
ck('shiftImage: edge pixels repeat, no black border', sh.edge);
ck('shiftImage: a zero shift is the identity, and +d then −d restores the interior', sh.same && sh.roundTrip);
ck('shiftImage: keeps Int16 / Float32 typing', sh.typed);

// ───────────────────────── C. oblique MPR ─────────────────────────
console.log('— oblique MPR');
await page.keyboard.press('m');
await page.waitForFunction(() => window.__store.getState().mpr?.status === 'ready', null, { timeout: 30000 });
await settle(900);
const planes = () => page.evaluate(() => {
  const mpr = [...document.querySelectorAll('[data-mpr-plane]:not([hidden]), [data-curved-mpr]:not([hidden])')].filter((e) => e.getClientRects().length);
  return mpr.length ? mpr.length : [...document.querySelectorAll('main canvas')].filter((c) => !c.className.includes('pointer-events-none') && c.getClientRects().length).length;
});
const mprPanes = () => page.locator('[data-mpr-plane], [data-curved-mpr]').count();
const M = () => page.evaluate(() => {
  const m = window.__store.getState().mpr;
  return { obl: m.obliqueMode, cross: m.crosshair, cursor: m.cursor, frames: m.frames, left: window.__store.getState().tools.left };
});
ck('MPR opens with three orthogonal plane canvases and a curved-MPR pane', (await page.locator('[data-mpr-plane] canvas').count()) === 3 && (await page.locator('[data-curved-mpr]').count()) === 1 && (await planes()) === 4);
await page.locator('button[aria-label="Trace curved MPR path"]').click();
const axialRect = await page.locator('[data-mpr-plane="axial"] canvas').boundingBox();
await page.mouse.click(axialRect.x + axialRect.width * 0.25, axialRect.y + axialRect.height * 0.5);
await page.mouse.click(axialRect.x + axialRect.width * 0.75, axialRect.y + axialRect.height * 0.5);
await page.waitForFunction(() => window.__store.getState().mpr.curvedPath.length >= 2, null, { timeout: 5000 });
await page.waitForFunction(() => document.querySelector('[data-curved-mpr-canvas]').width > 0, null, { timeout: 5000 });
ck('axial trace points build a curved-MPR canvas', (await page.evaluate(() => window.__store.getState().mpr.curvedPath.length)) >= 2);
await page.locator('button[aria-label="Clear curved MPR path"]').click();
await page.waitForFunction(() => window.__store.getState().mpr.curvedPath.length === 0);
ck('clearing the curve removes its control points', (await page.evaluate(() => window.__store.getState().mpr.curvedPath.length)) === 0);
ck('"Toggle oblique" is in the MPR bar and off by default', (await page.locator('button[aria-label="Toggle oblique"]').count()) === 1 && (await M()).obl === false && (await page.locator('button[aria-label="Toggle oblique"]').getAttribute('aria-pressed')) === 'false');
ck('"Reset oblique" is disabled while the planes are orthogonal', await page.locator('button[aria-label="Reset oblique"]').isDisabled());

// geometry (unit level, on the real volume)
const geo = await page.evaluate(() => {
  const { nativeFrames, rotateFrames, obliqueFrame, sliceFrame, mprLines } = window.__mpr;
  const m = window.__store.getState().mpr, v = m.volume, c = m.cursor, nat = nativeFrames(v.zSign), slab1 = { n: 1, mode: 'avg' };
  const cmp = (a, b) => { let diff = 0, mx = 0; for (let i = 0; i < a.data.length; i++) { const d = Math.abs(a.data[i] - b.data[i]); if (d > 0) diff++; if (d > mx) mx = d; } return { diff, mx, same: a.cols === b.cols && a.rows === b.rows }; };
  const out = {};
  out.identity = ['axial', 'coronal', 'sagittal'].map((p) => {
    const idx = p === 'axial' ? c.k : p === 'coronal' ? c.j : c.i;
    return [p, cmp(obliqueFrame(v, p, nat, c, slab1), sliceFrame(v, p, idx, slab1))];
  });
  const mip = { n: 5, mode: 'mip' };
  out.slab = cmp(obliqueFrame(v, 'axial', nat, c, mip), sliceFrame(v, 'axial', c.k, mip));
  // rotating the coronal plane 90° about the axial normal makes it the sagittal plane
  const r90 = rotateFrames(nat, 'axial', Math.PI / 2);
  const cor = obliqueFrame(v, 'coronal', r90, c, slab1);
  const sag = sliceFrame(v, 'sagittal', c.i, slab1);
  out.ninety = { ...cmp(cor, sag), n: cor.data.length, ci: c.i, cj: c.j };
  // the crosshair voxel is on every rotated plane, at the crosshair pixel
  const r30 = rotateFrames(rotateFrames(nat, 'axial', 30 * Math.PI / 180), 'coronal', 20 * Math.PI / 180);
  const here = v.data[c.k * v.cols * v.rows + c.j * v.cols + c.i];
  out.center = ['axial', 'coronal', 'sagittal'].map((p) => {
    const f = obliqueFrame(v, p, r30, c, slab1);
    const px = p === 'axial' || p === 'coronal' ? c.i : c.j;
    const py = p === 'axial' ? c.j : (v.zSign === 1 ? c.k : v.depth - 1 - c.k);
    return [p, f.data[py * f.cols + px] === here];
  });
  // orthonormality after several rotations
  let fr = nat;
  for (const [p, a] of [['axial', 0.4], ['coronal', -0.9], ['sagittal', 0.31], ['axial', 1.7], ['coronal', 0.05]]) fr = rotateFrames(fr, p, a);
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cr = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const ns = ['axial', 'coronal', 'sagittal'].map((p) => cr(fr[p].u, fr[p].v));
  let ortho = 0;
  for (const p of ['axial', 'coronal', 'sagittal']) ortho = Math.max(ortho, Math.abs(dot(fr[p].u, fr[p].v)), Math.abs(dot(fr[p].u, fr[p].u) - 1), Math.abs(dot(fr[p].v, fr[p].v) - 1));
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) ortho = Math.max(ortho, Math.abs(dot(ns[i], ns[j])));
  out.ortho = ortho;
  // rotation law and reference lines
  const r = rotateFrames(nat, 'axial', 30 * Math.PI / 180);
  out.law = { axialSame: JSON.stringify(r.axial) === JSON.stringify(nat.axial), cor: r.coronal, corV: r.coronal.v, zs: v.zSign };
  const lines = mprLines(v, 'axial', r, c);
  const ang = (l) => { let a = Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180 / Math.PI; a = ((a % 180) + 180) % 180; return a; };
  out.lines = { n: lines.length, ang: Object.fromEntries(lines.map((l) => [l.plane, ang(l)])), through: lines.every((l) => { const [cx, cy] = [c.i + 0.5, c.j + 0.5]; const dx = l.b[0] - l.a[0], dy = l.b[1] - l.a[1]; return Math.abs((cx - l.a[0]) * dy - (cy - l.a[1]) * dx) / Math.hypot(dx, dy) < 1e-6; }) };
  // outside the volume: a 32 x 32 x 8 block of 100s (min = -50) tilted 45° leaves the block in z
  const syn = { seriesUid: 'syn', cols: 32, rows: 32, depth: 8, sx: 1, sy: 1, sz: 1, zSign: 1, min: -50, max: 100, data: new Int16Array(32 * 32 * 8).fill(100) };
  const sf = obliqueFrame(syn, 'axial', rotateFrames(nativeFrames(1), 'coronal', Math.PI / 4), { i: 16, j: 16, k: 4 }, slab1);
  let inside = 0, outsideN = 0, other = 0;
  for (let i = 0; i < sf.data.length; i++) { const q = sf.data[i]; if (q === 100) inside++; else if (q === -50) outsideN++; else other++; }
  out.bg = { inside, outside: outsideN, other, total: sf.data.length };
  // speed
  const t0 = performance.now(); obliqueFrame(v, 'axial', rotateFrames(nat, 'coronal', 0.37), { i: c.i + 0.31, j: c.j, k: c.k }, slab1); out.ms = performance.now() - t0;
  const avg = obliqueFrame(v, 'axial', r30, c, { n: 5, mode: 'avg' }), mp = obliqueFrame(v, 'axial', r30, c, { n: 5, mode: 'mip' });
  let sa = 0, sm = 0; for (let i = 0; i < avg.data.length; i++) { sa += avg.data[i]; sm += mp.data[i]; }
  out.slabMip = sm >= sa;
  return out;
});
console.log('identity vs stack slice:', JSON.stringify(geo.identity.map(([p, r]) => `${p}:${r.diff} diff`)));
ck('with the native frames the oblique sampler equals the stack slice exactly (all planes)', geo.identity.every(([, r]) => r.same && r.diff === 0), JSON.stringify(geo.identity));
ck('…including a 5-slice MIP slab', geo.slab.diff === 0, JSON.stringify(geo.slab));
console.log('90° rotation:', JSON.stringify(geo.ninety));
ck('coronal rotated 90° about the axial normal reproduces the sagittal slice', geo.ninety.same && geo.ninety.diff <= geo.ninety.n * 0.001 && geo.ninety.mx <= 2, `${geo.ninety.diff} differing px, max |Δ| = ${geo.ninety.mx}`);
ck('the crosshair voxel lies on every rotated plane, at the crosshair pixel', geo.center.every(([, ok]) => ok), JSON.stringify(geo.center));
ck('the three planes stay orthonormal through repeated rotations', geo.ortho < 1e-9, `max error ${geo.ortho.toExponential(1)}`);
ck('rotating about the axial normal leaves the axial frame untouched', geo.law.axialSame);
ck('…and turns the coronal frame by exactly that angle (v stays on the rotation axis)', Math.abs(Math.atan2(geo.law.cor.u[1], geo.law.cor.u[0]) * 180 / Math.PI - 30) < 1e-6 && Math.abs(geo.law.corV[2] - geo.law.zs) < 1e-9, JSON.stringify(geo.law.cor.u));
console.log('reference lines in the axial view after 30°:', JSON.stringify(geo.lines));
ck('the reference lines in the rotated view turn with the planes (coronal 30°, sagittal 120°)', geo.lines.n === 2 && Math.abs(geo.lines.ang.coronal - 30) < 0.01 && Math.abs(geo.lines.ang.sagittal - 120) < 0.01 && geo.lines.through);
ck('pixels outside the volume show the minimum and everything inside keeps its value', geo.bg.other === 0 && geo.bg.inside > 100 && geo.bg.outside > 100, JSON.stringify(geo.bg));
ck('a slab MIP is at least as bright as the average', geo.slabMip);
ck('an oblique 512 × 512 slice takes well under a second', geo.ms < 800, `${geo.ms.toFixed(0)} ms`);

// the UI
await page.locator('button[aria-label="Toggle oblique"]').click();
await settle(500);
let m = await M();
ck('Oblique on: handles mode, crosshair shown and the crosshair is the left tool', m.obl && m.cross && m.left === 'crosshair' && (await page.locator('button[aria-label="Toggle oblique"]').getAttribute('aria-pressed')) === 'true');

// locate the crosshair lines of the axial pane by their colours
const axialLines = () => page.evaluate(() => {
  const c = document.querySelectorAll('main canvas')[0];
  const t = document.createElement('canvas');
  t.width = c.width; t.height = c.height;
  const g = t.getContext('2d'); g.drawImage(c, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  const orange = [], green = [];
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], gr = d[i + 1], b = d[i + 2], p = i / 4, x = p % c.width, y = (p / c.width) | 0;
    if (y < 30 || y > c.height - 30 || x < 30 || x > c.width - 30) continue;
    if (Math.abs(r - 255) < 30 && Math.abs(gr - 159) < 30 && b < 80) orange.push([x, y]);
    else if (Math.abs(r - 76) < 30 && Math.abs(gr - 217) < 30 && Math.abs(b - 100) < 40) green.push([x, y]);
  }
  const med = (a) => a.length ? a.sort((p, q) => p - q)[a.length >> 1] : null;
  const r = c.getBoundingClientRect();
  // widest run of line-coloured pixels across the vertical line anywhere in the pane: a bare 1.2 px
  // line is 1-3 px wide, a round handle is about 9-11 px
  const vx = med(orange.map((p) => p[0]));
  let maxW = 0;
  for (let y = 0; y < c.height; y++) {
    let n = 0;
    for (let x = Math.max(0, vx - 14); x <= Math.min(c.width - 1, vx + 14); x++) {
      const i = (y * c.width + x) * 4;
      if (Math.abs(d[i] - 255) < 40 && Math.abs(d[i + 1] - 159) < 40 && d[i + 2] < 90) n++;
    }
    if (n > maxW) maxW = n;
  }
  return { maxW, n: orange.length + green.length, vx, y0: orange.length ? Math.min(...orange.map((p) => p[1])) : null, y1: orange.length ? Math.max(...orange.map((p) => p[1])) : null, hy: med(green.map((p) => p[1])), left: r.left, top: r.top, scale: c.width / r.width };
});
const withHandles = await axialLines();
await page.locator('button[aria-label="Toggle oblique"]').click();
await settle(400);
const without = await axialLines();
await page.locator('button[aria-label="Toggle oblique"]').click();
await settle(500);
ck('Oblique on draws round grab handles on the lines (≈ 9-11 px wide vs a 1-3 px line)', withHandles.n > without.n + 20 && withHandles.maxW >= without.maxW, `widest run ${without.maxW} px → ${withHandles.maxW} px; coloured pixels ${without.n} → ${withHandles.n}`);

// drag the top end of the vertical (sagittal) line sideways in the axial pane
const startFrames = (await M()).frames, startCursor = (await M()).cursor;
const L = withHandles;
const gx = L.left + L.vx / L.scale, gy = L.top + (L.y0 + 0.12 * (L.y1 - L.y0)) / L.scale;
const centreY = L.top + L.hy / L.scale;
const radius = centreY - gy, dx = 90;
await page.mouse.move(gx, gy);
await page.mouse.down();
await page.mouse.move(gx + dx / 2, gy, { steps: 5 });
await page.mouse.move(gx + dx, gy, { steps: 5 });
await page.mouse.up();
await settle(1200);
m = await M();
const want = Math.atan(dx / radius) / D2R;
const got = Math.atan2(m.frames.coronal.u[1], m.frames.coronal.u[0]) / D2R;
console.log(`drag: expected ${want.toFixed(2)}°, got ${got.toFixed(2)}°`);
ck('dragging a crosshair line rotates the other planes by the dragged angle', Math.abs(got - want) < 2.5 && got > 5, `${got.toFixed(2)}° vs ${want.toFixed(2)}°`);
ck('the dragged (axial) plane keeps its frame and the crosshair does not move', JSON.stringify(m.frames.axial) === JSON.stringify(startFrames.axial) && JSON.stringify(m.cursor) === JSON.stringify(startCursor));
ck('the coronal and sagittal frames both turned', Math.abs(m.frames.coronal.u[1]) > 0.05 && Math.abs(m.frames.sagittal.u[0]) > 0.05);
ck('Reset oblique is now enabled', !(await page.locator('button[aria-label="Reset oblique"]').isDisabled()));

// snapping with Shift
await page.locator('button[aria-label="Reset oblique"]').click();
await settle(600);
const L2 = await axialLines();
const sx = L2.left + L2.vx / L2.scale, sy = L2.top + (L2.y0 + 0.12 * (L2.y1 - L2.y0)) / L2.scale;
const rad2 = L2.top + L2.hy / L2.scale - sy;
await page.keyboard.down('Shift');
await page.mouse.move(sx, sy);
await page.mouse.down();
await page.mouse.move(sx + 45, sy, { steps: 5 });
await page.mouse.move(sx + 110, sy, { steps: 5 });
await page.mouse.up();
await page.keyboard.up('Shift');
await settle(900);
m = await M();
const snapped = Math.atan2(m.frames.coronal.u[1], m.frames.coronal.u[0]) / D2R;
ck('holding Shift snaps the angle to 5° steps', Math.abs(snapped / 5 - Math.round(snapped / 5)) < 1e-6 && Math.abs(snapped) > 4, `${snapped.toFixed(4)}° (raw ${(Math.atan(110 / rad2) / D2R).toFixed(1)}°)`);
await page.locator('button[aria-label="Reset oblique"]').click();
await settle(500);

// a drag that starts near the centre moves the crosshair instead of rotating
const L3 = await axialLines();
const c0 = (await M()).cursor, f0 = (await M()).frames;
const cx3 = L3.left + L3.vx / L3.scale, cy3 = L3.top + L3.hy / L3.scale;
await page.mouse.move(cx3 + 3, cy3 + 3);
await page.mouse.down();
await page.mouse.move(cx3 + 60, cy3 + 40, { steps: 6 });
await page.mouse.up();
await settle(500);
m = await M();
ck('a drag from the centre still moves the crosshair (and leaves the frames alone)', JSON.stringify(m.frames) === JSON.stringify(f0) && (m.cursor.i !== c0.i || m.cursor.j !== c0.j), `cursor ${c0.i},${c0.j} → ${m.cursor.i},${m.cursor.j}`);

// rotate programmatically for the remaining behaviour checks
await page.evaluate(() => { const { rotateFrames } = window.__mpr; const s = window.__store.getState(); s.setMprFrames(rotateFrames(s.mpr.frames, 'axial', 30 * Math.PI / 180)); });
await settle(1200);
// clicking elsewhere in a tilted pane places the crosshair at the clicked point
const ax = await page.evaluate(() => { const cs = [...document.querySelectorAll('main canvas')].filter((c) => !c.className.includes('pointer-events-none')); const r = cs[0].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
const fb = (await M()).frames;
await page.mouse.click(ax.x + ax.w * 0.3, ax.y + ax.h * 0.32);
await settle(600);
m = await M();
ck('clicking in a tilted pane moves the crosshair there and keeps the tilt', JSON.stringify(m.frames) === JSON.stringify(fb) && (m.cursor.i !== c0.i || m.cursor.j !== c0.j), `cursor now ${m.cursor.i.toFixed(1)}, ${m.cursor.j.toFixed(1)}, ${m.cursor.k.toFixed(1)}`);

// scrolling the tilted coronal pane moves the crosshair along its normal
await page.evaluate(() => { const s = window.__store.getState(); s.setCursor({ i: 256, j: 256, k: 28 }); });
await settle(400);
const before = (await M()).cursor;
const cor = await page.evaluate(() => { const cs = [...document.querySelectorAll('main canvas')].filter((c) => !c.className.includes('pointer-events-none')); const r = cs[1].getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
await page.mouse.move(cor.x + cor.w / 2, cor.y + cor.h / 2);
await page.mouse.wheel(0, 100);
await settle(600);
const after = (await M()).cursor;
const sp = await page.evaluate(() => { const v = window.__store.getState().mpr.volume; return { sx: v.sx, sy: v.sy, sz: v.sz }; });
const di = after.i - before.i, dj = after.j - before.j, dk = after.k - before.k;
const stepMm = Math.hypot(di * sp.sx, dj * sp.sy, dk * sp.sz);
console.log(`scroll step: di=${di.toFixed(3)} dj=${dj.toFixed(3)} dk=${dk.toFixed(3)} → ${stepMm.toFixed(3)} mm (voxel pitch ${sp.sy.toFixed(3)})`);
ck('one wheel step moves a tilted plane one slice-pitch along its own normal (changes i AND j)', Math.abs(di) > 0.1 && Math.abs(dj) > 0.1 && Math.abs(dk) < 1e-9 && Math.abs(stepMm - sp.sy) / sp.sy < 0.01, `${stepMm.toFixed(3)} mm`);
ck('…at the right angle (30° ⇒ tan = Δx/Δy)', Math.abs(Math.atan2(Math.abs(di * sp.sx), Math.abs(dj * sp.sy)) / D2R - 30) < 0.5);
await page.evaluate(() => window.__store.getState().moveMprPlane('m-coronal', 100000));
await settle(300);
const edge = (await M()).cursor, dims = await page.evaluate(() => { const v = window.__store.getState().mpr.volume; return [v.cols - 1, v.rows - 1, v.depth - 1]; });
ck('scrolling stops at the volume border', edge.i >= 0 && edge.i <= dims[0] && edge.j >= 0 && edge.j <= dims[1] && edge.k >= 0 && edge.k <= dims[2], JSON.stringify(edge));
await page.evaluate(() => window.__store.getState().setCursor({ i: 256, j: 256, k: 28 }));
await settle(400);

// measurements on a tilted plane are keyed to that plane
await page.evaluate(() => window.__store.getState().setTool('left', 'length'));
await page.mouse.move(cor.x + cor.w * 0.3, cor.y + cor.h * 0.4);
await page.mouse.down();
await page.mouse.move(cor.x + cor.w * 0.5, cor.y + cor.h * 0.45, { steps: 5 });
await page.mouse.up();
await settle(500);
const keys = await page.evaluate(() => Object.entries(window.__store.getState().annotations).filter(([, a]) => a.length).map(([k]) => k));
ck('a measurement drawn on a tilted plane is stored under that plane\'s own key', keys.some((k) => k.includes(':obl:')), keys.join(' | '));
await page.evaluate(() => window.__store.getState().setTool('left', 'crosshair'));

// maximise a tilted plane
const cs3 = await page.evaluate(() => [...document.querySelectorAll('main canvas')].filter((c) => !c.className.includes('pointer-events-none')).map((c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
await page.mouse.dblclick(cs3[1].x + cs3[1].w * 0.8, cs3[1].y + cs3[1].h * 0.8);
await settle(700);
ck('a tilted plane can still be maximised', (await planes()) === 1 && (await page.evaluate(() => window.__store.getState().maximized)) === 'm-coronal');
await page.locator('button[aria-label="Restore layout"]').click();
await settle(600);

// crosshair off ends the handle mode but keeps the tilt
await page.locator('button[aria-label="Toggle crosshair"]').click();
await settle(500);
m = await M();
ck('turning the crosshair off ends oblique mode but keeps the tilt', m.cross === false && m.obl === false && JSON.stringify(m.frames) !== JSON.stringify(f0));
await page.locator('button[aria-label="Toggle crosshair"]').click();
await settle(400);

// reset
await page.locator('button[aria-label="Reset oblique"]').click();
await settle(900);
m = await M();
const isInt = (n) => Math.abs(n - Math.round(n)) < 1e-12;
ck('Reset oblique restores the orthogonal planes and rounds the crosshair to a voxel', JSON.stringify(m.frames) === JSON.stringify(f0) && isInt(m.cursor.i) && isInt(m.cursor.j) && isInt(m.cursor.k), JSON.stringify(m.cursor));
ck('…and the button is disabled again', await page.locator('button[aria-label="Reset oblique"]').isDisabled());
await page.evaluate(() => { const { rotateFrames } = window.__mpr; const s = window.__store.getState(); s.setMprFrames(rotateFrames(s.mpr.frames, 'coronal', 0.4)); });
await page.keyboard.press('m');
await settle(500);
await page.keyboard.press('m');
await page.waitForFunction(() => window.__store.getState().mpr?.status === 'ready', null, { timeout: 30000 });
await settle(600);
m = await M();
ck('closing and reopening MPR starts orthogonal with oblique mode off', JSON.stringify(m.frames) === JSON.stringify(f0) && m.obl === false);

// VRT right after a tilted MPR
await page.keyboard.down('Shift');
await page.keyboard.press('V');
await page.keyboard.up('Shift');
await page.waitForFunction(() => window.__store.getState().vrt?.status === 'ready', null, { timeout: 60000 });
ck('VRT still opens from MPR', (await page.locator('[data-vrt]').count()) === 1);
await page.locator('[data-vrt] [aria-label="Exit VRT"]').click();
await settle(500);

// ───────────────────────── D. regression: previous MPR behaviours ─────────────────────────
console.log('— MPR regression');
await page.keyboard.press('m');
await page.waitForFunction(() => window.__store.getState().mpr?.status === 'ready', null, { timeout: 30000 });
await settle(700);
const p2 = await page.evaluate(() => [...document.querySelectorAll('main canvas')].filter((c) => !c.className.includes('pointer-events-none')).map((c) => { const r = c.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
await page.mouse.dblclick(p2[0].x + p2[0].w / 2, p2[0].y + p2[0].h / 2);
await settle(600);
ck('double-click still maximises a plane', (await planes()) === 1);
await page.locator('button[aria-label="Restore layout"]').click();
await settle(500);
await page.locator('button[aria-label="Toggle crosshair"]').click();
await settle(400);
ck('the crosshair toggle still works', (await M()).cross === false);
await page.locator('button[aria-label="Toggle crosshair"]').click();
await page.locator('button[aria-label="Exit MPR"]').click();
await settle(500);

// ═════════════════════════════ phone ═════════════════════════════
console.log('— phone');
const pctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
const ph = await pctx.newPage();
track(ph, 'phone');
await ph.addInitScript(() => {
  try {
    localStorage.clear();
  } catch {
    /* file:// */
  }
});
await ph.goto(APP_URL);
await ph.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 90000 });
await ph.waitForTimeout(2500);
await ph.locator(`${CL} button[aria-label="Expand 3D · Compare"]`).tap();
await ph.waitForTimeout(300);
ck('the DSA button is on the phone toolbar too', (await ph.locator(`${CL} button[aria-label="DSA"]`).count()) === 1);
await ph.locator(`${CL} button[aria-label="DSA options"]`).tap();
await ph.waitForTimeout(400);
const touch = await ph.evaluate(() => {
  const el = document.querySelector('[data-dsa-shift]');
  return { arrows: [...el.querySelectorAll('button[aria-label^="Shift mask"]')].map((b) => Math.round(b.getBoundingClientRect().height)), inside: el.getBoundingClientRect().right <= window.innerWidth + 1, docW: document.documentElement.scrollWidth };
});
ck('DSA pixel-shift arrows are finger sized on a phone and fit the screen', Math.min(...touch.arrows) >= 40 && touch.inside && touch.docW <= 390, JSON.stringify(touch));
await ph.keyboard.press('Escape');
await ph.waitForTimeout(250);
await ph.locator(`${CL} button[aria-label="MPR"]`).tap();
await ph.waitForFunction(() => window.__store.getState().mpr?.status === 'ready', null, { timeout: 60000 });
await ph.waitForTimeout(900);
const bar = await ph.evaluate(() => ({
  oblique: Math.round(document.querySelector('button[aria-label="Toggle oblique"]').getBoundingClientRect().height),
  reset: Math.round(document.querySelector('button[aria-label="Reset oblique"]').getBoundingClientRect().height),
  docW: document.documentElement.scrollWidth,
}));
ck('the Oblique controls are finger sized and nothing overflows', bar.oblique >= 38 && bar.reset >= 38 && bar.docW <= 390, JSON.stringify(bar));

console.log(errs.length ? '\nERRORS:\n' + errs.slice(0, 10).join('\n') : '\nno console errors');
await browser.close();
if (failures.length) {
  console.error(`\n${failures.length} browser check(s) failed:\n${failures.map((name) => `- ${name}`).join('\n')}`);
  process.exitCode = 1;
}
