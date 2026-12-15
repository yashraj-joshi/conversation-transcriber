// Browser tests in headless Chrome: importer (spec 003), saved transcripts and the player (spec 005).
// Usage: node frontend/tests/run-browser-test.mjs   (needs Google Chrome; set CHROME=/path/to/chrome to override)
// Set SHOTS=/some/folder to save screenshots.
import assert from 'node:assert/strict';
import { launch, serve } from './browser.mjs';
import { appFlow } from './app-flow.mjs';
import { recordingSafety } from './recording-safety.mjs';

const server = await serve((req, res, url) => {
  if (url.pathname !== '/config.js') return false; // never use a real deployment's settings
  res.writeHead(200, { 'Content-Type': 'text/javascript' }).end("window.APP_CONFIG = { region: 'none', userPoolClientId: 'x', apiUrl: '/api' };");
  return true;
});
const browser = await launch();
try {
  const app = await browser.open(`${server.base}/index.html`);
  await app.until("!document.getElementById('view-signin').hidden");
  assert.deepEqual(app.errors, [], 'app page threw errors');
  console.log('sign-in page: PASS');

  const runPage = async (name) => {
    const page = await browser.open(`${server.base}/tests/${name}.test.html`);
    const result = JSON.parse(await page.until("(t => t !== 'running' && t)(document.getElementById('result')?.textContent)", 120000));
    assert.equal(result.ok, true, result.error);
    return result;
  };

  let result = await runPage('importer');
  assert.equal(result.duration, 330);
  assert.equal(result.title, 'Team sync');
  assert.equal(result.defaultStartUtc, '2026-10-02T09:15:00.000Z');
  assert.deepEqual(result.progress, ['1/2', '2/2']);
  assert.deepEqual(result.rec, { state: 'uploading', partCount: 2, durationSeconds: 330, sourceName: 'Team_sync.wav' });
  assert.deepEqual(result.parts.map((p) => [p.index, p.rate, p.channels, p.seconds]), [[0, 16000, 1, 300], [1, 16000, 1, 30]]);
  assert.ok(result.parts[0].bytes < 18 * 1024 * 1024);
  assert.match(result.junk, /^ImportError: This browser can't read this file/);
  assert.equal(result.short, 'The file is shorter than 1 second.');
  console.log('importer: PASS');

  result = await runPage('library');
  assert.deepEqual(result.saved, ['one', ['2026-12', '2026-11'], 12]);
  assert.equal(result.missing, null);
  assert.deepEqual(result.pruned, [null, null, 'two']);
  assert.deepEqual(result.afterClear, [null, null, null]);
  assert.deepEqual(result.queueKept, [1, 1]);
  assert.equal(result.usableAgain, 'next sign-in');
  console.log('saved transcripts: PASS');

  await appFlow(browser);
  console.log('app flow: PASS');

  await recordingSafety(browser);
  console.log('recordings survive failures: PASS');
} finally {
  await browser.close();
  server.close();
}
