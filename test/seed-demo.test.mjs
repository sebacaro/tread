// The demo seed. The always-on checks read the source; the database checks run the real seed
// against Postgres when RESEARCH_TEST_PG_URL points to a local server (as in research-db.test.mjs).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import pg from 'pg';
import { ddlMigrationFiles } from './migration-files.mjs';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const source = readFileSync(new URL('../scripts/demo-data.ts', import.meta.url), 'utf8');
const demo = loadTs('../lib/demo.ts');
const adminUrl = localTestServer();

test('the seed never deletes sessions or their children', () => {
  assert.doesNotMatch(source, /delete from/i);
  assert.match(source, /total_time_ms/);
  assert.match(readFileSync(new URL('../scripts/seed-demo.ts', import.meta.url), 'utf8'), /\/demo\/kora/);
});

test('demo seed never rewrites reports or studies that already exist', () => {
  assert.match(source, /research_reports[\s\S]*?on conflict \(study_id\) do nothing/);
  assert.match(source, /research_studies[\s\S]*?on conflict \(id\) do nothing/);
  assert.doesNotMatch(source, /do update set[^;]*(token|config|status|blocks|version)\s*=/);
  assert.equal(demo.DEMO_REPORT_TOKEN.length, 43);
});

test('the report the seed writes is the one the demo report and the guest show', () => {
  const literal = source.match(/insert into app\.research_reports \(study_id, config, token, demo_seed_mark\)\s*values \(\$1, '([^']+)'::jsonb/)[1];
  const reports = readFileSync(new URL('../lib/research/reports.ts', import.meta.url), 'utf8');
  assert.match(reports, /export const DEMO_REPORT_CONFIG = emptyReport;/);
  const empty = readFileSync(new URL('../lib/research/report.ts', import.meta.url), 'utf8')
    .match(/export const emptyReport = \(\): ReportConfig => \((\{[^)]*\})\);/)[1];
  // emptyReport's literal is JSON once its keys are quoted.
  assert.deepEqual(JSON.parse(literal), JSON.parse(empty.replace(/(\w+):/g, '"$1":')));
});

test('demo prototype route waits for a request before reading the database', () => {
  const route = readFileSync(new URL('../app/demo/kora/route.ts', import.meta.url), 'utf8');
  const handler = route.slice(route.indexOf('export async function GET'));
  const wait = handler.indexOf('await connection()');
  const query = handler.indexOf('getProjectBySlug');
  assert.ok(wait >= 0, 'route must call connection() so next build does not query the database');
  assert.ok(query > wait, 'database lookup must run after connection()');
});

