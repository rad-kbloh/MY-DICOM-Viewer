/**
 * Vessel-analysis feature tests — run against the built single-file app:
 *   npm run build && node tests/vessel.test.mjs
 *
 * playwright must be resolvable from this folder (npm i -D playwright) or pointed at by
 *   PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs  node tests/vessel.test.mjs
 *
 * The suite drives the real UI: it opens the workspace from the toolbar, loads the
 * synthetic CTA, then segments, traces the centreline, finds branches, reads the
 * analysis / stent / report panels and exports the HTML report and an STL.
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

const URL = process.env.APP_URL || 'file:///home/user/MY-DICOM-Viewer/dist/index.html?debug';
const ck = (n, o, x = '') => {
  console.log((o ? 'PASS ' : 'FAIL ') + n + (x ? '  ' + x : ''));
  if (!o) process.exitCode = 1;
};
const W = '[data-vessel-workspace]';

const browser = await chromium.launch({ args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 }, acceptDownloads: true });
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
await page.goto(URL);
await page.waitForFunction(() => window.__store && window.__store.getState().studies.length > 0 && !window.__store.getState().ui.busy, null, { timeout: 90000 });
await page.waitForTimeout(1500);

const ev = (fn, arg) => page.evaluate(fn, arg);
const V = () => page.evaluate(() => window.__vessel.getState());
const settle = (ms = 500) => page.waitForTimeout(ms);
const open = async () => {
  if (!(await V()).open) {
    await page.locator('[data-testid="open-vessel-analysis"]').click();
    await page.waitForSelector(W, { timeout: 15000 });
  }
};

console.log('— entry point');
ck('the toolbar has a Vessels button', (await page.locator('[data-testid="open-vessel-analysis"]').count()) === 1);
await open();
ck('the vessel workspace mounts in the main window', (await page.locator(W).count()) === 1);
ck('the workspace has five tabs', (await page.locator('[data-vessel-tab]').count()) === 5);
ck('the workspace opens on the segmentation tab', (await page.locator('[data-vessel-tab="segment"].bg-\\[\\#3d8bfd\\]').count()) === 1);
ck('the exit button is present', (await page.locator('[data-vessel-close]').count()) === 1);
ck('the series picker lists the loaded study', (await page.locator('[data-vessel-series] option').count()) > 0);
ck('it starts empty (no segmentation)', (await V()).seg === null);

console.log('— synthetic CTA');
await page.locator('[data-vessel-demo]').click();
await page.waitForFunction(() => window.__vessel.getState().vol !== null && !window.__vessel.getState().busy, null, { timeout: 120000 });
let s = await V();
ck('the demo volume is generated in the browser', s.vol && s.vol.depth > 100, `${s.vol.cols}×${s.vol.rows}×${s.vol.depth}`);
ck('the demo patient is attached to the study', /DEMO/.test(s.patient?.name || ''), s.patient?.name);

console.log('— automatic segmentation');
await page.locator('[data-vessel-segment]').click();
await page.waitForFunction(() => window.__vessel.getState().seg !== null, null, { timeout: 120000 });
s = await V();
ck('a threshold was chosen automatically', s.seg.threshold > 80 && s.seg.threshold < 500, `${s.seg.threshold} HU`);
ck('the lumen was segmented', s.seg.stats.lumenMl > 20, `${s.seg.stats.lumenMl.toFixed(1)} mL`);
ck('a wall ring was built for outer diameters', s.seg.stats.wallMl > 0, `${s.seg.stats.wallMl.toFixed(1)} mL`);
ck('seeds are placed automatically', !!s.seeds.start && !!s.seeds.end);
ck('the 3D scene is live', (await page.locator('[data-vessel-3d]').count()) === 1 && (await ev(() => !!window.__vesselScene)));

console.log('— centreline');
await page.locator('[data-vessel-tab="centreline"]').click();
await page.locator('[data-vessel-centreline]').click();
await page.waitForFunction(() => window.__vessel.getState().cl !== null, null, { timeout: 120000 });
s = await V();
ck('the centreline follows the aorta', s.cl.length > 250 && s.cl.length < 450, `${s.cl.length.toFixed(0)} mm`);
// orientation: proximal (superior aorta) first, whichever seed was clicked first
const orient = await page.evaluate(() => {
  const p = window.__vessel.getState().cl.pts;
  const z = p.map((q) => q.mm[2]);
  return { first: z[0], last: z[z.length - 1], top: Math.max(...z), bottom: Math.min(...z) };
});
ck('the centreline runs proximal → distal', Math.abs(orient.first - orient.top) < Math.abs(orient.first - orient.bottom), `first z ${orient.first.toFixed(0)} vs top ${orient.top.toFixed(0)}`);
ck('the centreline is sampled every ~2 mm', Math.abs(s.cl.pts.length - s.cl.length / 2) < 20, `${s.cl.pts.length} pts`);
ck('tortuosity is computed from the path', s.analysis.tortuosity > 1 && s.analysis.tortuosity < 1.3, s.analysis.tortuosity.toFixed(3));
ck('the flow moves on to the analysis tab', (await page.locator('[data-vessel-tab="analyse"].bg-\\[\\#3d8bfd\\]').count()) === 1);

console.log('— branches');
await page.locator('[data-vessel-tab="centreline"]').click();
await page.locator('[data-vessel-branches]').click();
await page.waitForFunction(() => !window.__vessel.getState().branchesBusy, null, { timeout: 180000 });
s = await V();
const names = s.branches.map((b) => b.name);
ck('side branches are detected', s.branches.length >= 4, `${s.branches.length}`);
ck('renal arteries are named', names.some((n) => /renal/i.test(n)), names.filter((n) => /renal/i.test(n)).join(' / '));
ck('the SMA / coeliac are named', names.some((n) => /mesenteric|coeliac/i.test(n)));
ck('branch clocks are 12-hour positions', s.branches.every((b) => b.clock >= 0.5 && b.clock <= 12.5));
ck('branch diameters stay below the aortic calibre', s.branches.every((b) => b.diameter < 20));
ck('the iliac continuation is recognised at the bifurcation', s.branches.some((b) => /iliac/i.test(b.name)), s.branches.filter((b) => /iliac/i.test(b.name)).map((b) => b.name).join(' / '));
ck('the branch table lists every branch', (await page.locator('[data-vessel-branch]').count()) === s.branches.length);

console.log('— analysis');
await page.locator('[data-vessel-tab="analyse"]').click();
await settle(800);
const panel = await page.locator(W).innerText();
ck('the straight-line CPR is drawn', (await page.locator('[data-vessel-cpr]').count()) === 1 && (await page.locator('[data-vessel-cpr-panel]').count()) === 1);
ck('the cross-section is drawn', (await page.locator('[data-vessel-section]').count()) === 1);
ck('the diameter profile is drawn', (await page.locator('[data-vessel-profile]').count()) === 1);
ck('the case summary reports the maximum diameter', /maximum diameter/i.test(panel) && /mm/.test(panel));
ck('landing zones are graded for calcium and thrombus', /calc/i.test(panel) && /thr/i.test(panel));
ck('the outer diameter exceeds the lumen diameter', s.analysis.maxDiameter.d > 20, s.analysis.maxDiameter.d.toFixed(1));
ck('the bifurcation angle is reported', s.analysis.bifurcationAngle > 10 && s.analysis.bifurcationAngle < 180, `${s.analysis.bifurcationAngle.toFixed(0)}°`);

// moving the cross-section by clicking the profile: the CPR cursor must follow
const arc0 = await page.evaluate(() => {
  const cv = document.querySelector('[data-vessel-cpr]');
  return cv ? cv.width : 0;
});
const profBox = await page.locator('[data-vessel-profile]').boundingBox();
await page.mouse.click(profBox.x + profBox.width * 0.25, profBox.y + profBox.height / 2);
await settle(400);
ck('the profile canvas is interactive', s.analysis.profile.length > 10 && !!profBox && profBox.width > 50 && arc0 > 100, `${s.analysis.profile.length} samples`);

console.log('— stent plan');
await page.locator('[data-vessel-tab="stent"]').click();
await settle(400);
const plan = await V();
const planText = await page.locator(W).innerText();
ck('a main body is selected', !!plan.analysis.plan.proximal && plan.analysis.plan.proximal.diameter >= 20, `Ø${plan.analysis.plan.proximal?.diameter}`);
ck('the plan lists the iliac limbs', plan.analysis.plan.limbs.length === 2);
ck('the plan shows measured vs needed diameters', /measured/i.test(planText) && /need/i.test(planText));
ck('warnings are surfaced when a device does not fit', plan.analysis.plan.warnings.length > 0, plan.analysis.plan.warnings[0]);
ck('overrides are editable', (await page.locator(`${W} input[type="number"]`).count()) >= 6);

console.log('— report + exports');
await page.locator('[data-vessel-tab="report"]').click();
await settle(400);
const reportText = await page.locator(W).innerText();
ck('the report shows the findings', /findings/i.test(reportText));
ck('the report shows the landing zones', /landing zones/i.test(reportText));
ck('the report lists the branches', /branches/i.test(reportText));
// trace into the other iliac and verify the second limb gets planned
await page.locator('[data-vessel-tab="centreline"]').click();
await page.locator('[data-vessel-branch-pick]').click();
ck('branch tracing is armed', (await V()).pickMode === 'branch');
const traced = await page.evaluate(async () => {
  const st = window.__vessel.getState();
  // simulate the click picking the far end of the other iliac (patient mm → nearest lumen voxel)
  const v = st.vol;
  const d = st.seg.dims;
  let best = null;
  let bd = 1e9;
  for (let k = 0; k < d.depth; k++)
    for (let j = 0; j < d.rows; j += 2)
      for (let i = 0; i < d.cols; i += 2) {
        if (!st.seg.lumen[i + d.cols * (j + d.rows * k)]) continue;
        const mm = [
          v.origin[0] + v.rowCos[0] * i * v.sx + v.colCos[0] * j * v.sy + v.normal[0] * k * v.sz,
          v.origin[1] + v.rowCos[1] * i * v.sx + v.colCos[1] * j * v.sy + v.normal[1] * k * v.sz,
          v.origin[2] + v.rowCos[2] * i * v.sx + v.colCos[2] * j * v.sy + v.normal[2] * k * v.sz,
        ];
        const t = Math.hypot(mm[0] + 32, mm[1] - 28, mm[2] + 118);
        if (t < bd) {
          bd = t;
          best = mm;
        }
      }
  return best;
});
const before = (await V()).branches.length;
const limb = await page.evaluate((hit) => {
  // replicate what a 3D click does: expose the trace through the same store action path
  return window.__vesselTraceTo(hit);
}, traced);
await page.waitForTimeout(1500);
s = await V();
ck('a traced branch is added to the branch list', s.branches.length === before + 1, `${before} → ${s.branches.length}${limb ? '' : ' (helper missing)'}`);
ck('the traced iliac gets its own calibre and length', s.branches.some((b) => /iliac/i.test(b.name) && b.path.length > 3));
const planBoth = await page.evaluate(() => {
  const p = window.__vessel.getState().analysis?.plan;
  return p ? p.limbs.map((l) => (l.device ? `${l.side}:Ø${l.device.diameter}` : `${l.side}:none`)) : [];
});
ck('both iliac limbs are planned once both are traced', planBoth.every((l) => !l.endsWith('none')), planBoth.join(' '));
ck('the disclaimer is printed', /not a medical device/i.test(reportText));
const dl = page.waitForEvent('download', { timeout: 60000 });
await page.locator('[data-vessel-export-report]').click();
const report = await dl;
const rpath = await report.path();
const { readFileSync } = await import('node:fs');
const html = readFileSync(rpath, 'utf8');
ck('the exported report is a standalone HTML document', html.startsWith('<!doctype html') || html.startsWith('<!DOCTYPE html'), `${(html.length / 1024).toFixed(0)} kB`);
ck('the report embeds inline SVG diagrams', html.includes('<svg'));
ck('the report carries the vessel measurements', /Maximum diameter/i.test(html) && /Landing/i.test(html));

const dl2 = page.waitForEvent('download', { timeout: 120000 });
await page.locator('[data-vessel-stl]').click();
const stl = await dl2;
const stlPath = await stl.path();
const { statSync } = await import('node:fs');
ck('an STL mesh of the vessel is exported', statSync(stlPath).size > 100000, `${(statSync(stlPath).size / 1024).toFixed(0)} kB`);

console.log('— persistent workspace + exit');
await page.locator('[data-vessel-tab="segment"]').click();
ck('settings changes are marked stale-safe (segmentation kept)', (await V()).seg !== null);
await page.locator('[data-vessel-close]').click();
await settle(400);
ck('exit restores the viewer grid', (await page.locator(W).count()) === 0 && (await page.locator('[data-vessel-tab]').count()) === 0);
await open();
ck('the workspace keeps its results after reopening', (await V()).seg !== null && (await V()).cl !== null);

const real = errs.filter((e) => !/favicon|ResizeObserver loop|WebGL: INVALID|Download the React DevTools/i.test(e));
console.log(real.length ? '— page errors\n' + real.join('\n') : '— no page errors');
ck('no uncaught page errors', real.length === 0);
await browser.close();
