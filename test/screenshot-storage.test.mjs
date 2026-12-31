// Screenshots are private in either store, are checked the same way in both, and a replaced or
// deleted one leaves storage once nothing points at it any more.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const require = createRequire(import.meta.url);
// A complete image: stored images are parsed to drop their metadata, so a bare signature is refused.
import { png as PNG } from '../mcp-server/test/image-fixtures.mjs';
const OBJECT_ENV = { OBJECT_STORAGE_URL: 'https://objects.example.com', OBJECT_STORAGE_TOKEN: 'a'.repeat(40) };

function storage(env = { BLOB_READ_WRITE_TOKEN: 'blob-token' }) {
  const calls = [];
  const blob = {
    put: async (...args) => { calls.push(['put', ...args]); return {}; },
    get: async (...args) => { calls.push(['get', ...args]); return { statusCode: 200, stream: new Response(PNG).body }; },
    del: async (...args) => { calls.push(['del', ...args]); },
  };
  const fetch = async (url, init = {}) => {
    calls.push(['fetch', init.method ?? 'GET', String(url)]);
    if (init.method === 'PUT') return new Response(null, { status: 201 });
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    return new Response(PNG, { status: 200 });
  };
  const api = loadTs('../lib/storage.ts', { '@vercel/blob': blob }, {
    process: { env }, fetch, AbortSignal, File, console: { error() {}, log() {}, warn() {} }, setTimeout, clearTimeout,
  });
  return { api, calls };
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const file = (bytes, type = 'image/png', name = 'shot.png') => new File([bytes], name, { type });

test('Blob screenshots are private objects behind the app route', async () => {
  const { api, calls } = storage();
  const url = await api.saveScreenshot(file(PNG, 'text/html', 'page.html'));
  assert.match(url, /^\/api\/screenshots\/blob-\d+-[0-9a-f-]{36}\.png$/);
  const [, pathname, bytes, options] = calls.find(([kind]) => kind === 'put');
  assert.equal(pathname, `screenshots/${url.slice('/api/screenshots/'.length)}`);
  assert.ok(Buffer.from(bytes).equals((await api.cleanImage(PNG)).bytes), 'the cleaned image');
  assert.equal(options.access, 'private');
  assert.equal(options.addRandomSuffix, false);
  assert.equal(options.contentType, 'image/png', 'the type comes from the bytes, not the upload');

  const read = await api.readScreenshot(url.slice('/api/screenshots/'.length));
  assert.ok(Buffer.from(read.bytes).equals(PNG), 'served as the store returns it');
  assert.equal(read.contentType, 'image/png');
  const [, getPath, getOptions] = calls.find(([kind]) => kind === 'get');
  assert.equal(getPath, pathname);
  assert.equal(getOptions.access, 'private');
  assert.ok(!calls.some(([kind]) => kind === 'fetch'), 'Blob mode never calls the object store');
});

test('both stores refuse oversized and non-image uploads before storing anything', async () => {
  for (const env of [{ BLOB_READ_WRITE_TOKEN: 'blob-token' }, OBJECT_ENV]) {
    const { api, calls } = storage(env);
    const large = await api.saveScreenshot(file(Buffer.concat([PNG, Buffer.alloc(api.MAX_SCREENSHOT_BYTES)]))).then(() => null, (error) => error);
    assert.equal(large?.status, 413);
    const html = await api.saveScreenshot(file(Buffer.from('<html><script>alert(1)</script>'), 'image/png')).then(() => null, (error) => error);
    assert.equal(html?.status, 415);
    assert.deepEqual(calls, []);
  }
});

test('the object store keeps screenshots under screenshots/ with a route the app serves', async () => {
  const { api, calls } = storage(OBJECT_ENV);
  const url = await api.saveScreenshot(file(PNG));
  const name = url.slice('/api/screenshots/'.length);
  assert.match(name, /^\d+-[0-9a-f-]{36}\.png$/);
  assert.deepEqual(calls.map((call) => call.slice(0, 3)), [['fetch', 'PUT', `${OBJECT_ENV.OBJECT_STORAGE_URL}/objects/screenshots/${name}`]]);
});

test('deleting a screenshot reaches the store that holds it and ignores anything else', async () => {
  const { api, calls } = storage({ ...OBJECT_ENV, BLOB_READ_WRITE_TOKEN: 'blob-token' });
  const legacy = 'https://abc123.public.blob.vercel-storage.com/screenshots/old.png';
  await api.deleteScreenshot(legacy);
  await api.deleteScreenshot('/api/screenshots/blob-1-x.png');
  await api.deleteScreenshot('/api/screenshots/1-x.png');
  for (const ignored of [null, '', 'https://elsewhere.example.com/x.png', 'http://abc.blob.vercel-storage.com/x.png',
    '/api/screenshots/../secret.png', '/other/blob-1-x.png']) await api.deleteScreenshot(ignored);
  assert.deepEqual(calls.map((call) => call.slice(0, 3)), [
    ['del', legacy, calls[0][2]],
    ['del', 'screenshots/blob-1-x.png', calls[1][2]],
    ['fetch', 'DELETE', `${OBJECT_ENV.OBJECT_STORAGE_URL}/objects/screenshots/1-x.png`],
  ]);
});

test('a Blob outage is a 503 and does not echo the provider error', async () => {
  const blob = { put: async () => { throw new Error('token abc leaked'); }, get: async () => { throw new Error('x'); }, del: async () => { throw new Error('x'); } };
  const api = loadTs('../lib/storage.ts', { '@vercel/blob': blob }, { process: { env: { BLOB_READ_WRITE_TOKEN: 't' } }, File, AbortSignal, console: { error() {} } });
  for (const run of [() => api.saveScreenshot(file(PNG)), () => api.readScreenshot('blob-1-x.png'), () => api.deleteScreenshot('/api/screenshots/blob-1-x.png')]) {
    const error = await run().then(() => null, (cause) => cause);
    assert.equal(error?.status, 503);
    assert.doesNotMatch(error.message, /leaked/);
  }
});

// Release on replacement and delete, against real SQL, when RESEARCH_TEST_PG_URL points to a local server.
const adminUrl = localTestServer();
test('replaced and deleted screenshots leave storage once no row points at them', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const pg = require('pg');
  const { ddlMigrationFiles } = await import('./migration-files.mjs');
  const { startProxy } = await import('../scripts/local-neon-proxy.mjs');
  const name = `shot_test_${randomBytes(6).toString('hex')}`;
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
  for (const migration of ddlMigrationFiles(migrations)) await client.query(readFileSync(new URL(migration, migrations), 'utf8'));
  const { rows: [{ id: owner }] } = await client.query(`insert into app.admins (email, password_hash, role) values ('owner@example.com', 'x', 'owner') returning id`);
  const project = async (slug, screenshot) => (await client.query(`insert into app.projects (name, slug, created_by, prototype_url, screenshot_url)
    values ($1, $1, $2, 'https://proto.example.com/', $3) returning id`, [slug, owner, screenshot])).rows[0].id;
  const shared = '/api/screenshots/blob-1-shared.png';
  const a = await project('a', '/api/screenshots/blob-1-a.png');
  const b = await project('b', shared);
  await client.query(`insert into app.screen_screenshots (project_id, screen, url) values ($1, 'home', $2), ($1, 'cart', '/api/screenshots/blob-1-cart.png')`, [a, shared]);

  proxy = await startProxy(url.href, 0, { accept: fake });
  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const schema = loadTs('../db/schema.ts');
  const deleted = [];
  let failing = false;
  const projects = loadTs('../lib/projects.ts', {
    '@/lib/db': { db: drizzle(neon(fake), { schema }) }, '@/db/schema': schema,
    '@/lib/replay': { deleteSessionReplays: async () => {}, deleteReplayObjects: async () => {} },
    '@/lib/storage': {
      objectStorageEnabled: () => false,
      deleteScreenshot: async (value) => { if (failing) throw new Error('store down'); deleted.push(value); },
    },
  }, { crypto: globalThis.crypto, console: { error() {}, log() {} } });

  // Replacing a project screenshot deletes the old one; one still shown by a screen stays.
  await projects.updateProjectScreenshot(a, '/api/screenshots/blob-2-a.png');
  assert.deepEqual(deleted, ['/api/screenshots/blob-1-a.png']);
  await projects.updateProjectScreenshot(b, '/api/screenshots/blob-2-b.png');
  assert.deepEqual(deleted, ['/api/screenshots/blob-1-a.png'], 'a screen of project a still shows the shared image');

  // Replacing a screen's screenshot works the same way, and a store failure does not fail the upload.
  await projects.upsertScreenScreenshot(a, 'cart', '/api/screenshots/blob-2-cart.png');
  assert.equal(deleted.at(-1), '/api/screenshots/blob-1-cart.png');
  // Files still to delete; a deleted one stays a week as a tombstone (deleted_at) and is left out.
  const queue = async () => (await client.query('select url, attempts from app.storage_deletions where deleted_at is null order by url')).rows;
  assert.deepEqual(await queue(), [], 'a confirmed deletion leaves no queue entry, nor does an image still in use');
  // The shared image stops being shown by project a's home screen, but the store is down.
  failing = true;
  const row = await projects.upsertScreenScreenshot(a, 'home', '/api/screenshots/blob-2-home.png');
  assert.equal(row.url, '/api/screenshots/blob-2-home.png');
  const { rows: [{ url: kept }] } = await client.query(`select url from app.screen_screenshots where project_id = $1 and screen = 'home'`, [a]);
  assert.equal(kept, '/api/screenshots/blob-2-home.png');
  await projects.updateProjectScreenshot(b, '/api/screenshots/blob-3-b.png');
  assert.deepEqual(await queue(), [{ url: '/api/screenshots/blob-1-shared.png', attempts: 1 }, { url: '/api/screenshots/blob-2-b.png', attempts: 1 }],
    'the old references are gone, and both images are remembered until the store deletes them');
  // A crash between the queue write and the reference change: the image is still in use.
  await client.query(`insert into app.storage_deletions (url) values ('/api/screenshots/blob-3-b.png')`);
  // The retention route retries: still failing, then working.
  const retry = loadTs('../lib/storage-retry.ts', {
    '@/lib/projects': projects,
    '@/lib/research/images': { isResearchImage: async () => false, removeUnusedImages: async () => assert.fail('not a research image') },
    '@/lib/replay': { releaseReplayObjects: async () => assert.fail('not a recording') },
    '@/lib/storage': { isObjectReplayRef: (ref) => ref.startsWith('object:') },
    '@/lib/db': { db: drizzle(neon(fake), { schema }) },
  });
  assert.deepEqual(plain(await retry.retryStorageDeletions()), { attempted: 3, failed: 2, remaining: 2 });
  assert.deepEqual((await queue()).map((entry) => entry.url), ['/api/screenshots/blob-1-shared.png', '/api/screenshots/blob-2-b.png'], 'an image in use leaves the queue untouched in the store');
  failing = false;
  deleted.length = 0;
  assert.deepEqual(plain(await retry.retryStorageDeletions()), { attempted: 2, failed: 0, remaining: 0 });
  assert.deepEqual(deleted.sort(), ['/api/screenshots/blob-1-shared.png', '/api/screenshots/blob-2-b.png']);
  assert.deepEqual(await queue(), []);

  // Deleting a project deletes every screenshot it held, except one another project still shows,
  // and the project goes even while the store is down: what failed stays queued for the retry.
  await client.query('update app.projects set screenshot_url = $2 where id = $1', [b, '/api/screenshots/blob-2-cart.png']);
  deleted.length = 0;
  failing = true;
  assert.equal((await projects.deleteProject(a)).id, a);
  const { rows: [{ count }] } = await client.query(`select count(*)::int as count from app.screen_screenshots where project_id = $1`, [a]);
  assert.equal(count, 0);
  // blob-3-b: the plain SQL update above dropped it, and the database queued it there and then.
  assert.deepEqual(await queue(), [{ url: '/api/screenshots/blob-2-a.png', attempts: 1 }, { url: '/api/screenshots/blob-2-home.png', attempts: 1 }, { url: '/api/screenshots/blob-3-b.png', attempts: 0 }]);
  failing = false;
  assert.deepEqual(plain(await retry.retryStorageDeletions()), { attempted: 3, failed: 0, remaining: 0 });
  assert.deepEqual([...deleted].sort(), ['/api/screenshots/blob-2-a.png', '/api/screenshots/blob-2-home.png', '/api/screenshots/blob-3-b.png'], 'project b still shows the cart image');
  assert.deepEqual(await queue(), []);

  // Upload holds: written before the file, released by the statement that saves its reference,
  // and otherwise deleted by the retry once the hold expires.
  const holds = loadTs('../lib/storage-deletions.ts', { '@/lib/db': { db: drizzle(neon(fake), { schema }) } });
  for (const held of ['/api/screenshots/blob-4-b.png', '/api/screenshots/blob-4-orphan.png', '/api/screenshots/blob-4-lost.png']) await holds.holdUpload(held);
  assert.equal(await holds.dueDeletions(), 0, 'an upload in progress is not due');
  deleted.length = 0;
  assert.deepEqual(plain(await retry.retryStorageDeletions()), { attempted: 0, failed: 0, remaining: 0 }, 'nor touched by the retry');
  await projects.updateProjectScreenshot(b, '/api/screenshots/blob-4-b.png');
  assert.deepEqual(deleted, ['/api/screenshots/blob-2-cart.png'], 'the replaced image goes');
  // The reference write fails (no such project): the file stays held, and so tracked.
  assert.equal(await projects.updateProjectScreenshot(randomUUID(), '/api/screenshots/blob-4-lost.png'), null);
  // A fallback that finds a screenshot already set writes nothing: its own file stays held too.
  await projects.updateProjectScreenshot(b, '/api/screenshots/blob-4-orphan.png', { onlyIfEmpty: true });
  assert.equal((await client.query('select screenshot_url u from app.projects where id = $1', [b])).rows[0].u, '/api/screenshots/blob-4-b.png');
  const held = async () => (await client.query('select url from app.storage_holds order by url')).rows.map((r) => r.url);
  assert.deepEqual(await held(), ['/api/screenshots/blob-4-lost.png', '/api/screenshots/blob-4-orphan.png']);
  assert.deepEqual(await queue(), [], 'a held file is not queued yet');
  // A second upload of a held file is refused: only one upload may write it.
  assert.equal(await holds.holdUpload('/api/screenshots/blob-4-lost.png'), null);
  // The holds run out: the retry turns them into candidates and deletes them.
  await client.query(`update app.storage_holds set expires_at = now() - interval '1 second'`);
  deleted.length = 0;
  assert.deepEqual(plain(await retry.retryStorageDeletions()), { attempted: 2, failed: 0, remaining: 0 });
  assert.deepEqual(deleted.sort(), ['/api/screenshots/blob-4-lost.png', '/api/screenshots/blob-4-orphan.png'], 'abandoned uploads are deleted');

  // Concurrent replacements of the same screenshot: whichever wins, every image it replaced is queued.
  failing = true;
  for (let round = 0; round < 5; round++) {
    const before = (await client.query('select screenshot_url u from app.projects where id = $1', [b])).rows[0].u;
    const next = [0, 1, 2].map((i) => `/api/screenshots/blob-race-${round}-${i}.png`);
    await Promise.all(next.map((value) => projects.updateProjectScreenshot(b, value)));
    const after = (await client.query('select screenshot_url u from app.projects where id = $1', [b])).rows[0].u;
    assert.deepEqual((await queue()).map((entry) => entry.url).sort(), [before, ...next.filter((value) => value !== after)].sort(), `round ${round}`);
    await client.query('delete from app.storage_deletions');
  }
  // The same for a screen's screenshot, written by concurrent upserts.
  await projects.upsertScreenScreenshot(b, 'race', '/api/screenshots/blob-screen-0.png');
  await client.query('delete from app.storage_deletions');
  const screens = [1, 2, 3].map((i) => `/api/screenshots/blob-screen-${i}.png`);
  await Promise.all(screens.map((value) => projects.upsertScreenScreenshot(b, 'race', value)));
  const shown = (await client.query(`select url from app.screen_screenshots where project_id = $1 and screen = 'race'`, [b])).rows[0].url;
  assert.deepEqual((await queue()).map((entry) => entry.url).sort(), ['/api/screenshots/blob-screen-0.png', ...screens.filter((value) => value !== shown)].sort());
  failing = false;

  // Finding: a fallback that runs after its screen's screenshot was replaced and deleted must not
  // point the project at the deleted file. The database refuses it, and the project keeps none.
  const c = await project('c', null);
  await projects.upsertScreenScreenshot(c, 'home', '/api/screenshots/blob-5-first.png');
  await projects.upsertScreenScreenshot(c, 'home', '/api/screenshots/blob-5-second.png');
  assert.ok(deleted.includes('/api/screenshots/blob-5-first.png'));
  const fallback = await projects.updateProjectScreenshot(c, '/api/screenshots/blob-5-first.png', { onlyIfEmpty: true });
  assert.equal(fallback.screenshotUrl, null);
  assert.equal((await client.query('select screenshot_url u from app.projects where id = $1', [c])).rows[0].u, null);
  await assert.rejects(client.query(`update app.projects set screenshot_url = '/api/screenshots/blob-5-first.png' where id = $1`, [c]), /storage_file_deleted/);
  // A file whose deletion is under way is refused the same way, so the claim never deletes a file in use.
  await client.query(`insert into app.storage_deletions (url, doomed_at) values ('/api/screenshots/blob-5-claimed.png', now())`);
  await assert.rejects(client.query(`insert into app.screen_screenshots (project_id, screen, url) values ($1, 'cart', '/api/screenshots/blob-5-claimed.png')`, [c]), /storage_file_deleted/);

  // Finding: a screenshot saved while its project is being deleted is not missed. The delete's own
  // statement queues every file the project and its screens stop showing (database triggers).
  const d = await project('d', '/api/screenshots/blob-6-d.png');
  await client.query(`insert into app.screen_screenshots (project_id, screen, url) values ($1, 'late', '/api/screenshots/blob-6-late.png')`, [d]);
  await client.query('delete from app.projects where id = $1', [d]);
  assert.deepEqual((await queue()).map((entry) => entry.url).filter((value) => value.includes('blob-6')), ['/api/screenshots/blob-6-d.png', '/api/screenshots/blob-6-late.png']);
  await client.query('delete from app.storage_deletions');

  // Catalog ids from the tracker: concurrent requests add to each other's lists, and the cap holds.
  const catalog = async () => (await client.query('select screen_catalog s, hotspot_catalog h from app.projects where id = $1', [b])).rows[0];
  await client.query(`update app.projects set screen_catalog = '["authored"]', hotspot_catalog = '[]' where id = $1`, [b]);
  await Promise.all(Array.from({ length: 6 }, (_, i) => projects.appendCatalogs(b, { screenCatalog: [`s${i}`, 'authored'], hotspotCatalog: [`h${i}`] }, 100)));
  const merged = await catalog();
  assert.equal(merged.s[0], 'authored', 'an id already there stays first');
  assert.deepEqual([...merged.s].sort(), ['authored', ...Array.from({ length: 6 }, (_, i) => `s${i}`)].sort(), 'no request replaced another one\'s ids');
  assert.equal(merged.h.length, 6);
  await client.query(`update app.projects set screen_catalog = $2::jsonb where id = $1`, [b, JSON.stringify(Array.from({ length: 98 }, (_, i) => `full${i}`))]);
  await Promise.all(Array.from({ length: 5 }, (_, i) => projects.appendCatalogs(b, { screenCatalog: [`late${i}`] }, 100)));
  assert.equal((await catalog()).s.length, 100, 'two of the five fit; the others leave the list as it is');
});

