import assert from 'node:assert/strict';
import test from 'node:test';
import { localTarget, percentile, testDatabase, loadSurvey, proveAppDatabase } from '../scripts/load-survey.mjs';
import { loadTs } from './load-ts.mjs';

const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const results = loadTs('../lib/research/results.ts', { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic }, globals);

test('load script rejects production and computes nearest-rank p95', () => {
  assert.throws(() => localTarget('https://example.com'));
  assert.throws(() => localTarget('https://127.0.0.1.evil.test'));
  assert.equal(localTarget('http://127.0.0.1:3100/path'), 'http://127.0.0.1:3100');
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1)), 95);
  assert.equal(percentile([]), null);
});

test('batch exports preserve filtered numbering, CSV multiline header, JSON and cancellation', async () => {
  const block = { id: crypto.randomUUID(), type: 'open_question', title: 'Title\nwith newline', required: false, config: {} };
  const versions = [{ version: 1, snapshot: { title: 'Test', blocks: [block] } }];
  const sessions = Array.from({ length: 103 }, (_, i) => ({ id: `session-${i}`, version: 1, status: 'completed', isTest: i % 3 === 0,
    userAgent: null, viewportW: null, viewportH: null, startedAt: new Date(0), consentedAt: new Date(0), finishedAt: new Date(1000) }));
  const responses = sessions.map((s) => ({ sessionId: s.id, blockId: block.id, status: 'completed', value: { text: 'hello\nworld' }, durationMs: 1000, createdAt: new Date(0) }));
  const head = { study: { id: 'study', title: 'Test' }, versions };
  const data = { ...head, sessions, responses };
  let reads = 0;
  const fetchBatch = async (offset) => { reads++; const page = sessions.slice(offset, offset + 50); return { numberOffset: offset, sessions: page, responses: responses.filter((r) => page.some((s) => s.id === r.sessionId)) }; };
  for (const raw of [true, false]) {
    let output = '';
    for await (const chunk of results.exportBatches(head, fetchBatch, false, {}, raw)) output += chunk;
    if (raw) assert.deepEqual(JSON.parse(output), JSON.parse(JSON.stringify(results.exportRaw(head.study, data, false))));
    else assert.equal(output, results.exportCsv(data, false));
  }
  reads = 0;
  const iterator = results.exportBatches(head, fetchBatch, true, {}, false);
  await iterator.next();
  await iterator.return();
  assert.equal(reads, 0);
});

test('bounded JSON parser rejects streamed oversize without Content-Length', async () => {
  const { readJson } = loadTs('../lib/read-json.ts');
  const request = new Request('http://local', { method: 'POST', body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(16001)); c.close(); } }), duplex: 'half' });
  await assert.rejects(() => readJson(request, 16000), (error) => error.status === 413);
});

test('study admission rejects an exhausted study budget before any SQL', async () => {
  const keys = [];
  const service = loadTs('../lib/research/service.ts', {
    '@/lib/db': { db: { select() { throw new Error('SQL must not run'); } } }, '@/db/schema': {},
    '@/lib/research/blocks': blocks, '@/lib/research/logic': logic, '@/lib/research/images': {},
    '@/lib/ratelimit': { researchStudyRatelimit: { limit: async (key) => { keys.push(key); return { success: false }; } } },
  }, globals);
  await assert.rejects(() => service.startSession('a'.repeat(24), {}), (error) => error.status === 429);
  assert.deepEqual(keys, ['a'.repeat(24)]);
});

// Synthetic credentials only; no real connection is opened.
test('load database allowlist rejects other endpoints, direct Neon, and missing opt-in', () => {
  const endpoint = 'ep-example-branch';
  const url = `postgres://test:test@${endpoint}-pooler.region.aws.neon.tech/neondb?sslmode=require`;
  assert.equal(testDatabase(url, endpoint).hostname.split('.')[0], `${endpoint}-pooler`);
  assert.throws(() => testDatabase(url));
  assert.throws(() => testDatabase(url, 'another-endpoint'));
  assert.throws(() => testDatabase(url.replace('-pooler', ''), endpoint));
  assert.throws(() => testDatabase(url.replace(endpoint, 'ep-other'), endpoint));
  assert.throws(() => testDatabase(url.replace('.neon.tech', '.neon.tech.evil.test'), endpoint));
  assert.throws(() => testDatabase(url.replace('sslmode=require', 'sslmode=disable'), endpoint));
  assert.throws(() => testDatabase(`${url}&host=other.neon.tech`, endpoint));
  assert.throws(() => testDatabase('postgres://localhost/neondb'));
  assert.equal(testDatabase('postgres://localhost/capacity_test_survey').pathname, '/capacity_test_survey');
});

