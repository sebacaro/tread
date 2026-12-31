import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const file = new URL('../public/replay.js', import.meta.url);
function recorder(statuses = [], { delaySnapshot = false, retryAfter, hangCompression = false, rejectTaskEnd = false, throwOnStopRecord = false } = {}) {
  const sent = [];
  const fetches = [];
  const timers = [];
  const warnings = [];
  let gzipBusy = 0;
  const listeners = new Map();
  let now = 1700000000000;
  let emit;
  let stopped = 0;
  let options;
  const storage = new Map();
  const record = (input) => {
    options = input;
    emit = input.emit;
    emit({ type: 4, timestamp: 1700000000000, data: { width: 390, height: 844 } });
    if (!delaySnapshot) emit({ type: 2, timestamp: 1700000000001, data: { node: { textContent: 'masked' } } });
    return () => {
      stopped++;
      if (throwOnStopRecord) throw new Error('stopRecord failed');
    };
  };
  record.addCustomEvent = (tag, payload) => {
    if (rejectTaskEnd && tag === 'task-end') throw new Error('please add custom event after start recording');
    emit({ type: 5, timestamp: now, data: { tag, payload } });
  };
  const window = { rrwebRecord: { record } };
  const document = {
    currentScript: { src: 'https://dashboard.example/replay.js' }, visibilityState: 'visible',
    addEventListener: (type, callback) => listeners.set(type, callback),
    removeEventListener: (type, callback) => { if (listeners.get(type) === callback) listeners.delete(type); },
  };
  if (existsSync(file)) runInNewContext(readFileSync(file, 'utf8'), {
    window, document,
    sessionStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    Blob, Response, TextEncoder, URL, location: { href: 'https://prototype.example' },
    CompressionStream: hangCompression ? class {
      constructor() {
        const stream = new TransformStream({ flush() { return new Promise(() => {}); } });
        this.readable = stream.readable;
        this.writable = stream.writable;
      }
    } : class {
      constructor(format) {
        gzipBusy += 1;
        const inner = new CompressionStream(format);
        this.readable = inner.readable.pipeThrough(new TransformStream({
          transform(chunk, controller) { controller.enqueue(chunk); },
          flush() { gzipBusy = Math.max(0, gzipBusy - 1); },
        }));
        this.writable = inner.writable;
      }
    },
    Date: { now: () => now }, AbortController,
    console: { warn: (...args) => warnings.push(args) },
    setInterval: () => 1, clearInterval() {},
    setTimeout: (callback, delay) => { const timer = { callback, delay }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { timer.cancelled = true; },
    fetch: async (url, init) => {
      fetches.push({ url, init, keepalive: init.keepalive, size: init.body?.size });
      const status = statuses.shift() ?? 202;
      sent.push({ status, seq: new URL(url).searchParams.get('seq'), events: JSON.parse(gunzipSync(Buffer.from(await init.body.arrayBuffer())).toString()), init });
      if (status === 'network') throw new TypeError('Failed to fetch');
      if (status === 'hang') await new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      return { status, ok: status < 400, headers: new Headers(retryAfter ? {'Retry-After': retryAfter} : {}) };
    },
  });
  return {
    window, sent, fetches, timers, warnings, listeners,
    advanceTime: (ms) => { now += ms; },
    visibility: (state) => { document.visibilityState = state; listeners.get('visibilitychange')?.(); },
    get options() { return options; }, get stopped() { return stopped; }, emit: (event) => emit(event),
    gzipBusy: () => gzipBusy,
  };
}
const config = { sessionId: 'session', token: 'token', apiBase: 'https://dashboard.example', flushIntervalMs: 60000, maxChunkBytes: 900000, masking: { maskAllInputs: false } };

const tick = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(check) {
  for (let i = 0; i < 1000 && !check(); i++) await tick();
  assert.ok(check(), 'async recorder operation completed');
}
async function waitForGzipIdle(r) {
  for (let i = 0; i < 200; i++) {
    if (r.gzipBusy() === 0) {
      await tick();
      if (r.gzipBusy() === 0) return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(r.gzipBusy(), 0, 'gzip preparation finished');
}

async function finishRetries(r, pending) {
  let done = false;
  const completion = pending.finally(() => { done = true; });
  for (let i = 0; i < 1000 && !done; i++) {
    const retry = r.timers.find((timer) => !timer.cancelled && !timer.fired && timer.delay < 15000);
    if (retry) { retry.fired = true; retry.callback(); }
    await tick();
  }
  assert.equal(done, true, 'upload/retries settled');
  await completion;
}

test('recorder always masks inputs and honors privacy blocks; chunks are gzip and sequential', async () => {
  const r = recorder();
  assert.ok(r.window.PrototypeReplay, 'recorder is available');
  const controller = await r.window.PrototypeReplay.start(config);
  assert.equal(r.options.maskAllInputs, true);
  assert.equal(r.options.maskInputOptions.password, true);
  assert.equal(r.options.blockClass, 'pt-no-capture');
  await controller.flush();
  r.emit({ type: 3, timestamp: 1700000000010, data: {} });
  await controller.stop({ discard: false });
  assert.deepEqual(r.sent.map((chunk) => chunk.seq), ['0', '1']);
  assert.equal(r.sent[0].events.some((event) => event.type === 2), true);
  // Cookies only to the same origin, where the server can refuse the demo guest.
  assert.equal(r.sent[0].init.credentials, 'same-origin');
});

test('507 discards pending data and stops recording without retrying', async () => {
  const r = recorder([507]);
  assert.ok(r.window.PrototypeReplay, 'recorder is available');
  const controller = await r.window.PrototypeReplay.start(config);
  await controller.flush();
  r.emit({ type: 3, timestamp: 1700000000010, data: {} });
  await controller.flush();
  assert.equal(r.sent.length, 1);
  assert.equal(r.stopped, 1);
  assert.equal(r.timers.filter((timer) => !timer.cancelled).length, 0);
});

test('withdraw discards the unsent buffer', async () => {
  const r = recorder();
  assert.ok(r.window.PrototypeReplay, 'recorder is available');
  const controller = await r.window.PrototypeReplay.start(config);
  await controller.stop({ discard: true });
  await controller.flush();
  assert.equal(r.sent.length, 0);
});

test('oversized batches split without losing events', async () => {
  const r = recorder();
  assert.ok(r.window.PrototypeReplay, 'recorder is available');
  const controller = await r.window.PrototypeReplay.start({ ...config, maxChunkBytes: 160 });
  for (let i = 0; i < 8; i++) r.emit({ type: 3, timestamp: 1700000000100 + i, data: { text: 'text'.repeat(30) } });
  await controller.stop({ discard: false });
  assert.equal(r.sent.flatMap((chunk) => chunk.events).filter((event) => event.type !== 5).length, 10);
  assert.ok(r.sent.length > 1);
  assert.ok(r.sent.every(chunk=>chunk.init.body.size<=160));
});

test('ten active minutes use ten timed uploads plus a final chunk without losing events', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.length === 1);
  for (let i=1;i<=10;i++) {
    r.advanceTime(60000);
    r.emit({type:3,timestamp:1700000000000+i*60000,data:{id:i}});
    await waitFor(()=>r.sent.length===i+1);
  }
  await controller.stop({discard:false});
  assert.equal(r.sent.length,12);
  assert.equal(r.sent.flatMap(c=>c.events).filter(e=>e.type===3).length,10);
  assert.equal(r.sent.at(-1).events.at(-1).data.tag,'task-end');
});

test('429 retries the identical gzip chunk with the same sequence', async () => {
  const r = recorder([429, 202]);
  const controller = await r.window.PrototypeReplay.start(config);
  const pending = controller.flush();
  await finishRetries(r, pending);
  assert.deepEqual(r.sent.map((chunk) => chunk.seq), ['0', '0']);
  assert.deepEqual(r.sent[0].events, r.sent[1].events);
});

test('throttled interval alone still delivers all six minutes on normal finish', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await controller.flush();
  for (let i = 1; i <= 12; i++) {
    r.advanceTime(30000);
    r.emit({ type: 3, timestamp: 1700000000000 + i * 30000, data: { source: 2, id: i } });
  }
  r.advanceTime(24723);
  await controller.stop({ discard: false, keepalive: false });
  const events = r.sent.flatMap((chunk) => chunk.events);
  assert.equal(events.filter((event) => event.type === 3).length, 12);
  assert.equal(events.at(-1).timestamp, 1700000384723);
  assert.equal(events.at(-1).data.tag, 'task-end');
  assert.ok(r.sent.every((chunk) => chunk.init.keepalive === false));
});

