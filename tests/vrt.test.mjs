/**
 * VRT feature tests — run against the built single-file app:
 *   npm run build && node tests/vrt.test.mjs
 *
 * playwright must be resolvable from this folder (npm i -D playwright) or pointed at by
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs  node tests/vrt.test.mjs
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

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errs.push('console: ' + m.text());
});
await page.addInitScript(() => {
  try {
    localStorage.clear();
  } catch {
    /* file:// */
  }
});
await page.goto(APP_URL);
await page.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 60000 });
await page.waitForTimeout(2000);

const vr = (fn, arg) => page.evaluate(fn, arg);
const settle = (ms = 1100) => page.waitForTimeout(ms);
const meas = () =>
  page.evaluate(() => {
    const c = document.querySelector('[data-vrt-canvas]');
    const t = document.createElement('canvas');
    t.width = c.width;
    t.height = c.height;
    const g = t.getContext('2d');
    g.drawImage(c, 0, 0);
    const d = g.getImageData(0, 0, t.width, t.height).data;
    let n = 0,
      x0 = 1e9,
      y0 = 1e9,
      x1 = -1,
      y1 = -1,
      hash = 0,
      sr = 0,
      sg = 0,
      sb = 0,
      sa = 0,
      amax = 0,
      gray = 0;
    const W = t.width;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 8) {
        n++;
        sr += d[i];
        sg += d[i + 1];
        sb += d[i + 2];
        sa += d[i + 3];
        if (d[i + 3] > amax) amax = d[i + 3];
        if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) < 10) gray++;
        const p = i / 4,
          x = p % W,
          y = (p / W) | 0;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
      hash = (hash * 31 + d[i] + d[i + 1] * 3 + d[i + 2] * 7 + d[i + 3] * 13) >>> 0;
    }
    const r = c.getBoundingClientRect();
    return { n, x0, y0, x1, y1, hash, W, H: t.height, cssW: r.width, cssH: r.height, r: n ? sr / n : 0, g: n ? sg / n : 0, b: n ? sb / n : 0, a: n ? sa / n : 0, aMax: amax, grayFrac: n ? gray / n : 0 };
  });
const canvasRect = () => page.evaluate(() => {
  const r = document.querySelector('[data-vrt-canvas]').getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
});
const nearPoint = () => page.evaluate(() => {
  const r = window.__vrt,
    c = r.camera;
  const d = [Math.cos(c.pitch) * Math.sin(c.yaw), Math.sin(c.pitch), Math.cos(c.pitch) * Math.cos(c.yaw)];
  const w = r.world;
  return [w[0] / 2 + d[0] * 0.3, w[1] / 2 + d[1] * 0.3, w[2] / 2 + d[2] * 0.3];
});
const proj = (Pt) => page.evaluate((P) => window.__vrt.projectPoint(P), Pt);
const drag = async (dx, dy, button = 'left') => {
  const R = await canvasRect();
  const x = R.x + R.w / 2,
    y = R.y + R.h / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up({ button });
  await page.waitForTimeout(450);
};
const setRange = async (label, v) => {
  const input = page.locator(`${P} [aria-label="${label}"]`).first();
  await input.evaluate((el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(el, String(value));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, v);
  await settle();
};
const openLut = async () => {
  await page.locator('[aria-label="LUT menu"]').click();
  await page.waitForTimeout(300);
};
const preset = async (id) => {
  await openLut();
  await page.locator(`[data-preset="${id}"]`).click();
  await settle(1300);
};

// ═════════════ open VRT ═════════════
await page.keyboard.down('Shift');
await page.keyboard.press('V');
await page.keyboard.up('Shift');
await page.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 60000 });
await page.waitForTimeout(2500);

console.log('— layout');
ck('volume is uploaded as 16-bit float (real HU)', (await vr(() => window.__vrt.half)) === true);
ck('settings panel is docked on the right', (await page.locator(P).count()) === 1 && (await page.locator(P).evaluate((e) => getComputedStyle(e).position)) === 'static');
ck('LUTs are offered as a drop-down menu, not a tile grid', (await page.locator('[aria-label="LUT menu"]').count()) === 1 && (await page.locator('[data-preset]').count()) === 0);
ck('Opacity lives in the settings panel', (await page.locator(`${P} [aria-label="Opacity"]`).count()) === 1 && (await page.locator('[data-vrt] > div:first-child [aria-label="Opacity"]').count()) === 0);
ck('the volume box control is gone', (await page.locator(P).innerText()).includes('Bounding box') === false);
ck('the tool is labelled Scissor', (await page.locator('[aria-label="Scissor tool"]').innerText()).includes('Scissor') && (await page.locator('[aria-label="Scissors tool"]').count()) === 0);
const base = await meas();
console.log('baseline (Bone):', JSON.stringify({ n: base.n, W: base.W, H: base.H }));
ck('VRT renders the volume', base.n > 5000, `${base.n} px`);