// A stand-in for the checked database: it keeps the probe study the script writes.
function fakeDatabase() {
  const db = { rows: new Map(), title: null, slug: null, queries: [],
    serves: (url) => !!db.slug && url.endsWith(`/api/research/public/studies/${db.slug}`),
    async query(text, params = []) {
      db.queries.push(text);
      if (text.startsWith('insert into app.research_studies')) { [db.title, db.slug] = params; db.rows.set('probe', params); return { rows: [{ id: 'probe' }] }; }
      if (text.startsWith('delete')) { db.rows.delete(params[0]); return { rows: [] }; }
      return { rows: [] };
    } };
  return db;
}

test('the load test refuses an app that does not serve the probe it wrote, before any participant', async (t) => {
  const oldUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://localhost/capacity_test_probe';
  t.after(() => { if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl; });
  const untouched = fakeDatabase();
  await assert.rejects(loadSurvey('http://127.0.0.1:3107', 'a'.repeat(24), 2,
    'postgres://localhost/capacity_test_other', { client: untouched }), /Monitor must use the app database URL/);
  assert.deepEqual(untouched.queries, []);
  // The app answers from another database: no such study, a study of that slug with another
  // title, or no answer at all.
  for (const answer of [
    () => Response.json({ error: 'study_not_found' }, { status: 404 }),
    () => Response.json({ study: { title: 'Another database', blocks: [] } }),
    () => { throw new TypeError('fetch failed'); },
  ]) {
    const probe = fakeDatabase();
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url) => { calls.push(url); return answer(); });
    await assert.rejects(loadSurvey('http://127.0.0.1:3107', 'a'.repeat(24), 2, undefined, { client: probe }), /does not read DATABASE_URL/);
    assert.equal(calls.length, 1, 'only the probe was requested: no fixture read, no participant');
    assert.ok(probe.serves(calls[0]));
    assert.equal(probe.rows.size, 0, 'the probe study is deleted');
    t.mock.restoreAll();
  }
  // The proof needs the very title written now, not just a study with that slug.
  const probe = fakeDatabase();
  t.mock.method(globalThis, 'fetch', async (url) => Response.json({ study: { title: probe.serves(url) ? probe.title : 'x' } }));
  await proveAppDatabase('http://127.0.0.1:3107', probe);
  assert.equal(probe.rows.size, 0);
});

test('load metrics count HTTP failures, test sessions and participant percentiles', async (t) => {
  const oldUrl = process.env.DATABASE_URL;
  process.env.DATABASE_URL = 'postgres://localhost/capacity_test_metrics';
  t.after(() => { if (oldUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = oldUrl; });
  let starts = 0;
  const probe = fakeDatabase();
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (probe.serves(url)) return Response.json({ study: { title: probe.title } });
    if (url.endsWith('/studies/' + 'a'.repeat(24))) return Response.json({ study: { blocks: [{ id: 'question', type: 'yes_no', config: {} }] } });
    if (url.endsWith('/sessions')) {
      assert.equal(JSON.parse(init.body).isTest, true);
      starts++;
      return starts === 1 ? Response.json({ sessionId: 'session', token: 'test' }, { status: 201 }) : Response.json({}, { status: 503 });
    }
    if (url.endsWith('/responses')) return Response.json({ next: null });
    assert.ok(url.endsWith('/finish'));
    return Response.json({});
  });
  const metrics = await loadSurvey('http://127.0.0.1:3107', 'a'.repeat(24), 2, undefined, { client: probe });
  assert.equal(probe.rows.size, 0, 'the probe study is deleted');
  assert.equal(metrics.completed, 1);
  assert.equal(metrics.participantErrors, 1);
  assert.equal(metrics.requests, 5);
  assert.deepEqual(metrics.httpStatuses, { 200: 3, 201: 1, 503: 1 });
  assert.deepEqual(metrics.errors, { 503: 1 });
  for (const prefix of ['request', 'participant']) {
    assert.ok(metrics[`${prefix}P50Ms`] >= 0);
    assert.ok(metrics[`${prefix}P95Ms`] >= metrics[`${prefix}P50Ms`]);
    assert.ok(metrics[`${prefix}P99Ms`] >= metrics[`${prefix}P95Ms`]);
  }
});
