// Which database a connection string really reaches, and where its password may be sent.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { effectiveTarget, isLocalPostgres, localProxyEndpoint } from '../scripts/local-target.mjs';
import { startProxy } from '../scripts/local-neon-proxy.mjs';
import { loadTs } from './load-ts.mjs';

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('a local check reads the host node-postgres really uses, query parameters included', () => {
  for (const url of ['postgres://u:p@localhost/db', 'postgres://u:p@127.0.0.1:5433/db', 'postgres://u:p@[::1]/db',
    'postgres://u:p@%2Fvar%2Frun%2Fpostgresql/db', 'postgresql://u:p@localhost/db?sslmode=disable']) {
    assert.equal(isLocalPostgres(url), true, url);
  }
  for (const url of ['postgres://u:p@localhost/db?host=db.example.com', 'postgres://u:p@127.0.0.1/db?host=db.example.com&port=5432',
    'postgres://u:p@127.0.0.1/db?hostaddr=192.0.2.1', 'postgres://u:p@localhost/db?service=prod', 'postgres://u:p@localhost,db.example.com/db',
    'postgres://u:p@db.example.com/db', 'mysql://u:p@localhost/db', 'not a url']) {
    assert.equal(isLocalPostgres(url), false, url);
  }
  // The parameter, not the authority, is where the driver goes.
  assert.equal(effectiveTarget('postgres://u:p@localhost/db?host=db.example.com').host, 'db.example.com');
  assert.equal(effectiveTarget('postgres://u:p@localhost/db?port=6543').port, '6543');
});

test('the connection string goes only to a proxy on this machine', () => {
  for (const url of ['http://127.0.0.1:4444/sql', 'http://localhost:4444/sql', 'http://[::1]:4444/sql']) assert.equal(localProxyEndpoint(url), new URL(url).href);
  for (const url of ['http://proxy.example.com/sql', 'https://127.0.0.1.example.com/sql', 'http://u:p@127.0.0.1:4444/sql', 'file:///sql', 'ftp://127.0.0.1/sql', '127.0.0.1:4444']) {
    assert.throws(() => localProxyEndpoint(url), /NEON_LOCAL_PROXY/, url);
  }
  // The app ignores a non-local proxy; the scripts refuse it.
  for (const [proxy, used] of [['http://127.0.0.1:4444/sql', true], ['http://proxy.example.com/sql', false], ['http://u:p@localhost:4444/sql', false], ['nonsense', false]]) {
    const neonConfig = {};
    loadTs('../lib/db.ts', { '@neondatabase/serverless': { neon: () => () => null, neonConfig }, 'drizzle-orm/neon-http': { drizzle: () => ({ _: { session: { prepareQuery() {} } }, batch() {} }) }, '@/db/schema': {} },
      { process: { env: { NEON_LOCAL_PROXY: proxy, DATABASE_URL: 'postgres://u:p@localhost/db' } } });
    assert.equal(neonConfig.fetchEndpoint !== undefined, used, proxy);
  }
  assert.match(source('../scripts/create-admin.ts'), /neonConfig\.fetchEndpoint = localProxyEndpoint\(process\.env\.NEON_LOCAL_PROXY\)/);
  assert.match(source('../scripts/create-admin.ts'), /const local = isLocalPostgres\(databaseUrl\)/);
});

test('the demo seed and the migration read the effective host', () => {
  assert.match(source('../scripts/seed-demo.ts'), /if \(!isLocalPostgres\(url\) && process\.env\.DEMO_SEED_ALLOW !== '1'\)/);
  assert.doesNotMatch(source('../scripts/seed-demo.ts'), /new URL\(url\)/);
  assert.match(source('../scripts/migrate.ts'), /const local = isLocalPostgres\(databaseUrl\)/);
  assert.match(source('../scripts/migrate.ts'), /effectiveTarget\(databaseUrl\)\.host\.includes\('-pooler\.'\)/);
});