// ═════════════ 1. mouse direction ═════════════
console.log('— mouse direction');
ck('"Invert mouse direction" defaults to on', await page.locator(`${P} [aria-label="Invert mouse direction"]`).isChecked());
let Pt = await nearPoint();
let a = await proj(Pt);
await drag(100, 0);
let b = await proj(Pt);
ck('Rotate: dragging right moves the near surface RIGHT', b[0] > a[0] + 0.02, `x ${a[0].toFixed(3)} → ${b[0].toFixed(3)}`);
Pt = await nearPoint();
a = await proj(Pt);
await drag(0, 80);
b = await proj(Pt);
ck('Rotate: dragging down moves the near surface DOWN', b[1] < a[1] - 0.02, `y ${a[1].toFixed(3)} → ${b[1].toFixed(3)}`);
await page.locator(`${P} [aria-label="Invert mouse direction"]`).uncheck();
Pt = await nearPoint();
a = await proj(Pt);
await drag(100, 0);
b = await proj(Pt);
ck('option off → dragging right moves it LEFT (camera orbit)', b[0] < a[0] - 0.02, `x ${a[0].toFixed(3)} → ${b[0].toFixed(3)}`);
await page.locator(`${P} [aria-label="Invert mouse direction"]`).check();
await vr(() => {
  window.__vrt.reset();
  window.__vrt.render();
});

await page.locator('[data-vrt] [aria-label="Scissor tool"]').click();
await page.locator('[data-vrt] [aria-label="Rect"]').click();
await settle(300);
Pt = await nearPoint();
a = await proj(Pt);
await drag(100, 0, 'right');
b = await proj(Pt);
ck('Scissor armed: right-button drag rotates (not inverted for scissors)', b[0] > a[0] + 0.02 && (await vr(() => window.__vrt.cuts)) === 0, `x ${a[0].toFixed(3)} → ${b[0].toFixed(3)}`);
Pt = await nearPoint();
a = await proj(Pt);
await drag(0, 80, 'middle');
b = await proj(Pt);
ck('Scissor armed: middle-button drag rotates', b[1] < a[1] - 0.02, `y ${a[1].toFixed(3)} → ${b[1].toFixed(3)}`);
const yaw0 = await vr(() => window.__vrt.camera.yaw);
const R0 = await canvasRect();
await page.mouse.move(R0.x + 12, R0.y + 12);
await page.mouse.down();
await page.mouse.move(R0.x + 60, R0.y + 60, { steps: 6 });
await page.mouse.up();
await settle(700);
ck('Scissor armed: the primary button draws', Math.abs((await vr(() => window.__vrt.camera.yaw)) - yaw0) < 1e-9);
await page.locator('[data-vrt] [aria-label="Rotate tool"]').click();
await vr(() => {
  window.__vrt.reset();
  window.__vrt.render();
});
await settle(500);
ck('Reset view restores the baseline image', (await meas()).hash === base.hash);

