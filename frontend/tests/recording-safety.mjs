// A recording must never be lost: the real app and Chrome's fake microphone against a server that misbehaves.
// Parts are 2 s and device saves 0.5 s here, so that each case takes seconds. Nothing else in the app is changed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { serve, sleep } from './browser.mjs';

const source = (name) => readFile(new URL(`../${name}`, import.meta.url), 'utf8');
function patch(text, pairs) {
  for (const [from, to] of pairs) {
    assert.ok(text.includes(from), `test setup: "${from}" not found`);
    text = text.replace(from, to);
  }
  return text;
}
const arriving = async (check) => { for (let i = 0; i < 100 && !check(); i++) await sleep(100); assert.ok(check()); };
const token = (seconds) => `x.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + seconds })).toString('base64url')}.x`;

export async function recordingSafety(browser, only) {
  const cases = { normal, offline, serverErrors, crash, secondTab, saveFails, saveFailsAtStop, storageLost, signedOut, limit, doubleTap, badRecording, oldQueue };
  const failed = [];
  for (const [name, fn] of Object.entries(cases)) {
    if (only && !only.includes(name)) continue;
    const t = await setUp(browser, name === 'limit' ? 4 : 3 * 60 * 60);
    try {
      await fn(t);
      console.log(`  ${name}: PASS`);
    } catch (err) {
      failed.push(name);
      console.log(`  ${name}: FAIL ${err.message.split('\n')[0]}`);
    } finally {
      await t.close();
    }
  }
  assert.deepEqual(failed, [], 'recordings can be lost');
}

async function setUp(browser, maxSeconds) {
  const fake = { down: false, errors: 0, uploads: {}, completed: {}, attempts: 0, presigned: [] };
  const files = {
    '/recorder.js': patch(await source('recorder.js'), [['PART_SECONDS = 300', 'PART_SECONDS = 2'], ['FLUSH_SECONDS = 10', 'FLUSH_SECONDS = 0.5'], ['MAX_SECONDS = 3 * 60 * 60', `MAX_SECONDS = ${maxSeconds}`]]),
    '/app.js': patch(await source('app.js'), [['30_000 : 120_000', '300 : 300']]),
  };
  const remote = await serve(async (req, res, url) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return true; }
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data)); return true; };
    const important = /^\/(s3|api\/uploads|api\/recordings\/.*complete)/.test(url.pathname);
    if (important) fake.attempts++;
    if (important && fake.down) { req.socket.destroy(); return true; }
    if (important && fake.errors > 0) { fake.errors--; return json(503, { error: 'busy' }); }
    if (url.pathname === '/s3') {
      const id = url.searchParams.get('id');
      const start = body.indexOf('RIFF');
      const size = body.readUInt32LE(start + 40);
      (fake.uploads[id] ||= {})[url.searchParams.get('part')] = size / 2;
      res.writeHead(204).end();
      return true;
    }
    if (url.pathname === '/api/uploads') {
      const r = JSON.parse(body);
      fake.presigned.push(r);
      if (r.recordingId === 'always-refused') return json(400, { error: 'invalid' });
      return json(200, { url: `${remote.base}/s3?id=${r.recordingId}&part=${r.index}`, fields: {} });
    }
    const m = url.pathname.match(/^\/api\/recordings\/([^/]+)(\/complete)?$/);
    if (m && m[2]) {
      const r = JSON.parse(body);
      if (r.durationSeconds > maxSeconds) return json(400, { error: 'too long' });
      const missing = Array.from({ length: r.partCount }, (_, i) => i).filter((i) => !(i in (fake.uploads[m[1]] || {})));
      if (missing.length) return json(409, { error: 'missing', missing });
      fake.completed[m[1]] = r;
      return json(202, { updatedAt: '' });
    }
    if (m) return json(200, { state: 'pending' });
    return json(200, { months: [], items: [] });
  });
  const server = await serve((req, res, url) => {
    const text = url.pathname === '/config.js' ? `window.APP_CONFIG = { region: 'none', userPoolClientId: 'x', apiUrl: '${remote.base}/api' };`
      : url.pathname === '/sw.js' ? '' : files[url.pathname];
    if (text === undefined) return false;
    res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(text);
    return true;
  });

  const signIn = (page, seconds = 3e9, refresh = 'r') => page.eval(`sessionStorage.setItem('ct.idToken', '${token(seconds)}'); localStorage.setItem('ct.refreshToken', '${refresh}')`);
  const go = async (page) => {
    await page.send('Page.navigate', { url: `${server.base}/index.html` });
    await page.until("document.getElementById('view-record') && !document.getElementById('view-record').hidden");
  };
  const open = async (seconds) => {
    const page = await browser.open(`${server.base}/manifest.webmanifest`);
    await sleep(200);
    await signIn(page, seconds);
    await go(page);
    return page;
  };
  const record = async (page) => {
    await page.click('#btn-record');
    await page.until("document.getElementById('rec-state').textContent === 'Recording'");
  };
  const stop = (page) => page.click('#btn-stop');
  const ready = (page, ms) => page.until("document.getElementById('rec-state').textContent === 'Ready'", ms);
  /** Wait until the recording is complete on the server, and check that every second of it is there. */
  const arrived = async ({ count = 1, min }) => {
    for (let i = 0; i < 120 && Object.keys(fake.completed).length < count; i++) await sleep(100);
    const done = Object.entries(fake.completed);
    assert.equal(done.length, count, `${done.length} of ${count} recordings reached the server`);
    for (const [id, r] of done) {
      const heard = Object.entries(fake.uploads[id]).filter(([i]) => i < r.partCount).reduce((n, [, s]) => n + s, 0) / 16000;
      assert.ok(Math.abs(heard - r.durationSeconds) <= 0.11, `${heard} s of audio for a ${r.durationSeconds} s recording`);
      assert.ok(heard >= min, `only ${heard} s of at least ${min} s arrived`);
    }
    return done[0];
  };
  return { fake, open, go, signIn, record, stop, ready, arrived, close: () => { server.close(); remote.close(); } };
}