async function database(t) {
  const name = `seed_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  t.after(async () => {
    await client.end();
    await admin.query(`drop database ${name} with (force)`);
    await admin.end();
  });
  await client.connect();
  const migrations = new URL('../db/migrations/', import.meta.url);
  for (const file of ddlMigrationFiles(migrations)) await client.query(readFileSync(new URL(file, migrations), 'utf8'));
  return client;
}

const bcrypt = createRequire(import.meta.url)('bcryptjs');
const seed = () => loadTs('../scripts/demo-data.ts', { bcryptjs: { default: bcrypt } });
const PROTOTYPE = 'https://tread.example.com/demo/kora';
const one = async (client, text, params) => (await client.query(text, params)).rows[0];

test('re-seeding keeps what an owner changed and never reopens or loosens anything', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const client = await database(t);
  const { seedDemo } = seed();
  await seedDemo(client, PROTOTYPE);

  const report = await one(client, 'select token, config from app.research_reports where study_id = $1', [demo.DEMO_NORTHWIND_STUDY_ID]);
  assert.equal(report.token, demo.DEMO_REPORT_TOKEN);
  assert.equal((await one(client, 'select status from app.research_studies where id = $1', [demo.DEMO_KORA_STUDY_ID])).status, 'live');
  assert.equal((await one(client, 'select count(*)::int n from analytics.research_sessions')).n, 14);
  assert.equal((await one(client, 'select count(*)::int n from analytics.sessions')).n, 6);

  // What an owner might do after the first run.
  await client.query(`update app.research_reports set token = null, config = '{"hidden":["x"],"notes":{},"filters":{"outcome":["completed"]}}' where study_id = $1`, [demo.DEMO_NORTHWIND_STUDY_ID]);
  await client.query(`update app.research_studies set status = 'stopped', stopped_at = now() where id = $1`, [demo.DEMO_KORA_STUDY_ID]);
  await client.query(`update app.research_studies set title = 'Edited', blocks = '[]'::jsonb, revision = 7 where id = $1`, [demo.DEMO_NORTHWIND_STUDY_ID]);
  await client.query(`update app.research_study_versions set snapshot = jsonb_set(snapshot, '{title}', '"Edited v1"') where study_id = $1`, [demo.DEMO_NORTHWIND_STUDY_ID]);
  await client.query(`update app.projects set status = 'stopped' where id = $1`, [demo.DEMO_PROJECT_ID]);
  await client.query(`update app.admins set is_active = false where id = $1`, [demo.DEMO_GUEST_ID]);
  await client.query(`update app.projects set prototype_url = 'https://proto.example.com/demo/kora' where id = $1`, [demo.DEMO_PROJECT_ID]);
  // A real participant of a demo study, with an id the seed does not own.
  const { id: real } = await one(client, `insert into analytics.research_sessions (study_id, version, token_hash, status) values ($1, 1, 'h', 'completed') returning id`, [demo.DEMO_NORTHWIND_STUDY_ID]);

  await seedDemo(client, 'https://other.example.com/demo/kora');

  const after = await one(client, 'select token, config from app.research_reports where study_id = $1', [demo.DEMO_NORTHWIND_STUDY_ID]);
  assert.equal(after.token, null, 'a revoked report stays revoked');
  assert.deepEqual(after.config.filters, { outcome: ['completed'] }, 'report filters stay as the owner left them');
  assert.deepEqual(after.config.hidden, ['x']);
  const kora = await one(client, 'select status, stopped_at from app.research_studies where id = $1', [demo.DEMO_KORA_STUDY_ID]);
  assert.equal(kora.status, 'stopped', 'a stopped study is not republished');
  assert.ok(kora.stopped_at);
  const northwind = await one(client, 'select title, blocks, revision, version from app.research_studies where id = $1', [demo.DEMO_NORTHWIND_STUDY_ID]);
  assert.deepEqual([northwind.title, northwind.blocks, northwind.revision, northwind.version], ['Edited', [], 7, 1]);
  assert.equal((await one(client, 'select snapshot from app.research_study_versions where study_id = $1 and version = 1', [demo.DEMO_NORTHWIND_STUDY_ID])).snapshot.title, 'Edited v1');
  const project = await one(client, 'select status, prototype_url from app.projects where id = $1', [demo.DEMO_PROJECT_ID]);
  assert.equal(project.status, 'stopped', 'a stopped demo project stays stopped');
  assert.equal(project.prototype_url, 'https://proto.example.com/demo/kora', 'a prototype URL the owner changed stays');
  // While the URL is still the seed's own page, a run with a new origin moves it there.
  await client.query(`update app.projects set prototype_url = $2 where id = $1`, [demo.DEMO_PROJECT_ID, PROTOTYPE]);
  await seedDemo(client, 'https://other.example.com/demo/kora');
  assert.equal((await one(client, 'select prototype_url from app.projects where id = $1', [demo.DEMO_PROJECT_ID])).prototype_url, 'https://other.example.com/demo/kora');
  const guest = await one(client, 'select is_active, role from app.admins where id = $1', [demo.DEMO_GUEST_ID]);
  assert.deepEqual([guest.is_active, guest.role], [false, 'viewer'], 'a deactivated guest stays deactivated');
  assert.ok(await one(client, 'select 1 from analytics.research_sessions where id = $1', [real]), 'participants outside the fixed ids survive');
  assert.equal((await one(client, 'select count(*)::int n from analytics.research_sessions')).n, 15);
  assert.equal((await one(client, 'select count(*)::int n from analytics.sessions')).n, 6);
});

test('the seed refuses rows that only share a demo id, link or email, and writes nothing', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const client = await database(t);
  const { seedDemo } = seed();
  const { rows: [{ id: owner }] } = await client.query(`insert into app.admins (email, password_hash, role) values ('owner@example.com', 'x', 'owner') returning id`);
  const counts = async () => (await one(client, `select (select count(*) from app.admins)::int a, (select count(*) from app.projects)::int p,
    (select count(*) from app.research_studies)::int s, (select count(*) from analytics.sessions)::int e`));

  const cases = [
    ['app.projects', `insert into app.projects (id, name, slug, created_by) values ($1, 'Real', 'real-study', '${owner}') returning id`, [demo.DEMO_PROJECT_ID]],
    ['app.projects', `insert into app.projects (name, slug, created_by) values ('Real', $1, '${owner}') returning id`, [demo.DEMO_PROJECT_SLUG]],
    ['app.research_studies', `insert into app.research_studies (id, title, created_by) values ($1, 'Real', '${owner}') returning id`, [demo.DEMO_KORA_STUDY_ID]],
    ['app.research_studies', `insert into app.research_studies (title, share_slug, created_by) values ('Real', $1, '${owner}') returning id`, [demo.DEMO_NORTHWIND_SLUG]],
    ['app.admins', `insert into app.admins (email, password_hash, role) values ($1, 'x', 'viewer') returning id`, [demo.GUEST_EMAIL]],
    // Both public identifiers, imported from another installation, on an account with a real role.
    ...['editor', 'owner'].map((role) => ['app.admins', `insert into app.admins (id, email, password_hash, role) values ($1, $2, 'imported', '${role}') returning id`, [demo.DEMO_GUEST_ID, demo.GUEST_EMAIL]]),
  ];
  for (const [table, statement, params] of cases) {
    const { id } = await one(client, statement, params);
    const before = await counts();
    const account = await client.query('select role, password_hash from app.admins where id = $1', [id]);
    await assert.rejects(seedDemo(client, PROTOTYPE), /was not made by the demo seed/, statement);
    assert.deepEqual(await counts(), before, `nothing written next to ${statement}`);
    assert.deepEqual((await client.query('select role, password_hash from app.admins where id = $1', [id])).rows, account.rows, 'the account keeps its role and password');
    await client.query(`delete from ${table} where id = $1`, [id]);
  }

  // A real session that happens to hold a fixed demo id, in a real project.
  const { rows: [{ id: project }] } = await client.query(`insert into app.projects (name, slug, created_by) values ('Real', 'real', $1) returning id`, [owner]);
  await client.query(`insert into analytics.sessions (id, project_id) values ('55555555-5555-4555-8555-555555555550', $1)`, [project]);
  const before = await counts();
  await assert.rejects(seedDemo(client, PROTOTYPE), /was not made by the demo seed/);
  assert.deepEqual(await counts(), before);
  assert.ok(await one(client, `select 1 from analytics.sessions where id = '55555555-5555-4555-8555-555555555550' and project_id = $1`, [project]));
});

test('the seed refuses a real session or participant that holds a fixed demo id in the demo itself', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const client = await database(t);
  const { seedDemo, DEMO_SESSION_IDS, NORTHWIND_SESSION_IDS } = seed();
  await seedDemo(client, PROTOTYPE);
  const counts = async () => one(client, `select (select count(*) from analytics.sessions)::int e, (select count(*) from analytics.research_sessions)::int r,
    (select count(*) from analytics.research_responses)::int a, (select count(*) from analytics.events)::int c`);

  // A real visitor's tracker session (it records consent) with a fixed id, in the demo project.
  const tracker = DEMO_SESSION_IDS[0];
  await client.query('delete from analytics.sessions where id = $1', [tracker]);
  await client.query(`insert into analytics.sessions (id, project_id, consented_at) values ($1, $2, now())`, [tracker, demo.DEMO_PROJECT_ID]);
  let before = await counts();
  await assert.rejects(seedDemo(client, PROTOTYPE), /was not made by the demo seed/);
  assert.deepEqual(await counts(), before, 'nothing deleted or written');
  assert.ok(await one(client, 'select 1 from analytics.sessions where id = $1 and consented_at is not null', [tracker]), 'the real session survives');
  await client.query('delete from analytics.sessions where id = $1', [tracker]);

  // A real participant (random token, so a hash the seed never derives) with a fixed id, in a demo study.
  const participant = NORTHWIND_SESSION_IDS[0];
  await client.query('delete from analytics.research_sessions where id = $1', [participant]);
  await client.query(`insert into analytics.research_sessions (id, study_id, version, token_hash, status) values ($1, $2, 1, 'real-token-hash', 'completed')`, [participant, demo.DEMO_NORTHWIND_STUDY_ID]);
  await client.query(`insert into analytics.research_responses (session_id, block_id, status, value) values ($1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3', 'completed', '{"text":"real"}'::jsonb)`, [participant]);
  before = await counts();
  await assert.rejects(seedDemo(client, PROTOTYPE), /was not made by the demo seed/);
  assert.deepEqual(await counts(), before, 'nothing deleted or written');
  assert.ok(await one(client, `select 1 from analytics.research_responses where session_id = $1 and value->>'text' = 'real'`, [participant]), 'the real answer survives');
});

