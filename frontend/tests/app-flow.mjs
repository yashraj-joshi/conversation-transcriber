// The real app against a fake API: open, play, drag, search, offline, recording, sign-out (spec 005).
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { serve, sleep } from './browser.mjs';

const SECONDS = 700;
const KEY = 'transcripts/2026-12/2026-12-14_15-06-18_3f2c9a1b.txt';
const PLAIN = 'transcripts/2026-12/2026-12-10_09-00-00_11111111.txt';
const GONE = 'transcripts/2026-12/2026-12-01_09-00-00_22222222.txt';
const csp = (remote) => `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ${remote}; media-src 'self' blob: ${remote}; object-src 'none'`;

// One sentence every 5 s, spoken for 4 s: sentence n is heard at 5n.
const said = Array.from({ length: SECONDS / 5 }, (_, n) => `Sentence ${n} is ${n % 50 === 7 ? 'about the budget' : 'ordinary'}.`);
const body = `${said.join(' ')}\n`;
let at = 0;
const timing = {
  v: 1, durationSeconds: SECONDS, bodyLength: body.length, gaps: [],
  sentences: said.map((s, n) => { const from = at; at += s.length + 1; return [from, from + s.length, n * 5, n * 5 + 4, 0]; }),
};

function wav() {
  const size = SECONDS * 32000;
  const b = Buffer.alloc(44 + size);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  return b;
}

