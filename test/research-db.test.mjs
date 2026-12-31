import { ddlMigrationFiles } from './migration-files.mjs';
// Runs the research service against a real Postgres. Skipped unless RESEARCH_TEST_PG_URL
// points to a local server, e.g. postgres://user@127.0.0.1:5432/postgres. It creates its
// own randomly named database and drops only that one.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import pg from 'pg';
import { startProxy } from '../scripts/local-neon-proxy.mjs';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const adminUrl = localTestServer();
const require = createRequire(import.meta.url);
const plain = (value) => JSON.parse(JSON.stringify(value));

test('research study lifecycle against Postgres', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const name = `research_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  let proxy;
  t.after(async () => {
    await proxy?.close();
    await client.end();
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  });
  await client.connect();
  const migrations = new URL('../db/migrations/', import.meta.url);
  for (const file of ddlMigrationFiles(migrations)) {
    await client.query(readFileSync(new URL(file, migrations), 'utf8'));
  }
  proxy = await startProxy(url.href, 0, { accept: 'postgres://user:pw@db.localtest.invalid/db' });

  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const globals = { crypto: globalThis.crypto };
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon('postgres://user:pw@db.localtest.invalid/db'), { schema });
  const logic = loadTs('../lib/research/logic.ts', {}, globals);
  const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
  const errorsModule = loadTs('../lib/research/errors.ts');
  const loadImages = (env = {}, extra = {}) => loadTs('../lib/research/images.ts', {
    '@/lib/db': { db }, '@/lib/research/blocks': blocks, '@/lib/research/errors': errorsModule,
  }, { ...globals, process: { env }, AbortSignal, setTimeout, ...extra });
  const images = loadImages();
  const service = loadTs('../lib/research/service.ts', { '@/lib/ratelimit': { researchStudyRatelimit: { limit: async () => ({ success: true }) } },
    '@/lib/db': { db }, '@/db/schema': schema, '@/lib/research/blocks': blocks, '@/lib/research/logic': logic,
    '@/lib/research/errors': errorsModule, '@/lib/research/images': images,
  }, globals);
  const results = loadTs('../lib/research/results.ts', { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic }, globals);

  const { rows: [{ id: adminId }] } = await client.query(`insert into app.admins(email, password_hash, role) values ('a@example.test', 'x', 'owner') returning id`);
  const status = (code) => (error) => error.status === code;

  const study = await service.createStudy({ title: 'Uno', template: 'usability', createdBy: adminId });
  await assert.rejects(service.getLiveStudy(study.shareSlug), status(404));
  await assert.rejects(service.publishStudy(study.id, 0, adminId), (e) => e.status === 422 && e.details.length === 1);

  const { rows: [{ id: projectId }] } = await client.query(
    `insert into app.projects(name, slug, ingest_token, prototype_url) values ('P', 'p', 'tok', 'https://proto.example.test/') returning id`);
  const linked = study.blocks.map((b) => b.type === 'prototype' ? { ...b, config: { projectId } } : b);
  await service.saveStudy(study.id, { title: 'Uno', blocks: linked, revision: 0 });
  await assert.rejects(service.saveStudy(study.id, { title: 'x', blocks: linked, revision: 0 }), status(409));
  await assert.rejects(service.publishStudy(study.id, 1, adminId), (e) => e.status === 422 && /Activa/.test(e.details[0].message));
  await client.query(`update app.projects set status='active' where id=$1`, [projectId]);
  assert.equal((await service.listPrototypeProjects()).length, 1);
  await service.publishStudy(study.id, 1, adminId);

  const live = await service.getLiveStudy(study.shareSlug);
  const prototype = live.study.blocks.find((b) => b.type === 'prototype');
  assert.equal(prototype.config.url, 'https://proto.example.test/');
  assert.equal(prototype.config.projectId, undefined);

  const session = await service.startSession(study.shareSlug, { isTest: false, userAgent: 'ua', viewportW: 390, viewportH: 800 });
  const [context, proto, open] = blocks.answerableBlocks(live.study.blocks);
  await assert.rejects(service.saveAnswer(session.sessionId, 'wrong', { blockId: context.id, status: 'completed' }), status(401));
  await assert.rejects(service.finishSession(session.sessionId, session.token), status(409));
  await assert.rejects(service.saveAnswer(session.sessionId, session.token, { blockId: proto.id, status: 'completed' }), status(422));
  await service.saveAnswer(session.sessionId, session.token, { blockId: context.id, status: 'completed', durationMs: 500 });
  await service.saveAnswer(session.sessionId, session.token, { blockId: proto.id, status: 'completed', value: { confirmed: true } });
  await service.saveAnswer(session.sessionId, session.token, { blockId: open.id, status: 'completed', value: { text: 'primera' } });
  await service.saveAnswer(session.sessionId, session.token, { blockId: open.id, status: 'completed', value: { text: 'repetida' } });
  assert.equal((await service.resumeSession(session.sessionId, session.token)).answered.length, 3);

  // Stopping blocks new participants but lets the open session finish.
  await service.setStudyLive(study.id, false);
  await assert.rejects(service.startSession(study.shareSlug, { isTest: false, userAgent: null }), status(410));
  await service.finishSession(session.sessionId, session.token);
  await service.finishSession(session.sessionId, session.token);
  await assert.rejects(service.saveAnswer(session.sessionId, session.token, { blockId: context.id, status: 'completed' }), status(409));
  await service.setStudyLive(study.id, true);

  const data = await service.getStudyData(study.id);
  assert.equal(typeof data.sessions[0].startedAt.getTime(), 'number');
  assert.equal(data.sessions[0].status, 'completed');
  assert.equal(data.sessions[0].tokenHash, undefined);
  const summary = results.summarize(data, false);
  assert.equal(summary.completed, 1);
  assert.equal(summary.blocks.find((b) => b.block.id === open.id).texts[0].text, 'primera');
  assert.equal((await service.listStudies())[0].participants, 1);

  // The tracker stores `ref` on its start event.
  await client.query(`insert into analytics.sessions(id, project_id) values ($1, $2)`, ['33333333-3333-4333-8333-333333333333', projectId]);
  await client.query(`insert into analytics.events(session_id, project_id, type, meta) values ('33333333-3333-4333-8333-333333333333', $1, 'start', $2)`,
    [projectId, { ref: session.sessionId }]);
  assert.deepEqual(plain(await service.getPrototypeSessions([projectId], session.sessionId)),
    [{ projectId, sessionId: '33333333-3333-4333-8333-333333333333' }]);

  // Conditional logic is enforced on the server.
  const logicStudy = await service.createStudy({ title: 'Reglas', template: 'blank', createdBy: adminId });
  const [welcome, thanks] = logicStudy.blocks;
  const gate = blocks.newBlock('yes_no', '¿Usas la app?');
  const why = blocks.newBlock('open_question', '¿Por qué?');
  const score = blocks.newBlock('opinion_scale', 'Nota');
  gate.rules = [{ op: 'is', value: false, action: 'goto', target: score.id }];
  score.rules = [{ op: 'eq', value: 1, action: 'screen_out' }];
  await service.saveStudy(logicStudy.id, { title: 'Reglas', blocks: [welcome, gate, why, score, thanks], revision: 0 });
  await service.publishStudy(logicStudy.id, 1, adminId);
  const open2 = () => service.startSession(logicStudy.shareSlug, { isTest: false, userAgent: null });
  const answer = (s, block, value, state = 'completed') => service.saveAnswer(s.sessionId, s.token, { blockId: block.id, status: state, value });

  const a = await open2();
  assert.equal(a.study.branching, true);
  assert.equal(a.study.blocks.some((b) => b.rules), false);
  assert.equal((await service.getLiveStudy(logicStudy.shareSlug)).study.blocks.some((b) => b.rules), false);
  // Nothing ahead of the current block, not even a skip or a valid value.
  await assert.rejects(answer(a, score, { value: 3 }), (e) => e.message === 'block_out_of_order');
  await assert.rejects(service.finishSession(a.sessionId, a.token), (e) => e.message === 'study_incomplete');
  await assert.rejects(answer(a, gate, undefined, 'skipped'), status(422));
  assert.deepEqual(plain(await answer(a, gate, { answer: false })), { next: score.id, outcome: null });
  // The rule leaves this one out.
  await assert.rejects(answer(a, why, { text: 'x' }), (e) => e.message === 'block_out_of_order');
  await assert.rejects(service.finishSession(a.sessionId, a.token), status(409));
  // A retry with another value keeps the first answer and its route.
  assert.equal((await answer(a, gate, { answer: true })).next, score.id);
  assert.equal((await service.resumeSession(a.sessionId, a.token)).next, score.id);
  assert.deepEqual(plain(await answer(a, score, { value: 1 })), { next: null, outcome: 'screened_out' });
  assert.deepEqual(plain(await service.finishSession(a.sessionId, a.token)), { outcome: 'screened_out' });
  assert.deepEqual(plain(await service.finishSession(a.sessionId, a.token)), { outcome: 'screened_out' });

  const b = await open2();
  assert.equal((await answer(b, gate, { answer: true })).next, why.id);
  await assert.rejects(answer(b, score, { value: 5 }), status(409));
  await answer(b, why, { text: 'sí' });
  await answer(b, score, { value: 5 });
  assert.deepEqual(plain(await service.finishSession(b.sessionId, b.token)), { outcome: 'completed' });
  const ruled = results.summarize(await service.getStudyData(logicStudy.id), false);
  assert.deepEqual([ruled.started, ruled.completed, ruled.screenedOut], [2, 1, 1]);

  const ruledCopy = await service.duplicateStudy(logicStudy.id, adminId);
  assert.equal(ruledCopy.blocks[1].rules[0].target, ruledCopy.blocks[3].id);
  await service.deleteStudy(ruledCopy.id);
  await service.deleteStudy(logicStudy.id);

  await t.test('first click, five second, tree test and card sort', () => methods({ service, images, loadImages, blocks, results, client, adminId }));
  await t.test('image prototypes, tasks and A/B', () => prototypes({ service, images, blocks, results, client, adminId }));
  await t.test('study settings: quota, devices, redirect and logo', () => settingsRules({ service, images, blocks, client, adminId }));
  await t.test('public reports and usability scores', () => reporting({ db, schema, service, images, blocks, logic, results, errorsModule, client, adminId, globals }));
  await t.test('concurrent Postgres uploads stay under the cap, and the count follows every change', async () => {
    const used = async () => Number((await client.query('select used_bytes from app.research_image_space')).rows[0].used_bytes);
    const sum = async () => Number((await client.query(`select coalesce(sum(byte_size), 0) n from app.research_images where storage = 'postgres'`)).rows[0].n);
    assert.equal(await used(), await sum(), 'the migration started from the stored bytes');
    const owner = await service.createStudy({ title: 'Space', template: 'blank', createdBy: adminId });
    const first = await images.saveImage(owner.id, file(PNG));
    const size = Number((await client.query('select byte_size from app.research_images where name = $1', [first])).rows[0].byte_size);
    // A stand-in for the rest of the space, leaving room for exactly three more images.
    await client.query(`insert into app.research_images (name, study_id, content_type, byte_size, storage, data) values ('space-filler', $1, 'image/png', $2, 'postgres', '\\x00')`,
      [owner.id, images.MAX_POSTGRES_IMAGE_BYTES - (await used()) - 3 * size - Math.floor(size / 2)]);
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => images.saveImage(owner.id, file(PNG))));
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 3, 'concurrent uploads cannot share the same free space');
    for (const result of results.filter((entry) => entry.status === 'rejected')) assert.equal(result.reason.message, 'storage_full');
    assert.ok(await used() <= images.MAX_POSTGRES_IMAGE_BYTES);
    assert.equal(await used(), await sum());
    // Deletions (direct, or the study going with its images unlinked) and size changes keep it exact.
    await client.query(`update app.research_images set byte_size = byte_size + 1 where name = $1`, [first]);
    assert.equal(await used(), await sum());
    await client.query(`delete from app.research_images where name = 'space-filler'`);
    assert.equal(await used(), await sum());
    await service.deleteStudy(owner.id);
    await client.query(`delete from app.research_images where study_id is null and storage = 'postgres'`);
    assert.equal(await used(), await sum());
  });
  await t.test('a logo change or a study deletion queues the images before dropping them', async () => {
    const objects = new Map();
    let refuseDelete = true;
    const stored = loadImages({ OBJECT_STORAGE_URL: 'http://127.0.0.1:1', OBJECT_STORAGE_TOKEN: 'b'.repeat(64) }, {
      console: { error() {}, log() {} },
      fetch: async (url, init) => {
        if (init.method === 'PUT') { objects.set(url, Buffer.from(init.body)); return new Response(null, { status: 201 }); }
        if (init.method === 'DELETE') { if (refuseDelete) return new Response(null, { status: 503 }); objects.delete(url); return new Response(null, { status: 204 }); }
        return objects.has(url) ? new Response(objects.get(url)) : new Response(null, { status: 404 });
      },
    });
    const storedService = loadTs('../lib/research/service.ts', { '@/lib/ratelimit': { researchStudyRatelimit: { limit: async () => ({ success: true }) } },
      '@/lib/db': { db }, '@/db/schema': schema, '@/lib/research/blocks': blocks, '@/lib/research/logic': logic,
      '@/lib/research/errors': errorsModule, '@/lib/research/images': stored,
    }, globals);
    const queued = async () => (await client.query('select url from app.storage_deletions where deleted_at is null order by url')).rows.map((r) => r.url);
    const owner = await storedService.createStudy({ title: 'Logo', template: 'blank', createdBy: adminId });
    const [first, second] = [await stored.saveImage(owner.id, file(PNG)), await stored.saveImage(owner.id, file(PNG))];
    await storedService.saveSettings(owner.id, { logo: first });
    // The store is down: the new logo is saved, and the old one waits in the queue.
    await storedService.saveSettings(owner.id, { logo: second });
    assert.equal((await storedService.getStudy(owner.id)).settings.logo, second);
    assert.deepEqual(await queued(), [`/api/screenshots/${first}`]);
    // The study goes, and its images stay queued until the store confirms.
    await storedService.deleteStudy(owner.id);
    assert.deepEqual(await queued(), [`/api/screenshots/${first}`, `/api/screenshots/${second}`].sort());
    assert.equal(objects.size, 2);
    refuseDelete = false;
    const retry = loadTs('../lib/storage-retry.ts', { '@/lib/storage-deletions': { pendingDeletions: async () => (await queued()).map((url) => ({ url, kind: 'file' })), dueDeletions: async () => (await queued()).length, sweepQueue: async () => {} }, '@/lib/research/images': stored,
      '@/lib/projects': { releaseScreenshots: async () => assert.fail('a research image') }, '@/lib/replay': { releaseReplayObjects: async () => assert.fail('a recording') },
      '@/lib/storage': { isObjectReplayRef: (ref) => ref.startsWith('object:') } });
    assert.deepEqual(JSON.parse(JSON.stringify(await retry.retryStorageDeletions())), { attempted: 2, failed: 0, remaining: 0 });
    assert.equal(objects.size, 0);
    assert.deepEqual(await queued(), []);
    assert.equal((await client.query('select count(*)::int n from app.research_images where study_id = $1', [owner.id])).rows[0].n, 0);

    // Concurrent logo changes take turns: every logo one of them replaced is queued, whichever wins.
    const racing = await storedService.createStudy({ title: 'Logos', template: 'blank', createdBy: adminId });
    const logos = [];
    for (let i = 0; i < 4; i++) logos.push(await stored.saveImage(racing.id, file(PNG)));
    await storedService.saveSettings(racing.id, { logo: logos[0] });
    refuseDelete = true;
    await Promise.all(logos.slice(1).map((logo) => storedService.saveSettings(racing.id, { logo })));
    const shown = (await storedService.getStudy(racing.id)).settings.logo;
    assert.deepEqual(await queued(), logos.filter((logo) => logo !== shown).map((logo) => `/api/screenshots/${logo}`).sort());
    refuseDelete = false;
    await storedService.deleteStudy(racing.id);
    await retry.retryStorageDeletions();
    assert.deepEqual(await queued(), []);
    assert.equal(objects.size, 0);

    // A logo chosen again before any delete of it started is kept: choosing it takes it off the queue.
    const again = await storedService.createStudy({ title: 'Again', template: 'blank', createdBy: adminId });
    const [kept, other] = [await stored.saveImage(again.id, file(PNG)), await stored.saveImage(again.id, file(PNG))];
    await storedService.saveSettings(again.id, { logo: kept });
    // A plain update: the trigger queues the old logo, and nothing has tried to delete it yet.
    await client.query(`update app.research_studies set settings = jsonb_set(settings, '{logo}', to_jsonb($2::text)) where id = $1`, [again.id, other]);
    assert.deepEqual(await queued(), [`/api/screenshots/${kept}`]);
    refuseDelete = true;
    await storedService.saveSettings(again.id, { logo: kept });
    assert.deepEqual(await queued(), [`/api/screenshots/${other}`], 'kept left the queue; other failed to delete and waits');
    // Finding: a delete that failed, or whose answer was lost, may still have removed the object.
    // The file stays doomed, so choosing it again is refused instead of pointing at a missing image.
    const deletedFile = (error) => {
      for (let cause = error; cause; cause = cause.cause) if (/storage_file_deleted/.test(cause.message)) return true;
      return false;
    };
    await assert.rejects(storedService.saveSettings(again.id, { logo: other }), deletedFile);
    assert.equal((await storedService.getStudy(again.id)).settings.logo, kept);
    refuseDelete = false;
    await retry.retryStorageDeletions();
    assert.deepEqual(await queued(), []);
    assert.ok(![...objects.keys()].some((key) => key.endsWith(other)), 'the failed delete was retried until it went');
    assert.ok([...objects.keys()].some((key) => key.endsWith(kept)), 'the chosen logo is still stored');
    // Once its deletion is under way, choosing it is refused instead of pointing at a missing file.
    const third = await stored.saveImage(again.id, file(PNG));
    await client.query(`insert into app.storage_deletions (url, doomed_at) values ($1, now())`, [`/api/screenshots/${third}`]);
    await assert.rejects(storedService.saveSettings(again.id, { logo: third }), deletedFile);
    assert.equal((await storedService.getStudy(again.id)).settings.logo, kept);
    await client.query('delete from app.storage_deletions where url = $1', [`/api/screenshots/${third}`]);

    // An image saved while its study is being deleted loses its study through the foreign key, and
    // that same statement queues it, so the retry deletes it.
    const going = await storedService.createStudy({ title: 'Going', template: 'blank', createdBy: adminId });
    const lateImage = await stored.saveImage(going.id, file(PNG));
    await client.query('delete from app.research_studies where id = $1', [going.id]);
    assert.ok((await queued()).includes(`/api/screenshots/${lateImage}`));
    await retry.retryStorageDeletions();
    assert.ok(![...objects.keys()].some((key) => key.endsWith(lateImage)));
    await storedService.deleteStudy(again.id);
    await retry.retryStorageDeletions();
    assert.deepEqual(await queued(), []);
  });

  const copy = await service.duplicateStudy(study.id, adminId);
  assert.equal(copy.status, 'draft');
  assert.notEqual(copy.shareSlug, study.shareSlug);
  assert.notEqual(copy.blocks[0].id, linked[0].id);
  await service.deleteStudy(study.id);
  const left = await client.query('select (select count(*) from analytics.research_sessions)::int as sessions, (select count(*) from analytics.research_responses)::int as responses');
  assert.deepEqual(left.rows[0], { sessions: 0, responses: 0 });
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// What is stored: the same image with its pixel data compressed again (lib/image-metadata.ts).
const CLEAN_PNG = await loadTs('../lib/image-metadata.ts').stripImageMetadata(PNG, 'png');
const file = (bytes, name = 'x.png') => new File([bytes], name, { type: 'image/png' });

async function prototypes({ service, images, blocks, results, client, adminId }) {
  const study = await service.createStudy({ title: 'A/B', template: 'blank', createdBy: adminId });
  const [welcome, thanks] = study.blocks;
  const names = [await images.saveImage(study.id, file(PNG)), await images.saveImage(study.id, file(PNG)), await images.saveImage(study.id, file(PNG))];
  const [home, pay] = [crypto.randomUUID(), crypto.randomUUID()];
  const source = (first) => ({
    start: home, goal: { type: 'screen', screens: [pay] },
    screens: [
      { id: home, name: 'Inicio', image: first, hotspots: [{ id: crypto.randomUUID(), x: 0, y: 0, w: 0.5, h: 0.5, target: pay }] },
      { id: pay, name: 'Pago', image: names[2], hotspots: [] },
    ],
  });
  const ab = blocks.newBlock('variant_comparison', 'Paga');
  ab.config = { variants: [{ id: 'A', ...source(names[0]) }, { id: 'B', ...source(names[1]) }] };
  await service.saveStudy(study.id, { title: 'A/B', blocks: [welcome, ab, thanks], revision: 0 });
  await service.publishStudy(study.id, 1, adminId);
  // Screens nested in a variant are served like any other image of the publication.
  for (const name of names) assert.ok(await images.readPublicImage(study.shareSlug, name));

  const start = (isTest = false) => service.startSession(study.shareSlug, { isTest, userAgent: null });
  const sessions = [];
  for (let i = 0; i < 12; i++) sessions.push(await start());
  assert.equal(JSON.stringify(sessions[0].study).includes(names[0]), false);
  // Arriving at once, and twice each, still splits them in half.
  const given = await Promise.all(sessions.flatMap((s) => [
    service.trackTask(s.sessionId, s.token, ab.id), service.trackTask(s.sessionId, s.token, ab.id),
  ]));
  const count = async () => (await client.query(`select variant, count(*)::int as n from analytics.research_tasks group by variant order by variant`)).rows;
  assert.deepEqual(await count(), [{ variant: 'A', n: 6 }, { variant: 'B', n: 6 }]);
  assert.equal(given[0].config.screens[0].image, given[1].config.screens[0].image);
  assert.equal(given[0].config.goal, undefined);
  assert.equal(given[0].config.hasGoal, true);

  const [first, second] = sessions;
  await assert.rejects(service.trackTask(first.sessionId, 'wrong', ab.id), (e) => e.status === 401);
  await assert.rejects(service.trackTask(first.sessionId, first.token, welcome.id), (e) => e.status === 404);
  await assert.rejects(service.trackTask(first.sessionId, first.token, ab.id, [{ s: pay, x: 0.1, y: 0.1, t: 5 }]), (e) => e.message === 'invalid_clicks');
  const clicks = [{ s: home, x: 0.1, y: 0.1, t: 900 }];
  await service.trackTask(first.sessionId, first.token, ab.id, clicks);
  // A late, shorter request does not erase what arrived.
  await service.trackTask(first.sessionId, first.token, ab.id, []);
  const stored = await client.query('select clicks from analytics.research_tasks where session_id=$1', [first.sessionId]);
  assert.equal(stored.rows[0].clicks.length, 1);

  await assert.rejects(service.saveAnswer(first.sessionId, first.token, { blockId: ab.id, status: 'completed', value: { clicks: [{ s: pay, x: 0.1, y: 0.1, t: 5 }] } }), (e) => e.status === 422);
  await service.saveAnswer(first.sessionId, first.token, { blockId: ab.id, status: 'completed', value: { clicks, variant: 'Z' }, durationMs: 1000 });
  await assert.rejects(service.trackTask(first.sessionId, first.token, ab.id, clicks), (e) => e.message === 'block_out_of_order');
  await service.finishSession(first.sessionId, first.token);
  await assert.rejects(service.trackTask(first.sessionId, first.token, ab.id), (e) => e.status === 409);
  await service.trackTask(second.sessionId, second.token, ab.id, clicks);

  // Test sessions are balanced apart and never move the real split.
  const trial = await start(true);
  await service.trackTask(trial.sessionId, trial.token, ab.id);
  const fresh = await start();
  await assert.rejects(service.saveAnswer(fresh.sessionId, fresh.token, { blockId: ab.id, status: 'completed', value: { clicks: [] } }), (e) => e.message === 'variant_not_assigned');

  const data = await service.getStudyData(study.id);
  const [a, b] = results.summarize(data, false).blocks[0].tasks;
  assert.equal(a.attempts + a.open + b.attempts + b.open, 12);
  assert.equal(a.outcomes.direct + b.outcomes.direct, 1);
  assert.match(results.exportCsv(data, false), /Variante [AB] · Éxito directo · Inicio → Pago/);

  const copy = await service.duplicateStudy(study.id, adminId);
  await service.deleteStudy(study.id);
  // The copy still shows the screens, so their images stay.
  assert.ok(await images.readImage(names[1]));
  await service.deleteStudy(copy.id);
  for (const name of names) assert.equal(await images.readImage(name), null);
  assert.equal((await client.query('select count(*)::int as n from analytics.research_tasks')).rows[0].n, 0);
}

async function methods({ service, images, loadImages, blocks, results, client, adminId }) {
  const status = (code) => (error) => error.status === code;
  const study = await service.createStudy({ title: 'Métodos', template: 'blank', createdBy: adminId });
  // The content decides: an SVG named .png is refused, and so is anything too big.
  await assert.rejects(images.saveImage(study.id, file(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))), status(415));
  await assert.rejects(images.saveImage(study.id, file(Buffer.alloc(4_000_001))), status(413));
  const picture = await images.saveImage(study.id, file(PNG, '../../evil.svg'));
  assert.match(picture, blocks.IMAGE_NAME);
  const unused = await images.saveImage(study.id, file(PNG));
  assert.deepEqual(Buffer.from((await images.readImage(picture)).bytes), CLEAN_PNG);

  const [welcome, thanks] = study.blocks;
  const click = blocks.newBlock('first_click', 'Pagar');
  click.config = { image: picture, zones: [{ id: crypto.randomUUID(), label: 'Botón', x: 0.5, y: 0.5, w: 0.5, h: 0.5 }] };
  const five = blocks.newBlock('five_second', 'Mira');
  five.config = { ...five.config, image: picture };
  const tree = blocks.newBlock('tree_test', 'Busca zapatos');
  const [root, leaf, other] = [blocks.newNode(), blocks.newNode(), blocks.newNode()];
  tree.config = { nodes: [{ ...root, label: 'Ropa' }, { ...leaf, label: 'Zapatos', parent: root.id, correct: true }, { ...other, label: 'Ayuda' }] };
  const sort = blocks.newBlock('card_sort', 'Agrupa');
  const [one, two] = sort.config.cards = [blocks.newOption('Uno'), blocks.newOption('Dos')];
  const [left] = sort.config.categories = [blocks.newOption('Izq'), blocks.newOption('Der')];
  click.rules = [{ op: 'is', value: false, action: 'screen_out' }];
  await service.saveStudy(study.id, { title: 'Métodos', blocks: [welcome, click, five, tree, sort, thanks], revision: 0 });

  // Drafts serve nothing to the public.
  assert.equal(await images.readPublicImage(study.shareSlug, picture), null);
  await service.publishStudy(study.id, 1, adminId);
  assert.ok(await images.readPublicImage(study.shareSlug, picture));
  assert.equal(await images.readPublicImage(study.shareSlug, unused), null);
  assert.equal(await images.readPublicImage(study.shareSlug, '../etc/passwd'), null);
  assert.equal(await images.readPublicImage('0'.repeat(24), picture), null);

  const open = () => service.startSession(study.shareSlug, { isTest: false, userAgent: null });
  const session = await open();
  const sent = JSON.stringify(session.study);
  assert.equal(sent.includes('"zones"') || sent.includes('"correct"') || sent.includes('"rules"'), false);
  const answer = (s, block, value) => service.saveAnswer(s.sessionId, s.token, { blockId: block.id, status: 'completed', value });
  await answer(session, click, { x: 0.75, y: 0.75, ms: 900 });
  await answer(session, five, { seen: true, text: 'un botón' });
  await answer(session, tree, { node: leaf.id, path: [root.id, leaf.id] });
  await assert.rejects(answer(session, sort, { groups: [{ id: left.id, cards: [one.id] }] }), status(422));
  await answer(session, sort, { groups: [{ id: left.id, cards: [one.id, two.id] }] });
  assert.equal((await service.finishSession(session.sessionId, session.token)).outcome, 'completed');
  // Outside the zone: the rule, graded on the server, screens the person out.
  const miss = await open();
  assert.equal((await answer(miss, click, { x: 0.1, y: 0.1, ms: 100 })).outcome, 'screened_out');

  const data = await service.getStudyData(study.id);
  const summary = results.summarize(data, false);
  assert.equal(summary.blocks[0].clicks.correct, 1);
  assert.equal(summary.blocks[0].clicks.attempts, 2);
  assert.equal(summary.blocks[2].tree.direct, 1);
  assert.deepEqual(plain(summary.blocks[3].cards.similarity[0][1]), { together: 1, evaluated: 1 });
  assert.match(results.exportCsv(data, false), /Pagar \(x %\).*Busca zapatos \(recorrido\)/);
  assert.equal(results.exportRaw(data.study, data, false).analysis.length, 3);

  // Replacing the image: the old one stays public only while somebody who started on it is answering.
  await open();
  const next = await images.saveImage(study.id, file(PNG));
  const saved = await service.getStudy(study.id);
  const swapped = saved.blocks.map((b) => b.config.image === picture ? { ...b, config: { ...b.config, image: next } } : b);
  await service.saveStudy(study.id, { title: 'Métodos', blocks: swapped, revision: saved.revision });
  await service.publishStudy(study.id, saved.revision + 1, adminId);
  assert.ok(await images.readPublicImage(study.shareSlug, next));
  assert.ok(await images.readPublicImage(study.shareSlug, picture));
  await client.query(`update analytics.research_sessions set started_at = now() - interval '2 days' where study_id = $1`, [study.id]);
  assert.equal(await images.readPublicImage(study.shareSlug, picture), null);

  await service.setStudyLive(study.id, false);
  assert.equal(await images.readPublicImage(study.shareSlug, next), null);

  // A copy shares the images, so deleting the original keeps what the copy shows.
  const copy = await service.duplicateStudy(study.id, adminId);
  await service.deleteStudy(study.id);
  assert.ok(await images.readImage(next));
  assert.equal(await images.readImage(picture), null);
  assert.equal(await images.readImage(unused), null);
  await service.deleteStudy(copy.id);
  assert.equal((await client.query('select count(*)::int as n from app.research_images')).rows[0].n, 0);

  // With object storage configured only the name and size stay in Postgres.
  const objects = new Map();
  let refuseDelete = false;
  const storedImages = loadImages({ OBJECT_STORAGE_URL: 'http://127.0.0.1:1', OBJECT_STORAGE_TOKEN: 'a'.repeat(64) }, {
    console: { error() {}, log() {} },
    fetch: async (url, init) => {
      if (init.method === 'PUT') { objects.set(url, Buffer.from(init.body)); return new Response(null, { status: 201 }); }
      if (init.method === 'DELETE') { if (refuseDelete) return new Response(null, { status: 403 }); objects.delete(url); return new Response(null, { status: 204 }); }
      return objects.has(url) ? new Response(objects.get(url)) : new Response(null, { status: 404 });
    },
  });
  const owner = await service.createStudy({ title: 'Teléfono', template: 'blank', createdBy: adminId });
  const stored = await storedImages.saveImage(owner.id, file(PNG));
  assert.deepEqual([...objects.keys()], [`http://127.0.0.1:1/objects/screenshots/${stored}`]);
  assert.deepEqual(Buffer.from((await storedImages.readImage(stored)).bytes), CLEAN_PNG);
  const row = (await client.query('select storage, data from app.research_images where name = $1', [stored])).rows[0];
  assert.deepEqual(row, { storage: 'object', data: null });
  await storedImages.removeUnusedImages([stored]);
  assert.equal(objects.size, 0);
  // The store refuses the deletion: the row and a queue entry stay, and the retention route's
  // retry deletes the object, then the row, then the entry.
  const orphan = await storedImages.saveImage(owner.id, file(PNG));
  refuseDelete = true;
  assert.equal(await storedImages.removeUnusedImages([orphan]), 1);
  const queued = async () => (await client.query('select url from app.storage_deletions where deleted_at is null')).rows.map((r) => r.url);
  assert.deepEqual(await queued(), [`/api/screenshots/${orphan}`]);
  assert.equal(objects.size, 1);
  assert.equal((await client.query('select count(*)::int n from app.research_images where name = $1', [orphan])).rows[0].n, 1);
  const retry = loadTs('../lib/storage-retry.ts', { '@/lib/storage-deletions': { pendingDeletions: async () => (await queued()).map((url) => ({ url, kind: 'file' })), dueDeletions: async () => (await queued()).length, sweepQueue: async () => {} }, '@/lib/research/images': storedImages, '@/lib/projects': { releaseScreenshots: async () => assert.fail('a research image') },
    '@/lib/replay': { releaseReplayObjects: async () => assert.fail('a recording') }, '@/lib/storage': { isObjectReplayRef: (ref) => ref.startsWith('object:') } });
  assert.equal((await retry.retryStorageDeletions()).failed, 1);
  refuseDelete = false;
  assert.equal((await retry.retryStorageDeletions()).failed, 0);
  assert.equal(objects.size, 0);
  assert.deepEqual(await queued(), []);
  assert.equal((await client.query('select count(*)::int n from app.research_images where name = $1', [orphan])).rows[0].n, 0);
  await service.deleteStudy(owner.id);
}

