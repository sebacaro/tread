import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs, sqlText } from './load-ts.mjs';

const schema = loadTs('../db/schema.ts');
const project = { id: 'project', status: 'active', replayEnabled: true, replayBytesUsed: 0, replayStorageCapMb: 200 };
const session = { replayConsentedAt: new Date(), replayDeletedAt: null, replayExpiresAt: new Date(Date.now() + 60000) };
const usage = { id: true, totalBytes: 0, capBytes: 524288000 };
const bytes = gzipSync(JSON.stringify([{ type: 2, timestamp: 1700000000000, data: { node: {} } }]));

test('stopped projects reject uploads even when recording preference is enabled', async () => {
  const s = service([]);
  await assert.rejects(s.replay.acceptReplayChunk({ ...project, status: 'stopped' }, 'session', 0, bytes), { message: 'replay_disabled' });
  assert.deepEqual(s.calls, []);
});

function service(rows, { insertError, deleteError, putError, getError, chunks = [], queued = [], claim = 'doomed', hold = true, env = { REPLAY_BLOB_READ_WRITE_TOKEN: 'replay-token' }, fetch } = {}) {
  const calls = [];
  const selections = [];
  const conditions = [];
  let inserted;
  let deleted = 0;
  function chain(result) {
    const query = { then: (resolve, reject) => (result instanceof Error ? Promise.reject(result) : Promise.resolve(result)).then(resolve, reject) };
    for (const method of ['from', 'where', 'limit', 'orderBy', 'set', 'returning']) query[method] = (value) => { if (method === 'where') conditions.push(new PgDialect().sqlToQuery(value)); return query; };
    return query;
  }
  const db = {
    select: (fields) => { selections.push(fields); return chain(rows.shift() ?? []); },
    update: () => { calls.push('close-consent'); return chain([{ id: 'session', projectId: 'project' }]); },
    delete: () => { calls.push('delete-row'); return chain([]); },
    // The queue's statements (lib/storage-deletions.ts), named by what they do.
    execute: async (query) => {
      const text = sqlText(query);
      if (text.includes('app.claim_file')) { calls.push('claim'); return { rows: [{ state: claim }] }; }
      if (text.includes('set deleted_at = now()')) { calls.push('tombstone'); deleted++; return { rows: [] }; }
      if (text.includes('attempts = attempts + 1')) { calls.push('failure-recorded'); return { rows: [] }; }
      if (text.includes('app.session_replay_files')) return { rows: [...chunks.map(({ ref }) => ref), ...queued].map((url) => ({ url })) };
      if (text.includes('from app.storage_holds')) return { rows: [{ count: chunks.length + queued.length - deleted }] };
      if (text.includes('app.hold_replay_file')) { calls.push('hold'); return { rows: [{ token: hold ? '00000000-0000-4000-8000-000000000000' : null }] }; }
      if (text.includes('app.drop_hold')) { calls.push('drop-hold'); return { rows: [] }; }
      return { rows: [] };
    },
    insert: () => ({ values: async (values) => { inserted = values; if (insertError) throw insertError; calls.push('insert'); } }),
  };
  const replay = loadTs('../lib/replay.ts', {
    '@/lib/db': { db }, '@/db/schema': schema,
    '@vercel/blob': {
      get: async () => { calls.push('get-blob'); if (getError) throw getError; return { statusCode: 200 }; },
      put: async (_path, _bytes, options) => { calls.push('put'); assert.equal(options.access, 'private'); assert.equal(options.addRandomSuffix, false); assert.equal(options.allowOverwrite, false); if (putError) throw putError; },
      del: async () => { calls.push('delete-blob'); if (deleteError) throw deleteError; },
    },
  }, { AbortSignal, process: { env }, ...(fetch ? { fetch, setTimeout } : {}), console: { error() {}, warn() {} } });
  return { replay, calls, selections, conditions, get inserted() { return inserted; } };
}

test('unconsented uploads and pre-check quota failures never reach Blob', async () => {
  const noConsent = service([{ ...session, replayConsentedAt: null }].map((s) => [s]));
  await assert.rejects(noConsent.replay.acceptReplayChunk(project, 'session', 0, bytes), { message: 'replay_not_consented' });
  assert.equal(noConsent.calls.length, 0);
  const full = service([[session], [], [{ ...usage, totalBytes: usage.capBytes }]]);
  await assert.rejects(full.replay.acceptReplayChunk(project, 'session', 0, bytes), (error) => error.status === 507 && error.scope === 'global');
  assert.equal(full.calls.length, 0);
});