test('a failed final upload after six minutes retries without losing the tail or advancing seq', async () => {
  for (const failure of [500, 'network']) {
    const r = recorder([202, failure, 202]);
    const controller = await r.window.PrototypeReplay.start(config);
    await controller.flush();
    r.emit({ type: 3, timestamp: 1700000000100, data: { source: 2, id: 1 } });
    r.advanceTime(384723);
    await finishRetries(r, controller.stop({ discard: false, keepalive: false }));
    const accepted = r.sent.filter((chunk) => chunk.status === 202);
    assert.equal(accepted.length, 2);
    assert.equal(accepted.at(-1).events.at(-1).timestamp, 1700000384723);
    assert.deepEqual(r.sent.map((chunk) => chunk.seq), ['0', '1', '1']);
    assert.equal(r.sent[1].init.body, r.sent[2].init.body);
  }
});

test('events and visibility changes flush without a running interval', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await controller.flush();
  r.advanceTime(60000);
  r.emit({ type: 3, timestamp: 1700000060000, data: {} });
  await waitFor(() => r.sent.length === 2);
  r.emit({ type: 3, timestamp: 1700000060001, data: {} });
  r.visibility('hidden');
  await waitFor(() => r.sent.length === 3);
  r.emit({ type: 3, timestamp: 1700000060002, data: {} });
  r.visibility('visible');
  r.emit({ type: 3, timestamp: 1700000060003, data: {} });
  await controller.stop({ discard: false });
  assert.equal(r.sent.length,4,'returning to a visible tab must not upload another tiny chunk before the final batch');
  assert.equal(r.listeners.has('visibilitychange'), false);
});