const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130';
const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148';

async function settingsRules({ service, images, blocks, client, adminId }) {
  const failing = (code) => (error) => error.message === code;
  const study = await service.createStudy({ title: 'Cupo', template: 'blank', createdBy: adminId });
  const [welcome, thanks] = study.blocks;
  const gate = blocks.newBlock('yes_no', '¿Usas la app?');
  gate.rules = [{ op: 'is', value: false, action: 'screen_out' }];
  await service.saveStudy(study.id, { title: 'Cupo', blocks: [welcome, gate, thanks], revision: 0 });
  await service.publishStudy(study.id, 1, adminId);
  const start = (extra = {}) => service.startSession(study.shareSlug, { isTest: false, userAgent: DESKTOP, viewportW: 1280, ...extra });

  // Twenty people at once for five places: exactly five get in, however they interleave.
  await service.saveSettings(study.id, { quota: 5 });
  const attempts = await Promise.allSettled(Array.from({ length: 20 }, () => start()));
  assert.equal(attempts.filter((item) => item.status === 'fulfilled').length, 5);
  assert.equal(attempts.filter((item) => item.status === 'rejected' && item.reason.message === 'quota_full' && item.reason.status === 410).length, 15);
  assert.equal(await service.countAdmitted(study.id), 5);
  assert.equal((await service.getLiveStudy(study.shareSlug)).full, true);
  // Testing the study still works and takes no place; those already in can finish.
  await start({ isTest: true });
  assert.equal(await service.countAdmitted(study.id), 5);
  const inside = attempts.find((item) => item.status === 'fulfilled').value;
  await service.saveAnswer(inside.sessionId, inside.token, { blockId: gate.id, status: 'completed', value: { answer: true } });

  await service.saveSettings(study.id, { devices: ['desktop'] });
  await assert.rejects(start({ userAgent: PHONE, viewportW: 390 }), (e) => e.status === 403 && e.message === 'device_not_allowed');
  // A phone claiming a wide window is still a phone, and testing follows the same rule.
  await assert.rejects(start({ userAgent: PHONE, viewportW: 1920, isTest: true }), failing('device_not_allowed'));
  await start();

  await service.saveSettings(study.id, { redirectUrl: 'https://panel.example.com/gracias?x=1' });
  const finish = async (answer) => {
    const session = await start();
    await service.saveAnswer(session.sessionId, session.token, { blockId: gate.id, status: 'completed', value: { answer } });
    return { session, result: plain(await service.finishSession(session.sessionId, session.token)) };
  };
  const done = await finish(true);
  assert.deepEqual(done.result, { outcome: 'completed', redirect: 'https://panel.example.com/gracias?x=1' });
  assert.equal((await service.resumeSession(done.session.sessionId, done.session.token)).redirect, 'https://panel.example.com/gracias?x=1');
  assert.deepEqual((await finish(false)).result, { outcome: 'screened_out' });
  // Even a value written past the API never leaves the server unless it is safe.
  await client.query(`update app.research_studies set settings = '{"redirectUrl":"javascript:alert(1)"}' where id = $1`, [study.id]);
  assert.deepEqual((await finish(true)).result, { outcome: 'completed' });

  const logo = await images.saveImage(study.id, file(PNG));
  assert.equal(await images.readPublicImage(study.shareSlug, logo), null);
  await assert.rejects(service.saveSettings(study.id, { logo: `1-${crypto.randomUUID()}.png` }), failing('invalid_input'));
  await service.saveSettings(study.id, { logo, color: '#112233', language: 'en' });
  assert.ok(await images.readPublicImage(study.shareSlug, logo));
  const look = (await service.getLiveStudy(study.shareSlug)).study.look;
  assert.deepEqual(plain(look), { logo, color: '#112233', language: 'en' });
  const copy = await service.duplicateStudy(study.id, adminId);
  await service.deleteStudy(study.id);
  assert.ok(await images.readImage(logo));
  await service.deleteStudy(copy.id);
  assert.equal(await images.readImage(logo), null);
}