test('a session without consent that only holds a demo id is not the seed\'s', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const client = await database(t);
  const { seedDemo, DEMO_SESSION_IDS } = seed();
  const { seededSessionDigest, SEEDED_TRACKER_SQL } = loadTs('../lib/demo-seed.ts');
  const { PgDialect } = createRequire(import.meta.url)('drizzle-orm/pg-core');
  const seeded = new PgDialect().sqlToQuery(SEEDED_TRACKER_SQL);
  const seededIds = async () => (await client.query(seeded.sql, seeded.params)).rows.map((row) => row.id).sort();
  await seedDemo(client, PROTOTYPE);
  assert.deepEqual(await seededIds(), [...DEMO_SESSION_IDS].sort());
  for (const id of DEMO_SESSION_IDS) {
    assert.equal((await one(client, 'select session_credential_digest d from analytics.sessions where id = $1', [id])).d, seededSessionDigest(id));
  }
  // The mark also locks the seeded rows: without a credential nobody appends to them.
  await assert.rejects(client.query('select analytics.require_session_possession($1, $2, null, false)', [demo.DEMO_PROJECT_ID, DEMO_SESSION_IDS[0]]), /session_credential_invalid/);

  // A legacy or imported real visit: a fixed id, the demo project and no consent (migration 0003
  // added consented_at without a backfill), with a browser's user agent and its own clicks.
  const legacy = DEMO_SESSION_IDS[1];
  await client.query('delete from analytics.sessions where id = $1', [legacy]);
  await client.query(`insert into analytics.sessions (id, project_id, started_at, user_agent, viewport_w, viewport_h) values ($1, $2, now() - interval '400 days', 'Mozilla/5.0 (real)', 390, 844)`, [legacy, demo.DEMO_PROJECT_ID]);
  await client.query(`insert into analytics.events (session_id, project_id, type, screen, x, y) values ($1, $2, 'click', 'pago', 0.5, 0.5)`, [legacy, demo.DEMO_PROJECT_ID]);
  assert.ok(!(await seededIds()).includes(legacy), 'the guest never reads it');
  const counts = async () => one(client, 'select (select count(*) from analytics.sessions)::int s, (select count(*) from analytics.events)::int e');
  const before = await counts();
  await assert.rejects(seedDemo(client, PROTOTYPE), /a session with a demo id already exists and was not made by the demo seed/);
  assert.deepEqual(await counts(), before, 'nothing deleted, events included');
  assert.ok(await one(client, `select 1 from analytics.events where session_id = $1 and screen = 'pago'`, [legacy]), 'the real clicks survive');

  // The same visit shaped like the old seed's rows except for one click is still not adopted.
  await client.query(`update analytics.sessions set user_agent = 'Demo Browser', success_kind = 'direct', total_time_ms = 240000, finished_at = started_at + interval '4 minutes' where id = $1`, [legacy]);
  await assert.rejects(seedDemo(client, PROTOTYPE), /was not made by the demo seed/);
  assert.deepEqual(await counts(), before);
  await client.query('delete from analytics.sessions where id = $1', [legacy]);

  // Rows an older seed wrote, before the digest mark: its exact statements. Only a row that
  // matches them field by field, with exactly its four clicks and nothing else, is replaced.
  const CLICKS = [[0.32, 0.28, 'hit'], [0.48, 0.41, 'hit'], [0.61, 0.55, 'miss'], [0.27, 0.62, 'stray']];
  const index = DEMO_SESSION_IDS.indexOf(legacy);
  const oldSeed = async (clicks = CLICKS) => {
    await client.query('delete from analytics.sessions where id = $1', [legacy]);
    await client.query(`insert into analytics.sessions (id, project_id, started_at, finished_at, total_time_ms, success, success_kind, viewport_w, viewport_h, user_agent, is_test)
      values ($1, $2, now() - ($3 || ' hours')::interval, now() - ($3 || ' hours')::interval + interval '4 minutes', 240000, true, 'direct', 390, 844, 'Demo Browser', false)`,
    [legacy, demo.DEMO_PROJECT_ID, String(index + 1)]);
    for (const [x, y, hit] of clicks) {
      await client.query(`insert into analytics.events (session_id, project_id, type, hit_type, x, y, screen, ts, meta)
        values ($1, $2, 'click', $3, $4, $5, 'menu', (select started_at + interval '1 minute' from analytics.sessions where id = $1), '{"frameW":390,"frameH":844}'::jsonb)`,
      [legacy, demo.DEMO_PROJECT_ID, hit, x + index * 0.01, y]);
    }
  };
  const nearMisses = [
    ['three of the four clicks', () => oldSeed(CLICKS.slice(1))],
    ['a fifth click', () => oldSeed([...CLICKS, CLICKS[0]])],
    ['one click moved', () => oldSeed([[0.9, 0.28, 'hit'], ...CLICKS.slice(1)])],
    ['one click classified differently', () => oldSeed([[0.32, 0.28, 'miss'], ...CLICKS.slice(1)])],
    ['one click on a hotspot', async () => { await oldSeed(); await client.query(`update analytics.events set hotspot_id = 'pay' where id = (select min(id) from analytics.events where session_id = $1)`, [legacy]); }],
    ['one click at another time', async () => { await oldSeed(); await client.query(`update analytics.events set ts = ts + interval '1 second' where id = (select min(id) from analytics.events where session_id = $1)`, [legacy]); }],
    ['a session field changed', async () => { await oldSeed(); await client.query(`update analytics.sessions set ingest_events = 4 where id = $1`, [legacy]); }],
    ['another duration', async () => { await oldSeed(); await client.query(`update analytics.sessions set finished_at = finished_at + interval '1 second' where id = $1`, [legacy]); }],
    ['mouse movement', async () => { await oldSeed(); await client.query(`insert into analytics.mousemove_grid (session_id, project_id, screen, grid_x, grid_y) values ($1, $2, 'menu', 1, 1)`, [legacy, demo.DEMO_PROJECT_ID]); }],
  ];
  for (const [what, arrange] of nearMisses) {
    await arrange();
    const kept = await counts();
    const events = (await client.query('select * from analytics.events where session_id = $1 order by id', [legacy])).rows;
    await assert.rejects(seedDemo(client, PROTOTYPE), /a session with a demo id already exists and was not made by the demo seed/, what);
    assert.deepEqual(await counts(), kept, `${what}: nothing deleted`);
    assert.deepEqual((await client.query('select * from analytics.events where session_id = $1 order by id', [legacy])).rows, events, `${what}: its events are kept`);
  }

  // The exact old row is hidden from the guest until a run replaces it with a marked one.
  await oldSeed();
  assert.ok(!(await seededIds()).includes(legacy));
  await seedDemo(client, PROTOTYPE);
  assert.deepEqual(await seededIds(), [...DEMO_SESSION_IDS].sort(), 'replaced by a marked row');
  assert.equal((await one(client, 'select count(*)::int n from analytics.events where session_id = $1', [legacy])).n, 4);
});