test('session byte and chunk budgets reject before decoding or writing storage', async () => {
  for (const limit of [{ replayBytes: 20 * 1048576, replayChunkCount: 0 }, { replayBytes: 0, replayChunkCount: 500 }]) {
    const s = service([[{ ...session, ...limit }], []]);
    await assert.rejects(s.replay.acceptReplayChunk(project, 'session', 0, bytes), error => error.status === 507 && error.scope === 'session');
    assert.deepEqual(s.calls, []);
  }
});

test('recording uses fifteen-second batches without changing the existing chunk size or sampling', () => {
  const s = service([]);
  const decision = s.replay.resolveReplayDecision({ ...project, replaySampleRate:'1' }, { ...session, id:'session' }, usage);
  assert.equal(decision.flushIntervalMs, 15000);
  assert.equal(decision.maxChunkBytes, 900000);
  assert.equal(decision.sampleRate, 1);
});

test('database failure stops capture without any Blob writes or deletes', async () => {
  const failed = service([[session], [], [usage], []], {insertError:new Error('database unavailable')});
  await assert.rejects(failed.replay.acceptReplayChunk(project,'session',0,bytes), error=>error.status===507);
  assert.deepEqual(failed.calls,[]);
  const committed = service([[session], [], [usage], [{seq:0,sha256:createHash('sha256').update(bytes).digest()}]], {insertError:new Error('lost response')});
  assert.equal((await committed.replay.acceptReplayChunk(project,'session',0,bytes)).duplicate,true);
  assert.deepEqual(committed.calls,[]);
});

test('Postgres replay reads return the exact gzip payload without touching Blob', async () => {
  const s = service([[session], [{payload:bytes,blobPathname:null}]]);
  const result = await s.replay.readReplayChunk('project','session',0);
  assert.equal(result.statusCode,200);
  assert.deepEqual(Buffer.from(await new Response(result.stream).arrayBuffer()),bytes);
  assert.equal(JSON.parse(gunzipSync(bytes))[0].type,2);
  assert.deepEqual(s.calls,[]);
});

test('suspended reads have a controlled unavailable status', async () => {
  const s = service([[session], [{blobPathname:'private/chunk'}]], {getError:new Error('This store has been suspended.')});
  await assert.rejects(s.replay.readReplayChunk('project','session',0), error=>error.status===503);
});

test('duplicates bypass upload and accounting even when quota is exhausted', async () => {
  const s = service([[session], [{ seq: 5, sha256:createHash('sha256').update(bytes).digest() }]]);
  const result = await s.replay.acceptReplayChunk(project, 'session', 5, bytes);
  assert.equal(result.duplicate, true);
  assert.equal(s.calls.length, 0);
});

test('accepted chunks index gzip bytes, digest and the full snapshot', async () => {
  const s = service([[session], [], [usage]]);
  await s.replay.acceptReplayChunk(project, 'session', 0, bytes);
  assert.deepEqual(s.calls, ['insert']);
  assert.equal(s.inserted.storedBytes, bytes.length);
  assert.deepEqual(s.inserted.payload, bytes);
  assert.equal(s.inserted.blobPathname, undefined);
  assert.equal(s.inserted.sha256.length, 32);
  assert.equal(s.inserted.hasFullSnapshot, true);
});

test('trigger quota rejection rolls back payload and preserves the scope', async () => {
  for (const scope of ['global', 'project']) {
    const insertError = Object.assign(new Error(`replay chunk rejected: ${scope} storage quota exceeded`), { code: '23514' });
    const s = service([[session], [], [usage], []], { insertError });
    await assert.rejects(s.replay.acceptReplayChunk(project, 'session', 1, bytes), (error) => error.status === 507 && error.scope === scope);
    assert.deepEqual(s.calls, []);
  }
});

test('a failed Blob deletion leaves the object queued for the cron retry', async () => {
  const s = service([], { chunks: [{ ref: 'private/chunk' }], deleteError: new Error('offline') });
  await assert.rejects(s.replay.withdrawReplay('project', 'session'), { message: 'replay_deletion_pending', status: 503 });
  assert.deepEqual(s.calls, ['close-consent', 'delete-row', 'claim', 'delete-blob', 'failure-recorded']);
});

