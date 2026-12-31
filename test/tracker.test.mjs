import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';
import ts from 'typescript';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match.js';

const tracker = readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8');

async function prototype({ returnOrigin = 'https://research.example', studyProtocol = false, studyType = 'task', status = 201, delaySession = false, delayIngest = false, search = '?ref=campana', hash = '', rateLimit = false, beaconAccepted = true, replayConsent = false, replayEnabled = false, replayCheckboxExists = true, interactionCheckboxExists = true, startDisabled = false, storage = new Map(), completionStorage = new Map(), projectId = 'test-project', now = Date.now() } = {}) {
  const listeners = {};
  const accepted = [];
  const sessionPosts = [];
  const timers = [];
  const warnings = [];
  let nativeStarts = 0;
  let nativeStart = () => {};
  let created = false;
  let sessionKeepalive = false;
  let releaseSession;
  const pendingIngest = [];
  let attempts = 0;
  const loadedScripts = [];
  const preloads = [];
  const insertions = [];
  const attributes = {};
  const element = () => ({
    style: {}, children: [], handlers: {}, showModal() {},
    appendChild(child) { this.children.push(child); },
    insertAdjacentElement(position, child) { insertions.push({ anchor: this, position, child }); },
    setAttribute(key, value) { attributes[key] = value; },
    removeAttribute(key) { delete attributes[key]; }, remove() {},
    addEventListener(type, handler) { this.handlers[type] = handler; },
    removeEventListener(type, handler) { if (this.handlers[type] === handler) delete this.handlers[type]; },
    classList: { add() {} },
  });
  const replayCheckbox = { ...element(), checked: replayConsent };
  const nativeConsentLabel = element();
  const consent = { ...element(), checked: false, labels: [nativeConsentLabel] };
  const styleReads = [];
  const nativeLabelStyle = {
    fontSize: '12px', fontFamily: 'Georgia, serif', fontWeight: '400', fontStyle: 'normal',
    lineHeight: '18px', letterSpacing: '0.2px', color: 'rgb(100, 116, 139)',
    gap: '6px', alignItems: 'center', marginTop: '12px', marginBottom: '12px',
  };
  const nativeInputStyle = {
    width: '16px', height: '16px', marginTop: '3px', marginRight: '2px',
    marginBottom: '3px', marginLeft: '2px', accentColor: 'rgb(0, 90, 200)',
  };
  const startButton = { ...element(), disabled: startDisabled, nodeType: 1, contains: (target) => target === startButton, parentElement: element() };
  const phone = { dataset: { screen: 'home' }, getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 844 }) };
  const location = { search, hash, pathname: '/prototype' };
  const window = { crypto: webcrypto, addEventListener: (type, handler) => { listeners[type] = handler; } };
  const elements = { briefStart: startButton, 'pt-consent': interactionCheckboxExists ? consent : null, briefId: { value: 'P01', classList: { add() {} } }, brief: element(), 'pt-replay-consent': replayCheckboxExists ? replayCheckbox : null };

  function click(target) {
    let blocked = false;
    listeners.click({ target, clientX: 120, clientY: 200, preventDefault() {}, stopImmediatePropagation() { blocked = true; } });
    if (target === startButton && !blocked) { nativeStarts++; nativeStart(); }
  }
  startButton.click = () => click(startButton);

  runInNewContext(tracker, {
    document: {
      currentScript: { dataset: { studyProtocol: studyProtocol ? '1' : undefined, projectId, token: 'test-token', studyType, apiBase: 'https://dashboard.example' } },
      readyState: 'complete',
      createElement: (tag) => ({ ...element(), tagName: tag.toUpperCase() }),
      head: { appendChild: (node) => (node.tagName === 'LINK' ? preloads : loadedScripts).push(node) },
      body: { appendChild() {} },
      getElementById: (id) => elements[id],
      querySelectorAll: () => [], querySelector: () => phone,
      addEventListener: (type, handler) => { listeners[type] = handler; },
    },
    window,
    AbortController,
    console: { warn: (...args) => warnings.push(args) },
    getComputedStyle: (target) => {
      styleReads.push(target);
      return target === consent ? nativeInputStyle : nativeLabelStyle;
    },
    location,
    history: { state: null, replaceState: (_state, _title, url) => { location.hash = new URL(url, 'https://prototype.example').hash; } },
    localStorage: { getItem: (key) => completionStorage.get(key), setItem: (key, value) => completionStorage.set(key, value) },
    sessionStorage: { getItem: (key) => storage.get(key) ?? (key.startsWith('pt-session:') ? '11111111-1111-4111-8111-111111111111' : null), setItem: (key, value) => storage.set(key, value) },
    Date: { now: () => now },
    crypto: webcrypto,
    URLSearchParams,
    URL,
    Blob,
    // A browser accepting a beacon does not mean the API accepted its payload.
    navigator: { sendBeacon: () => beaconAccepted },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { if (timer) timer.cancelled = true; },
    fetch: async (url, options) => {
      if (options.method === 'GET') return { ok: true, json: async () => ({ status: 'active' }) };
      if (JSON.parse(options.body).type === 'screen_catalog') return { ok: true, status: 202 };
      assert.equal(options.credentials, 'same-origin');
      if (options.headers['x-project-token'] !== 'test-token') return { ok: false, status: 401 };
      if (url.endsWith('/sessions')) {
        sessionPosts.push({body: JSON.parse(options.body), headers: options.headers});
        sessionKeepalive = options.keepalive;
        if (delaySession) await new Promise((resolve) => { releaseSession = resolve; });
        created = status === 201;
        return { ok: created, status, json: async () => ({ replay: { enabled: replayEnabled }, returnOrigin }) };
      }
      if (url.endsWith('/replay/withdraw')) return { ok: true, status: 204 };
      attempts += 1;
      if (rateLimit && attempts === 1) return { ok: false, status: 429 };
      if (!created) return { ok: false, status: 409 };
      assert.equal(options.keepalive, true);
      accepted.push(JSON.parse(options.body));
      if (delayIngest) await new Promise((resolve) => pendingIngest.push(resolve));
      return { ok: true, status: 202 };
    },
  });

  await flush();
  return {
    accepted, sessionPosts, timers, window, loadedScripts, preloads, insertions, nativeConsentLabel, startButton, styleReads, warnings, consent, location,
    onNativeStart: (callback) => { nativeStart = callback; },
    advanceTime: (ms) => { now += ms; },
    changeReplayConsent: (checked) => { replayCheckbox.checked = checked; replayCheckbox.handlers.change?.(); },
    get nativeStarts() { return nativeStarts; },
    start: () => { consent.checked = true; click(startButton); },
    hit: () => click({ nodeType: 1, closest: (selector) => selector === '[data-hotspot]' ? { dataset: { hotspot: 'confirmar' } } : null }),
    stop: () => click({ nodeType: 1, closest: (selector) => selector === '.stop-hand,[data-action="stop-session"]' ? {} : null }),
    setScreen: (screen) => { phone.dataset.screen = screen; },
    hide: () => listeners.pagehide(),
    releaseSession: () => releaseSession(),
    releaseIngest: () => pendingIngest.splice(0).forEach((resolve) => resolve()),
    get attempts() { return attempts; },
    get sessionKeepalive() { return sessionKeepalive; },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('real tracker protocol payload preserves declined replay through schema and persistence', async () => {
  const { ingestBodySchema } = loadTs('../lib/ingest-schema.ts');
  const p = await prototype({ studyProtocol: true, replayConsent: false });
  p.start();
  await flush();
  p.hit(); p.hide();
  await flush();
  assert.ok(p.accepted.length);
  let inserted;
  const sessions = loadTs('../lib/sessions.ts', {
    '@/lib/db': { db: { insert: () => ({ values: async rows => { inserted = rows; } }) } },
    '@/db/schema': {},
  });
  for (const batch of p.accepted) {
    const parsed = ingestBodySchema.safeParse(batch);
    assert.equal(parsed.success, true, JSON.stringify(parsed.error));
    await sessions.insertEvents('project', batch.sessionId, parsed.data.events);
  }
  assert.equal(inserted[0].meta.replayStatus, 'declined');
  assert.ok(inserted.some(row => row.type === 'click'));
});

test('schema and persistence cover every replay startup status in the deployed tracker', async () => {
  const { ingestBodySchema } = loadTs('../lib/ingest-schema.ts');
  const statuses = new Set([...tracker.matchAll(/releaseStart\('([^']+)'\)/g)].map(match => match[1]));
  for (const status of ['ready', 'unsupported', 'disabled', 'withdrawn']) statuses.add(status);
  let inserted;
  const sessions = loadTs('../lib/sessions.ts', {
    '@/lib/db': { db: { insert: () => ({ values: async rows => { inserted = rows; } }) } }, '@/db/schema': {},
  });
  for (const replayStatus of statuses) {
    const event = { type: 'start', t: 0, replayStatus };
    assert.equal(ingestBodySchema.safeParse({ sessionId: '11111111-1111-4111-8111-111111111111', events: [event] }).success, true, replayStatus);
    await sessions.insertEvents('project', 'session', [event]);
    assert.equal(inserted[0].meta.replayStatus, replayStatus);
  }
});

const returnSearch = '?ref=campaign&return_to=' + encodeURIComponent('https://research.example/complete?run=123&screen=old&t=999#result');

test('normal completion returns after final send with finish-time screen and elapsed milliseconds', async () => {
  for (const studyType of ['task', 'first_click']) {
    const p = await prototype({ studyType, delayIngest: true, search: returnSearch });
    p.start();
    p.advanceTime(1250);
    p.setScreen('confirmation & done');
    if (studyType === 'first_click') p.hit();
    else p.stop();
    await flush();
    assert.equal(p.location.href, undefined, 'must wait for the final send');
    p.setScreen('later-screen');
    p.advanceTime(500);
    p.releaseIngest();
    await flush();
    assert.equal(typeof p.location.href, 'string');
    const target = new URL(p.location.href);
    assert.equal(target.origin + target.pathname, 'https://research.example/complete');
    assert.equal(target.searchParams.get('run'), '123');
    assert.equal(target.searchParams.get('screen'), 'confirmation & done');
    assert.equal(target.searchParams.get('t'), '1250');
    assert.equal(target.searchParams.getAll('screen').length, 1);
    assert.equal(target.searchParams.getAll('t').length, 1);
    assert.equal(target.hash, '#result');
    const finish = p.accepted.flatMap(({ events }) => events).find(({ type }) => type === 'finish');
    assert.equal(finish.screen, target.searchParams.get('screen'));
    assert.equal(finish.t, Number(target.searchParams.get('t')));
  }
});

test('return navigation waits for a pending session creation', async () => {
  const p = await prototype({ studyType: 'first_click', delaySession: true, search: returnSearch });
  p.start(); p.hit();
  await flush();
  assert.equal(p.location.href, undefined);
  assert.equal(p.attempts, 0);
  p.releaseSession();
  await flush();
  assert.equal(typeof p.location.href, 'string');
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'click', 'finish']);
});

test('return navigation waits for an existing 429 retry to deliver the final batch', async () => {
  const p = await prototype({ search: returnSearch, rateLimit: true });
  p.start(); p.stop();
  await flush();
  assert.equal(p.location.href, undefined);
  assert.equal(p.attempts, 1);
  assert.equal(p.timers[0].delay, 1000);
  p.timers[0].callback();
  await flush();
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'click', 'finish']);
  assert.equal(typeof p.location.href, 'string');
});

