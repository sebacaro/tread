import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const tracker = readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8');
const sessionId = '11111111-1111-4111-8111-111111111111';

// An app shell: a scrolling content area and a bottom bar outside it.
async function phone({ innerHeight = 664 } = {}) {
  const listeners = {};
  const sent = [];
  const node = (parentElement, overflowY = 'visible', extra = {}) => ({
    nodeType: 1, parentElement, overflowY, style: {}, scrollTop: 0, textContent: '',
    getBoundingClientRect: () => ({ bottom: 100, height: 40 }),
    closest: () => null, getAttribute: () => null, computedStyleMap: () => new Map(), ...extra,
  });
  const root = node(null, 'hidden', { dataset: { screen: 'home' }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: innerHeight, bottom: innerHeight }) });
  const scroller = node(root, 'auto', { scrollTop: 200 });
  const tile = node(scroller);
  const tab = node(root, 'visible', { tagName: 'NAV', getBoundingClientRect: () => ({ bottom: innerHeight, width: 390, height: 60 }) });
  const consent = { checked: true, addEventListener() {}, removeEventListener() {}, labels: [] };
  const button = node(root, 'visible', {
    disabled: false, contains: (target) => target === button, insertAdjacentElement() {}, setAttribute() {}, removeAttribute() {}, click() {},
  });
  const elements = { briefStart: button, 'pt-consent': consent, 'pt-replay-consent': { ...consent, checked: false } };
  runInNewContext(tracker, {
    document: {
      currentScript: { dataset: { projectId: 'p', token: 'tok', apiBase: 'https://dashboard.example' } },
      readyState: 'complete', getElementById: (id) => elements[id] ?? null, querySelectorAll: () => [], querySelector: () => root,
      addEventListener: (type, handler) => { listeners[type] = handler; },
    },
    window: { innerWidth: 390, innerHeight, addEventListener() {} },
    getComputedStyle: (element) => ({ overflowY: element.overflowY, position: element.position ?? 'static' }),
    location: { search: '', hash: '', pathname: '/' },
    sessionStorage: { getItem: (key) => (key.startsWith('pt-session:') ? sessionId : null), setItem() {} },
    crypto: webcrypto, URL, URLSearchParams, Date, console: { warn() {} },
    setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {},
    fetch: (url, options) => {
      if (options.method === 'GET') return Promise.resolve(Response.json({status:'active'}));
      if (JSON.parse(options.body).type === 'screen_catalog') return Promise.resolve({ ok: true, status: 202 });
      sent.push({ url, body: JSON.parse(options.body) });
      return Promise.resolve({ ok: true, status: 201, json: async () => ({}) });
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  const click = (target, clientY) => listeners.click({ target, clientX: 67, clientY, preventDefault() {}, stopImmediatePropagation() {} });
  return { sent, button, tile, tab, click };
}

test('the tracker sends the viewport and the layout of each click', async () => {
  const page = await phone();
  page.click(page.button, 500);
  for (let i = 0; i < 5; i++) { page.click(page.tile, 129); page.click(page.tab, 624); }
  await new Promise((resolve) => setImmediate(resolve));

  const session = page.sent.find((request) => request.url.endsWith('/api/sessions')).body;
  assert.equal(session.viewportW, 390);
  assert.equal(session.viewportH, 664);
  const [tile, tab] = page.sent.find((request) => request.url.endsWith('/api/ingest')).body.events.filter((event) => event.type === 'click');
  assert.deepEqual([tile.frameW, tile.frameH, tile.scrollTop, tile.anchor], [390, 664, 200, undefined]);
  assert.deepEqual([tab.frameW, tab.frameH, tab.scrollTop, tab.anchor], [390, 664, undefined, 'bottom']);
});

function sessionsModule(inserted) {
  const insert = () => ({
    values: (values) => {
      inserted.push(values);
      const query = { onConflictDoUpdate: () => query, returning: async () => [values] };
      return Object.assign(Promise.resolve(), query);
    },
  });
  const column = new Proxy({}, { get: (_, name) => name });
  return loadTs('../lib/sessions.ts', {
    '@/lib/db': { db: { insert } },
    '@/db/schema': { events: column, sessions: column },
    'drizzle-orm': { and: () => null, eq: () => null, sql: () => null },
  });
}

test('the server stores the viewport and only plausible click layout values', async () => {
  const inserted = [];
  const sessions = sessionsModule(inserted);
  await sessions.upsertSession({ sessionId, projectId: 'p', pageLoadAt: 0, viewportW: 390, viewportH: 664 });
  await sessions.upsertSession({ sessionId, projectId: 'p', pageLoadAt: 0, viewportW: -1, viewportH: 'x' });
  await sessions.insertEvents('p', sessionId, [
    { type: 'click', x: 0.1, y: 0.2, frameW: 390, frameH: 664, scrollTop: 200.4, anchor: 'bottom' },
    { type: 'click', x: 0.1, y: 0.2, frameW: 0, frameH: 1e9, scrollTop: -3, anchor: '<script>' },
  ]);
  assert.deepEqual([inserted[0].viewportW, inserted[0].viewportH, inserted[1].viewportW, inserted[1].viewportH], [390, 664, null, null]);
  const [good, bad] = inserted[2].map((row) => JSON.parse(JSON.stringify(row.meta)));
  assert.deepEqual(good, { frameW: 390, frameH: 664, scrollTop: 200, anchor: 'bottom' });
  assert.deepEqual(bad, {});
});