test('an unanswered upload times out and retries before the final batch', async () => {
  const r = recorder(['hang', 202, 202]);
  const controller = await r.window.PrototypeReplay.start(config);
  const first = controller.flush();
  await waitFor(() => r.sent.length === 1);
  r.emit({ type: 3, timestamp: 1700000000100, data: {} });
  const final = controller.stop({ discard: false });
  const timeout = r.timers.find((timer) => timer.delay === 15000 && !timer.cancelled);
  assert.ok(timeout, 'fetch has a bounded deadline');
  timeout.callback();
  await finishRetries(r, final);
  await first;
  assert.deepEqual(r.sent.map((chunk) => chunk.seq), ['0', '0', '1']);
  assert.equal(r.sent.at(-1).events.at(-1).data.tag, 'task-end');
});

test('withdrawal cancels an in-flight upload without retries or failure diagnostics', async () => {
  const r = recorder(['hang']);
  const controller = await r.window.PrototypeReplay.start(config);
  const pending = controller.flush();
  await waitFor(() => r.sent.length === 1);
  await controller.stop({ discard: true });
  await pending;
  assert.equal(r.sent[0].init.signal.aborted, true);
  assert.equal(r.sent.length, 1);
  assert.equal(r.warnings.length, 0);
  assert.ok(r.timers.every((timer) => timer.cancelled));
});