test('pagehide during a 429 delay cancels both the retry and the pending return', async () => {
  const p = await prototype({ search: returnSearch, rateLimit: true });
  p.start(); p.stop();
  await flush();
  p.hide();
  p.timers[0].callback();
  await flush();
  assert.equal(p.location.href, undefined);
  assert.equal(p.attempts, 1);
});

test('pagehide never returns, including while normal completion has a pending send', async () => {
  for (const finishing of [false, true]) {
    const p = await prototype({ search: returnSearch, delayIngest: true });
    p.start();
    if (finishing) p.stop();
    await flush();
    p.hide();
    await flush();
    p.releaseIngest();
    await flush();
    assert.equal(p.location.href, undefined);
    assert.equal(p.accepted.flatMap(({ events }) => events).some(({ type }) => type === 'abandon'), !finishing);
  }
});

test('return_to is followed only to the origin the session answer allows, without credentials', async () => {
  // A return_to typed straight into the prototype address, the share page bypassed.
  for (const [returnTo, allowed] of [
    ['https://evil.example/complete', 'https://research.example'],
    ['https://research.example.evil/complete', 'https://research.example'],
    ['https://user:secret@research.example/complete', 'https://research.example'],
    ['https://research.example/complete', null],
    ['https://research.example/complete', 42],
  ]) {
    for (const studyType of ['task', 'first_click']) {
      const p = await prototype({ studyType, search: '?return_to=' + encodeURIComponent(returnTo), returnOrigin: allowed });
      p.start();
      if (studyType === 'first_click') p.hit(); else p.stop();
      await flush();
      assert.equal(p.location.href, undefined, `${returnTo} with ${allowed}`);
      assert.equal(p.accepted.flatMap(({ events }) => events).filter(({ type }) => type === 'finish').length, 1);
    }
  }
});