async function normal({ fake, open, record, stop, ready, arrived }) {
  const page = await open();
  await record(page);
  await sleep(3000);
  await page.click('#btn-pause');
  await page.until("document.getElementById('rec-state').textContent === 'Paused'");
  await sleep(1000);
  await page.click('#btn-pause');
  await sleep(2500);
  await stop(page);
  await ready(page);
  const [, r] = await arrived({ min: 5 });
  assert.ok(r.partCount >= 3);
  assert.ok(fake.presigned.every((p) => p.startedAt === r.startedAt && p.tzOffsetMinutes === r.tzOffsetMinutes), 'one folder for all parts');
}

async function offline({ fake, open, record, stop, ready, arrived }) {
  const page = await open();
  fake.down = true;
  await record(page);
  await sleep(4500);
  await stop(page);
  await ready(page);
  await sleep(1000);
  assert.deepEqual(fake.uploads, {});
  fake.down = false;
  await arrived({ min: 4 });
}

async function serverErrors({ fake, open, record, stop, ready, arrived }) {
  const page = await open();
  fake.errors = 6;
  await record(page);
  await sleep(4500);
  await stop(page);
  await ready(page);
  await arrived({ min: 4 });
}

/** The tab dies in the middle. Only what wasn't saved yet (10 s in the real app, 0.5 s here) may be missing. */
async function crash({ open, record, arrived }) {
  const page = await open();
  await record(page);
  await sleep(4500);
  await page.send('Page.enable');
  page.send('Page.crash').catch(() => {});
  await sleep(500);
  await open();
  await arrived({ min: 3.5 });
}

async function secondTab({ fake, open, record, stop, ready, arrived }) {
  const page = await open();
  await record(page);
  await sleep(2700);
  const other = await open();
  await sleep(1500);
  assert.deepEqual(fake.completed, {}, 'the second tab finished a recording that is still running');
  await page.send('Page.bringToFront');
  await sleep(1500);
  await stop(page);
  await ready(page);
  await arrived({ min: 5 });
  assert.ok(other);
}

const breakSaving = "window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('full', 'QuotaExceededError'); }; 0";
const repairSaving = 'IDBObjectStore.prototype.put = window.__put; 0';

async function saveFails({ open, record, stop, ready, arrived }) {
  const page = await open();
  await record(page);
  await sleep(1000);
  await page.eval(breakSaving);
  await sleep(2000);
  await page.eval(repairSaving);
  await sleep(2500);
  await stop(page);
  await ready(page, 15000);
  await arrived({ min: 5 });
}