test('permanent HTTP errors and exhausted retries stop with diagnostics rather than skipping chunks', async () => {
  for (const statuses of [[403], [409], [507], [400], Array(15).fill(500), Array(15).fill(429)]) {
    const r = recorder(statuses.slice());
    const controller = await r.window.PrototypeReplay.start(config);
    await finishRetries(r, controller.flush());
    assert.equal(r.stopped, 1);
    assert.equal(r.warnings.filter(([message]) => message.includes('recording_stopped')).length, 1);
    assert.equal(r.warnings.at(-1)[1].sessionId, undefined);
    assert.equal(r.warnings.at(-1)[1].seq, undefined);
    r.emit({ type: 3, timestamp: 1700000000200, data: {} });
    await controller.stop({ discard: false });
    assert.equal(r.sent.length, statuses.length);
  }
});

test('terminal diagnostics report the failure without recording request parameters or event contents', async () => {
  const r = recorder([202, 507]);
  const controller = await r.window.PrototypeReplay.start(config);
  await controller.flush();
  r.emit({ type: 3, timestamp: 1700000000100, data: { text: 'private text' } });
  await controller.stop({ discard: false });
  const [message, detail] = r.warnings.at(-1);
  assert.equal(message, '[Tread replay] recording_stopped');
  assert.equal(detail.status, 507);
  assert.equal(detail.seq, undefined);
  assert.equal(detail.lastUploadedSeq, undefined);
  assert.equal(detail.lastUploadedTs, undefined);
  assert.equal(JSON.stringify(detail).includes('private text'), false);
});


test('normal stop leaves a final rrweb timestamp for finish and abandon markers', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await controller.stop({ discard: false });
  assert.equal(r.sent.at(-1).events.at(-1).data.tag, 'task-end');
});


test('recorder readiness waits for the initial full snapshot and can be cancelled', async () => {
  const r = recorder([], { delaySnapshot: true });
  const abort = new AbortController();
  let ready = false;
  const pending = r.window.PrototypeReplay.start({ ...config, signal: abort.signal }).then((value) => { ready = true; return value; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ready, false);
  abort.abort();
  assert.equal(await pending, null);
  assert.equal(r.stopped, 1);
  assert.equal(r.sent.length, 0);
});


test('a delayed full snapshot unlocks the recorder and task markers use the actual task start', async () => {
  const r = recorder([], { delaySnapshot: true });
  let ready = false;
  const pending = r.window.PrototypeReplay.start(config).then((value) => { ready = true; return value; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ready, false);
  r.emit({ type: 2, timestamp: 1700000000050, data: { node: {} } });
  const controller = await pending;
  controller.markTaskStart(1700000000060);
  await controller.stop({ discard: false });
  const events = r.sent.flatMap((chunk) => chunk.events);
  assert.equal(events.some((event) => event.type === 2), true);
  assert.equal(events.find((event) => event.data.tag === 'task-start').data.payload.taskStartedAtLocal, 1700000000060);
});

test('a brief outage preserves the first snapshot and queued final events, including keepalive', async () => {
  for (const keepalive of [false, true]) {
    const r = recorder([503, 503, 503, 503, 503, 202, 202]);
    const controller = await r.window.PrototypeReplay.start(config);
    const first = controller.flush(keepalive);
    await waitFor(() => r.sent.length === 1);
    r.emit({type:3,timestamp:1700000000100,data:{id:42}});
    await finishRetries(r, controller.stop({discard:false,keepalive}));
    await first;
    const accepted = r.sent.filter((chunk) => chunk.status === 202);
    const snapshot = accepted.find((chunk) => chunk.seq === '0');
    const tail = accepted.find((chunk) => chunk.events.some((event) => event.data?.id === 42));
    assert.ok(accepted.length >= 2);
    assert.ok(snapshot.events.some(e => e.type === 2));
    assert.ok(tail.events.some(e => e.data.id === 42));
    assert.equal(accepted.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'), true);
    assert.deepEqual([...new Set(r.sent.map(c => c.seq))], keepalive ? ['0', '1', '2'] : ['0', '1']);
    assert.ok(r.sent.filter(c => c.seq === '0').every(c => c.init.body === r.sent.find(item => item.seq === '0').init.body));
    if (!keepalive) assert.deepEqual(r.sent.map(c => c.seq), ['0','0','0','0','0','0','1']);
    assert.equal(r.warnings.some(([message]) => message.includes('recording_stopped')), false);
  }
});

test('Retry-After cannot make the retry wait unbounded', async () => {
  const r = recorder([503, 202], {retryAfter:'999999'});
  const controller = await r.window.PrototypeReplay.start(config);
  const pending = controller.flush(true);
  await waitFor(() => r.timers.some(timer => timer.delay === 10000));
  await finishRetries(r, pending);
  assert.equal(r.sent.length, 2);
});

test('normal finish bounds the entire pending queue to two minutes', async () => {
  const r = recorder(['hang']);
  const controller = await r.window.PrototypeReplay.start(config);
  const first = controller.flush();
  await waitFor(() => r.sent.length === 1);
  r.emit({type:3,timestamp:1700000000100,data:{id:99}});
  const pending = controller.stop({discard:false});
  const deadline = r.timers.find(t => t.delay === 120000 && !t.cancelled);
  assert.ok(deadline, 'the final queue has a global deadline');
  deadline.callback();
  await pending;
  assert.equal(r.sent[0].init.signal.aborted, true);
  assert.equal(r.warnings.at(-1)[1].reason, 'upload_timeout');
  await first;
  assert.equal(r.sent.length, 1, 'the queued tail must not start after the deadline');
});

test('an eighty second outage can recover even when every failure returns immediately', async () => {
  const r = recorder([...Array(11).fill(503), 202, 202]);
  const controller = await r.window.PrototypeReplay.start(config);
  const pending = controller.stop({discard:false});
  await finishRetries(r, pending);
  const snapshotAttempts = r.sent.filter((chunk) => chunk.seq === '0');
  assert.equal(r.sent.at(-1).status, 202);
  assert.equal(snapshotAttempts.length, 12);
  assert.equal(r.timers.filter(t => t.fired).reduce((ms,t) => ms + t.delay, 0), 85000);
  assert.ok(snapshotAttempts.every(c => c.init.body === snapshotAttempts[0].init.body));
  assert.equal(r.sent.at(-1).events.at(-1).data.tag, 'task-end');
});

test('keepalive stop posts the pending replay chunk before returning', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 1 } });
  const beforeClose = r.fetches.length;
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length > beforeClose, 'pagehide must start the upload before the handler returns');
  assert.equal(r.fetches.at(-1).keepalive, true);
  assert.ok(r.fetches.at(-1).size < 52000);
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  assert.equal(r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)), true);
  assert.equal(r.sent.at(-1).events.at(-1).data.tag, 'task-end');
});

