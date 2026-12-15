// Helpers for browser tests: a static server with optional extra routes, and headless Chrome over DevTools.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, extname, dirname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** route(req, res, url) may answer a request itself and return true. */
export async function serve(route = () => false, headers = {}) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (await route(req, res, url)) return;
    const path = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!path.startsWith(root)) return res.writeHead(403).end();
    let body;
    try {
      body = await readFile(path);
    } catch {
      return res.writeHead(404).end();
    }
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', ...headers }).end(body);
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

export async function launch() {
  const profile = await mkdtemp(join(tmpdir(), 'ct-chrome-'));
  const proc = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--mute-audio', `--user-data-dir=${profile}`,
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--remote-debugging-port=0', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) resolve(m[1]);
    });
    proc.on('exit', () => reject(new Error('Chrome exited')));
    setTimeout(() => reject(new Error('Chrome did not start')), 15000).unref();
  });
  const socket = new WebSocket(wsUrl);
  await new Promise((r) => socket.addEventListener('open', r, { once: true }));
  let nextId = 1;
  const pending = new Map();
  const pages = new Map();
  socket.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    const page = pages.get(msg.sessionId);
    if (!page) return;
    if (msg.method === 'Runtime.exceptionThrown') page.errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') page.errors.push(`${msg.params.entry.text} ${msg.params.entry.url || ''}`);
    if (msg.method === 'Page.javascriptDialogOpening') page.send('Page.handleJavaScriptDialog', { accept: true });
  });
  const raw = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });

  async function open(url, { width = 1200, height = 800, mobile = false } = {}) {
    const { targetId } = await raw('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await raw('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => raw(method, params, sessionId);
    const page = { errors: [], send };
    pages.set(sessionId, page);
    for (const domain of ['Runtime', 'Log', 'Page', 'Network']) await send(`${domain}.enable`);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
    page.eval = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) throw new Error(`${expression}\n${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`);
      return r.result.value;
    };
    page.until = async (expression, ms = 8000) => {
      const end = Date.now() + ms;
      for (;;) {
        const value = await page.eval(expression).catch(() => null);
        if (value) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for: ${expression}`);
        await sleep(25);
      }
    };
    page.point = (selector, x = 0.5, y = 0.5) => page.eval(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.left + r.width * ${x}, r.top + r.height * ${y}]; })()`);
    page.mouse = (type, [x, y]) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    page.click = async (selector) => {
      const at = await page.point(selector);
      await page.mouse('mousePressed', at);
      await page.mouse('mouseReleased', at);
    };
    page.offline = (offline) => send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    page.screenshot = async (file) => writeFile(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    await send('Page.navigate', { url });
    return page;
  }

  return {
    open,
    close: async () => {
      socket.close();
      proc.kill();
      await new Promise((r) => { proc.once('exit', r); setTimeout(r, 3000).unref(); });
      await rm(profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}
