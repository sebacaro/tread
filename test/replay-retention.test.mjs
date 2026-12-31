// The retention purge against real SQL, when RESEARCH_TEST_PG_URL points to a local server.
// It deletes what expired, retries what a failed deletion left, and never touches a session
// already purged: the deletion date stays the first one.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { ddlMigrationFiles } from './migration-files.mjs';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const require = createRequire(import.meta.url);
const adminUrl = localTestServer();

test('the purge skips purged sessions, retries leftovers and keeps the first deletion date', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const pg = require('pg');
  const { startProxy } = await import('../scripts/local-neon-proxy.mjs');
  const name = `retention_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  const fake = 'postgres://user:pw@db.localtest.invalid/db';
  let proxy;
  t.after(async () => {
    await proxy?.close();
    await client.end();
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  });
  await client.connect();
  const migrations = new URL('../db/migrations/', import.meta.url);
  for (const file of ddlMigrationFiles(migrations)) await client.query(readFileSync(new URL(file, migrations), 'utf8'));

  const { rows: [{ id: owner }] } = await client.query(`insert into app.admins (email, password_hash, role) values ('owner@example.com', 'x', 'owner') returning id`);
  const { rows: [{ id: project }] } = await client.query(`insert into app.projects (name, slug, created_by, status, replay_enabled) values ('Study', 'study', $1, 'active', true) returning id`, [owner]);
  const firstDeletion = new Date('2026-01-02T03:04:05.000Z');
  const session = async ({ expires, deleted = null, chunk }) => {
    const id = randomUUID();
    // Recorded while consent was open; then the recording expires or is withdrawn.
    await client.query(`insert into analytics.sessions (id, project_id, consented_at, replay_consented_at, replay_expires_at)
      values ($1, $2, now(), now(), now() + interval '1 day')`, [id, project]);
    if (chunk) {
      await client.query(`insert into analytics.replay_chunks (session_id, project_id, seq, first_ts, last_ts, event_count, raw_bytes, stored_bytes, payload, sha256)
        values ($1, $2, 0, now(), now(), 1, 1, 1, '\\x00', '\\x00')`, [id, project]);
    }
    await client.query('update analytics.sessions set replay_expires_at = $2, replay_deleted_at = $3 where id = $1', [id, expires, deleted]);
    return id;
  };
  const past = new Date(Date.now() - 86400000);
  const future = new Date(Date.now() + 86400000);
  const expired = await session({ expires: past, chunk: true });
  const purged = await session({ expires: past, deleted: firstDeletion, chunk: false });
  const leftover = await session({ expires: past, deleted: firstDeletion, chunk: true });
  const kept = await session({ expires: future, chunk: true });

  proxy = await startProxy(url.href, 0, { accept: fake });
  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon(fake), { schema });
  const replay = loadTs('../lib/replay.ts', {
    '@/lib/db': { db }, '@/db/schema': schema,
    '@/lib/storage': { isObjectReplayRef: () => false, replayObjectRef: (pathname) => `object:${pathname}`, deleteReplayObject: async () => assert.fail('no object to delete'), objectStorageEnabled: () => false, StorageError: class extends Error {} },
  }, { crypto: globalThis.crypto });

  const state = async (id) => (await client.query(`select replay_deleted_at, (select count(*)::int from analytics.replay_chunks c where c.session_id = s.id) chunks
    from analytics.sessions s where id = $1`, [id])).rows[0];
  assert.deepEqual({ ...await replay.purgeExpiredReplays() }, { purged: 2, failed: 0 }, 'the expired session and the leftover, not the purged one');
  assert.equal((await state(expired)).chunks, 0);
  assert.ok((await state(expired)).replay_deleted_at);
  assert.deepEqual(await state(leftover), { replay_deleted_at: firstDeletion, chunks: 0 }, 'a retry keeps the first deletion date');
  assert.deepEqual(await state(purged), { replay_deleted_at: firstDeletion, chunks: 0 });
  assert.deepEqual(await state(kept), { replay_deleted_at: null, chunks: 1 }, 'a recording still in retention stays');

  // A later run finds nothing to do, and the dates stay.
  const date = (await state(expired)).replay_deleted_at;
  assert.deepEqual({ ...await replay.purgeExpiredReplays() }, { purged: 0, failed: 0 });
  assert.deepEqual((await state(expired)).replay_deleted_at, date);
  // A withdrawal of something already withdrawn keeps its date too.
  assert.equal(await replay.withdrawReplay(project, purged), true);
  assert.deepEqual((await state(purged)).replay_deleted_at, firstDeletion);
});