test('keepalive stop still posts when gzip compression never finishes', async () => {
  const r = recorder([], { hangCompression: true });
  const controller = await r.window.PrototypeReplay.start(config);
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 7 } });
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length >= 1, 'unload cannot wait for CompressionStream');
  assert.equal(r.fetches[0].keepalive, true);
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.data?.id === 7)));
  assert.equal(r.sent.some((chunk) => chunk.events.some((event) => event.data?.id === 7)), true);
  assert.equal(r.sent.at(-1).events.at(-1).data.tag, 'task-end');
});

test('visibility hidden posts the pending chunk with keepalive before returning', async () => {
  const r = recorder([], { hangCompression: true });
  await r.window.PrototypeReplay.start(config);
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 3 } });
  r.visibility('hidden');
  assert.equal(r.fetches.length, 1, 'hidden tabs must upload without waiting for gzip');
  assert.equal(r.fetches[0].keepalive, true);
  await waitFor(() => r.sent.length === 1);
  assert.equal(r.sent[0].seq, '0');
});

test('hidden then keepalive stop does not duplicate sequence numbers', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 4 } });
  r.visibility('hidden');
  controller.stop({ discard: false, keepalive: true });
  await waitFor(() => r.sent.length >= 1);
  await tick();
  const seqs = r.sent.map((chunk) => chunk.seq);
  assert.deepEqual(seqs, [...new Set(seqs)]);
  assert.equal(r.sent.flatMap((chunk) => chunk.events).filter((event) => event.data?.id === 4).length, 1);
});