const SECRET = 'mi-correo-es@persona.test';

async function reporting({ db, schema, service, images, blocks, results, errorsModule, client, adminId, globals }) {
  const report = loadTs('../lib/research/report.ts', { '@/lib/research/blocks': blocks, '@/lib/research/results': results }, globals);
  const reports = loadTs('../lib/research/reports.ts', {
    '@/lib/db': { db }, '@/db/schema': schema, '@/lib/research/errors': errorsModule, '@/lib/research/images': images,
    '@/lib/research/report': report, '@/lib/research/results': results, '@/lib/research/service': service,
  }, globals);
  const study = await service.createStudy({ title: 'Reporte', template: 'blank', createdBy: adminId });
  const [welcome, thanks] = study.blocks;
  const [screen, shown, hiddenImage] = [await images.saveImage(study.id, file(PNG)), await images.saveImage(study.id, file(PNG)), await images.saveImage(study.id, file(PNG))];
  const why = blocks.newBlock('open_question', '¿Por qué?');
  const age = blocks.newBlock('simple_input', 'Edad');
  age.config = { ...age.config, inputType: 'number' };
  const pick = blocks.newBlock('multiple_choice', 'Elige');
  pick.config.options = [blocks.newOption('Uno'), { ...blocks.newOption('Otro'), other: true }];
  const sort = blocks.newBlock('card_sort', 'Agrupa');
  const [card] = sort.config.cards = [blocks.newOption('Tarjeta'), blocks.newOption('Otra')];
  const other = sort.config.cards[1];
  sort.config.categories = [];
  sort.config.sort = 'open';
  const click = blocks.newBlock('first_click', 'Pagar');
  click.config = { image: screen, zones: [{ id: crypto.randomUUID(), label: 'Botón', x: 0, y: 0, w: 0.5, h: 0.5 }] };
  const five = blocks.newBlock('five_second', 'Mira');
  five.config = { ...five.config, image: shown };
  const secretBlock = blocks.newBlock('first_click', 'Oculto');
  secretBlock.config = { image: hiddenImage, zones: click.config.zones.map((zone) => ({ ...zone, id: crypto.randomUUID() })) };
  await service.saveStudy(study.id, { title: 'Reporte', blocks: [welcome, why, age, pick, sort, click, five, secretBlock, thanks], revision: 0 });
  assert.equal(blocks.blocksSchema.safeParse((await service.getStudy(study.id)).blocks).success, true);
  await service.publishStudy(study.id, 1, adminId);

  const session = await service.startSession(study.shareSlug, { isTest: false, userAgent: DESKTOP, viewportW: 1280 });
  const answer = (block, value) => service.saveAnswer(session.sessionId, session.token, { blockId: block.id, status: 'completed', value });
  await answer(why, { text: SECRET });
  await answer(age, { text: '4111111' });
  await answer(pick, { choices: [pick.config.options[1].id], other: SECRET });
  await answer(sort, { groups: [{ name: SECRET, cards: [card.id, other.id] }] });
  await answer(click, { x: 0.25, y: 0.25, ms: 800 });
  await answer(five, { seen: true, text: SECRET });
  await answer(secretBlock, { x: 0.25, y: 0.25, ms: 800 });
  // A test session never counts.
  await service.startSession(study.shareSlug, { isTest: true, userAgent: DESKTOP, viewportW: 1280 });

  assert.equal((await reports.getReport(study.id)).token, null);
  await reports.saveReport(study.id, { hidden: [secretBlock.id], notes: { [why.id]: 'Hallazgo del equipo' }, filters: {} });
  const token = await reports.shareReport(study.id, true);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await reports.shareReport(study.id, true), token);

  const payload = await reports.getPublicReport(token);
  const text = JSON.stringify(payload);
  for (const hidden of [SECRET, '4111111', session.sessionId, session.token, study.shareSlug, 'a@example.test', 'Mozilla', 'Oculto', hiddenImage]) {
    assert.equal(text.includes(hidden), false, `the public report leaks ${hidden}`);
  }
  assert.equal(payload.summary.started, 1);
  assert.equal(payload.blocks.find((b) => b.result.block.id === why.id).note, 'Hallazgo del equipo');
  assert.equal(payload.blocks.find((b) => b.result.block.id === sort.id).result.cards.placements[0].groups[0].label, 'Categorías propias');
  assert.ok((await reports.publicReportImage(token, screen)).bytes);
  assert.ok((await reports.publicReportImage(token, shown)).bytes);
  assert.equal(await reports.publicReportImage(token, hiddenImage), null);

  await reports.saveReport(study.id, { hidden: [], notes: {}, filters: { device: 'mobile' } });
  assert.equal((await reports.getPublicReport(token)).summary.started, 0);

  assert.equal(await reports.shareReport(study.id, false), null);
  assert.equal(await reports.getPublicReport(token), null);
  assert.equal(await reports.getPublicReport('x'.repeat(43)), null);
  await assert.rejects(reports.publicReportImage(token, screen), (e) => e.status === 404);
  const again = await reports.shareReport(study.id, true);
  assert.notEqual(again, token);
  await service.deleteStudy(study.id);
  assert.equal((await client.query('select count(*)::int as n from app.research_reports')).rows[0].n, 0);
}