test('missing, malformed or non-HTTP return_to keeps the existing completion behavior', async () => {
  for (const search of ['', '?return_to=bad', '?return_to=javascript%3Aalert(1)', '?return_to=' + encodeURIComponent('/relative')]) {
    const p = await prototype({ search });
    p.start(); p.stop();
    await flush();
    assert.equal(p.location.href, undefined);
    assert.equal(p.accepted.flatMap(({ events }) => events).filter(({ type }) => type === 'finish').length, 1);
  }
});

test('delivers authenticated start, click and finish even when sendBeacon is available', async () => {
  const p = await prototype();
  p.start();
  p.hit();
  p.window.PrototypeTracker.finish();
  await flush();
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'click', 'finish']);
  assert.equal(p.accepted[0].events[0].ref, 'campana');
  assert.equal(p.accepted[0].events[1].hotspotId, 'confirmar');
});

test('first-click waits for session creation before delivering its final batch', async () => {
  const p = await prototype({ studyType: 'first_click', delaySession: true, beaconAccepted: false });
  p.start();
  p.hit();
  await flush();
  assert.equal(p.attempts, 0);
  assert.equal(p.sessionKeepalive, true);
  p.releaseSession();
  await flush();
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'click', 'finish']);
});

test('does not submit events if the API rejects session creation', async () => {
  const p = await prototype({ status: 403, beaconAccepted: false });
  p.start();
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.attempts, 0);
});