test('the seed compares old rows across every table that belongs to a tracker session', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const client = await database(t);
  const { SESSION_CHILDREN } = seed();
  const { rows } = await client.query(`select distinct c.conrelid::regclass::text as child from pg_constraint c
    where c.contype = 'f' and c.confrelid = 'analytics.sessions'::regclass order by 1`);
  assert.deepEqual(rows.map((row) => row.child).sort(), [...SESSION_CHILDREN].sort(), 'a new child table must join the exact comparison');
});

test('changes under marked parents survive reseeding and are excluded from guest results', { skip: !adminUrl }, async (t) => {
  const client = await database(t);
  const { seedDemo, DEMO_SESSION_IDS, NORTHWIND_SESSION_IDS } = seed();
  await seedDemo(client, PROTOTYPE);
  const tracker = DEMO_SESSION_IDS[0], participant = NORTHWIND_SESSION_IDS[0];
  await client.query("insert into analytics.events (session_id, project_id, type, screen) values ($1,$2,'click','additional screen')", [tracker, demo.DEMO_PROJECT_ID]);
  await client.query("update analytics.research_responses set value='{}' where session_id=$1", [participant]);
  const snapshot = async () => (await client.query(`select
    (select jsonb_agg(e order by id) from analytics.events e where session_id=$1) as events,
    (select jsonb_agg(r order by block_id) from analytics.research_responses r where session_id=$2) as answers`, [tracker, participant])).rows;
  const before = await snapshot();
  await seedDemo(client, PROTOTYPE);
  assert.deepEqual(await snapshot(), before);
  const { SEEDED_TRACKER_SQL, SEEDED_PARTICIPANT_SQL } = loadTs('../lib/demo-seed.ts');
  const { PgDialect } = createRequire(import.meta.url)('drizzle-orm/pg-core');
  for (const [predicate, id] of [[SEEDED_TRACKER_SQL, tracker], [SEEDED_PARTICIPANT_SQL, participant]]) {
    const query = new PgDialect().sqlToQuery(predicate);
    const { rows } = await client.query(query.sql, query.params);
    assert.ok(rows.length > 0);
    assert.ok(!rows.some((row) => row.id === id));
  }
});