test('withdrawal closes consent, removes the rows, then deletes each object only under a claim', async () => {
  const s = service([], { chunks: [{ ref: 'private/chunk' }] });
  assert.equal(await s.replay.withdrawReplay('project', 'session'), true);
  assert.deepEqual(s.calls, ['close-consent', 'delete-row', 'claim', 'delete-blob', 'tombstone']);
});

test('an object an upload still holds is not deleted under it, and the withdrawal is reported unfinished', async () => {
  // An upload that started before consent closed: its object has no row yet, only a queue entry.
  const s = service([], { queued: ['object:replay/project/session/3.json.gz'], claim: 'held' });
  await assert.rejects(s.replay.withdrawReplay('project', 'session'), { message: 'replay_deletion_pending', status: 503 });
  assert.deepEqual(s.calls, ['close-consent', 'delete-row', 'claim']);
});

test('with object storage, an upload holds its object before writing it, and never after a withdrawal', async () => {
  const env = { OBJECT_STORAGE_URL: 'https://objects.example.com', OBJECT_STORAGE_TOKEN: 'a'.repeat(40) };
  const fetch = async (_url, init) => { (init.method === 'PUT' ? puts : []).push(1); return new Response(null, { status: 201 }); };
  let puts = [];
  const ok = service([[session], [], [usage]], { env, fetch });
  await ok.replay.acceptReplayChunk(project, 'session', 0, bytes);
  assert.deepEqual(ok.calls, ['hold', 'insert']);
  assert.equal(puts.length, 1);
  assert.match(ok.inserted.blobPathname, /^object:replay\/project\/session\/0\.json\.gz$/);
  // Consent closed between the check and the hold: nothing is written.
  puts = [];
  const late = service([[session], [], [usage], [{ ...session, replayDeletedAt: new Date() }]], { env, fetch, hold: false });
  await assert.rejects(late.replay.acceptReplayChunk(project, 'session', 0, bytes), { status: 403, message: 'replay_not_consented' });
  assert.deepEqual(late.calls, ['hold']);
  assert.equal(puts.length, 0);
});

test('without the recordings\' Blob token, an old Blob recording is neither read nor marked deleted', async () => {
  for (const env of [{}, { REPLAY_BLOB_READ_WRITE_TOKEN: '  ' }, { BLOB_READ_WRITE_TOKEN: 'screenshot-token' }]) {
    const s = service([], { chunks: [{ ref: 'replay/project/session/0.json.gz' }], env });
    await assert.rejects(s.replay.withdrawReplay('project', 'session'), { message: 'storage_unavailable', status: 503 });
    assert.deepEqual(s.calls, ['close-consent', 'delete-row', 'claim', 'failure-recorded'], 'no Blob call with another token, and no tombstone');
    const read = service([[session], [{ blobPathname: 'replay/project/session/0.json.gz' }]], { env });
    await assert.rejects(read.replay.readReplayChunk('project', 'session', 0), (error) => error.status === 503);
    assert.deepEqual(read.calls, []);
  }
});

test('withdrawn recordings cannot be downloaded even if a Blob deletion needs retry', async () => {
  const s = service([[{ ...session, replayDeletedAt: new Date() }], [{ blobPathname: 'private/chunk' }]]);
  assert.equal(await s.replay.readReplayChunk('project', 'session', 0), null);
});

test('expired recordings are unavailable before the retention cron deletes them', async () => {
  const s = service([[{...session,replayExpiresAt:new Date(0)}]]);
  assert.equal(await s.replay.readReplayChunk('project','session',0),null);
  assert.deepEqual(s.calls,[]);
});

test('Postgres withdrawal closes consent and deletes the payload without Blob operations', async () => {
  const s = service([], { chunks: [] });
  assert.equal(await s.replay.withdrawReplay('project','session'),true);
  assert.deepEqual(s.calls,['close-consent','delete-row']);
});

test('metadata listings exclude payload bytes', async () => {
  const selections=[];
  const query={from(){return this;},where(){return this;},limit(){return this;},orderBy(){return this;},then(resolve){return Promise.resolve([]).then(resolve);}};
  const db={select(fields){selections.push(fields);return query;}};
  const replay=loadTs('../lib/replay.ts',{'@/lib/db':{db},'@/db/schema':schema});
  await replay.getReplayChunk('project','session',0);
  assert.ok(selections[0]);
  assert.equal('payload' in selections[0],false);
});

 test('manifest fetches only replay metadata, never the gzip payload', async () => {
  const s=service([[{...session,id:'session',taskStartedAt:new Date()}],[],[]]);
  await s.replay.getReplayManifest('project','session');
  assert.ok(s.selections[1]);
  assert.equal('payload' in s.selections[1],false);
  assert.deepEqual(Object.keys(s.selections[1]),['seq','firstTs','lastTs','storedBytes','hasFullSnapshot']);
});

