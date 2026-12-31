// A withdrawn recording never comes back in storage, whatever an upload in flight does, against
// real SQL when RESEARCH_TEST_PG_URL points to a local server. The object store is in memory.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { ddlMigrationFiles } from './migration-files.mjs';
import { loadTs, sqlText } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const require = createRequire(import.meta.url);
const adminUrl = localTestServer();
const bytes = gzipSync(JSON.stringify([{ type: 2, timestamp: 1700000000000, data: { node: {} } }]));

test('a withdrawal racing uploads leaves no object behind, and no later upload can write one', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const pg = require('pg');
  const { startProxy } = await import('../scripts/local-neon-proxy.mjs');
  const name = `withdrawal_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  const locker = new pg.Client({ connectionString: url.href });
  const fake = 'postgres://user:pw@db.localtest.invalid/db';
  let proxy;
  t.after(async () => {
    await proxy?.close();
    await client.end();
    await locker.end();
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  });
  await client.connect();
  await locker.connect();
  const migrations = new URL('../db/migrations/', import.meta.url);
  const files = ddlMigrationFiles(migrations);
  for (const file of files) await client.query(readFileSync(new URL(file, migrations), 'utf8'));
  const { rows: [{ id: owner }] } = await client.query(`insert into app.admins (email, password_hash, role) values ('owner@example.com', 'x', 'owner') returning id`);
  const { rows: [{ id: projectId }] } = await client.query(`insert into app.projects (name, slug, created_by, status, replay_enabled) values ('Study', 'study', $1, 'active', true) returning id`, [owner]);
  const session = async () => {
    const id = randomUUID();
    await client.query(`insert into analytics.sessions (id, project_id, consented_at, replay_consented_at, replay_expires_at)
      values ($1, $2, now(), now(), now() + interval '1 day')`, [id, projectId]);
    return id;
  };

  proxy = await startProxy(url.href, 0, { accept: fake });
  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon(fake), { schema });

  // The object store, with PUTs that can be held open until the test lets them finish. A PUT
  // writes whatever is there: one landing after a delete would bring the object back.
  const objects = new Map();
  let gate = null;
  let puts = 0;
  const fetch = async (target, init = {}) => {
    const key = String(target).split('/objects/')[1];
    if (init.method === 'PUT') {
      puts++;
      if (gate) await gate.promise;
      if (objects.has(key)) return new Response(null, { status: 409 });
      objects.set(key, Buffer.from(init.body));
      return new Response(null, { status: 201 });
    }
    if (init.method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    return objects.has(key) ? new Response(objects.get(key)) : new Response(null, { status: 404 });
  };
  // Recordings made while Blob was the store: deleted with the recordings' own token.
  const blobDeletes = [];
  let blobDown = false;
  const blob = {
    del: async (ref, options) => { blobDeletes.push({ ref, token: options.token }); if (blobDown) throw new Error('blob offline'); },
    get: async () => null,
    put: async () => assert.fail('nothing is written to Blob'),
  };
  const env = { OBJECT_STORAGE_URL: 'http://127.0.0.1:1', OBJECT_STORAGE_TOKEN: 'c'.repeat(64), REPLAY_BLOB_READ_WRITE_TOKEN: 'replay-token', BLOB_READ_WRITE_TOKEN: 'screenshot-token' };
  const globals = { process: { env }, fetch, AbortSignal, setTimeout, clearTimeout, crypto: globalThis.crypto, console: { error() {}, warn() {}, log() {} } };
  const modules = (database) => {
    const deletions = loadTs('../lib/storage-deletions.ts', { '@/lib/db': { db: database } }, globals);
    const storage = loadTs('../lib/storage.ts', { '@/lib/db': { db: database }, '@vercel/blob': blob, '@/lib/storage-deletions': deletions }, globals);
    const replay = loadTs('../lib/replay.ts', { '@/lib/db': { db: database }, '@/db/schema': schema, '@/lib/storage': storage, '@vercel/blob': blob, '@/lib/storage-deletions': deletions }, globals);
    return { deletions, storage, replay };
  };
  const { deletions: queue, storage, replay } = modules(db);
  // A second copy whose next hold first runs a callback: it orders two uploads exactly.
  let beforeHold = null;
  const hooked = new Proxy(db, {
    get(target, prop) {
      if (prop === 'execute') {
        return async (query) => {
          if (beforeHold && sqlText(query).includes('app.hold_replay_file')) { const run = beforeHold; beforeHold = null; await run(); }
          return target.execute(query);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const other = modules(hooked);

  const project = async () => (await client.query('select * from app.projects where id = $1', [projectId])).rows
    .map((row) => ({ id: row.id, status: row.status, replayEnabled: row.replay_enabled, replayBytesUsed: Number(row.replay_bytes_used), replayStorageCapMb: row.replay_storage_cap_mb }))[0];
  const pattern = (sessionId) => `%replay/${projectId}/${sessionId}/%`;
  const entries = async (sessionId) => (await client.query(`select url, kind, doomed_at is not null as doomed, deleted_at is not null as deleted
    from app.storage_deletions where url ilike $1 order by url`, [pattern(sessionId)])).rows;
  const holds = async (sessionId) => (await client.query('select url, token from app.storage_holds where url ilike $1 order by url', [pattern(sessionId)])).rows;
  const open = () => { let release; const promise = new Promise((resolve) => { release = resolve; }); return { promise, release }; };
  const until = async (check) => { while (!await check()) await new Promise((resolve) => setTimeout(resolve, 5)); };
  const settle = (promise) => promise.then(() => 'stored', (error) => error.message);
  const key = (sessionId, seq = 0) => `replay/${projectId}/${sessionId}/${seq}.json.gz`;
  const pending = { message: 'replay_deletion_pending', status: 503 };

  await t.test('finding 1: the withdrawal waits for an upload still writing the same chunk', async () => {
    // Upload A saves its row first; upload B of the same chunk already holds the key and its PUT is
    // still in flight. Before, A's row released the shared hold, the withdrawal deleted the object
    // and confirmed, and B's late PUT wrote it again.
    const id = await session();
    let first;
    beforeHold = async () => {
      first = await replay.acceptReplayChunk(await project(), id, 0, bytes);
      gate = open();
    };
    const second = settle(other.replay.acceptReplayChunk(await project(), id, 0, bytes));
    await until(async () => gate && (await holds(id)).length === 1);
    assert.deepEqual({ ...first }, { seq: 0 });
    assert.equal(objects.size, 1);
    // Consent closes now: B still holds its object, so it is not deleted and nothing is confirmed.
    await assert.rejects(replay.withdrawReplay(projectId, id), pending);
    assert.equal(objects.size, 1, 'nothing is deleted under a hold');
    gate.release();
    gate = null;
    assert.equal(await second, 'replay_not_consented', 'B cannot save its row');
    assert.equal(objects.size, 0, 'B removed the object it may have written');
    assert.deepEqual(await holds(id), []);
    assert.deepEqual(await entries(id), [{ url: `object:${key(id)}`, kind: 'replay', doomed: true, deleted: true }]);
    assert.equal(await replay.withdrawReplay(projectId, id), true);
    assert.equal(objects.size, 0);
  });

  await t.test('finding 1: a second upload of a chunk is refused while the first holds it', async () => {
    const id = await session();
    gate = open();
    const before = puts;
    const first = settle(replay.acceptReplayChunk(await project(), id, 0, bytes));
    await until(async () => puts > before);
    await assert.rejects(other.replay.acceptReplayChunk(await project(), id, 0, bytes), { message: 'chunk_pending', status: 429 });
    assert.equal(puts, before + 1, 'the refused upload wrote nothing');
    await assert.rejects(replay.withdrawReplay(projectId, id), pending);
    gate.release();
    gate = null;
    assert.equal(await first, 'replay_not_consented');
    assert.equal(objects.size, 0);
    assert.equal(await replay.withdrawReplay(projectId, id), true);
  });

  await t.test('a saved recording is deleted, and nothing can write or point at it again', async () => {
    const id = await session();
    assert.deepEqual({ ...await replay.acceptReplayChunk(await project(), id, 0, bytes) }, { seq: 0 });
    assert.equal(objects.size, 1);
    assert.deepEqual([await entries(id), await holds(id)], [[], []], 'the saved row took over the hold');
    assert.equal(await replay.withdrawReplay(projectId, id), true);
    assert.equal(objects.size, 0);
    await assert.rejects(replay.acceptReplayChunk(await project(), id, 0, bytes), { status: 403 });
    assert.equal(await queue.holdReplayUpload(`object:${key(id)}`, projectId, id), null, 'no hold once withdrawn');
    assert.equal(objects.size, 0);
    // Even a row of a session still recording is refused if it names the deleted object.
    await assert.rejects(client.query(`insert into analytics.replay_chunks (session_id, project_id, seq, first_ts, last_ts, event_count, raw_bytes, stored_bytes, blob_pathname, sha256)
      values ($1, $2, 0, now(), now(), 1, 1, 1, $3, decode(repeat('00', 32), 'hex'))`, [await session(), projectId, `object:${key(id)}`]), /storage_file_deleted/);
  });

  await t.test('finding 4: a session id sent in capitals withdraws the same recording', async () => {
    const id = await session();
    await replay.acceptReplayChunk(await project(), id.toUpperCase(), 0, bytes);
    await replay.acceptReplayChunk(await project(), id, 1, bytes);
    assert.equal(objects.size, 2);
    assert.equal(await replay.withdrawReplay(projectId.toUpperCase(), id.toUpperCase()), true);
    assert.equal(objects.size, 0, 'every object went before the withdrawal was confirmed');
    assert.equal((await entries(id)).filter((entry) => !entry.deleted).length, 0);
  });

  await t.test('finding 4: an upload in flight blocks a withdrawal sent in capitals', async () => {
    const id = await session();
    gate = open();
    const upload = settle(replay.acceptReplayChunk(await project(), id, 0, bytes));
    await until(async () => (await holds(id)).length === 1);
    await assert.rejects(replay.withdrawReplay(projectId, id.toUpperCase()), pending);
    gate.release();
    gate = null;
    assert.equal(await upload, 'replay_not_consented');
    assert.equal(await replay.withdrawReplay(projectId, id.toUpperCase()), true);
    assert.equal(objects.size, 0);
  });

  await t.test('finding 2: a recording from the old Blob store is deleted from Blob before it is confirmed', async () => {
    const id = await session();
    const legacy = key(id);
    await client.query(`insert into analytics.replay_chunks (session_id, project_id, seq, first_ts, last_ts, event_count, raw_bytes, stored_bytes, blob_pathname, sha256)
      values ($1, $2, 0, now(), now(), 1, 1, 1, $3, decode(repeat('00', 32), 'hex'))`, [id, projectId, legacy]);
    blobDown = true;
    blobDeletes.length = 0;
    await assert.rejects(replay.withdrawReplay(projectId, id), pending);
    assert.deepEqual(blobDeletes, [{ ref: legacy, token: 'replay-token' }], 'the recordings\' store and token, not the screenshots\'');
    assert.deepEqual(await entries(id), [{ url: legacy, kind: 'replay', doomed: true, deleted: false }], 'still queued, never marked deleted');
    // The retention route retries it as a recording, with the same token.
    const retry = loadTs('../lib/storage-retry.ts', {
      '@/lib/storage-deletions': queue, '@/lib/replay': replay, '@/lib/storage': storage,
      '@/lib/projects': { releaseScreenshots: async () => assert.fail('a recording is not a screenshot') },
      '@/lib/research/images': { isResearchImage: async () => assert.fail('a recording is not a research image') },
    }, globals);
    const alive = setTimeout(() => {}, 10000);
    assert.deepEqual(JSON.parse(JSON.stringify(await retry.retryStorageDeletions())), { attempted: 1, failed: 1, remaining: 1 });
    blobDown = false;
    assert.deepEqual(JSON.parse(JSON.stringify(await retry.retryStorageDeletions())), { attempted: 1, failed: 0, remaining: 0 });
    clearTimeout(alive);
    assert.ok(blobDeletes.length === 3 && blobDeletes.every((call) => call.ref === legacy && call.token === 'replay-token'));
    assert.deepEqual(await entries(id), [{ url: legacy, kind: 'replay', doomed: true, deleted: true }]);
    assert.equal(await replay.withdrawReplay(projectId, id), true);

    // The same through a retried withdrawal.
    const again = await session();
    await client.query(`insert into analytics.replay_chunks (session_id, project_id, seq, first_ts, last_ts, event_count, raw_bytes, stored_bytes, blob_pathname, sha256)
      values ($1, $2, 0, now(), now(), 1, 1, 1, $3, decode(repeat('00', 32), 'hex'))`, [again, projectId, key(again)]);
    blobDown = true;
    await assert.rejects(replay.withdrawReplay(projectId, again), pending);
    blobDown = false;
    blobDeletes.length = 0;
    assert.equal(await replay.withdrawReplay(projectId, again), true);
    assert.deepEqual(blobDeletes, [{ ref: key(again), token: 'replay-token' }]);
  });

  await t.test('an old Blob recording is never marked deleted without the recordings\' own token', async () => {
    const id = await session();
    await client.query(`insert into analytics.replay_chunks (session_id, project_id, seq, first_ts, last_ts, event_count, raw_bytes, stored_bytes, blob_pathname, sha256)
      values ($1, $2, 0, now(), now(), 1, 1, 1, $3, decode(repeat('00', 32), 'hex'))`, [id, projectId, key(id)]);
    blobDeletes.length = 0;
    const token = env.REPLAY_BLOB_READ_WRITE_TOKEN;
    delete env.REPLAY_BLOB_READ_WRITE_TOKEN;
    try {
      await assert.rejects(replay.withdrawReplay(projectId, id), { message: 'storage_unavailable', status: 503 });
      assert.deepEqual(blobDeletes, [], 'no delete sent with the screenshots\' token');
      assert.deepEqual(await entries(id), [{ url: key(id), kind: 'replay', doomed: true, deleted: false }]);
    } finally {
      env.REPLAY_BLOB_READ_WRITE_TOKEN = token;
    }
    assert.equal(await replay.withdrawReplay(projectId, id), true);
    assert.deepEqual(blobDeletes, [{ ref: key(id), token: 'replay-token' }]);
  });

  await t.test('an upload that died with its hold delays a withdrawal by minutes, not an hour', async () => {
    const id = await session();
    const ref = `object:${key(id)}`;
    assert.ok(await queue.holdReplayUpload(ref, projectId, id));
    const { rows: [{ minutes }] } = await client.query('select extract(epoch from expires_at - now()) / 60 as minutes from app.storage_holds where url = $1', [ref]);
    assert.ok(minutes > 4 && minutes <= 5, `a recording chunk is held for five minutes, not ${minutes}`);
    await assert.rejects(replay.withdrawReplay(projectId, id), pending);
    await client.query(`update app.storage_holds set expires_at = now() - interval '1 second' where url = $1`, [ref]);
    assert.equal(await replay.withdrawReplay(projectId, id), true, 'an expired hold does not block the withdrawal');
    assert.equal(await queue.holdReplayUpload(ref, projectId, id), null);
  });

  await t.test('finding 2: entries queued before kinds existed are classified by their name', async () => {
    await client.query(`alter table app.storage_deletions alter column kind drop not null`);
    const names = { legacy: `replay/${projectId}/${randomUUID()}/0.json.gz`, url: `https://store.example.com/replay/${projectId}/${randomUUID()}/1.json.gz`,
      object: `object:replay/${projectId}/${randomUUID()}/2.json.gz`, screenshot: '/api/screenshots/blob-1-a.png' };
    for (const value of Object.values(names)) await client.query('insert into app.storage_deletions (url, kind) values ($1, null)', [value]);
    await client.query(readFileSync(new URL(files.find((file) => file.startsWith('0031')), migrations), 'utf8'));
    const kinds = Object.fromEntries((await client.query('select url, kind from app.storage_deletions where url = any($1)', [Object.values(names)])).rows.map((row) => [row.url, row.kind]));
    assert.deepEqual(Object.fromEntries(Object.entries(names).map(([label, value]) => [label, kinds[value]])), { legacy: 'replay', url: 'replay', object: 'replay', screenshot: 'file' });
    await client.query('delete from app.storage_deletions where url = any($1)', [Object.values(names)]);
  });

  await t.test('findings 3 and 5: a doomed file stays doomed, whatever a failed or late worker does', async () => {
    const id = await session();
    const ref = `object:${key(id, 7)}`;
    const token = await queue.holdReplayUpload(ref, projectId, id);
    assert.ok(token);
    assert.equal(await queue.holdReplayUpload(ref, projectId, id), null, 'one upload at a time');
    // A stale upload, past its hold's expiry, cannot drop the hold of the upload that took over.
    await client.query(`update app.storage_holds set expires_at = now() - interval '1 second' where url = $1`, [ref]);
    const successor = await queue.holdReplayUpload(ref, projectId, id);
    assert.ok(successor && successor !== token);
    await queue.dropHold(ref, token, 'replay');
    assert.deepEqual((await holds(id)).map((hold) => hold.token), [successor]);
    await queue.queueDeletions([ref], 'replay');
    assert.equal(await queue.deleteStoredFile(ref, async () => assert.fail('still held')), 'pending');
    await queue.dropHold(ref, successor, 'replay');
    // An upload that ends without a row leaves its object a grace period for the tracker's retry.
    const retried = `object:${key(id, 8)}`;
    await queue.dropHold(retried, await queue.holdReplayUpload(retried, projectId, id), 'replay', 600);
    assert.equal(await queue.deleteStoredFile(retried, async () => assert.fail('not due yet')), 'pending');
    // The store does not answer: the object may or may not be gone, so the file stays doomed.
    assert.equal(await queue.deleteStoredFile(ref, async () => { throw new Error('lost response'); }), 'failed');
    assert.deepEqual((await entries(id)).filter((entry) => entry.url === ref), [{ url: ref, kind: 'replay', doomed: true, deleted: false }]);
    assert.equal(await queue.holdReplayUpload(ref, projectId, id), null, 'no new upload of a doomed file');
    await assert.rejects(client.query(`insert into analytics.replay_chunks (session_id, project_id, seq, first_ts, last_ts, event_count, raw_bytes, stored_bytes, blob_pathname, sha256)
      values ($1, $2, 7, now(), now(), 1, 1, 1, $3, decode(repeat('00', 32), 'hex'))`, [id, projectId, ref]), /storage_file_deleted/, 'no reference to it either');
    // Two workers retry together; the one that confirms first wins, and a late failure changes nothing.
    let late;
    const slow = queue.deleteStoredFile(ref, () => new Promise((_resolve, reject) => { late = reject; }));
    await until(async () => late);
    assert.equal(await queue.deleteStoredFile(ref, async () => {}), 'deleted');
    late(new Error('timed out'));
    assert.equal(await slow, 'failed');
    assert.deepEqual((await entries(id)).filter((entry) => entry.url === ref), [{ url: ref, kind: 'replay', doomed: true, deleted: true }]);
  });

  await t.test('finding 8: a claim on a file another statement has locked answers at once', async () => {
    const ref = '/api/screenshots/blob-locked.png';
    await queue.queueDeletions([ref]);
    await locker.query('begin');
    await locker.query('select app.file_lock($1)', [ref]);
    let started = Date.now();
    assert.equal(await queue.deleteStoredFile(ref, async () => assert.fail('locked')), 'pending');
    assert.ok(Date.now() - started < 1000, 'no wait on the advisory lock');
    await locker.query('rollback');
    await locker.query('begin');
    await locker.query('select 1 from app.storage_deletions where url = $1 for update', [ref]);
    started = Date.now();
    assert.equal(await queue.deleteStoredFile(ref, async () => assert.fail('locked')), 'pending');
    assert.ok(Date.now() - started < 1000, 'no wait on the row lock');
    // The housekeeping skips the locked row too.
    await locker.query(`update app.storage_deletions set deleted_at = now() - interval '8 days' where url = $1`, [ref]);
    await locker.query('commit');
    await locker.query('begin');
    await locker.query('select 1 from app.storage_deletions where url = $1 for update', [ref]);
    started = Date.now();
    await queue.sweepQueue();
    assert.ok(Date.now() - started < 1000, 'no wait in the sweep');
    await locker.query('commit');
    await queue.sweepQueue();
    assert.equal((await client.query('select count(*)::int n from app.storage_deletions where url = $1', [ref])).rows[0].n, 0, 'a week-old tombstone goes');
  });
});
