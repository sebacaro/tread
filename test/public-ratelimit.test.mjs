import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs, sqlText } from './load-ts.mjs';

const SECRET = 'test-auth-secret-never-used-outside-tests';

// The Postgres store with a stubbed database: `answer` decides what each call returns.
function store(answer, env = { AUTH_SECRET: SECRET }) {
  const queries = [];
  const db = { execute: (query) => { queries.push(query); return answer(query, queries.length); } };
  const loaded = loadTs('../lib/rate-limit-store.ts', { '@/lib/db': { db } }, { process: { env }, setTimeout, clearTimeout });
  return { ...loaded, queries };
}

function wrapped(answer, env) {
  const s = store(answer, env);
  const { Ratelimit } = loadTs('../lib/public-ratelimit.ts', { '@/lib/rate-limit-store': s }, { process: { env: env ?? { AUTH_SECRET: SECRET } } });
  return { Ratelimit, queries: s.queries };
}

const allowed = async () => ({ rows: [{ allowed: true, remaining: 4, reset_ms: '120000' }] });

for (const [mode, answer] of [
  ['allow', allowed],
  ['deny', async () => ({ rows: [{ allowed: false, remaining: 0, reset_ms: '120000' }] })],
  ['error', async () => { throw new Error('database unavailable'); }],
  ['empty answer', async () => ({ rows: [] })],
  ['timeout', () => new Promise(() => {})],
]) test(`all configured limits fail closed on ${mode}`, async () => {
  const { Ratelimit } = wrapped(answer);
  const limits = loadTs('../lib/ratelimit.ts', { '@/lib/public-ratelimit': { Ratelimit } });
  assert.ok(Object.keys(limits).length >= 15);
  // Keep the timeout short for this test; production waits up to three seconds.
  for (const limit of Object.values(limits)) limit.config.timeout = 20;
  for (const [name, limit] of Object.entries(limits)) {
    const result = await limit.limit('key');
    assert.equal(result.success, mode === 'allow', name);
    if (mode !== 'allow' && mode !== 'deny') assert.equal(result.reason, 'timeout', name);
  }
});

test('the limits and windows are the documented ones, each under its own prefix', () => {
  const { Ratelimit } = wrapped(allowed);
  const limits = loadTs('../lib/ratelimit.ts', { '@/lib/public-ratelimit': { Ratelimit } });
  const table = Object.fromEntries(Object.entries(limits).map(([name, l]) => [name, [l.config.prefix, l.config.limiter.tokens, l.config.limiter.window, l.config.timeout]]));
  assert.deepEqual(table, {
    invalidTokenRatelimit: ['ratelimit:invalid-token', 20, '1 m', 3000],
    ingestRatelimit: ['ratelimit:ingest', 100, '1 m', 3000],
    catalogRatelimit: ['ratelimit:screen-catalog', 10, '1 m', 3000],
    sessionsRatelimit: ['ratelimit:sessions', 100, '1 m', 3000],
    replayRatelimit: ['ratelimit:replay', 100, '1 m', 3000],
    replayProjectRatelimit: ['ratelimit:replay-project', 300, '1 m', 3000],
    researchRatelimit: ['ratelimit:research', 100, '1 m', 3000],
    researchTaskRatelimit: ['ratelimit:research-task', 100, '1 m', 3000],
    researchImageRatelimit: ['ratelimit:research-image', 100, '1 m', 3000],
    researchApiRatelimit: ['ratelimit:research-api', 100, '1 m', 3000],
    researchReportRatelimit: ['ratelimit:research-report', 100, '1 m', 3000],
    researchStudyRatelimit: ['ratelimit:research-study', 3000, '1 m', 3000],
    ingestProjectRatelimit: ['ratelimit:ingest-project', 3000, '1 m', 3000],
    loginIpRatelimit: ['ratelimit:login-ip', 10, '10 m', 3000],
    loginEmailRatelimit: ['ratelimit:login-email', 5, '15 m', 3000],
    replayAdmissionRatelimit: ['ratelimit:replay-admission', 5, '1 m', 3000],
    replayAdmissionProjectRatelimit: ['ratelimit:replay-admission-project', 20, '1 m', 3000],
    invitationUserRatelimit: ['ratelimit:invitation-user', 20, '1 m', 3000],
    invitationProjectRatelimit: ['ratelimit:invitation-project', 30, '1 m', 3000],
    mfaIpRatelimit: ['ratelimit:mfa-ip', 10, '10 m', 3000],
    mfaUserRatelimit: ['ratelimit:mfa-user', 5, '15 m', 3000],
  });
});