test('an indexed sequence accepts identical bytes but rejects a different payload', async () => {
  const sha256 = createHash('sha256').update(bytes).digest();
  const same = service([[session], [{id:1, sha256}]]);
  assert.equal((await same.replay.acceptReplayChunk(project, 'session', 0, bytes)).duplicate, true);
  const different = service([[session], [{id:1, sha256}]]);
  await assert.rejects(different.replay.acceptReplayChunk(project, 'session', 0, gzipSync('[]')), {status:409,message:'chunk_conflict'});
  assert.deepEqual(different.calls, []);
});

test('a concurrent unique-key winner is compared before acknowledging the retry', async () => {
  const insertError = Object.assign(new Error('duplicate'), {code:'23505'});
  for (const identical of [true, false]) {
    const sha256 = createHash('sha256').update(identical ? bytes : Buffer.from('other')).digest();
    const s = service([[session], [], [usage], [{id:1,sha256}]], {insertError});
    const result = s.replay.acceptReplayChunk(project, 'session', 0, bytes);
    if (identical) assert.equal((await result).duplicate, true);
    else await assert.rejects(result, {status:409,message:'chunk_conflict'});
  }
});


test('designer test recordings allow manifests and payload reads scoped to project and session', async () => {
  const testSession = { ...session, id: 'test', isTest: true };
  const s = service([[testSession], [{ seq: 0, firstTs: new Date(1000), lastTs: new Date(2000), storedBytes: bytes.length, hasFullSnapshot: true }], [], [testSession], [{ payload: bytes }]]);
  const manifest = await s.replay.getReplayManifest('project', 'test');
  assert.equal(manifest.chunks.length, 1);
  const result = await s.replay.readReplayChunk('project', 'test', 0);
  assert.deepEqual(Buffer.from(await new Response(result.stream).arrayBuffer()), bytes);
  const conditions = s.conditions;
  for (const condition of conditions) {
    assert.doesNotMatch(condition.sql, /is_test/);
    assert.ok(condition.params.includes('project'));
    assert.ok(condition.params.includes('test'));
  }
});

test('an orphaned recording object is queued, deleted only through a claim, and counted when the store refuses', async () => {
  const log = [];
  let down = true;
  const replay = loadTs('../lib/replay.ts', {
    '@/lib/db': { db: {} }, '@/db/schema': schema,
    '@/lib/storage': { deleteReplayObject: async (ref) => { if (down) throw new Error('store down'); log.push(['deleted', ref]); }, isObjectReplayRef: () => true, StorageError: Error },
    '@/lib/storage-deletions': {
      queueDeletions: async (refs) => log.push(['queued', ...refs]),
      // The claim finds a row still pointing at object 0 and keeps it.
      deleteStoredFile: async (ref, remove) => {
        log.push(['claim', ref]);
        if (ref.endsWith('/0.json.gz')) return 'kept';
        try { await remove(); return 'deleted'; } catch { return 'failed'; }
      },
    },
  }, { AbortSignal, console: { error() {} } });
  assert.equal(await replay.releaseReplayObjects(['object:replay/p/s/0.json.gz']), 0);
  assert.deepEqual(log.splice(0), [['queued', 'object:replay/p/s/0.json.gz'], ['claim', 'object:replay/p/s/0.json.gz']]);
  assert.equal(await replay.releaseReplayObjects(['object:replay/p/s/1.json.gz']), 1);
  assert.deepEqual(log.splice(0), [['queued', 'object:replay/p/s/1.json.gz'], ['claim', 'object:replay/p/s/1.json.gz']]);
  down = false;
  assert.equal(await replay.releaseReplayObjects(['object:replay/p/s/1.json.gz']), 0);
  assert.deepEqual(log.splice(0), [['queued', 'object:replay/p/s/1.json.gz'], ['claim', 'object:replay/p/s/1.json.gz'], ['deleted', 'object:replay/p/s/1.json.gz']]);
});