test('every storage message the server sends has a Spanish text in the dashboard', async () => {
  const { errorText } = loadTs('../components/error-text.ts');
  const { api } = storage();
  const sent = [];
  for (const code of ['screenshot_too_large', 'unsupported_screenshot_type', 'storage_full', 'storage_unavailable']) {
    sent.push((await api.storageErrorResponse(new api.StorageError(code, 500)).json()).error);
  }
  for (const route of ['../app/api/projects/route.ts', '../app/api/projects/[id]/screenshot/route.ts']) {
    const source = readFileSync(new URL(route, import.meta.url), 'utf8');
    sent.push(...[...source.matchAll(/error: '(No screenshot storage[^']*)'/g)].map((match) => match[1]));
  }
  assert.ok(sent.length >= 6);
  for (const message of sent) assert.notEqual(errorText(new Error(message), 'FALLBACK'), 'FALLBACK', message);
  for (const message of sent) assert.notEqual(errorText(new Error(message), 'FALLBACK'), message, `${message} is shown untranslated`);
});

test('the deletion retry budget also bounds a store call already started', async () => {
  let pruned = false;
  const retry = loadTs('../lib/storage-retry.ts', {
    '@/lib/storage-deletions': { pendingDeletions: async () => [{ url: '/api/screenshots/blob-slow.png', kind: 'file' }], dueDeletions: async () => 1, sweepQueue: async () => { pruned = true; } },
    '@/lib/research/images': { isResearchImage: async () => false },
    // A delete that would hang for its own 45 seconds of retries: it only ends when aborted.
    '@/lib/projects': { releaseScreenshots: async (_urls, signal) => {
      assert.ok(signal instanceof AbortSignal, 'the deadline reaches the store call');
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      return 1;
    } },
    '@/lib/replay': {},
    '@/lib/storage': { isObjectReplayRef: () => false },
  }, { AbortSignal });
  const started = Date.now();
  // The deadline's timer does not keep the process alive on its own; a route's request does.
  const alive = setTimeout(() => {}, 5000);
  const result = JSON.parse(JSON.stringify(await retry.retryStorageDeletions({ budgetMs: 200 })));
  clearTimeout(alive);
  assert.ok(Date.now() - started < 2000, 'stopped at the budget');
  assert.deepEqual(result, { attempted: 1, failed: 1, remaining: 1 });
  assert.ok(pruned, 'expired holds and week-old tombstones are swept on each run');
});

test('the deletion retry works through more than one batch and counts what it could not reach', async () => {
  // An in-memory queue ordered like pendingDeletions: never failed first, then the oldest failure.
  let clock = 0;
  const queue = new Map(Array.from({ length: 101 }, (_, i) => [`/api/screenshots/blob-${String(i).padStart(3, '0')}.png`, null]));
  const refused = new Set(['/api/screenshots/blob-007.png']);
  const pending = async (limit) => [...queue].sort(([, a], [, b]) => (a ?? -1) - (b ?? -1)).slice(0, limit).map(([url]) => ({ url, kind: 'file' }));
  const tried = [];
  const load = (now = Date.now) => loadTs('../lib/storage-retry.ts', {
    '@/lib/storage-deletions': { pendingDeletions: pending, dueDeletions: async () => queue.size, sweepQueue: async () => {} },
    '@/lib/research/images': { isResearchImage: async () => false, removeUnusedImages: async () => assert.fail('not a research image') },
    '@/lib/projects': { releaseScreenshots: async ([url]) => {
      tried.push(url);
      if (refused.has(url)) { queue.set(url, ++clock); return 1; }
      queue.delete(url);
      return 0;
    } },
    '@/lib/replay': { releaseReplayObjects: async () => assert.fail('not a recording') },
    '@/lib/storage': { isObjectReplayRef: () => false },
  }, { Date: { now }, AbortSignal, Math });
  const result = plain(await load().retryStorageDeletions());
  assert.deepEqual(result, { attempted: 101, failed: 1, remaining: 1 }, 'all 101 tried once; the refused one is still due');
  assert.equal(new Set(tried).size, tried.length, 'nothing is tried twice in one run');

  // Out of time: what was not reached is still counted, so the route answers 500.
  for (let i = 0; i < 5; i++) queue.set(`/api/screenshots/late-${i}.png`, null);
  let ticks = 0;
  const late = plain(await load(() => (ticks++ < 4 ? 0 : 1e12)).retryStorageDeletions({ budgetMs: 10 }));
  assert.ok(late.attempted < 6 && late.remaining > 1, JSON.stringify(late));
});
