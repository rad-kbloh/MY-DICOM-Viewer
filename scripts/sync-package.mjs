#!/usr/bin/env node
/** Keep the committed standalone download copies in sync with Vite's canonical output. */
import { copyFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'dist', 'index.html');
const destinations = [path.join(root, 'WebDICOM-Viewer.html'), path.join(root, 'WebDICOM-Viewer')];
const canonical = await readFile(source);

for (const destination of destinations) await copyFile(source, destination);
for (const destination of destinations) {
  const copy = await readFile(destination);
  if (!canonical.equals(copy)) throw new Error(`Standalone package copy is out of sync: ${path.relative(root, destination)}`);
}

console.log(`Synchronized ${destinations.map((file) => path.relative(root, file)).join(' and ')} from dist/index.html`);
