import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const trackerSrc = readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8');
const replaySrc = readFileSync(new URL('../public/replay.js', import.meta.url), 'utf8');

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(check) {
  for (let i = 0; i < 2000 && !check(); i++) await tick();
  assert.ok(check(), 'async tracker/replay operation completed');
}

function bodyBytes(body) {
  if (body == null) return 0;
  if (typeof body === 'string') return Buffer.byteLength(body);
  if (typeof body.size === 'number') return body.size;
  return Buffer.byteLength(String(body));
}

async function pagehideSession({ hangCompression = false } = {}) {
  const listeners = {};
  const fetches = [];
  const warnings = [];
  let now = 1700000000000;
  let emit;
  const storage = new Map();
  const record = (input) => {
    emit = input.emit;
    emit({ type: 4, timestamp: now, data: { width: 390, height: 844 } });
    emit({ type: 2, timestamp: now + 1, data: { node: { textContent: 'masked' } } });
    return () => {};
  };
  record.addCustomEvent = (tag, payload) => emit({ type: 5, timestamp: now, data: { tag, payload } });

  const element = () => ({
    style: {}, children: [], handlers: {}, showModal() {},
    appendChild(child) { this.children.push(child); },
    insertAdjacentElement() {},
    setAttribute() {}, removeAttribute() {}, remove() {},
    addEventListener(type, handler) { this.handlers[type] = handler; },
    removeEventListener(type, handler) { if (this.handlers[type] === handler) delete this.handlers[type]; },
    classList: { add() {} },
  });
  const replayCheckbox = { ...element(), checked: true };
  const consent = { ...element(), checked: false, labels: [element()] };
  const startButton = {
    ...element(), disabled: false, nodeType: 1,
    contains: (target) => target === startButton, parentElement: element(),
  };
  const phone = { dataset: { screen: 'home' }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }) };
  const window = {
    innerWidth: 390, innerHeight: 844,
    addEventListener: (type, handler) => { listeners[type] = handler; },
    rrwebRecord: { record },
  };
  const loadedScripts = [];
  const document = {
    currentScript: { dataset: { projectId: 'test-project', token: 'test-token', studyType: 'task', apiBase: 'https://dashboard.example' } },
    readyState: 'complete',
    createElement: (tag) => ({ ...element(), tagName: String(tag).toUpperCase() }),
    head: { appendChild: (node) => { if (node.tagName !== 'LINK') loadedScripts.push(node); } },
    body: { appendChild() {} },
    getElementById: (id) => ({
      briefStart: startButton, 'pt-consent': consent,
      briefId: { value: 'P01', classList: { add() {} } }, brief: element(),
      'pt-replay-consent': replayCheckbox,
    }[id] || null),
    querySelectorAll: () => [],
    querySelector: () => phone,
    addEventListener: (type, handler) => { listeners[type] = handler; },
    removeEventListener: (type, handler) => { if (listeners[type] === handler) delete listeners[type]; },
    visibilityState: 'visible',
  };

  function click(target) {
    listeners.click({ target, clientX: 120, clientY: 200, preventDefault() {}, stopImmediatePropagation() {} });
  }
  startButton.click = () => click(startButton);

  const context = {
    window, document, AbortController, Blob, Response, TextEncoder, URL, URLSearchParams,
    location: { search: '?ref=campana', hash: '', pathname: '/prototype', href: 'https://prototype.example' },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? (key.startsWith('pt-session:') ? '11111111-1111-4111-8111-111111111111' : null),
      setItem: (key, value) => storage.set(key, value),
    },
    Date: { now: () => now },
    crypto: webcrypto,
    navigator: { sendBeacon: () => true },
    getComputedStyle: () => ({}),
    console: { warn: (...args) => warnings.push(args) },
    CompressionStream: hangCompression ? class {
      constructor() {
        const stream = new TransformStream({ flush() { return new Promise(() => {}); } });
        this.readable = stream.readable;
        this.writable = stream.writable;
      }
    } : CompressionStream,
    setInterval: () => 1, clearInterval() {},
    setTimeout: (callback, delay) => ({ callback, delay }),
    clearTimeout() {},
    fetch: async (url, options = {}) => {
      const size = bodyBytes(options.body);
      const entry = { url: String(url), keepalive: Boolean(options.keepalive), size, body: options.body };
      fetches.push(entry);
      if (String(url).includes('/api/replay')) {
        const raw = Buffer.from(await options.body.arrayBuffer());
        entry.events = JSON.parse(gunzipSync(raw).toString());
        return { status: 202, ok: true, headers: new Headers(), json: async () => ({ seq: 0 }) };
      }
      if (options.method === 'GET') return { ok: true, json: async () => ({ status: 'active' }) };
      const parsed = JSON.parse(options.body);
      entry.json = parsed;
      if (parsed.type === 'screen_catalog') return { ok: true, status: 202 };
      if (String(url).endsWith('/sessions')) {
        return {
          ok: true, status: 201,
          json: async () => ({ replay: { enabled: true, flushIntervalMs: 15000, maxChunkBytes: 900000, masking: {} } }),
        };
      }
      return { ok: true, status: 202, json: async () => ({}) };
    },
  };

  runInNewContext(trackerSrc, context);
  await tick();
  consent.checked = true;
  click(startButton);
  await waitFor(() => loadedScripts.length > 0);
  runInNewContext(replaySrc, Object.assign({}, context, {
    document: Object.assign({}, document, { currentScript: { src: 'https://dashboard.example/replay.js' } }),
  }));
  loadedScripts[0].onload();
  await waitFor(() => typeof emit === 'function');

  return {
    window, fetches, warnings, emit: (event) => emit(event),
    advanceTime: (ms) => { now += ms; },
    hide: () => listeners.pagehide(),
    move: (x, y) => listeners.mousemove({ clientX: x, clientY: y }),
  };
}

