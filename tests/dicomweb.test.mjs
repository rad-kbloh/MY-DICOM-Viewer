/** DICOMweb STOW-RS batching tests: request bounds, progress, and partial failure reporting. */
import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({
  configFile: 'vite.config.ts',
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true },
});

try {
  const { stowSend } = await server.ssrLoadModule('/src/dicom/dicomweb.ts');
  const files = Array.from({ length: 5 }, (_, i) => ({
    name: `image-${i}.dcm`,
    bytes: new Uint8Array([i, i + 20, 255]),
  }));
  const originalFetch = globalThis.fetch;
  const requests = [];
  const progress = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options, body: options.body });
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/dicom+json' } });
  };

  try {
    const result = await stowSend(
      { baseUrl: 'https://pacs.example/dicom-web', auth: '' },
      files,
      (done, total) => progress.push([done, total]),
      { maxBatchBytes: 220, maxBatchFiles: 2 },
    );
    assert.equal(result.sent, files.length);
    assert.deepEqual(progress, [[2, 5], [4, 5], [5, 5]]);
    assert.equal(requests.length, 3, 'five objects are uploaded in batches of at most two');
    const objectCounts = [];
    for (const request of requests) {
      assert.equal(request.url, 'https://pacs.example/dicom-web/studies');
      assert.ok(request.body instanceof Blob);
      assert.ok(request.body.size <= 220, `multipart body size ${request.body.size} exceeds the configured bound`);
      assert.match(request.options.headers['Content-Type'], /^multipart\/related; type="application\/dicom"; boundary=/);
      const body = new Uint8Array(await request.body.arrayBuffer());
      objectCounts.push(body.filter((byte) => byte === 255).length);
    }
    assert.deepEqual(objectCounts, [2, 2, 1], 'each file is present in exactly one bounded batch');

    // One object larger than the batch limit is sent alone: the client cannot split a DICOM object.
    requests.length = 0;
    await stowSend(
      { baseUrl: 'https://pacs.example/dicom-web', auth: '' },
      [{ name: 'large.dcm', bytes: new Uint8Array(32) }],
      undefined,
      { maxBatchBytes: 10 },
    );
    assert.equal(requests.length, 1);

    requests.length = 0;
    let call = 0;
    globalThis.fetch = async () => {
      call++;
      return call === 1
        ? new Response('[]', { status: 200 })
        : new Response(JSON.stringify({
          '00081198': { vr: 'SQ', Value: [
            { '00081155': { vr: 'UI', Value: ['1.2.3.4'] }, '00081197': { vr: 'US', Value: [272] } },
            { '00081155': { vr: 'UI', Value: ['1.2.3.5'] }, '00081197': { vr: 'US', Value: [272] } },
          ] },
        }), { status: 409, statusText: 'Conflict', headers: { 'Content-Type': 'application/dicom+json' } });
    };
    await assert.rejects(
      stowSend(
        { baseUrl: 'https://pacs.example/dicom-web', auth: '' },
        files,
        undefined,
        { maxBatchBytes: 220, maxBatchFiles: 2 },
      ),
      /Sent 2 of 5 object\(s\).*Server rejected 2 object\(s\): 1\.2\.3\.4 \(reason 272\), 1\.2\.3\.5 \(reason 272\)/,
    );
    console.log('PASS DICOMweb STOW-RS: bounded multipart batches, single oversized objects, progress and partial-failure reporting');
  } finally {
    globalThis.fetch = originalFetch;
  }
} finally {
  await server.close();
}
