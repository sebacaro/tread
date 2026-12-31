// Rate limits in Postgres: atomic under concurrency, sliding window, no identifiers in clear, purge.
// Explicit disposable local database only; no application credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';
import { securityTestDatabase } from './local-pg.mjs';
import { ddlMigrationFiles } from './migration-files.mjs';

const SECRET = 'test-auth-secret-never-used-outside-tests';
const dialect = new PgDialect();

test('rate limits: one migration for new and migrated installs, exact under concurrency, nothing in clear, purged', async () => {
  const pool = new pg.Pool({ connectionString: securityTestDatabase(), max: 40 });
  const query = (text, params) => pool.query(text, params);
  try {
    await query('drop schema if exists app cascade; drop schema if exists analytics cascade');
    const dir = new URL('../db/migrations/', import.meta.url);
    const files = ddlMigrationFiles(dir);
    assert.ok(files.includes('0032_rate_limits.sql'));
    // An install migrated up to 0031 gets 0032 next; running it again changes nothing.
    for (const file of files.filter((f) => f < '0032')) await query(readFileSync(new URL(file, dir), 'utf8'));
    const migration = readFileSync(new URL('0032_rate_limits.sql', dir), 'utf8');
    await query(migration);
    await query(migration);
    for (const file of files.filter((f) => f > '0032_rate_limits.sql')) await query(readFileSync(new URL(file, dir), 'utf8'));

    // The app's own store, over this database: the SQL it sends is the SQL that runs.
    const db = { execute: async (q) => { const { sql, params } = dialect.sqlToQuery(q); return pool.query(sql, params); } };
    const env = { AUTH_SECRET: SECRET };
    const storeModule = loadTs('../lib/rate-limit-store.ts', { '@/lib/db': { db } }, { process: { env }, setTimeout, clearTimeout });
    const { Ratelimit } = loadTs('../lib/public-ratelimit.ts', { '@/lib/rate-limit-store': storeModule }, { process: { env } });

    // Stay clear of a window boundary, so every call of a burst lands in the same window.
    const hour = 3_600_000;
    const untilBoundary = Number((await query(`select ${hour} - (floor(extract(epoch from clock_timestamp()) * 1000)::bigint % ${hour}) as ms`)).rows[0].ms);
    if (untilBoundary < 10_000) await new Promise((resolve) => setTimeout(resolve, untilBoundary + 100));

    // 60 concurrent requests against a budget of 10: exactly 10 pass, and refusals are not counted.
    const burst = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 h'), prefix: 'ratelimit:test-burst' });
    const results = await Promise.all(Array.from({ length: 60 }, () => burst.limit('203.0.113.7')));
    assert.equal(results.filter((r) => r.success).length, 10);
    assert.ok(results.every((r) => r.reason === undefined), 'no call timed out');
    const bucket = storeModule.rateLimitBucket('ratelimit:test-burst', '203.0.113.7', SECRET);
    const stored = (await query('select hits, expires_at from app.rate_limit_hits where bucket = decode($1, \'hex\')', [bucket])).rows;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].hits, 10);
    const reset = results[0].reset;
    assert.equal(reset % hour, 0, 'reset is the end of the current window');
    assert.equal(stored[0].expires_at.getTime(), reset + hour, 'kept until the next window ends');

    // Another identifier, and the same identifier under another prefix, have budgets of their own.
    assert.equal((await burst.limit('203.0.113.8')).success, true);
    const other = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 h'), prefix: 'ratelimit:test-other' });
    assert.equal((await other.limit('203.0.113.7')).success, true);

    // Login budgets under concurrency through the real limiters: 5 per email, 10 per address.
    const limits = loadTs('../lib/ratelimit.ts', { '@/lib/public-ratelimit': { Ratelimit } });
    const email = await Promise.all(Array.from({ length: 25 }, () => limits.loginEmailRatelimit.limit('person@example.com')));
    assert.equal(email.filter((r) => r.success).length, 5);
    const ip = await Promise.all(Array.from({ length: 25 }, () => limits.loginIpRatelimit.limit('198.51.100.4')));
    assert.equal(ip.filter((r) => r.success).length, 10);

    // The previous window still counts in proportion to its overlap: a full previous window refuses.
    const weighted = storeModule.rateLimitBucket('ratelimit:test-weighted', 'k', SECRET);
    const nowIndex = Number((await query(`select floor(extract(epoch from clock_timestamp()) * 1000)::bigint / ${hour} as i`)).rows[0].i);
    await query(`insert into app.rate_limit_hits (bucket, window_index, hits, expires_at) values (decode($1, 'hex'), $2, 100000, now() + interval '1 hour')`, [weighted, nowIndex - 1]);
    const weightedLimit = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 h'), prefix: 'ratelimit:test-weighted' });
    assert.equal((await weightedLimit.limit('k')).success, false);
    // An empty previous window and a fresh one: the full budget.
    const fresh = new Ratelimit({ limiter: Ratelimit.slidingWindow(3, '1 h'), prefix: 'ratelimit:test-fresh' });
    assert.deepEqual((await Promise.all([1, 2, 3, 4].map(() => fresh.limit('k')))).map((r) => r.success).sort(), [false, true, true, true]);

    // No identifier is stored in clear: only 32-byte digests.
    const dump = (await query('select encode(bucket, \'escape\') as b, octet_length(bucket) as n from app.rate_limit_hits')).rows;
    assert.ok(dump.length >= 6);
    assert.ok(dump.every((row) => row.n === 32));
    for (const secret of ['203.0.113', 'person@example.com', '198.51.100', 'ratelimit']) assert.ok(dump.every((row) => !row.b.includes(secret)), secret);

    // Bad arguments are refused by the database itself.
    await assert.rejects(query(`select * from app.rate_limit_hit(decode('00', 'hex'), 10, 60000)`), /invalid rate limit arguments/);
    await assert.rejects(query(`select * from app.rate_limit_hit(decode($1, 'hex'), 0, 60000)`, [bucket]), /invalid rate limit arguments/);
    await assert.rejects(query(`select * from app.rate_limit_hit(decode($1, 'hex'), 10, 10)`, [bucket]), /invalid rate limit arguments/);

    // A database failure is a refusal, never a pass.
    const broken = loadTs('../lib/rate-limit-store.ts', { '@/lib/db': { db: { execute: async () => pool.query('select * from app.no_such_function()') } } }, { process: { env }, setTimeout, clearTimeout });
    const { Ratelimit: BrokenRatelimit } = loadTs('../lib/public-ratelimit.ts', { '@/lib/rate-limit-store': broken }, { process: { env } });
    const refused = await new BrokenRatelimit({ limiter: BrokenRatelimit.slidingWindow(10, '1 m'), prefix: 'ratelimit:test-broken' }).limit('k');
    assert.equal(refused.success, false);
    assert.equal(refused.reason, 'timeout');

    const count = async (where = 'true') => Number((await query(`select count(*) as n from app.rate_limit_hits where ${where}`)).rows[0].n);
    const expire = (from, to) => query(`insert into app.rate_limit_hits (bucket, window_index, hits, expires_at)
      select decode(md5(i::text) || md5((i + 1)::text), 'hex'), 1, 1, now() - interval '1 minute' from generate_series(${from}, ${to}) i`);

    // The cron purge removes rows past expires_at, batch after batch, and leaves live windows alone.
    const live = await count();
    await expire(1, 25);
    assert.deepEqual({ ...(await storeModule.purgeExpiredRateLimits({ batch: 10 })) }, { deleted: 25, remaining: false });
    assert.equal(await count(), live);
    // With no time left it stops and says rows are left.
    await expire(1, 25);
    assert.deepEqual({ ...(await storeModule.purgeExpiredRateLimits({ batch: 10, budgetMs: 0 })) }, { deleted: 0, remaining: true });
    assert.deepEqual({ ...(await storeModule.purgeExpiredRateLimits({ batch: 10 })) }, { deleted: 25, remaining: false });

    // Every call that creates a row removes up to 8 expired ones, so the table follows the traffic
    // instead of waiting for the cron. A call on an existing row removes none.
    await expire(1000, 1999);
    const spread = new Ratelimit({ limiter: Ratelimit.slidingWindow(10, '1 m'), prefix: 'ratelimit:test-spread' });
    for (let i = 0; i < 50; i++) assert.equal((await spread.limit(`203.0.113.${i}`)).success, true);
    assert.equal(await count('expires_at < now()'), 1000 - 50 * 8);
    for (let i = 0; i < 5; i++) await spread.limit('203.0.113.0');
    assert.equal(await count('expires_at < now()'), 600);
    // Enough new rows clear the backlog completely.
    for (let i = 50; i < 125; i++) await spread.limit(`203.0.113.${i}`);
    assert.equal(await count('expires_at < now()'), 0);

    // More than the old per-run cap of 200,000 expired rows: one cron run clears them all.
    await expire(1, 250_000);
    const started = Date.now();
    assert.deepEqual({ ...(await storeModule.purgeExpiredRateLimits()) }, { deleted: 250_000, remaining: false });
    assert.ok(Date.now() - started < 60_000);
    assert.equal(await count('expires_at < now()'), 0);

    // Purging while requests are counted neither blocks nor loses them.
    await expire(100, 600);
    const busy = new Ratelimit({ limiter: Ratelimit.slidingWindow(20, '1 h'), prefix: 'ratelimit:test-busy' });
    const [purged, ...counted] = await Promise.all([storeModule.purgeExpiredRateLimits({ batch: 50 }), ...Array.from({ length: 30 }, () => busy.limit('k'))]);
    assert.ok(purged.deleted >= 501 - 8 && purged.deleted <= 501, String(purged.deleted));
    assert.equal(counted.filter((r) => r.success).length, 20);
    assert.equal(await count('expires_at < now()'), 0);

    // Rounded down like Upstash: with a fresh window, remaining counts down to zero.
    const parity = new Ratelimit({ limiter: Ratelimit.slidingWindow(3, '1 h'), prefix: 'ratelimit:test-parity' });
    assert.deepEqual((await Promise.all([1, 2, 3].map(() => parity.limit('k')))).map((r) => r.remaining).sort(), [0, 1, 2]);

    // A new row's purge reads the expires_at index, not the table: with 200,000 live rows and none
    // expired, a call scans no table sequentially. Counted for this transaction on a fresh session.
    await query(`insert into app.rate_limit_hits (bucket, window_index, hits, expires_at)
      select decode(md5(i::text) || md5((i + 7)::text), 'hex'), 2, 1, now() + interval '1 hour' from generate_series(1, 200000) i`);
    await query('analyze app.rate_limit_hits');
    const client = new pg.Client({ connectionString: securityTestDatabase() });
    await client.connect();
    try {
      const scans = async () => (await client.query(`select seq_scan::integer as seq, idx_scan::integer as idx
        from pg_stat_xact_user_tables where relid = 'app.rate_limit_hits'::regclass`)).rows[0];
      await client.query('begin');
      const before = await scans();
      const fresh = storeModule.rateLimitBucket('ratelimit:test-index', 'k', SECRET);
      const [hit] = (await client.query(`select * from app.rate_limit_hit(decode($1, 'hex'), 10, 60000)`, [fresh])).rows;
      const after = await scans();
      await client.query('rollback');
      assert.equal(hit.allowed, true);
      assert.equal(after.seq - before.seq, 0, 'no sequential scan of app.rate_limit_hits');
      assert.ok(after.idx - before.idx > 0);
    } finally {
      await client.end();
    }
  } finally {
    await query('drop schema if exists app cascade; drop schema if exists analytics cascade').catch(() => {});
    await pool.end();
  }
});