// ═════════════ 2. preset LUTs through the drop-down ═════════════
console.log('— preset LUTs (drop-down)');
const ids = ['vascular', 'vascular-bone', 'bone', 'skeleton', 'muscle-bone', 'lung', 'liver', 'soft', 'skin', 'xray', 'range-gray', 'range-hot'];
await openLut();
const gal = await page.evaluate(() => [...document.querySelectorAll('[data-preset]')].map((b) => ({ id: b.dataset.preset, label: b.getAttribute('aria-label'), grad: (b.querySelector('span')?.style.backgroundImage || '').startsWith('linear-gradient') })));
console.log('menu:', gal.map((g) => g.label.replace('Preset: ', '')).join(' · '));
ck('the menu lists 12 LUTs incl. Vascular, Bone, Lung, Liver', gal.length === 12 && ['Vascular', 'Bone', 'Lung', 'Liver'].every((n) => gal.some((g) => g.label === `Preset: ${n}`)));
ck('every LUT row carries its colour swatch', gal.every((g) => g.grad));
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
const R = {};
for (const id of ids) {
  await preset(id);
  R[id] = await meas();
}
console.log('preset        n        mean RGB');
for (const id of ids) console.log(`${id.padEnd(14)}${String(R[id].n).padStart(7)}   ${R[id].r.toFixed(0)},${R[id].g.toFixed(0)},${R[id].b.toFixed(0)}`);
ck('every LUT renders a visible volume', ids.every((id) => R[id].n > 300), ids.filter((id) => R[id].n <= 300).join(','));
ck('all 12 LUTs produce different images', new Set(ids.map((id) => R[id].hash)).size === 12);
ck('Skeleton shows far less than Soft tissue', R.skeleton.n < R.soft.n * 0.5, `${R.skeleton.n} vs ${R.soft.n}`);
ck('Vascular is red (R ≫ B)', R.vascular.r - R.vascular.b > 40, `R=${R.vascular.r.toFixed(0)} B=${R.vascular.b.toFixed(0)}`);
ck('Liver is warm brown (R > G > B)', R.liver.r > R.liver.g && R.liver.g > R.liver.b, `${R.liver.r.toFixed(0)},${R.liver.g.toFixed(0)},${R.liver.b.toFixed(0)}`);
ck('X-ray and Range · gray are neutral gray', R.xray.grayFrac > 0.9 && R['range-gray'].grayFrac > 0.9, `${R.xray.grayFrac.toFixed(2)} / ${R['range-gray'].grayFrac.toFixed(2)}`);
ck('Range · hot is warm (R > B)', R['range-hot'].r > R['range-hot'].b + 30);
ck('the selected LUT is reflected in the settings dropdown', (await page.locator('[aria-label="LUT menu"]').innerText()).includes('Range · hot') && await page.locator('[data-preset="range-hot"]').count() === 0);
await preset('lung');
ck('selecting a LUT updates the dropdown and renders the matching preset', (await page.locator('[aria-label="LUT menu"]').innerText()).includes('Lung') && (await meas()).hash === R.lung.hash);
await page.screenshot({ path: '/tmp/vrt_lung.png' });
await preset('vascular-bone');
await page.screenshot({ path: '/tmp/vrt_vb.png' });
await preset('liver');
await page.screenshot({ path: '/tmp/vrt_liver.png' });
await preset('bone');
ck('returning to Bone reproduces the baseline image exactly', (await meas()).hash === base.hash);

// ═════════════ 3. rendering settings ═════════════
console.log('— rendering settings');
const changes = async (name, set, restore) => {
  await set();
  const m = await meas();
  ck(`${name} changes the image`, m.hash !== base.hash && m.n > 1000, `n=${m.n}`);
  await restore();
  ck(`…and restoring it reproduces the baseline`, (await meas()).hash === base.hash);
};
await changes('Shading off', () => page.locator(`${P} [aria-label="Shading"]`).uncheck().then(() => settle()), () => page.locator(`${P} [aria-label="Shading"]`).check().then(() => settle()));
await changes('Ambient', () => setRange('Ambient', 0.9), () => setRange('Ambient', 0.3));
await changes('Diffuse', () => setRange('Diffuse', 0.2), () => setRange('Diffuse', 0.8));
await changes('Specular', () => setRange('Specular', 1.2), () => setRange('Specular', 0.2));
await changes('Specular power', () => setRange('Specular power', 90), () => setRange('Specular power', 24));
await changes('Parallel projection', () => page.locator(`${P} [aria-label="Projection: Parallel"]`).click().then(() => settle()), () => page.locator(`${P} [aria-label="Projection: Perspective"]`).click().then(() => settle()));
await changes('Opacity (now in the settings panel)', () => setRange('Opacity', 2.2), () => setRange('Opacity', 1));
await changes('Window level', () => setRange('Window level', 100), () => page.locator(`${P} [aria-label="Reset window"]`).click().then(() => settle()));
await changes('Window width', () => setRange('Window width', 1400), () => page.locator(`${P} [aria-label="Reset window"]`).click().then(() => settle()));