const token = (claims) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.x`;

export async function appFlow(browser) {
  const audio = wav();
  const fake = { delay: 0, requests: [], links: 0, badLinks: 0, linkMs: 3600_000, gone: new Set(), uploads: [] };
  const doc = (key) => ({
    key, version: `v-${key}`, text: `Title: ${key === KEY ? 'Budget call' : 'Old one'}\nRecorded: 2026-12-14 15:06:18 (UTC-05:00)\nSummary: A summary.\n\n${key === KEY ? body : 'Plain old text.\n\nMore text here.\n'}`,
    timing: key === KEY ? timing : null,
    audio: key === KEY ? { state: 'available', removesAt: '2027-12-15T00:00:00Z' } : { state: 'expired', removesAt: '2026-12-11T12:00:00Z' },
  });
  const item = (key, title) => ({ key, name: key.split('/')[2], recordedAt: '2026-12-14 15:06:18', size: 1, title, summary: 'A summary.' });

  // The API and storage are on another origin, as in production: the service worker must not touch them.
  const remote = await serve(async (req, res, url) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    if (req.method === 'OPTIONS') { res.writeHead(204).end(); return true; }
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data)); return true; };
    if (url.pathname === '/audio.wav') {
      if (Number(url.searchParams.get('n')) <= fake.badLinks) { res.writeHead(403).end(); return true; }
      const [from, to] = (req.headers.range || 'bytes=0-').slice(6).split('-');
      const start = Number(from);
      const end = Math.min(to ? Number(to) : audio.length - 1, start + 2_000_000, audio.length - 1);
      res.writeHead(206, { 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'Content-Range': `bytes ${start}-${end}/${audio.length}`, 'Content-Length': end - start + 1 }).end(audio.subarray(start, end + 1));
      return true;
    }
    if (url.pathname === '/s3') { req.resume(); req.on('end', () => res.writeHead(204).end()); return true; }
    if (!url.pathname.startsWith('/api/')) return false;
    let sent = '';
    for await (const chunk of req) sent += chunk;
    const path = url.pathname.slice(4);
    const key = url.searchParams.get('key');
    fake.requests.push(`${req.method} ${path}${key ? ` ${key}` : ''}${url.searchParams.get('version') ? ' +version' : ''}`);
    await sleep(fake.delay);
    if (path === '/transcripts/months') return json(200, { months: ['2026-12'] });
    if (path === '/transcripts') return json(200, { items: [item(KEY, 'Budget call'), item(PLAIN, 'Old one'), item(GONE, 'Gone')].filter((i) => !fake.gone.has(i.key)) });
    if (path === '/transcript/audio') {
      fake.links++;
      return json(200, { url: `${remote.base}/audio.wav?n=${fake.links}`, expiresAt: new Date(Date.now() + fake.linkMs).toISOString() });
    }
    if (path === '/transcript') {
      if (fake.gone.has(key)) return json(404, { error: 'transcript not found' });
      const d = doc(key);
      return json(200, url.searchParams.get('version') === d.version ? { key, version: d.version, notModified: true } : d);
    }
    if (path === '/uploads') { fake.uploads.push(JSON.parse(sent)); return json(200, { url: `${remote.base}/s3`, fields: {} }); }
    if (path.endsWith('/complete')) return json(202, { state: 'transcribing', updatedAt: '2026-12-15T00:00:00Z' });
    return json(200, { state: 'transcribing', items: [] });
  });
  const server = await serve((req, res, url) => {
    if (url.pathname !== '/config.js') return false;
    res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(`window.APP_CONFIG = { region: 'none', userPoolClientId: 'x', apiUrl: '${remote.base}/api' };`);
    return true;
  }, { 'Content-Security-Policy': csp(remote.base) });

  const shot = (page, name) => process.env.SHOTS && page.screenshot(join(process.env.SHOTS, `${name}.png`));
  const start = async (options) => {
    const page = await browser.open(`${server.base}/tests/library.test.html?blank`, options);
    await sleep(300);
    await page.eval(`sessionStorage.setItem('ct.idToken', '${token({ exp: 4e9 })}'); localStorage.setItem('ct.refreshToken', 'r'); localStorage.setItem('ct.email', 'a@example.com')`);
    page.errors.length = 0;
    await page.send('Page.navigate', { url: `${server.base}/index.html` });
    await page.until("!document.getElementById('view-record')?.hidden");
    return page;
  };
  const seconds = (clock) => clock.split(':').reduce((n, p) => n * 60 + Number(p), 0);
  const text = (page, id) => page.eval(`document.getElementById('${id}').textContent`);
  const now = async (page) => seconds(await text(page, 'pl-time'));
  const openItem = (page, key) => page.eval(`document.querySelector('.tx-item[data-key="${key}"]').click()`);
  const titled = (page, title) => page.until(`document.getElementById('tx-title').textContent === '${title}'`);

  try {
    // --- open, play, follow
    const page = await start();
    await page.eval("document.querySelector('.tab[data-view=transcripts]').click()");
    await page.until(`document.querySelector('.tx-item[data-key="${KEY}"]')`);
    await openItem(page, KEY);
    await titled(page, 'Budget call');
    assert.equal(await page.eval("document.querySelectorAll('.sentence').length"), said.length);
    assert.equal(await page.eval("document.querySelector('.sentence[data-i=\"13\"]').textContent"), '1:05Sentence 13 is ordinary.');
    await page.until("document.getElementById('pl-note').textContent.startsWith('Audio kept until')");
    await page.click('#pl-play');
    await page.until("document.getElementById('pl-time').textContent === '0:02'");
    assert.equal(await text(page, 'pl-play'), 'Pause');
    assert.equal(await page.eval("document.querySelector('.sentence.now').dataset.i"), '0');
    assert.equal(await text(page, 'pl-next'), said[1]);

    // --- drag while playing: text follows the finger at once, audio moves only on release
    const heard = () => fake.requests.length;
    const before = heard();
    let frames = await page.eval("window.__n = 0; new MutationObserver(() => window.__n++).observe(document.getElementById('pl-time'), { childList: true, characterData: true, subtree: true }); 0");
    await page.mouse('mousePressed', await page.point('#pl-slider', 0.1));
    for (let x = 0.1; x <= 0.7; x += 0.02) await page.mouse('mouseMoved', await page.point('#pl-slider', x));
    await sleep(60);
    frames = await page.eval('window.__n');
    const value = Number(await page.eval("document.getElementById('pl-slider').value"));
    assert.ok(value > 400 && value < 560, `slider at ${value}`);
    assert.ok(Math.abs((await now(page)) - value) <= 1);
    assert.equal(await text(page, 'pl-current') || await text(page, 'pl-previous'), said[Math.floor(value / 5)]);
    assert.ok(frames > 10, `the clock changed ${frames} times while dragging`);
    assert.equal(heard(), before, 'dragging must not call the server');
    await page.mouse('mouseReleased', await page.point('#pl-slider', 0.7));
    const released = Number(await page.eval("document.getElementById('pl-slider').value"));
    await sleep(1500);
    assert.ok(await now(page) >= Math.floor(released) && await now(page) <= released + 3, `${await now(page)} after release at ${released}`);
    assert.equal(await text(page, 'pl-play'), 'Pause');
    const inView = (selector) => page.eval(`(r => r.top > 60 && r.bottom < innerHeight)(document.querySelector('${selector}').getBoundingClientRect())`);
    assert.ok(await inView('.sentence.now'), 'the spoken sentence is on screen');
    await shot(page, 'desktop-playing');

    // --- scrolling away stops following; Follow returns
    await page.eval("window.dispatchEvent(new WheelEvent('wheel')); window.scrollTo(0, 0)");
    await page.until("!document.getElementById('pl-follow').hidden");
    await sleep(5500);
    assert.equal(await page.eval('window.scrollY'), 0, 'the page must not pull the reader back');
    await page.click('#pl-follow');
    await sleep(200);
    assert.ok(await inView('.sentence.now'));

    // --- tap a sentence, skip, speed, keyboard
    await page.eval("document.querySelector('.sentence[data-i=\"100\"]').scrollIntoView({ block: 'center' })");
    await page.click('.sentence[data-i="100"] .said');
    await page.until("document.querySelector('.sentence.now')?.dataset.i === '100'");
    await page.click('#pl-play');
    await page.until("document.getElementById('pl-play').textContent === 'Play'");
    const paused = await now(page);
    await page.click('#pl-back');
    await page.until(`document.getElementById('pl-time').textContent !== '${await text(page, 'pl-time')}' || true`);
    await sleep(100);
    assert.equal(await now(page), paused - 10);
    await page.eval("document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
    await sleep(100);
    assert.equal(await now(page), paused);

    // --- search: typing doesn't move the audio, stepping does, and playback stays paused
    await page.click('#tx-query');
    await page.send('Input.insertText', { text: 'THE budget' });
    await page.until("document.getElementById('tx-found').textContent === '3 matches'");
    assert.equal(await now(page), paused);
    assert.equal(await page.eval("CSS.highlights.get('ct-match').size"), 3);
    assert.ok(await page.eval("(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean))(document.getElementById('pl-marks'))"), 'matches are marked on the slider');
    await page.click('#tx-next');
    await sleep(100);
    assert.equal(await text(page, 'tx-found'), '1 of 3');
    assert.equal(await now(page), 35);
    await page.click('#tx-next');
    await sleep(100);
    assert.equal(await now(page), 285);
    assert.ok(await inView('.sentence[data-i="57"]'));
    assert.equal(await text(page, 'pl-play'), 'Play');
    await shot(page, 'desktop-search');
    await page.eval("(q => { q.value = 'zebra'; q.dispatchEvent(new Event('input')); })(document.getElementById('tx-query'))");
    await page.until("document.getElementById('tx-found').textContent === 'No matches'");
    assert.equal(await now(page), 285);

    // --- going back and forth is instant even with a slow server, and the position is remembered
    await openItem(page, PLAIN);
    await titled(page, 'Old one');
    assert.match(await text(page, 'pl-note'), /^Audio was removed on /);
    assert.equal(await page.eval("document.getElementById('pl-play').offsetParent"), null);
    assert.equal(await page.eval("document.getElementById('tx-text').textContent"), 'Plain old text.\n\nMore text here.\n');
    fake.delay = 1500;
    fake.requests.length = 0;
    const wait = await page.eval(`new Promise((done) => { const t = performance.now(); document.querySelector('.tx-item[data-key="${KEY}"]').click();
      const look = () => document.getElementById('tx-title').textContent === 'Budget call' && document.querySelectorAll('.sentence').length ? done(performance.now() - t) : requestAnimationFrame(look); look(); })`);
    assert.ok(wait < 200, `a saved transcript took ${wait} ms`);
    await page.until("document.getElementById('pl-time').textContent === '4:45'");
    await sleep(1800);
    assert.ok(fake.requests.includes(`GET /transcript ${KEY} +version`));
    assert.ok(!fake.requests.some((r) => r.startsWith('GET /transcripts')), 'opening must not reload the list');
    fake.delay = 0;

    // --- a link that stops working is replaced; one about to expire is renewed while playing
    fake.badLinks = fake.links + 1;
    fake.linkMs = 10 * 60_000 + 2500;
    await openItem(page, PLAIN);
    await titled(page, 'Old one');
    await openItem(page, KEY);
    await titled(page, 'Budget call');
    const links = fake.links;
    await sleep(1500); // first link is refused, the second works
    await page.click('#pl-play');
    await page.until("document.getElementById('pl-time').textContent === '4:46'", 10000);
    await page.until('true');
    for (let i = 0; i < 100 && fake.links < links + 3; i++) await sleep(100);
    assert.ok(fake.links >= links + 3, 'the link was renewed');
    fake.linkMs = 3600_000;
    const t1 = await now(page);
    await sleep(2500);
    const t2 = await now(page);
    assert.ok(t2 > t1 && t2 - t1 <= 5, `continues after renewal: ${t1} -> ${t2}`);

    // --- offline: saved transcripts open, others explain themselves
    await page.click('#pl-play');
    await page.eval("indexedDB.open('ct-library').onsuccess = (e) => { e.target.result.transaction('transcripts', 'readwrite').objectStore('transcripts').delete('" + GONE + "'); e.target.result.close(); }; 0");
    await page.offline(true);
    await openItem(page, PLAIN);
    await titled(page, 'Old one');
    await openItem(page, GONE);
    await titled(page, 'Not available offline');
    await page.offline(false);

    // --- deleted on another device
    await openItem(page, PLAIN);
    await titled(page, 'Old one');
    await openItem(page, KEY);
    await titled(page, 'Budget call');
    fake.gone.add(PLAIN);
    await openItem(page, PLAIN);
    await page.until("document.getElementById('notice-text').textContent.startsWith('This transcript was deleted')");
    await page.until(`!document.querySelector('.tx-item[data-key="${PLAIN}"]')`);

    // --- recording stops playback, and uploads go to the dated folder
    await openItem(page, KEY);
    await titled(page, 'Budget call');
    await sleep(300);
    await page.click('#pl-play');
    await page.until("document.getElementById('pl-play').textContent === 'Pause'");
    await page.eval("document.querySelector('.tab[data-view=record]').click()");
    assert.equal(await text(page, 'pl-play'), 'Play');
    await page.click('#btn-record');
    await page.until("document.getElementById('rec-state').textContent === 'Recording'");
    await page.eval("document.querySelector('.tab[data-view=transcripts]').click()");
    assert.equal(await page.eval("document.getElementById('pl-play').disabled"), true);
    await page.eval("document.querySelector('.tab[data-view=record]').click()");
    await sleep(2000);
    await page.click('#btn-stop');
    for (let i = 0; i < 80 && !fake.uploads.length; i++) await sleep(100);
    assert.match(fake.uploads[0].startedAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    assert.equal(typeof fake.uploads[0].tzOffsetMinutes, 'number');

    // --- sign-out removes everything
    await page.eval("document.getElementById('signout').click()");
    await page.until("!document.getElementById('view-signin').hidden");
    await sleep(300);
    const left = await page.eval(`new Promise((done) => { indexedDB.open('ct-library').onsuccess = (e) => { const tx = e.target.result.transaction(['transcripts', 'lists', 'positions']);
      const counts = []; for (const s of ['transcripts', 'lists', 'positions']) tx.objectStore(s).count().onsuccess = (r) => counts.push(r.target.result); tx.oncomplete = () => done(counts); }; })`);
    assert.deepEqual(left, [0, 0, 0]);
    assert.ok(!(await page.eval('document.body.textContent')).includes('Sentence 13'));
    const unexpected = page.errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|status of 40[34]/.test(e));
    assert.deepEqual(unexpected, [], 'the app threw errors or broke the security policy');

    // --- phone size
    fake.gone.clear();
    const phone = await start({ width: 390, height: 844, mobile: true });
    await phone.eval("document.querySelector('.tab[data-view=transcripts]').click()");
    await phone.until(`document.querySelector('.tx-item[data-key="${KEY}"]')`);
    await openItem(phone, KEY);
    await titled(phone, 'Budget call');
    await phone.until("document.getElementById('pl-note').textContent.startsWith('Audio kept until')");
    await phone.eval("document.querySelector('.sentence[data-i=\"60\"]').scrollIntoView({ block: 'center' })");
    await phone.click('.sentence[data-i="60"] .said');
    await phone.until("document.querySelector('.sentence.now')?.dataset.i === '60'");
    await sleep(400);
    await shot(phone, 'phone');
    const box = (selector) => phone.eval(`(r => ({ top: r.top, bottom: r.bottom }))(document.querySelector('${selector}').getBoundingClientRect())`);
    assert.ok((await box('#tx-search')).top >= (await box('.topbar')).bottom - 2, 'the header must not cover the search box');
    assert.ok(Math.abs((await box('#pl-play')).top - (await box('#pl-rate')).top) < 8, 'the player buttons are on one line');
    assert.ok(await phone.eval('document.documentElement.scrollWidth <= innerWidth'), 'no sideways scrolling');
    assert.ok(await phone.eval("document.getElementById('player').getBoundingClientRect().height < innerHeight * 0.4"), 'the player leaves room to read');
    assert.deepEqual(phone.errors, []);
  } finally {
    server.close();
    remote.close();
  }
}