test('pagehide delivers abandonment and sends nothing before consent', async () => {
  const p = await prototype();
  p.hide();
  await flush();
  assert.equal(p.attempts, 0);
  p.start();
  p.hide();
  await flush();
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'abandon']);
});

test('pagehide stops an active replay recorder with keepalive and skips replay without consent', async () => {
  const declined = await prototype({ replayConsent: false, replayEnabled: true });
  declined.start();
  await flush();
  declined.hide();
  await flush();
  assert.equal(declined.loadedScripts.length, 0);
  assert.deepEqual(declined.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'abandon']);

  const p = await prototype({ replayConsent: true, replayEnabled: true });
  const stops = [];
  p.window.PrototypeReplay = { start: async () => ({ stop: (options) => stops.push(options), markTaskStart() {} }) };
  p.start();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  p.hit();
  p.hide();
  await flush();
  assert.equal(stops.length, 1);
  assert.equal(stops[0].discard, false);
  assert.equal(stops[0].keepalive, true);
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'click', 'abandon']);
});

test('preserves the batch when retrying a rate-limited request', async () => {
  const p = await prototype({ rateLimit: true });
  p.start();
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.timers.length, 1);
  assert.equal(p.timers[0].delay, 1000);
  p.timers[0].callback();
  await flush();
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'finish']);
});