test('keepalive uploads stay under the browser 64 KiB budget and split when needed', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start({ ...config, maxChunkBytes: 900000 });
  for (let i = 0; i < 40; i++) r.emit({ type: 3, timestamp: 1700000000100 + i, data: { text: 'replay-chunk-'.repeat(80) } });
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length >= 1);
  assert.ok(r.fetches.every((item) => item.keepalive === true && item.size < 52000));
  await waitFor(() => r.sent.length === r.fetches.length);
  assert.equal(r.sent.flatMap((chunk) => chunk.events).filter((event) => event.type === 3).length, 40);
});

test('discarded recorder does not upload on keepalive stop', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 9 } });
  await controller.stop({ discard: true });
  controller.stop({ discard: false, keepalive: true });
  await tick();
  assert.equal(r.fetches.length, 0);
  assert.equal(r.sent.length, 0);
});

function snapshotEvent(bytes, timestamp = 1700000000001) {
  return { type: 2, timestamp, data: { node: { textContent: 'x'.repeat(bytes) } } };
}

function keepaliveBytes(fetches) {
  return fetches.filter((item) => item.keepalive).reduce((sum, item) => sum + item.size, 0);
}

test('full snapshot uploads eagerly with compressed fetch instead of waiting for the interval', async () => {
  const r = recorder();
  await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.length >= 1);
  assert.equal(r.sent[0].events.some((event) => event.type === 2), true);
  assert.equal(r.fetches[0].keepalive, false);
  const raw = Buffer.byteLength(JSON.stringify(r.sent[0].events));
  assert.ok(r.fetches[0].size < raw, 'eager snapshot upload must use compressed gzip');
});

test('moderate snapshot close keeps prepared gzip valid and never drops keepalive', async () => {
  const r = recorder([], { delaySnapshot: true });
  const pending = r.window.PrototypeReplay.start(config);
  await waitFor(() => r.options);
  r.emit(snapshotEvent(40000));
  const controller = await pending;
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  const snapshotChunk = r.sent.find((chunk) => chunk.events.some((event) => event.type === 2));
  const snapshotRaw = Buffer.byteLength(JSON.stringify(snapshotChunk.events));
  assert.ok(snapshotChunk.init.body.size < snapshotRaw, 'moderate snapshot must leave as compressed gzip');
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 11 } });
  await waitForGzipIdle(r);
  const beforeClose = r.fetches.length;
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length > beforeClose, 'pagehide must start the close upload before returning');
  const closeFetches = r.fetches.slice(beforeClose);
  assert.ok(closeFetches.length >= 1, 'close must start keepalive upload before returning');
  assert.ok(closeFetches.every((item) => item.keepalive === true && item.size < 52000));
  assert.ok(keepaliveBytes(r.fetches) <= 52000);
  await waitFor(() => r.sent.length === r.fetches.length);
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  const closeChunks = r.sent.slice(beforeClose);
  assert.equal(closeChunks.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'), true);
  const delta = closeChunks.find((chunk) => chunk.events.some((event) => event.data?.id === 11)) || closeChunks[0];
  const closeJson = Buffer.from(JSON.stringify(delta.events));
  const closeRaw = closeJson.length;
  const closeGzip = gzipSync(closeJson).length;
  const closeBody = Buffer.from(await delta.init.body.arrayBuffer());
  assert.equal((closeBody[10] & 6) === 0, false, 'close must use real compressed gzip, not stored deflate');
  assert.ok(Math.abs(delta.init.body.size - closeGzip) <= 16, `close gzip ${delta.init.body.size} must stay near compressed ${closeGzip}, raw ${closeRaw}`);
  assert.ok(delta.init.body.size < 52000);
  assert.ok(r.fetches.every((item) => item.keepalive !== false || item.size < 52000));
  assert.equal(r.fetches.some((item) => item.keepalive === false && item.size >= 52000), false);
});