test('the proxy connects only to a local Postgres and answers only its own connection string', async (t) => {
  assert.throws(() => startProxy('postgres://u:p@127.0.0.1/db?host=db.example.com', 0), /only connects to a local Postgres/);
  assert.throws(() => startProxy('postgres://u:p@localhost/db?hostaddr=192.0.2.1', 0), /only connects to a local Postgres/);
  assert.throws(() => startProxy('postgres://user@127.0.0.1/db', 0), /explicit user, password and database/);
  const accept = 'postgres://user:pw@127.0.0.1/db';
  const proxy = await startProxy(accept, 0);
  t.after(() => proxy.close());
  const ask = (connection) => fetch(proxy.url, { method: 'POST', headers: { 'Neon-Connection-String': connection, 'Content-Type': 'application/json' }, body: '{"query":"select 1","params":[]}' });
  // Same authority, but a parameter that sends node-postgres elsewhere: not the same database.
  for (const other of [`${accept}?host=db.example.com`, `${accept}?port=6543`, `${accept}?hostaddr=192.0.2.1`]) {
    assert.equal((await ask(other)).status, 401, other);
  }
});

test('a query parameter that could change the target is refused, and only tuning ones pass', async () => {
  const { targetOverrides, withoutOverrides } = await import('../scripts/local-target.mjs');
  for (const key of ['host', 'port', 'user', 'password', 'dbname', 'database', 'options', 'sslrootcert', 'hostaddr', 'service']) {
    const url = `postgres://u:p@127.0.0.1/db?${key}=x`;
    assert.equal(isLocalPostgres(url), false, url);
    assert.deepEqual(targetOverrides(url), [key]);
    assert.throws(() => withoutOverrides(url, 'DATABASE_URL'), /disallowed query parameter/);
  }
  const neonStyle = 'postgresql://u:p@ep-x.example.neon.tech/db?sslmode=require&channel_binding=require';
  assert.equal(withoutOverrides(neonStyle, 'DATABASE_URL'), neonStyle);
  assert.equal(isLocalPostgres('postgres://u:p@127.0.0.1/db?sslmode=disable&application_name=x&connect_timeout=5'), true);
});

test('destructive database tests run only on a local server named by the URL itself', async () => {
  const { localTestUrl, localTestServer, securityTestDatabase, databaseOn } = await import('./local-pg.mjs');
  assert.equal(localTestServer({}), undefined, 'unset: the tests skip');
  assert.equal(localTestServer({ RESEARCH_TEST_PG_URL: 'postgres://t@127.0.0.1:55432/postgres' }), 'postgres://t@127.0.0.1:55432/postgres');
  for (const value of ['postgres://t@127.0.0.1/postgres?host=db.example.com', 'postgres://t@127.0.0.1/postgres?sslmode=disable',
    'postgres://t@db.example.com/postgres', 'postgres:///postgres', 'postgres://t@localhost,db.example.com/postgres', 'not a url', '']) {
    assert.throws(() => localTestServer({ RESEARCH_TEST_PG_URL: value || 'x' }), /RESEARCH_TEST_PG_URL/, value);
  }
  assert.equal(securityTestDatabase({ SECURITY_TEST_DATABASE_URL: 'postgresql://t@localhost:55432/security_disposable' }), 'postgresql://t@localhost:55432/security_disposable');
  for (const value of [undefined, 'postgresql://t@127.0.0.1/security_disposable?dbname=prod', 'postgresql://t@127.0.0.1/prod', 'postgresql://t@db.example.com/security_disposable']) {
    assert.throws(() => securityTestDatabase({ SECURITY_TEST_DATABASE_URL: value }), /SECURITY_TEST_DATABASE_URL/, String(value));
  }
  assert.equal(databaseOn('postgres://t@127.0.0.1:55432/postgres', 'seed_test_1'), 'postgres://t@127.0.0.1:55432/seed_test_1');
  assert.throws(() => databaseOn('postgres://t@127.0.0.1/postgres', 'x; drop'), /Test database names/);
  assert.throws(() => localTestUrl('postgres://t@127.0.0.1/db#x', 'X'), /query string or fragment/);

  // Every test file that creates, drops or wipes a database or schema gets its URL from local-pg.mjs.
  const { readdirSync } = await import('node:fs');
  const destructive = readdirSync(new URL('.', import.meta.url)).filter((file) => /\.(test|postgres)\.mjs$/.test(file))
    .filter((file) => file !== 'local-target.test.mjs' && /create database|drop database|drop schema|new pg\.(Client|Pool)/i.test(source(`./${file}`)));
  assert.ok(destructive.length >= 15, destructive.join(', '));
  for (const file of destructive) {
    const text = source(`./${file}`);
    assert.match(text, /from '\.\/local-pg\.mjs'/, file);
    assert.doesNotMatch(text, /process\.env\.(RESEARCH_TEST_PG_URL|SECURITY_TEST_DATABASE_URL)/, file);
  }
});