// MIP
await page.locator(`${P} [aria-label="Mode: MIP"]`).click();
await settle(1500);
const mip = await meas();
ck('MIP mode renders', mip.n > 1000 && mip.hash !== base.hash, `n=${mip.n} brightest=${mip.aMax}`);
ck('the shading sliders are disabled in MIP', await page.locator(`${P} [aria-label="Ambient"]`).isDisabled());
await setRange('Window width', 3200);
const mipWide = await meas();
ck('MIP window width controls brightness', mipWide.aMax < mip.aMax - 10, `brightest ${mip.aMax} → ${mipWide.aMax}`);
await page.locator(`${P} [aria-label="Reset window"]`).click();
await settle();
ck('Reset window restores the MIP window exactly', (await meas()).hash === mip.hash);
await page.locator(`${P} [aria-label="Mode: Volume rendering"]`).click();
await settle(1300);
ck('back to volume rendering reproduces the baseline', (await meas()).hash === base.hash);

// background + PNG
await page.locator(`${P} [aria-label="Background colour"]`).fill('#203040');
await settle(600);
ck('background colour is applied to the 3D view', (await page.evaluate(() => getComputedStyle(document.querySelector('[data-vrt-canvas]').parentElement).backgroundColor)) === 'rgb(32, 48, 64)');
ck('the background does not change the rendered volume', (await meas()).hash === base.hash);
const dl = page.waitForEvent('download', { timeout: 30000 });
await page.locator('[data-vrt] [aria-label="Save PNG"]').click();
const d = await dl;
const png = '/tmp/vrt_bg.png';
await d.saveAs(png);
const corner = await page.evaluate(async (b64) => {
  const im = new Image();
  im.src = 'data:image/png;base64,' + b64;
  await im.decode();
  const c = document.createElement('canvas');
  c.width = im.width;
  c.height = im.height;
  const g = c.getContext('2d');
  g.drawImage(im, 0, 0);
  return [...g.getImageData(3, 3, 1, 1).data];
}, (await import('node:fs')).readFileSync(png).toString('base64'));
ck('the saved PNG is composited on the chosen background', corner[0] === 32 && corner[1] === 48 && corner[2] === 64 && corner[3] === 255, JSON.stringify(corner));

// persistence
await page.locator(`${P} [aria-label="Invert mouse direction"]`).uncheck();
await setRange('Ambient', 0.55);
await page.locator(`${P} [aria-label="Quality"]`).selectOption('384');
await settle(900);
await page.locator(`${P} [aria-label="Mode: MIP"]`).click();
await settle(900);
const page2 = await ctx.newPage();
page2.on('pageerror', (e) => errs.push('p2: ' + e.message));
await page2.goto(APP_URL);
await page2.waitForFunction(() => window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 60000 });
await page2.waitForTimeout(1500);
await page2.keyboard.down('Shift');
await page2.keyboard.press('V');
await page2.keyboard.up('Shift');
await page2.waitForFunction(() => window.__store.getState().vrt?.status === 'ready' && !!window.__vrt, null, { timeout: 60000 });
await page2.waitForFunction(() => window.__vrt.mode === 'mip', null, { timeout: 30000 }).catch(() => {});
const saved = await page2.evaluate(() => ({
  ambient: document.querySelector('[data-vrt-panel] [aria-label="Ambient"]').value,
  quality: document.querySelector('[data-vrt-panel] [aria-label="Quality"]').value,
  bg: document.querySelector('[data-vrt-panel] [aria-label="Background colour"]').value,
  invert: document.querySelector('[data-vrt-panel] [aria-label="Invert mouse direction"]').checked,
  mode: window.__vrt.mode,
}));
ck('settings are remembered in the next session', saved.ambient === '0.55' && saved.quality === '384' && saved.bg === '#203040' && saved.invert === false && saved.mode === 'mip', JSON.stringify(saved));
await page2.close();

// reset all
await page.locator(`${P} [aria-label="Reset rendering settings"]`).click();
await settle(1500);
if (!(await page.locator(P).count())) await page.locator('[data-vrt] [aria-label="Toggle VRT settings"]').click();
const defs = await page.evaluate(() => ({
  ambient: document.querySelector('[data-vrt-panel] [aria-label="Ambient"]').value,
  quality: document.querySelector('[data-vrt-panel] [aria-label="Quality"]').value,
  bg: document.querySelector('[data-vrt-panel] [aria-label="Background colour"]').value,
  invert: document.querySelector('[data-vrt-panel] [aria-label="Invert mouse direction"]').checked,
  preset: document.querySelector('[aria-label="LUT menu"]').innerText.trim(),
  opacity: document.querySelector('[data-vrt-panel] [aria-label="Opacity"]').value,
}));
ck('Reset rendering settings restores every default', defs.ambient === '0.3' && defs.quality === '256' && defs.bg === '#000000' && defs.invert === true && defs.preset === 'Bone' && defs.opacity === '1', JSON.stringify(defs));
ck('…and the image equals the baseline again', (await meas()).hash === base.hash);