const configModule = { exports: {} };
runInNewContext(ts.transpileModule(readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText, { exports: configModule.exports, __dirname: fileURLToPath(new URL('..', import.meta.url)), process: { env: { NODE_ENV: 'production' } } });
const rules = await configModule.exports.default.headers?.() ?? [];
function headersFor(path) {
  return new Headers(rules.filter(({ source }) => getPathMatch(source)(path)).flatMap(({ headers }) => headers.map(({ key, value }) => [key, value])));
}

test('permits token-authenticated cross-origin POSTs only on tracker endpoints', async () => {
  for (const path of ['/api/ingest', '/api/sessions', '/api/sessions/11111111-1111-4111-8111-111111111111/finish', '/api/replay', '/api/replay/withdraw']) {
    const headers = headersFor(path);
    assert.equal(headers.get('Access-Control-Allow-Origin'), '*', path);
    assert.match(headers.get('Access-Control-Allow-Methods'), /\bPOST\b/);
    assert.match(headers.get('Access-Control-Allow-Methods'), /\bOPTIONS\b/);
    assert.match(headers.get('Access-Control-Allow-Headers'), /\bx-project-token\b/i);
    assert.match(headers.get('Access-Control-Allow-Headers'), /\bContent-Type\b/i);
    assert.equal(headers.has('Access-Control-Allow-Credentials'), false);
  }
  for (const path of ['/api/projects', '/api/projects/id/share', '/api/projects/id/metrics', '/api/auth/session', '/']) {
    assert.equal(headersFor(path).has('Access-Control-Allow-Origin'), false, path);
  }
});


test('replay script requires both explicit checkbox consent and the server decision', async () => {
  for (const config of [{ replayConsent: false, replayEnabled: true }, { replayConsent: true, replayEnabled: false }]) {
    const p = await prototype(config);
    p.start();
    await flush();
    assert.equal(p.loadedScripts.length, 0);
  }
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  p.start();
  await flush();
  assert.equal(p.loadedScripts.length, 1);
  assert.equal(p.loadedScripts[0].src, 'https://dashboard.example/replay.js');
});

test('replay scripts preload in parallel with session creation only after client consent', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true, delaySession: true });
  let recorderCalls = 0;
  p.window.PrototypeReplay = { start: async () => { recorderCalls++; return { stop() {}, markTaskStart() {} }; } };
  assert.equal(p.preloads.length, 0, 'no speculative requests before Start');
  p.start();
  assert.deepEqual(p.preloads.map((link) => link.href), [
    'https://dashboard.example/replay.js', 'https://dashboard.example/vendor/rrweb-record.min.js',
  ]);
  for (const link of p.preloads) {
    assert.equal(link.rel, 'preload');
    assert.equal(link.as, 'script');
    assert.equal(link.crossOrigin, undefined, 'match the classic script request mode');
  }
  assert.equal(p.loadedScripts.length, 0, 'preloading must not execute the recorder');
  assert.equal(recorderCalls, 0);
  p.releaseSession();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  assert.equal(recorderCalls, 1);
  assert.equal(p.nativeStarts, 1);

  const declined = await prototype({ replayConsent: false, replayEnabled: true });
  declined.start();
  assert.equal(declined.preloads.length, 0);

  const disabled = await prototype({ replayConsent: true, replayEnabled: false });
  disabled.start();
  await flush();
  assert.equal(disabled.loadedScripts.length, 0, 'server denial must still prevent script execution');
});

