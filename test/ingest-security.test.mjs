import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const { ingestBodySchema } = loadTs('../lib/ingest-schema.ts');
const id = '11111111-1111-4111-8111-111111111111';
const click = { type: 'click', screen: 'home', hitType: 'miss', x: 0.2, y: 0.8, t: 100 };
const valid = events => ingestBodySchema.safeParse({ sessionId: id, events }).success;

test('strict schemas accept deployed tracker fields, including mousemove type/t and replay diagnostics', () => {
  assert.equal(valid([
    { type: 'start', t: 0, screen: '/legacy', ref: 'campaign', replayStatus: 'timeout' },
    { ...click, frameW: 390, frameH: 844, scrollTop: 0, anchor: 'bottom', label: '', hotspotId: 'button' },
    { type: 'mousemove', screen: 'home', gridX: 19, gridY: 0, count: 10, t: 100 },
    { type: 'scroll', t: 100 }, { type: 'finish', t: 100 }, { type: 'abandon', t: 100 },
    { type: 'replay_error', t: 100, replayError: 'upload_failed', replayHttpStatus: 507, replaySeq: 0 },
  ]), true);
});

test('reject unknown fields and types, excessive strings and invalid numeric ranges before SQL', () => {
  for (const event of [
    { ...click, t: 'abc' }, { ...click, t: -1 }, { ...click, t: 2147483648 },
    { ...click, x: 1.1 }, { ...click, y: NaN }, { ...click, hitType: 'invalid' },
    { ...click, label: 'x'.repeat(61) }, { ...click, screen: 'x'.repeat(2001) },
    { ...click, hotspotId: 'x'.repeat(201) }, { ...click, extra: true },
    { ...click, type: 'unknown' }, { type: 'start', ref: 'x'.repeat(2049) },
    { type: 'replay_error', replayStatus: 'unknown' },
    { type: 'mousemove', screen: 'home', gridX: 20, gridY: 0, count: 1 },
  ]) assert.equal(valid([event]), false, JSON.stringify(event).slice(0, 100));
  assert.equal(valid([]), false);
  assert.equal(valid(Array(8193).fill({ type: 'start' })), false);
  assert.equal(valid(Array.from({ length: 101 }, (_, i) => ({ ...click, screen: String(i) }))), false);
  assert.equal(ingestBodySchema.safeParse({ sessionId: id, events: [click], extra: true }).success, false);
});

test('multipage flushes can carry over 400 cells without changing deployed snippets', () => {
  const events = Array.from({ length: 800 }, (_, i) => ({ type: 'mousemove', screen: `screen-${Math.floor(i / 400)}`,
    gridX: i % 20, gridY: Math.floor(i / 20) % 20, count: 1, t: 100 }));
  assert.ok(Buffer.byteLength(JSON.stringify({ sessionId: id, events })) < 256000);
  assert.equal(valid(events), true);
});

test('route rejects unvalidated events, project throttling and failed reservations without inserts', async () => {
  let allowed = true, budget = true, writes = 0;
  const reservations = [];
  const api = loadTs('../app/api/ingest/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => ({ id, status: 'active' }) },
    '@/lib/ratelimit': { ingestRatelimit: { limit: async () => ({ success: true }) },
      ingestProjectRatelimit: { limit: async () => ({ success: allowed }) } },
    '@/lib/sessions': { isSessionId: value => value === id, insertEvents: async () => writes++ },
    '@/lib/mousemove': { upsertMousemoveGrid: async () => writes++ },
    '@/lib/ingest-budget': { reserveIngestBudget: async (...args) => { reservations.push(args); return budget; } },
    '@/lib/db': {}, '@/db/schema': {},
    '@/lib/replay-invitations': { sessionPossession: async () => true, credentialDigest: () => null },
  });
  const send = events => api.POST(new Request('http://local/api/ingest', { method: 'POST',
    headers: { 'x-project-token': 'public' }, body: JSON.stringify({ sessionId: id, events }) }));
  assert.equal((await send([{ ...click, t: 'bad' }])).status, 400);
  assert.equal(reservations.length, 0);
  assert.equal((await send([click])).status, 202);
  assert.equal(reservations.at(-1)[4].count, 0);
  assert.equal((await send([{ type: 'replay_error', t: 200, replayError: 'late' }])).status, 202);
  assert.equal(reservations.at(-1)[4].count, 1);
  assert.equal((await send([click, { type: 'replay_error', t: 200 }])).status, 202);
  assert.equal(reservations.at(-1)[4].count, 1, 'mixed batches also charge the diagnostic budget');
  assert.ok(reservations.at(-1)[4].bytes > 0);
  budget = false;
  assert.equal((await send([click])).status, 429);
  allowed = false;
  assert.equal((await send([click])).status, 429);
  assert.equal(writes, 3);
});