test('only the seed\'s own mark proves a demo row is the seed\'s; public fields never do', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const client = await database(t);
  const { seedDemo } = seed();
  const { seedMark } = loadTs('../lib/demo-seed.ts');
  const counts = async () => one(client, `select (select count(*) from app.admins)::int a, (select count(*) from app.projects)::int p,
    (select count(*) from app.research_studies)::int s, (select count(*) from analytics.sessions)::int e, (select count(*) from app.research_reports)::int r`);

  // An account imported from another installation with every public field the seed would write.
  await client.query(`insert into app.admins (id, email, password_hash, role) values ($1, $2, 'imported', 'viewer')`, [demo.DEMO_GUEST_ID, demo.GUEST_EMAIL]);
  // And a project that matches the seed's id, slug and creator.
  await client.query(`insert into app.projects (id, name, slug, created_by, participant_count) values ($1, 'Imported', $2, $3, 41)`, [demo.DEMO_PROJECT_ID, demo.DEMO_PROJECT_SLUG, demo.DEMO_GUEST_ID]);
  let before = await counts();
  await assert.rejects(seedDemo(client, PROTOTYPE), /without the demo seed's mark[\s\S]*DEMO_SEED_ADOPT=1/);
  assert.deepEqual(await counts(), before, 'nothing written');
  assert.equal((await one(client, 'select participant_count n from app.projects where id = $1', [demo.DEMO_PROJECT_ID])).n, 41, 'the counter is not recalculated');

  // A mark copied from another row, or any mark that is not the seed's digest of this row, is refused even when adopting.
  for (const mark of [seedMark('admins', demo.DEMO_PROJECT_ID), 'forged']) {
    await client.query('update app.admins set demo_seed_mark = $2 where id = $1', [demo.DEMO_GUEST_ID, mark]);
    await assert.rejects(seedDemo(client, PROTOTYPE, { adopt: true }), /an account with the demo id or email already exists and was not made by the demo seed/);
    assert.deepEqual(await counts(), before);
  }
  await client.query('delete from app.projects where id = $1', [demo.DEMO_PROJECT_ID]);
  await client.query('delete from app.admins where id = $1', [demo.DEMO_GUEST_ID]);

  // A fresh seed marks everything it makes, and the counter is what the insert trigger counted.
  await seedDemo(client, PROTOTYPE);
  for (const [table, key, id] of [['admins', 'id', demo.DEMO_GUEST_ID], ['projects', 'id', demo.DEMO_PROJECT_ID],
    ['research_studies', 'id', demo.DEMO_NORTHWIND_STUDY_ID], ['research_studies', 'id', demo.DEMO_KORA_STUDY_ID], ['research_reports', 'study_id', demo.DEMO_NORTHWIND_STUDY_ID]]) {
    assert.equal((await one(client, `select demo_seed_mark m from app.${table} where ${key} = $1`, [id])).m, seedMark(table, id), `${table} ${id}`);
  }
  assert.equal((await one(client, 'select participant_count n from app.projects where id = $1', [demo.DEMO_PROJECT_ID])).n, 6);

  // A later run leaves the counter alone: real visits counted by the app stay counted.
  await client.query('update app.projects set participant_count = 42 where id = $1', [demo.DEMO_PROJECT_ID]);
  await seedDemo(client, PROTOTYPE);
  assert.equal((await one(client, 'select participant_count n from app.projects where id = $1', [demo.DEMO_PROJECT_ID])).n, 42);

  // Rows an older seed wrote have no mark: the seed stops until the owner vouches for them.
  for (const [table, key] of [['admins', 'id'], ['projects', 'id'], ['research_studies', 'id'], ['research_reports', 'study_id']]) {
    await client.query(`update app.${table} set demo_seed_mark = null where ${key} = any($1::uuid[])`,
      [[demo.DEMO_GUEST_ID, demo.DEMO_PROJECT_ID, demo.DEMO_NORTHWIND_STUDY_ID, demo.DEMO_KORA_STUDY_ID]]);
  }
  before = await counts();
  await assert.rejects(seedDemo(client, PROTOTYPE), /without the demo seed's mark/);
  assert.equal((await one(client, 'select count(*)::int n from app.admins where demo_seed_mark is not null')).n, 0, 'no mark written without adopt');
  await seedDemo(client, PROTOTYPE, { adopt: true });
  assert.deepEqual(await counts(), before);
  assert.equal((await one(client, 'select demo_seed_mark m from app.research_reports where study_id = $1', [demo.DEMO_NORTHWIND_STUDY_ID])).m, seedMark('research_reports', demo.DEMO_NORTHWIND_STUDY_ID));
  await seedDemo(client, PROTOTYPE);

  // Adopting never vouches for an unmarked row that differs from what the old seed wrote.
  await client.query('update app.admins set demo_seed_mark = null, role = $2 where id = $1', [demo.DEMO_GUEST_ID, 'owner']);
  await assert.rejects(seedDemo(client, PROTOTYPE, { adopt: true }), /was not made by the demo seed/);
  assert.equal((await one(client, 'select demo_seed_mark m from app.admins where id = $1', [demo.DEMO_GUEST_ID])).m, null);
  // Another owner first: the database keeps at least one.
  await client.query(`insert into app.admins (email, password_hash, role) values ('owner@example.com', 'x', 'owner')`);
  await client.query('update app.admins set role = $2 where id = $1', [demo.DEMO_GUEST_ID, 'viewer']);
  await seedDemo(client, PROTOTYPE, { adopt: true });

  // Adoption compares every field the old seed wrote: a project or study with the seed's id, slug
  // and creator but another name or title is refused.
  const unmark = (table, key, id) => client.query(`update app.${table} set demo_seed_mark = null where ${key} = $1`, [id]);
  await unmark('projects', 'id', demo.DEMO_PROJECT_ID);
  await client.query(`update app.projects set name = 'Imported' where id = $1`, [demo.DEMO_PROJECT_ID]);
  await assert.rejects(seedDemo(client, PROTOTYPE, { adopt: true }), /a project with the demo id or slug already exists and was not made by the demo seed/);
  await client.query(`update app.projects set name = 'Kora Cafe', demo_seed_mark = $2 where id = $1`, [demo.DEMO_PROJECT_ID, seedMark('projects', demo.DEMO_PROJECT_ID)]);
  await unmark('research_studies', 'id', demo.DEMO_KORA_STUDY_ID);
  await client.query(`update app.research_studies set title = 'Imported' where id = $1`, [demo.DEMO_KORA_STUDY_ID]);
  await assert.rejects(seedDemo(client, PROTOTYPE, { adopt: true }), /a study with a demo id or link already exists and was not made by the demo seed/);
  await client.query(`update app.research_studies set title = 'Kora: pagar un pedido', demo_seed_mark = $2 where id = $1`, [demo.DEMO_KORA_STUDY_ID, seedMark('research_studies', demo.DEMO_KORA_STUDY_ID)]);

  // The report at the demo study is checked whatever its token: another link is refused, a revoked
  // one (no token) is the old seed's only when the owner vouches for it.
  await unmark('research_reports', 'study_id', demo.DEMO_NORTHWIND_STUDY_ID);
  await client.query(`update app.research_reports set token = 'another-token' where study_id = $1`, [demo.DEMO_NORTHWIND_STUDY_ID]);
  await assert.rejects(seedDemo(client, PROTOTYPE, { adopt: true }), /a report with the demo link or for the demo study already exists and was not made by the demo seed/);
  await client.query(`update app.research_reports set token = null where study_id = $1`, [demo.DEMO_NORTHWIND_STUDY_ID]);
  await assert.rejects(seedDemo(client, PROTOTYPE), /without the demo seed's mark/);
  await seedDemo(client, PROTOTYPE, { adopt: true });
  assert.deepEqual(await one(client, 'select token, demo_seed_mark m from app.research_reports where study_id = $1', [demo.DEMO_NORTHWIND_STUDY_ID]),
    { token: null, m: seedMark('research_reports', demo.DEMO_NORTHWIND_STUDY_ID) }, 'adopted, and still revoked');
});