test('slow session creation and snapshot readiness have a bounded five-second budget', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true, delaySession: true, now: 10000 });
  let releaseRecorder;
  p.window.PrototypeReplay = { start: () => new Promise((resolve) => { releaseRecorder = () => resolve({ stop() {}, markTaskStart() {} }); }) };
  p.start();
  const deadline = p.timers.find((timer) => !timer.cancelled);
  p.advanceTime(2600);
  for (const timer of p.timers) if (!timer.cancelled && timer.delay <= 2600) timer.callback();
  assert.equal(p.nativeStarts, 0, 'a 2.6-second response must not time out');
  p.releaseSession();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  p.advanceTime(1400);
  releaseRecorder();
  await flush();
  assert.equal(p.nativeStarts, 1);
  assert.equal(deadline.cancelled, true);
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.accepted[0].events[0].replayStatus, 'ready');
  assert.equal(p.accepted[0].events.at(-1).t, 0, 'preparation stays outside task duration');
});


test('navigation within a session preserves the original task clock for markers', async () => {
  const storage = new Map();
  const first = await prototype({ storage, now: 10000 });
  first.start();
  first.hide();
  await flush();
  const second = await prototype({ storage, now: 20000 });
  second.start();
  second.hit();
  second.window.PrototypeTracker.finish();
  await flush();
  assert.equal(second.accepted[0].events.find((event) => event.type === 'click').t, 10000);
});

test('replay consent is inserted beside the native consent inside its panel', async () => {
  const p = await prototype({ replayCheckboxExists: false });
  assert.equal(p.insertions.length, 1);
  assert.equal(p.insertions[0].anchor, p.nativeConsentLabel);
  assert.equal(p.insertions[0].position, 'afterend');
  assert.equal(p.insertions[0].child.children[0].id, 'pt-replay-consent');
});

test('missing native consents are inserted before Start rather than on the modal backdrop', async () => {
  const p = await prototype({ replayCheckboxExists: false, interactionCheckboxExists: false });
  assert.equal(p.insertions.length, 2);
  for (const insertion of p.insertions) {
    assert.equal(insertion.anchor, p.startButton);
    assert.equal(insertion.position, 'beforebegin');
  }
  assert.deepEqual(p.insertions.map(({ child }) => child.children[0].id), ['pt-consent', 'pt-replay-consent']);
  assert.equal(p.styleReads.length, 0);
  assert.equal(p.insertions[0].child.style.cssText, p.insertions[1].child.style.cssText);
  assert.match(p.insertions[0].child.style.cssText, /font-size:14px/);
});

test('inserted interaction consent enables native Start and disables it again on withdrawal', async () => {
  const p = await prototype({ interactionCheckboxExists: false, startDisabled: true });
  const checkbox = p.insertions[0].child.children[0];
  assert.equal(p.startButton.disabled, true);
  checkbox.checked = true;
  checkbox.handlers.change?.();
  assert.equal(p.startButton.disabled, false);
  checkbox.checked = false;
  checkbox.handlers.change?.();
  assert.equal(p.startButton.disabled, true);
});

test('existing native consent keeps control of its own Start validation', async () => {
  const p = await prototype({ startDisabled: true });
  p.consent.checked = true;
  p.consent.handlers.change?.();
  assert.equal(p.startButton.disabled, true);
});

test('replay consent matches native typography and checkbox styling without cloning consent state', async () => {
  const p = await prototype({ replayCheckboxExists: false });
  const label = p.insertions[0].child;
  const input = label.children[0];
  assert.equal(label.style.fontSize, '12px');
  assert.equal(label.style.fontFamily, 'Georgia, serif');
  assert.equal(label.style.color, 'rgb(100, 116, 139)');
  assert.equal(label.style.lineHeight, '18px');
  assert.equal(label.style.gap, '6px');
  assert.equal(input.style.width, '16px');
  assert.equal(input.style.height, '16px');
  assert.equal(input.style.accentColor, 'rgb(0, 90, 200)');
  assert.equal(Boolean(input.checked), false);
  assert.equal(input.id, 'pt-replay-consent');
});