test('the database scripts refuse a query string override before connecting', async () => {
  const { spawnSync } = await import('node:child_process');
  const tsx = new URL('../node_modules/.bin/tsx', import.meta.url).pathname;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NEXT_PUBLIC_APP_URL: 'http://127.0.0.1:3000' };
  for (const [script, extra] of [['scripts/migrate.ts', {}], ['scripts/seed-demo.ts', {}], ['scripts/seed-demo.ts', { DEMO_SEED_ALLOW: '1' }]]) {
    // Port 9 on loopback: if a script ever tried to connect, it would fail differently.
    const run = spawnSync(tsx, [script], { cwd: new URL('..', import.meta.url).pathname, encoding: 'utf8', timeout: 60_000,
      env: { ...env, ...extra, DATABASE_URL: 'postgres://u:p@127.0.0.1:9/db?host=db.example.invalid' } });
    assert.notEqual(run.status, 0, script);
    assert.match(run.stderr, /Database URL contains a disallowed query parameter/, script);
    assert.doesNotMatch(run.stderr, /ECONNREFUSED|db.example.invalid/);
  }
  for (const file of ['../scripts/create-admin.ts', '../scripts/verify-postgres-replay.ts', '../scripts/verify-study-protocol.ts']) {
    assert.match(source(file), /withoutOverrides\(/, file);
  }
  assert.doesNotMatch(source('../scripts/verify-postgres-replay.ts') + source('../scripts/verify-study-protocol.ts'), /new URL\(process\.env\.DATABASE_URL/);
  const { testDatabase } = await import('../scripts/load-survey.mjs');
  assert.throws(() => testDatabase('postgres://u:p@127.0.0.1/capacity_test_a?options=-c%20search_path%3Dx'), /Only disposable/);
});

test('the copied template starts the bridge on the port the quick start names', async () => {
  const { proxyPort } = await import('../scripts/local-neon-proxy.mjs');
  assert.equal(proxyPort(undefined), 4444);
  assert.equal(proxyPort(''), 4444, 'an empty PROXY_PORT is the default, not an ephemeral port');
  assert.equal(proxyPort(' 5555 '), 5555);
  for (const value of ['0', '-1', '65536', 'abc', '4444.5']) assert.throws(() => proxyPort(value), /PROXY_PORT/, value);
  const template = source('../.env.example');
  assert.match(template, /^PROXY_PORT=4444$/m);
  const port = proxyPort(template.match(/^PROXY_PORT=(.*)$/m)[1]);
  assert.ok(source('../README.md').includes(`NEON_LOCAL_PROXY=http://127.0.0.1:${port}/sql`));
  assert.match(source('../scripts/local-neon-proxy.mjs'), /startProxy\(process\.env\.LOCAL_PG_URL \?\? '', proxyPort\(process\.env\.PROXY_PORT\)\)/);
});

test('QA documentation distinguishes verification, load and monitoring requirements', () => {
  const template = source('../.env.example');
  assert.match(template, /verification scripts require DATABASE_URL to match QA_DATABASE_HOST/);
  assert.match(template, /LOAD_TEST_PG_URL must match it exactly/);
});
