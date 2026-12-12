/**
 * Browser smoke test for the centerline workspace on the built-in synthetic CT.
 * Run with: npm run build && node tests/centerline-ui.test.mjs
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const url = process.env.APP_URL ?? new URL('../dist/index.html?debug', import.meta.url).href;
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1568, height: 820 }, acceptDownloads: true });
page.setDefaultTimeout(30_000);
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.goto(url);
  await page.waitForFunction(() => window.__store?.getState().studies.length > 0, null, { timeout: 60_000 });
  await page.getByTestId('open-centerline').click();
  await page.waitForSelector('[data-centerline-profile]');
  await page.waitForFunction(() => document.querySelector('[data-centerline] aside')?.innerText.includes('Branch 2'), null, { timeout: 60_000 });

  assert.equal(await page.locator('[data-centerline-pane="axial"] canvas').count(), 1);
  assert.equal(await page.locator('[data-centerline-pane="coronal"] canvas').count(), 1);
  assert.equal(await page.locator('[data-centerline-pane="sagittal"] canvas').count(), 1);
  for (const name of ['3D vessel model', 'Perpendicular cross-section', 'Straightened CPR']) {
    assert.equal(await page.locator(`[aria-label="${name}"]`).count(), 1, name);
  }
  assert.match(await page.locator('aside[aria-label="Centerline measurements"]').innerText(), /MEASUREMENTS — WHOLE BRANCH/);

  await page.getByRole('button', { name: 'Hide Branch 1' }).click();
  assert.equal(await page.getByRole('button', { name: 'Show Branch 1' }).count(), 1);
  await page.getByRole('button', { name: 'Show Branch 1' }).click();
  await page.getByRole('button', { name: /^Branch 1/ }).click();
  const position = page.getByLabel('Position along centerline');
  await position.focus();
  const before = Number(await position.inputValue());
  await page.keyboard.press('ArrowRight');
  assert.ok(Number(await position.inputValue()) > before, 'keyboard navigation advances the station');

  await page.getByRole('button', { name: 'Trim before' }).click();
  assert.match(await page.locator('aside[aria-label="Centerline measurements"]').innerText(), /Trimmed to selection/);
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.doesNotMatch(await page.locator('aside[aria-label="Centerline measurements"]').innerText(), /Trimmed to selection/);

  await page.getByRole('button', { name: 'Export' }).click();
  const jsonDownload = page.waitForEvent('download');
  await page.getByText('All branches and findings · JSON').click();
  const json = await jsonDownload;
  const jsonPath = await json.path();
  assert.ok(jsonPath);
  const exported = JSON.parse(await readFile(jsonPath, 'utf8'));
  assert.equal(exported.coordinates, 'Patient LPS (mm); voxel indices are zero-based');
  assert.equal(exported.branches.length, 2);
  assert.ok(exported.branches.every((branch) => branch.points.length > 10));

  await page.getByRole('button', { name: 'Export' }).click();
  const csvDownload = page.waitForEvent('download');
  await page.getByText('Branch 1 measurements · CSV').click();
  const csv = await csvDownload;
  const csvPath = await csv.path();
  assert.ok(csvPath);
  const csvText = await readFile(csvPath, 'utf8');
  assert.match(csvText, /distance_mm,i,j,k,L_mm,P_mm,S_mm/);
  assert.ok(csvText.split('\n').length > 20);

  await page.getByRole('button', { name: 'Delete Branch 1' }).click();
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.equal(await page.getByRole('button', { name: 'Delete Branch 1' }).count(), 1);

  await page.setViewportSize({ width: 800, height: 760 });
  await page.waitForFunction(() => !document.querySelector('[data-centerline] aside'));
  await page.getByRole('button', { name: 'Panel' }).click();
  assert.equal(await page.locator('[data-centerline] aside').count(), 1);
  await page.getByRole('button', { name: 'Close panel' }).click();
  await page.setViewportSize({ width: 1568, height: 820 });
  await page.waitForFunction(() => document.querySelector('[data-centerline] aside'));

  await page.keyboard.press('Shift+C');
  await page.waitForFunction(() => !document.querySelector('[data-centerline]'));
  await page.keyboard.press('Shift+C');
  await page.waitForSelector('[data-centerline-profile]');
  assert.deepEqual(errors, []);
  console.log('PASS demo branches; synchronized MPR/model/section/CPR/profile; visibility, navigation, trim/undo, CSV/JSON export, delete/undo, keyboard exit and re-entry');
} finally {
  await browser.close();
}