test('a fast native task cannot finish until the recorder is ready; completion then flushes immediately', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  let releaseRecorder;
  let stops = 0;
  let taskEpoch;
  p.window.PrototypeReplay = { start: () => new Promise((resolve) => { releaseRecorder = () => resolve({
    stop: () => { stops++; }, markTaskStart: (epoch) => { taskEpoch = epoch; },
  }); }) };
  p.onNativeStart(() => p.window.PrototypeTracker.finish());
  p.start();
  assert.equal(p.nativeStarts, 0, 'the native prototype must still be behind its Start overlay');
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  assert.equal(p.nativeStarts, 0, 'rrweb initialization is still pending');
  releaseRecorder();
  await flush();
  assert.equal(p.nativeStarts, 1);
  assert.equal(typeof taskEpoch, 'number');
  assert.deepEqual(p.accepted.flatMap(({ events }) => events.map(({ type }) => type)), ['start', 'finish']);
  const finalFlush = p.timers.find((timer) => timer.delay === 0 && !timer.cancelled);
  assert.ok(finalFlush);
  finalFlush.callback();
  assert.equal(stops, 1);
});

test('startup timeout releases the task, records a diagnostic and ignores late script loading', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  let recorderCalls = 0;
  p.window.PrototypeReplay = { start: async () => { recorderCalls++; } };
  p.start();
  await flush();
  const timeout = p.timers.find((timer) => timer.delay === 15000 && !timer.cancelled);
  assert.ok(timeout);
  timeout.callback();
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.nativeStarts, 1);
  assert.equal(p.accepted[0].events[0].replayStatus, 'timeout');
  assert.equal(p.warnings.length, 1);
  p.loadedScripts[0].onload();
  await flush();
  assert.equal(recorderCalls, 0);
});

test('explicit finish during recorder startup stays immediate and reports the missing recording', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  p.start();
  await flush();
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.nativeStarts, 0, 'explicit finish must not launch the native task');
  assert.equal(p.accepted[0].events[0].replayStatus, 'finished_before_ready');
  assert.equal(p.accepted[0].events.at(-1).type, 'finish');
  assert.equal(p.warnings.length, 1);
});


test('timeout while rrweb initializes aborts it and discards any late recorder', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  let releaseRecorder;
  let signal;
  const stops = [];
  p.window.PrototypeReplay = { start: (config) => {
    signal = config.signal;
    return new Promise((resolve) => { releaseRecorder = () => resolve({ stop: (options) => stops.push(options) }); });
  } };
  p.start();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  p.timers.find((timer) => timer.delay === 15000 && !timer.cancelled).callback();
  assert.equal(signal.aborted, true);
  assert.equal(p.nativeStarts, 1);
  p.window.PrototypeTracker.finish();
  releaseRecorder();
  await flush();
  assert.equal(stops.length, 1);
  assert.equal(stops[0].discard, true);
  assert.equal(p.accepted[0].events[0].replayStatus, 'timeout');
});

test('script errors release Start immediately with a load_error diagnostic', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  p.start();
  await flush();
  p.loadedScripts[0].onerror();
  await flush();
  assert.equal(p.nativeStarts, 1);
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.accepted[0].events[0].replayStatus, 'load_error');
  assert.equal(p.warnings.length, 1);
});


test('a cancelled startup cannot release a later attempt when its script finishes loading', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  p.window.PrototypeReplay = { start: async () => ({ stop() {}, markTaskStart() {} }) };
  p.start();
  await flush();
  p.consent.checked = false;
  p.timers.find((timer) => timer.delay === 15000 && !timer.cancelled).callback();
  assert.equal(p.nativeStarts, 0);
  p.start();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  assert.equal(p.nativeStarts, 0, 'the old attempt must not release the new gate');
  p.loadedScripts[1].onload();
  await flush();
  assert.equal(p.nativeStarts, 1);
});