test('the store sends an HMAC of prefix and identifier, never the identifier itself', async () => {
  const s = store(allowed);
  const limit = new s.SlidingWindowRatelimit({ limiter: s.SlidingWindowRatelimit.slidingWindow(5, '15 m'), prefix: 'ratelimit:login-email' });
  const result = await limit.limit('person@example.com');
  assert.deepEqual({ ...result }, { success: true, limit: 5, remaining: 4, reset: 120000 });
  const [query] = s.queries;
  assert.match(sqlText(query), /app\.rate_limit_hit\(decode\(/);
  const params = query.queryChunks.filter((chunk) => !chunk?.queryChunks && !Array.isArray(chunk?.value));
  const bucket = s.rateLimitBucket('ratelimit:login-email', 'person@example.com', SECRET);
  assert.deepEqual(params, [bucket, 5, 900000]);
  assert.match(bucket, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(params).includes('person'));
  // Keyed by the server secret and separated by prefix.
  assert.notEqual(bucket, s.rateLimitBucket('ratelimit:login-email', 'person@example.com', 'another secret'));
  assert.notEqual(bucket, s.rateLimitBucket('ratelimit:mfa-user', 'person@example.com', SECRET));
  assert.notEqual(s.rateLimitBucket('a', 'b\0c', SECRET), s.rateLimitBucket('a\0b', 'c', SECRET));
});

test('without AUTH_SECRET every limit refuses, before any query', async () => {
  const { Ratelimit, queries } = wrapped(allowed, {});
  const limit = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 m'), prefix: 'ratelimit:test' });
  assert.equal((await limit.limit('203.0.113.7')).success, false);
  assert.equal(queries.length, 0);
});

test('windows parse as seconds, minutes or hours, and nothing else', () => {
  const s = store(allowed);
  assert.equal(s.durationMs('1 m'), 60000);
  assert.equal(s.durationMs('15 m'), 900000);
  assert.equal(s.durationMs('30 s'), 30000);
  assert.equal(s.durationMs('2 h'), 7200000);
  for (const bad of ['1m', '1 d', '-1 m', '1.5 m', '']) assert.throws(() => s.durationMs(bad));
  assert.throws(() => new s.SlidingWindowRatelimit({ limiter: { tokens: 0, window: '1 m' }, prefix: 'x' }));
});

test('the purge deletes expired rows batch after batch until none is left or the time budget is spent', async () => {
  const counts = [3, 3, 1];
  const s = store(async (_query, call) => ({ rows: [{ n: counts[call - 1] ?? 0 }] }));
  assert.deepEqual({ ...(await s.purgeExpiredRateLimits({ batch: 3 })) }, { deleted: 7, remaining: false });
  assert.match(sqlText(s.queries[0]), /expires_at < now\(\)[\s\S]*for update skip locked[\s\S]*select count\(\*\)/);
  // Full batches until the budget runs out: each query takes 10 ms of a 25 ms budget.
  let now = 0;
  const clock = { now: () => now };
  const full = loadTs('../lib/rate-limit-store.ts', { '@/lib/db': { db: { execute: async () => { now += 10; return { rows: [{ n: 2 }] }; } } } }, { process: { env: { AUTH_SECRET: SECRET } }, Date: clock, setTimeout, clearTimeout });
  assert.deepEqual({ ...(await full.purgeExpiredRateLimits({ batch: 2, budgetMs: 25 })) }, { deleted: 6, remaining: true });
});

test('the secret is AUTH_SECRET or, as Auth.js reads it, the legacy NEXTAUTH_SECRET, through a derived key', async () => {
  const { authSecret } = loadTs('../lib/auth-secret.ts');
  assert.equal(authSecret({ AUTH_SECRET: 'a', NEXTAUTH_SECRET: 'b' }), 'a');
  assert.equal(authSecret({ NEXTAUTH_SECRET: 'b' }), 'b');
  assert.equal(authSecret({ AUTH_SECRET: '', NEXTAUTH_SECRET: 'b' }), 'b');
  assert.equal(authSecret({}), undefined);
  // An install with only NEXTAUTH_SECRET still counts requests instead of refusing them all.
  const { Ratelimit, queries } = wrapped(allowed, { NEXTAUTH_SECRET: SECRET });
  const limit = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 m'), prefix: 'ratelimit:test' });
  assert.equal((await limit.limit('203.0.113.7')).success, true);
  assert.equal(queries.length, 1);
  // The HMAC key is derived from the secret, never the secret itself.
  const { createHmac } = await import('node:crypto');
  const s = store(allowed);
  const direct = createHmac('sha256', SECRET).update(JSON.stringify(['ratelimit:test', 'k'])).digest('hex');
  assert.notEqual(s.rateLimitBucket('ratelimit:test', 'k', SECRET), direct);
  assert.equal(s.rateLimitBucket('ratelimit:test', 'k', SECRET), s.rateLimitBucket('ratelimit:test', 'k', SECRET));
});

test('client addresses come from X-Forwarded-For only behind a trusted proxy, IPv6 by /64', () => {
  const { clientIp, rateLimitAddress } = loadTs('../lib/client-ip.ts');
  const headers = (value) => new Headers(value === undefined ? {} : { 'x-forwarded-for': value });
  // Self-hosted without TRUST_PROXY: whatever the client sent is ignored, so it cannot pick fresh addresses.
  for (const env of [{}, { TRUST_PROXY: '1' }, { VERCEL: 'true' }]) {
    assert.equal(clientIp(headers('198.51.100.7'), env), 'unknown');
    assert.equal(clientIp(headers('10.0.0.1, 198.51.100.8'), env), 'unknown');
  }
  for (const env of [{ VERCEL: '1' }, { TRUST_PROXY: 'true' }]) {
    // The last entry is the one the proxy appended.
    assert.equal(clientIp(headers('10.0.0.1, 198.51.100.7'), env), '198.51.100.7');
    assert.equal(clientIp(headers(undefined), env), 'unknown');
    assert.equal(clientIp(headers('not-an-address'), env), 'unknown');
    // One host spreading requests over its /64 spends one budget.
    const a = clientIp(headers('2001:db8:1:2:3:4:5:6'), env);
    assert.equal(a, '2001:db8:1:2::/64');
    for (const other of ['2001:db8:1:2::9', '2001:0db8:0001:0002:ffff:ffff:ffff:ffff', '[2001:db8:1:2::1]']) assert.equal(clientIp(headers(other), env), a, other);
    assert.notEqual(clientIp(headers('2001:db8:1:3::1'), env), a);
  }
  assert.equal(rateLimitAddress('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(rateLimitAddress('fe80::1%en0'), 'fe80:0:0:0::/64');
  assert.equal(rateLimitAddress('64:ff9b::192.0.2.1'), '64:ff9b:0:0::/64');
  assert.equal(rateLimitAddress('192.0.2.300'), 'unknown');
});

test('in production, a shared unknown budget is reported once per process', () => {
  const load = () => {
    const warnings = [];
    const { clientIp } = loadTs('../lib/client-ip.ts', {}, { console: { warn: (message) => warnings.push(message) } });
    return { clientIp, warnings };
  };
  const headers = new Headers({ 'x-forwarded-for': '198.51.100.7' });
  const shared = load();
  for (let i = 0; i < 3; i++) assert.equal(shared.clientIp(headers, { NODE_ENV: 'production' }), 'unknown');
  assert.equal(shared.warnings.length, 1);
  assert.match(shared.warnings[0], /TRUST_PROXY=true/);
  // Not in development, and not where the header is trusted.
  for (const env of [{}, { NODE_ENV: 'development' }, { NODE_ENV: 'production', VERCEL: '1' }, { NODE_ENV: 'production', TRUST_PROXY: 'true' }]) {
    const quiet = load();
    quiet.clientIp(headers, env);
    assert.equal(quiet.warnings.length, 0, JSON.stringify(env));
  }
});
