/**
 * Verify that the legacy Vessel Analysis module is absent from every compiled
 * single-file viewer artifact. Run after `npm run build`.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const artifacts = ['dist/index.html', 'WebDICOM-Viewer.html', 'WebDICOM-Viewer'];
const excludedModuleMarkers = [
  'VesselWorkspace',
  '__vessel',
  'data-vessel-workspace',
  'open-vessel-analysis',
  'generateVesselDemoVol',
];

const builtFiles = await Promise.all(artifacts.map((path) => readFile(path, 'utf8')));
const [dist] = builtFiles;

for (let i = 0; i < artifacts.length; i++) {
  const path = artifacts[i];
  const html = builtFiles[i];
  for (const marker of excludedModuleMarkers) {
    assert.equal(html.includes(marker), false, `${path} still contains legacy Vessel Analysis marker: ${marker}`);
  }
  if (i > 0) assert.equal(html, dist, `${path} does not match dist/index.html`);
}

console.log('PASS legacy Vessel Analysis code is excluded from all compiled HTML viewer artifacts');
