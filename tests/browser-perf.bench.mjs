/**
 * Browser benchmark: opens the harness in headless Chromium through the Vite dev server and reports
 * main-thread blocking and WebGL timings for JPEG-LS vs uncompressed loading, a decode-worker prototype,
 * and VRT setup/render. Requires Playwright's Chromium, or a browser given by CHROMIUM_PATH.
 *   CHROMIUM_PATH=/path/to/chromium npm run bench:browser
 * Env: BENCH_FILES (60), BENCH_SIZE (512), BENCH_ROUNDS (3), BENCH_POOLS (1,2)
 */
import { createServer } from 'vite';
import { chromium } from 'playwright';

const opts = {
  files: Number(process.env.BENCH_FILES ?? 60),
  size: Number(process.env.BENCH_SIZE ?? 512),
  rounds: Number(process.env.BENCH_ROUNDS ?? 5),
  poolSizes: (process.env.BENCH_POOLS ?? '1,2').split(',').map(Number),
};

const server = await createServer({ configFile: 'vite.config.ts', server: { host: '127.0.0.1', port: 0, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(new URL('tests/browser-perf/index.html', base).href);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  const result = await page.evaluate((o) => window.runBench(o), opts);
  console.log(JSON.stringify({ workload: `${opts.files} × ${opts.size}×${opts.size} 12-bit CT slices`, rounds: opts.rounds, ...result }, null, 2));
  if (errors.length) console.log('page errors:', errors.slice(0, 5));
} finally {
  await browser.close();
  await server.close();
}