// ═════════════ 4. curve editor ═════════════
console.log('— curve editor');
const pt = (i) => page.evaluate((i) => {
  const el = document.querySelector(`[data-vrt-point="${i}"]`);
  return el ? { hu: +el.dataset.hu, a: +el.dataset.alpha, color: el.dataset.color } : null;
}, i);
const count = () => page.locator('[data-vrt-point]').count();
const box = (sel) => page.locator(sel).first().boundingBox();
ck("the curve shows the preset's control points over a histogram", (await count()) === 7 && (await page.evaluate(() => document.querySelector('[data-vrt-curve] svg path').getAttribute('d').length)) > 200);
await page.locator('[data-vrt-curve]').scrollIntoViewIfNeeded();
const p3 = await pt(3);
let pb = await box('[data-vrt-point="3"]');
await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
await page.mouse.down();
await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2 - 20, { steps: 4 });
await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2 - 40, { steps: 4 });
await page.mouse.up();
await settle(1200);
const p3b = await pt(3);
ck('dragging a handle up raises its opacity', p3b.a > p3.a + 0.15, `alpha ${p3.a} → ${p3b.a}`);
ck('editing re-renders and the preset becomes "Custom"', (await meas()).hash !== base.hash && (await page.locator('[aria-label="LUT menu"]').innerText()).includes('Custom'));
pb = await box('[data-vrt-point="2"]');
const cb = await box('[data-vrt-curve]');
await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
await page.mouse.down();
await page.mouse.move(cb.x + cb.width * 0.9, pb.y + pb.height / 2, { steps: 6 });
await page.mouse.up();
await settle(600);
const hus = [];
for (let i = 0; i < 7; i++) hus.push((await pt(i)).hu);
ck('control points keep their order when dragged past a neighbour', hus.every((v, i) => i === 0 || v > hus[i - 1]), hus.join(' < '));
await page.locator(`${P} [aria-label="Reset curve"]`).click();
await settle(1200);
ck('Reset curve restores the preset curve and image', (await pt(3)).a === p3.a && (await count()) === 7 && (await meas()).hash === base.hash && (await page.locator('[aria-label="LUT menu"]').innerText()).includes('Bone'));
await page.locator('[data-vrt-curve]').scrollIntoViewIfNeeded();
const cb2 = await box('[data-vrt-curve]');
await page.mouse.dblclick(cb2.x + cb2.width * 0.8, cb2.y + cb2.height * 0.5);
await settle(700);
ck('double-click on empty space adds a point', (await count()) === 8);
await page.locator('[data-vrt-curve]').scrollIntoViewIfNeeded();
const idx = await page.evaluate(() => {
  const hs = [...document.querySelectorAll('[data-vrt-point]')].map((e) => +e.dataset.hu);
  return hs.findIndex((h) => h > 1200 && h < 1600);
});
const nb = await box(`[data-vrt-point="${idx}"]`);
await page.mouse.dblclick(nb.x + nb.width / 2, nb.y + nb.height / 2);
await settle(700);
ck('double-click on a handle removes it', (await count()) === 7);
await page.locator(`${P} [aria-label="Add point"]`).click();
await settle(500);
ck('Add point inserts a point', (await count()) === 8);
await page.locator(`${P} [aria-label="Delete point"]`).click();
await settle(500);
ck('Delete point removes the selected one', (await count()) === 7);
await page.locator('[data-vrt-point="4"]').click();
await page.locator(`${P} [aria-label="Point colour"]`).fill('#00ff00');
await settle(1200);
ck('the point colour picker recolours the LUT', (await pt(4)).color === '#00ff00' && (await meas()).hash !== base.hash, (await pt(4)).color);
await page.screenshot({ path: '/tmp/vrt_curve.png' });
await page.locator(`${P} [aria-label="Reset curve"]`).click();
await settle(1000);
const hu3 = (await pt(3)).hu;
await setRange('Window level', 300);
ck('the curve axis follows the window level (real values)', (await pt(3)).hu !== hu3, `${hu3} → ${(await pt(3)).hu}`);
await page.locator(`${P} [aria-label="Reset window"]`).click();
await settle();