async function saveFailsAtStop({ open, record, stop, ready, arrived }) {
  const page = await open();
  await record(page);
  await sleep(2700);
  await page.eval(breakSaving);
  await sleep(500);
  await stop(page);
  await sleep(2500);
  await page.eval(repairSaving);
  await ready(page, 15000);
  await arrived({ min: 3 });
}

/** Safari can drop the connection to its database while a page is running. */
async function storageLost({ open, record, stop, ready, arrived }) {
  const page = await open();
  await record(page);
  await sleep(1200);
  await page.eval(`(() => { const real = IDBDatabase.prototype.transaction; const dead = new WeakSet(); let armed = true;
    IDBDatabase.prototype.transaction = function (...a) { if (armed && this.name === 'conversation-transcriber') { dead.add(this); armed = false; }
      if (dead.has(this)) throw new DOMException('Connection to Indexed Database server lost', 'UnknownError'); return real.apply(this, a); }; })()`);
  await sleep(3500);
  await stop(page);
  await ready(page, 15000);
  await arrived({ min: 4 });
}

async function signedOut({ fake, open, go, signIn, record, stop, arrived }) {
  const page = await open(62); // the token runs out after 2 s
  await page.eval("localStorage.removeItem('ct.refreshToken')");
  await record(page);
  await sleep(4500);
  await stop(page);
  await page.until("!document.getElementById('view-signin').hidden && document.getElementById('signin-error').textContent.includes('saved on this device')", 5000);
  await signIn(page);
  await go(page);
  await arrived({ min: 4 });
  assert.ok(fake);
}

async function limit({ fake, go, open, record, ready, arrived }) {
  const page = await open();
  await record(page);
  await ready(page, 15000);
  await arrived({ min: 3.9 });
  // At some microphone rates the last moment runs past the limit, which the server refused for good.
  await page.eval(addToQueue([{ id: 'just-over', layout: 2, startedAt: '2026-12-15T10:00:00.000Z', durationSeconds: 4.1 }]));
  await go(page);
  await arriving(() => fake.completed['just-over']);
  assert.equal(fake.completed['just-over'].durationSeconds, 4);
}

async function doubleTap({ open, stop, ready, arrived }) {
  const page = await open();
  await page.eval("document.getElementById('btn-record').click(); document.getElementById('btn-record').click()");
  await page.until("document.getElementById('rec-state').textContent === 'Recording'");
  await sleep(2500);
  await stop(page);
  await ready(page);
  await arrived({ min: 2 });
  assert.equal(await page.eval("document.querySelectorAll('.device-item').length"), 1);
}

const addToQueue = (recs) => `new Promise((done, fail) => { indexedDB.open('conversation-transcriber').onsuccess = (e) => { const tx = e.target.result.transaction(['recordings', 'parts'], 'readwrite');
  const wav = new ArrayBuffer(44 + 64000); const v = new DataView(wav); [...'RIFF'].forEach((c, i) => v.setUint8(i, c.charCodeAt(0))); v.setUint32(40, 64000, true);
  for (const r of ${JSON.stringify(recs)}) { tx.objectStore('recordings').put({ state: 'uploading', partCount: 1, durationSeconds: 2, tzOffsetMinutes: -300, ...r }); tx.objectStore('parts').put({ recordingId: r.id, index: 0, data: wav, samples: 32000 }); }
  tx.oncomplete = () => done(1); tx.onerror = fail; }; })`;

/** One recording that the server refuses must not hold up the others. */
async function badRecording({ open, go, arrived }) {
  const page = await open();
  await page.eval(addToQueue([{ id: 'always-refused', layout: 2, startedAt: '2026-12-15T12:00:00.000Z' }, { id: 'good', layout: 2, startedAt: '2026-12-15T10:00:00.000Z' }]));
  await go(page);
  await arrived({ min: 2 });
}

/** Recorded with the previous app version and still waiting to upload: stays in the old folder. */
async function oldQueue({ fake, open, go, arrived }) {
  const page = await open();
  await page.eval(addToQueue([{ id: 'old', startedAt: '2026-12-15T10:00:00.000Z' }]));
  await go(page);
  await arrived({ min: 2 });
  assert.ok(fake.presigned.every((p) => !('startedAt' in p) && !('tzOffsetMinutes' in p)));
}