test('pagehide 400-cell mousemove grid and replay close share one origin keepalive budget', async () => {
  const session = await pagehideSession({ hangCompression: true });
  for (let i = 0; i < 40; i++) {
    session.emit({ type: 3, timestamp: 1700000000100 + i, data: { text: 'replay-chunk-'.repeat(80), id: i } });
  }
  for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 20; x++) {
      session.advanceTime(175);
      session.move(Math.floor((x + 0.5) * 390 / 20), Math.floor((y + 0.5) * 844 / 20));
    }
  }
  const beforeHide = session.fetches.length;
  session.hide();
  await waitFor(() => session.fetches.slice(beforeHide).some((item) => item.events?.at(-1)?.data?.tag === 'task-end'));
  const after = session.fetches.slice(beforeHide).filter((item) => item.keepalive);
  const ingest = after.filter((item) => String(item.url).includes('/api/ingest'));
  const replay = after.filter((item) => String(item.url).includes('/api/replay'));
  const ingestBytes = ingest.reduce((sum, item) => sum + item.size, 0);
  const replayBytes = replay.reduce((sum, item) => sum + item.size, 0);
  const ingestEvents = ingest.flatMap((item) => item.json?.events || []);
  assert.ok(ingest.length >= 1, 'pagehide must still send ingest');
  assert.equal(ingestEvents.some((event) => event.type === 'abandon'), true, 'abandon must survive ingest trimming');
  assert.ok(ingestBytes <= 10000, `pagehide ingest ${ingestBytes} must stay inside the ingest reserve`);
  assert.ok(replayBytes <= 52000, `replay keepalive ${replayBytes} must stay inside the replay remainder`);
  assert.ok(ingestBytes + replayBytes <= 65536, `origin keepalive ${ingestBytes + replayBytes} exceeds 64 KiB`);
  assert.equal(replay.some((item) => item.events?.at(-1)?.data?.tag === 'task-end'), true);
  assert.equal(replay.some((item) => item.events?.some((event) => event.data?.id === 39)), true, 'pending replay deltas that fit the budget must travel on close');
});