test('eighty repetitive deltas close with compressed gzip and keep every event', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  for (let i = 0; i < 80; i++) r.emit({ type: 3, timestamp: 1700000000100 + i, data: { text: 'replay-chunk-'.repeat(80), id: i } });
  await waitForGzipIdle(r);
  const beforeClose = r.fetches.length;
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length > beforeClose, 'pagehide must start the close upload before returning');
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  const closeChunks = r.sent.slice(beforeClose);
  const events = closeChunks.flatMap((chunk) => chunk.events);
  assert.equal(events.filter((event) => event.type === 3).length, 80);
  assert.equal(events.some((event) => event.data?.id === 0), true);
  assert.equal(events.some((event) => event.data?.id === 79), true);
  assert.equal(events.at(-1).data.tag, 'task-end');
  const delta = closeChunks.find((chunk) => chunk.events.some((event) => event.data?.id === 0));
  const closeJson = Buffer.from(JSON.stringify(delta.events));
  const closeRaw = closeJson.length;
  const closeGzip = gzipSync(closeJson).length;
  const closeBody = Buffer.from(await delta.init.body.arrayBuffer());
  assert.equal((closeBody[10] & 6) === 0, false, '80-delta close must use real compressed gzip, not stored deflate');
  assert.ok(delta.init.body.size < closeRaw, `80-delta close must stay compressed, got ${delta.init.body.size} vs raw ${closeRaw}`);
  assert.ok(Math.abs(delta.init.body.size - closeGzip) <= 32, `80-delta gzip ${delta.init.body.size} must stay near compressed ${closeGzip}`);
  assert.ok(closeChunks.every((chunk) => chunk.init.keepalive === true && chunk.init.body.size < 52000));
  assert.ok(keepaliveBytes(r.fetches) <= 52000);
});

test('large snapshot never depends on pagehide and close never uses keepalive false', async () => {
  const r = recorder([], { delaySnapshot: true });
  const pending = r.window.PrototypeReplay.start(config);
  await waitFor(() => r.options);
  r.emit(snapshotEvent(92000));
  const controller = await pending;
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  const snapshotChunk = r.sent.find((chunk) => chunk.events.some((event) => event.type === 2));
  assert.equal(snapshotChunk.init.keepalive, false);
  const snapshotRaw = Buffer.byteLength(JSON.stringify(snapshotChunk.events));
  assert.ok(snapshotRaw >= 90000);
  assert.ok(snapshotChunk.init.body.size < snapshotRaw, 'large snapshot must upload compressed before close');
  const beforeClose = r.fetches.length;
  controller.stop({ discard: false, keepalive: true });
  const closeFetches = r.fetches.slice(beforeClose);
  assert.equal(closeFetches.length, 1, 'close must send one keepalive request');
  assert.equal(closeFetches[0].keepalive, true);
  assert.ok(closeFetches[0].size < 52000);
  assert.equal(r.fetches.some((item) => item.keepalive === false && item.size >= 52000), false);
  assert.ok(keepaliveBytes(r.fetches) <= 52000);
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
});

test('hung compression moderate snapshot close still uploads the snapshot', async () => {
  const r = recorder([], { delaySnapshot: true, hangCompression: true });
  const pending = r.window.PrototypeReplay.start(config);
  await waitFor(() => r.options);
  r.emit(snapshotEvent(40000));
  const controller = await pending;
  controller.stop({ discard: false, keepalive: true });
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  const events = r.sent.flatMap((chunk) => chunk.events);
  assert.equal(events.some((event) => event.type === 2), true, 'stored snapshot that fits the budget must travel on close');
  assert.equal(events.at(-1).data.tag, 'task-end');
  assert.equal(r.fetches.some((item) => item.keepalive === false), false);
  assert.ok(r.fetches.every((item) => item.size < 52000));
  assert.ok(keepaliveBytes(r.fetches) <= 52000);
});