// ═════════════ 5. scissors regression ═════════════
console.log('— scissors');
await page.locator('[data-vrt] [aria-label="Scissor tool"]').click();
await page.locator('[data-vrt] [aria-label="Rect"]').click();
await page.locator('[data-vrt] [aria-label="Keep inside"]').click();
await settle(300);
const Rc = await canvasRect();
const rectDrag = async (x0, y0, x1, y1) => {
  await page.mouse.move(Rc.x + x0, Rc.y + y0);
  await page.mouse.down();
  await page.mouse.move(Rc.x + (x0 + x1) / 2, Rc.y + (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(Rc.x + x1, Rc.y + y1, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(1500);
};
const quadrant = async (label, fullHash) => {
  const qx = Rc.w * 0.5,
    qy = Rc.h * 0.5;
  await rectDrag(Rc.w * 0.05, Rc.h * 0.05, qx, qy);
  const m = await meas();
  const sx = m.W / m.cssW,
    sy = m.H / m.cssH;
  ck(`${label}: keep-inside removes the volume outside the region`, m.n > 200 && m.n < base.n * 0.7, `${m.n} px`);
  ck(`${label}: nothing remains right of / below the rectangle`, m.x1 <= qx * sx + 6 && m.y1 <= qy * sy + 6, `max x=${m.x1}/${Math.round(qx * sx + 6)}  max y=${m.y1}/${Math.round(qy * sy + 6)}`);
  await page.locator('[data-vrt] [aria-label="Undo cut"]').click();
  await settle(900);
  ck(`${label}: undo restores the image exactly`, (await meas()).hash === fullHash && (await vr(() => window.__vrt.cuts)) === 0);
};
await quadrant('perspective', base.hash);
await page.locator(`${P} [aria-label="Projection: Parallel"]`).click();
await settle(1300);
const basePar = await meas();
await quadrant('parallel', basePar.hash);
await page.locator(`${P} [aria-label="Projection: Perspective"]`).click();
await settle(1100);
await rectDrag(Rc.w * 0.05, Rc.h * 0.05, Rc.w * 0.5, Rc.h * 0.5);
await openLut();
await page.locator('[data-preset="soft"]').click();
await settle(1400);
const softCut = await meas();
ck('a cut survives switching the LUT (it lives in the volume)', softCut.n < R.soft.n * 0.8 && (await vr(() => window.__vrt.cuts)) === 1, `${softCut.n} vs uncut ${R.soft.n}`);
await page.locator('[data-vrt] [aria-label="Reset cuts"]').click();
await settle(900);
await preset('bone');
await page.locator('[data-vrt] [aria-label="Rotate tool"]').click();
ck('everything is restored after the scissors tests', (await meas()).hash === base.hash);

// ═════════════ 6. MPR sanity ═════════════
console.log('— MPR sanity');
await page.locator('[data-vrt] [aria-label="Exit VRT"]').click();
await page.waitForTimeout(700);
await page.keyboard.press('m');
await page.waitForFunction(() => window.__store.getState().mpr?.status === 'ready', null, { timeout: 30000 });
await page.waitForTimeout(700);
const planes = () => page.evaluate(() => [...document.querySelectorAll('main canvas')].filter((c) => !c.className.includes('pointer-events-none')).length);
ck('MPR still shows three orthogonal panes and curved MPR', (await page.locator('[data-mpr-plane], [data-curved-mpr]').count()) === 4 && (await page.locator('[data-curved-mpr]').count()) === 1);
await page.locator('button[aria-label="Toggle crosshair"]').click();
await page.waitForTimeout(400);
ck('MPR crosshair still toggles', (await page.evaluate(() => window.__store.getState().mpr.crosshair)) === false);
await page.keyboard.press('m');
await page.waitForTimeout(300);
ck('exiting MPR is unaffected by the VRT changes', (await page.evaluate(() => window.__store.getState().mpr)) === null && (await planes()) === 2);

console.log(errs.length ? '\nERRORS:\n' + errs.slice(0, 8).join('\n') : '\nno console errors');
await browser.close();
if (failures.length) {
  console.error(`\n${failures.length} browser check(s) failed:\n${failures.map((name) => `- ${name}`).join('\n')}`);
  process.exitCode = 1;
}