test('retention is disabled without explicit days and rejects unsafe configuration', async () => {
  const { analyticsRetentionDays } = loadTs('../lib/analytics-retention.ts', { '@/lib/db': {} });
  assert.equal(analyticsRetentionDays(), null);
  assert.equal(analyticsRetentionDays('  '), null);
  assert.equal(analyticsRetentionDays('730'), 730);
  for (const value of ['0', '-1', '29', '1.5', 'oops', '3651']) assert.throws(() => analyticsRetentionDays(value));
  const { purgeExpiredAnalytics } = loadTs('../lib/analytics-retention.ts', { '@/lib/db': { db: new Proxy({}, { get: () => assert.fail('disabled retention must not query') }) } });
  assert.equal((await purgeExpiredAnalytics()).enabled, false);
});

test('authenticated cron runs analytics retention alongside replay retention', async () => {
  let called = false;
  const api = loadTs('../app/api/cron/replay-retention/route.ts', {
    '@/lib/replay': { purgeExpiredReplays: async () => ({ purged: 0, failed: 0 }) },
    '@/lib/analytics-retention': { purgeExpiredAnalytics: async () => { called = true; return { events: 1, cells: 2 }; } },
    '@/lib/storage-retry': { retryStorageDeletions: async () => ({ attempted: storageFailed ? 1 : 0, failed: storageFailed ? 1 : 0, remaining: storageFailed + left }) },
    '@/lib/rate-limit-store': { purgeExpiredRateLimits: async () => { if (limitsFail) throw new Error('db down'); return { deleted: 3, remaining: limitsLeft }; } },
  }, { process: { env: { CRON_SECRET: 'local' } } });
  let storageFailed = false;
  let left = 0;
  let limitsFail = false;
  let limitsLeft = false;
  const response = await api.GET(new Request('http://local', { headers: { Authorization: 'Bearer local' } }));
  assert.equal(response.status, 200);
  assert.equal(called, true);
  const body = await response.json();
  assert.deepEqual(body.analytics, { events: 1, cells: 2 });
  assert.deepEqual(body.storage, { attempted: 0, failed: 0, remaining: 0 });
  assert.deepEqual(body.rateLimits, { deleted: 3, remaining: false });
  // A stored image the store still refuses to delete makes the run report a failure.
  storageFailed = true;
  assert.equal((await api.GET(new Request('http://local', { headers: { Authorization: 'Bearer local' } }))).status, 500);
  // So does a due deletion this run did not reach, though nothing failed.
  storageFailed = false;
  left = 1;
  assert.equal((await api.GET(new Request('http://local', { headers: { Authorization: 'Bearer local' } }))).status, 500);
  // Expired rate limit rows left over, or a purge that failed, report a failure too.
  left = 0;
  limitsLeft = true;
  assert.equal((await api.GET(new Request('http://local', { headers: { Authorization: 'Bearer local' } }))).status, 500);
  limitsLeft = false;
  limitsFail = true;
  const failed = await api.GET(new Request('http://local', { headers: { Authorization: 'Bearer local' } }));
  assert.equal(failed.status, 500);
  assert.deepEqual((await failed.json()).rateLimits, { deleted: 0, remaining: true, failed: true });
});

test('exhausted replay diagnostic quota drops only diagnostics from a mixed click flush', async () => {
  let written;
  const api = loadTs('../app/api/ingest/route.ts', {
    '@/lib/public-project': { getPublicProject: async () => ({ project: { id, status: 'active' }, ip: 'ip' }) },
    '@/lib/ratelimit': { ingestRatelimit: { limit: async () => ({ success: true }) }, ingestProjectRatelimit: { limit: async () => ({ success: true }) } },
    '@/lib/sessions': { insertEvents: async (_p, _s, events) => { written = events; } }, '@/lib/mousemove': {},
    '@/lib/ingest-budget': { reserveIngestBudget: async (_p, _s, _count, _bytes, diagnostics) => diagnostics.count === 0 },
    '@/lib/db': {}, '@/db/schema': {}, '@/lib/projects': {},
    '@/lib/replay-invitations': { sessionPossession: async () => true, credentialDigest: () => null },
  });
  const response = await api.POST(new Request('http://local/api/ingest', { method: 'POST', body: JSON.stringify({ sessionId: id, events: [click, { type: 'replay_error', replayHttpStatus: 507 }] }) }));
  assert.equal(response.status, 202);
  assert.equal(written.length, 1);
  assert.equal(written[0].type, 'click');
});
