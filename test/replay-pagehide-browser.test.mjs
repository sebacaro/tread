import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { chromePath } from './browser.mjs';

const replayJs = readFileSync(new URL('../public/replay.js', import.meta.url));
const vendorJs = readFileSync(new URL('../public/vendor/rrweb-record.min.js', import.meta.url));

function pageHtml(kind) {
  const cards = kind === 'large' ? 220 : kind === 'moderate' ? 40 : 1;
  const body = Array.from({ length: cards }, (_, i) => `<article class="card"><h2>Tarjeta ${i}</h2><p>${'contenido de pagina '.repeat(kind === 'large' ? 40 : 8)}</p></article>`).join('');
  return `<!doctype html><meta charset="utf-8"><title>replay pagehide ${kind}</title>
    <button id="go">Continuar</button>
    ${body}
    <script src="/replay.js"></script>
    <script>
      window.ready = window.PrototypeReplay.start({
        sessionId: '11111111-1111-4111-8111-111111111111',
        token: 'token', apiBase: '', flushIntervalMs: 60000, maxChunkBytes: 900000,
        masking: { maskAllInputs: false }
      }).then((recorder) => { window.recorder = recorder; return recorder; });
      window.addEventListener('pagehide', () => {
        if (window.recorder) window.recorder.stop({ discard: false, keepalive: true });
      });
    </script>`;
}

function decodeChunk(chunk) {
  return { seq: chunk.seq, size: chunk.body.length, events: JSON.parse(gunzipSync(chunk.body).toString()) };
}

function hasSnapshot(chunk) {
  try { return decodeChunk(chunk).events.some((event) => event.type === 2); }
  catch { return false; }
}

function hasTaskEnd(chunk) {
  try { return decodeChunk(chunk).events.at(-1)?.data?.tag === 'task-end'; }
  catch { return false; }
}

async function withChrome(t, kind, run) {
  const chunks = [];
  const server = createServer((request, response) => {
    const path = request.url.split('?')[0];
    if (request.method === 'POST' && path === '/api/replay') {
      const parts = [];
      request.on('data', (chunk) => parts.push(chunk));
      request.on('end', () => {
        chunks.push({ seq: new URL(request.url, 'http://127.0.0.1').searchParams.get('seq'), body: Buffer.concat(parts) });
        response.writeHead(202, { 'content-type': 'application/json' }).end('{"seq":0}');
      });
      return;
    }
    const routes = {
      '/': { type: 'text/html', body: pageHtml(kind) },
      '/gone': { type: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>gone</title><p>gone</p>' },
      '/replay.js': { type: 'text/javascript', body: replayJs },
      '/vendor/rrweb-record.min.js': { type: 'text/javascript', body: vendorJs },
    };
    const route = routes[path];
    if (!route) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'content-type': route.type }).end(route.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const profile = mkdtempSync(join(tmpdir(), 'tread-replay-pagehide-'));
  const chrome = spawn(chromePath, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const stopChrome = async () => {
    if (chrome.exitCode === null && chrome.signalCode === null) {
      const exited = new Promise((resolve) => chrome.once('exit', resolve));
      chrome.kill();
      const killer = setTimeout(() => { if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGKILL'); }, 2000);
      await exited;
      clearTimeout(killer);
    }
  };
  t.after(async () => {
    await stopChrome();
    server.close();
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const port = await new Promise((resolve, reject) => {
    let log = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start')), 20000);
    chrome.stderr.on('data', (data) => {
      log += data;
      const match = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(origin + '/')}`, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const pending = new Map();
  let nextId = 0;
  socket.onclose = () => {
    for (const resolve of pending.values()) resolve({ error: { message: 'Chrome disconnected' } });
    pending.clear();
  };
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  async function send(method, params) {
    if (socket.readyState !== WebSocket.OPEN) throw new Error('Chrome disconnected');
    const id = ++nextId;
    const reply = new Promise((resolve) => pending.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params }));
    const { result, error } = await reply;
    if (error) throw new Error(error.message);
    return result;
  }
  async function evaluate(expression) {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? 'evaluation failed');
    return result.value;
  }
  async function waitFor(check, label, timeout = 20000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Timed out waiting for ${label}; chunks=${chunks.length}`);
  }
  async function waitForFunction(expression, label) {
    await waitFor(() => evaluate(expression).catch(() => false), label);
  }
  await send('Page.enable');
  await send('Runtime.enable');
  await waitForFunction('Boolean(window.recorder)', 'recorder started');
  assert.ok(await evaluate('window.ready'), 'recorder started');
  try {
    await run({ chunks, evaluate, send, origin, waitFor, waitForFunction });
  } finally {
    socket.close();
    await stopChrome();
  }
}

for (const kind of ['minimal', 'moderate', 'large']) {
  test(`closing a ${kind} page before the 60s flush still stores the snapshot`, {
    skip: !chromePath && 'Chrome not found (set CHROME_PATH)',
    timeout: 45000,
  }, async (t) => {
    await withChrome(t, kind, async ({ chunks, evaluate, send, origin, waitFor, waitForFunction }) => {
      await waitForFunction('Boolean(document.getElementById("go"))', `${kind} page ready`);
      await evaluate('document.getElementById("go").click()');
      await waitFor(() => chunks.some(hasSnapshot), `${kind} snapshot uploaded`);
      const beforeClose = chunks.length;
      const snapshot = chunks.map(decodeChunk).find((chunk) => chunk.events.some((event) => event.type === 2));
      assert.ok(snapshot, `${kind} snapshot must upload before navigation`);
      if (kind !== 'minimal') {
        const raw = Buffer.byteLength(JSON.stringify(snapshot.events));
        assert.ok(snapshot.size < raw, `${kind} snapshot must be compressed gzip, got ${snapshot.size} vs raw ${raw}`);
      }
      const navigation = await send('Page.navigate', { url: origin + '/gone' });
      assert.equal(navigation.errorText, undefined);
      await waitFor(() => chunks.slice(beforeClose).some(hasTaskEnd), `${kind} close chunk`);
      const after = chunks.map(decodeChunk);
      assert.equal(after.some((chunk) => chunk.events.some((event) => event.type === 2)), true);
      const close = after.find((chunk, index) => index >= beforeClose && chunk.events.at(-1)?.data?.tag === 'task-end');
      assert.ok(close, `${kind} close chunk must include task-end`);
      assert.ok(close.size < 52000, `${kind} close chunk ${close.size} must stay under keepalive budget`);
    });
  });
}