test('recorder readiness does not override the native Start validation', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  const stops = [];
  p.window.PrototypeReplay = { start: async () => ({ stop: (options) => stops.push(options), markTaskStart() {} }) };
  p.start();
  await flush();
  p.startButton.disabled = true;
  p.loadedScripts[0].onload();
  await flush();
  assert.equal(p.nativeStarts, 0);
  assert.equal(p.startButton.disabled, true);
  assert.equal(stops[0].discard, true);
});


test('recorder preparation is excluded from task event timing', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true, now: 10000 });
  let releaseRecorder;
  let epoch;
  p.window.PrototypeReplay = { start: () => new Promise((resolve) => { releaseRecorder = () => resolve({
    stop() {}, markTaskStart: (value) => { epoch = value; },
  }); }) };
  p.start();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  p.advanceTime(1500);
  releaseRecorder();
  await flush();
  p.advanceTime(844);
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(epoch, 11500);
  assert.equal(p.accepted[0].events.at(-1).t, 844);
});


test('unchecking replay during initialization cancels capture before allowing the task', async () => {
  const p = await prototype({ replayConsent: true, replayEnabled: true });
  let signal;
  p.window.PrototypeReplay = { start: async (config) => {
    signal = config.signal;
    return new Promise(() => {});
  } };
  p.start();
  await flush();
  p.loadedScripts[0].onload();
  await flush();
  p.changeReplayConsent(false);
  assert.equal(signal.aborted, true);
  assert.equal(p.nativeStarts, 1);
  p.window.PrototypeTracker.finish();
  await flush();
  assert.equal(p.accepted[0].events[0].replayStatus, 'withdrawn');
});

test('completed prototype blocks reopening before tracking; tests and other projects remain available', async () => {
  const completionStorage = new Map();
  const first = await prototype({ completionStorage });
  first.start();
  await flush();
  first.stop();
  await flush();
  assert.equal(completionStorage.get('pt-completed:test-project'), '1');
  const reopened = await prototype({ completionStorage });
  assert.equal(reopened.window.PrototypeTracker, undefined);
  assert.equal(reopened.accepted.length, 0);
  assert.equal(reopened.loadedScripts.length, 0);
  const testRun = await prototype({ completionStorage, search: '?test=1' });
  assert.ok(testRun.window.PrototypeTracker);
  const other = await prototype({ completionStorage, projectId: 'other' });
  assert.ok(other.window.PrototypeTracker);
});

test('abandonment and test completion do not mark the prototype completed', async () => {
  const completionStorage = new Map();
  const abandoned = await prototype({ completionStorage });
  abandoned.start();
  await flush();
  abandoned.hide();
  assert.equal(completionStorage.size, 0);
  const resumed = await prototype({ completionStorage });
  assert.ok(resumed.window.PrototypeTracker);
  const testRun = await prototype({ completionStorage, search: '?test=1' });
  testRun.start();
  await flush();
  testRun.stop();
  await flush();
  assert.equal(completionStorage.size, 0);
});


test('invitation and stable possession credential reach sessions across reloads without entering analytics', async () => {
  const storage=new Map();
  const p=await prototype({hash:'#'+new URLSearchParams({pt_invite:'signed',pt_hash:'screen'}),storage,replayConsent:true});
  p.start(); await flush();
  assert.equal(p.sessionPosts[0].body.invitation,'signed');
  const credential=p.sessionPosts[0].headers['x-session-credential'];
  assert.match(credential,/^[a-f0-9]{64}$/);
  assert.equal(p.location.hash,'#screen');
  p.hit();p.hide();await flush();
  assert.ok(!JSON.stringify(p.accepted).includes('signed'));
  assert.ok(!JSON.stringify(p.accepted).includes(credential));
  const reloaded=await prototype({storage,replayConsent:true});
  reloaded.start();await flush();
  assert.equal(reloaded.sessionPosts[0].body.invitation,'signed');
  assert.equal(reloaded.sessionPosts[0].headers['x-session-credential'],credential);
});