test('hung compression large snapshot close never posts keepalive false', async () => {
  const r = recorder([], { delaySnapshot: true, hangCompression: true });
  const pending = r.window.PrototypeReplay.start(config);
  await waitFor(() => r.options);
  r.emit(snapshotEvent(92000));
  const controller = await pending;
  controller.stop({ discard: false, keepalive: true });
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  const events = r.sent.flatMap((chunk) => chunk.events);
  assert.equal(r.fetches.some((item) => item.keepalive === false), false);
  assert.ok(r.fetches.every((item) => item.size < 52000));
  assert.ok(keepaliveBytes(r.fetches) <= 52000);
  assert.equal(events.some((event) => event.type === 2), false, 'stored snapshot larger than the keepalive budget cannot travel');
  assert.equal(events.at(-1).data.tag, 'task-end');
  assert.ok(r.warnings.some(([message, detail]) => String(message).includes('snapshot') && detail && detail.reason === 'snapshot_exceeds_keepalive'),
    'oversized unfinished snapshot must be recorded as an explicit loss');
});

test('simultaneous keepalive posts share one 64 KiB budget and keep the newest suffix', async () => {
  const r = recorder([], { hangCompression: true });
  const controller = await r.window.PrototypeReplay.start(config);
  for (let i = 0; i < 80; i++) r.emit({ type: 3, timestamp: 1700000000100 + i, data: { text: 'replay-chunk-'.repeat(80), id: i } });
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length >= 1);
  assert.equal(r.fetches.filter((item) => item.keepalive).length, r.fetches.length);
  assert.ok(r.fetches.every((item) => item.size < 52000));
  assert.ok(keepaliveBytes(r.fetches) <= 52000, `combined keepalive ${keepaliveBytes(r.fetches)} exceeds 52000`);
  assert.ok(r.fetches.length >= 1, 'close must start keepalive upload before returning');
  await waitFor(() => r.sent.length === r.fetches.length);
  const events = r.sent.flatMap((chunk) => chunk.events);
  assert.equal(events.at(-1).data.tag, 'task-end');
  assert.equal(events.some((event) => event.data?.id === 79), true);
  assert.ok(r.warnings.some(([message]) => String(message).includes('replay') && String(message).includes('discard')));
});

test('hidden then keepalive stop stays idempotent without skipping sequence numbers', async () => {
  const r = recorder();
  const controller = await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.length >= 1);
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 4 } });
  r.visibility('hidden');
  controller.stop({ discard: false, keepalive: true });
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  const seqs = r.sent.map((chunk) => Number(chunk.seq));
  assert.deepEqual(seqs, [...new Set(seqs)]);
  assert.deepEqual(seqs, seqs.map((_, index) => index));
  assert.equal(r.sent.flatMap((chunk) => chunk.events).filter((event) => event.data?.id === 4).length, 1);
  assert.equal(r.fetches.some((item) => item.keepalive === false && item.size >= 52000), false);
  assert.ok(keepaliveBytes(r.fetches) <= 52000);
});

test('keepalive stop still uploads task-end when rrweb rejects the custom event', async () => {
  const r = recorder([], { rejectTaskEnd: true });
  const controller = await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  const beforeClose = r.fetches.length;
  controller.stop({ discard: false, keepalive: true });
  assert.equal(r.fetches.length, beforeClose + 1, 'close must upload even if task-end cannot be recorded');
  assert.equal(r.fetches.at(-1).keepalive, true);
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  assert.equal(r.sent.at(-1).events.at(-1).data.tag, 'task-end');
});

test('keepalive stop still uploads when stopping rrweb throws', async () => {
  const r = recorder([], { throwOnStopRecord: true });
  const controller = await r.window.PrototypeReplay.start(config);
  await waitFor(() => r.sent.some((chunk) => chunk.events.some((event) => event.type === 2)));
  r.emit({ type: 3, timestamp: 1700000000100, data: { id: 12 } });
  const beforeClose = r.fetches.length;
  controller.stop({ discard: false, keepalive: true });
  assert.ok(r.fetches.length > beforeClose, 'close must upload even if rrweb teardown throws');
  assert.equal(r.fetches.at(-1).keepalive, true);
  await waitFor(() => r.sent.some((chunk) => chunk.events.at(-1)?.data?.tag === 'task-end'));
  assert.equal(r.sent.flatMap((chunk) => chunk.events).some((event) => event.data?.id === 12), true);
});
