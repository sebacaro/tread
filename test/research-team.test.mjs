import { ddlMigrationFiles } from './migration-files.mjs';
// Roles, folders and tokens against a real Postgres. Skipped unless RESEARCH_TEST_PG_URL is set;
// like research-db.test.mjs it creates its own database and drops only that one.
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

test('roles, folders and tokens against Postgres', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const name = `research_team_${randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: adminUrl });
  await root.connect();
  await root.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  let proxy;
  t.after(async () => {
    await proxy?.close();
    await client.end();
    await root.query(`drop database ${name} with (force)`);
    await root.end();
  });
  await client.connect();
  const directory = new URL('../db/migrations/', import.meta.url);
  const migrations = ddlMigrationFiles(directory);
  const apply = async (files) => { for (const file of files) await client.query(readFileSync(new URL(file, directory), 'utf8')); };
  const rows = async (query, values) => (await client.query(query, values)).rows;

  // A database from before roles (migrations up to 0014), with accounts and a study.
  await apply(migrations.filter((file) => file < '0015'));
  const add = async (email, role, active = true) => (await rows(
    `insert into app.admins(email, password_hash, role, is_active) values ($1, 'x', $2, $3) returning id`, [email, role, active]))[0].id;
  const boss = await add('boss@example.test', 'owner');
  const member = await add('member@example.test', 'member');
  const gone = await add('gone@example.test', 'member', false);
  const [{ id: oldStudy }] = await rows(`insert into app.research_studies(title, created_by) values ('Antiguo', $1) returning id`, [member]);
  await apply(migrations.filter((file) => file >= '0015'));

  const roles = async () => Object.fromEntries((await rows('select email, role from app.admins')).map((row) => [row.email.split('@')[0], row.role]));
  assert.deepEqual(await roles(), { boss: 'owner', member: 'editor', gone: 'member' });
  assert.equal((await rows('select folder_id from app.research_studies where id = $1', [oldStudy]))[0].folder_id, null);

  proxy = await startProxy(url.href, 0, { accept: 'postgres://user:pw@db.localtest.invalid/db' });
  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const globals = { crypto: globalThis.crypto, AbortSignal, setTimeout, URLSearchParams, Headers };
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon('postgres://user:pw@db.localtest.invalid/db'), { schema });
  const logic = loadTs('../lib/research/logic.ts', {}, globals);
  const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
  const errors = loadTs('../lib/research/errors.ts');
  const shared = { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/research/blocks': blocks, '@/lib/research/logic': logic, '@/lib/research/errors': errors };
  const images = loadTs('../lib/research/images.ts', shared, globals);
  const service = loadTs('../lib/research/service.ts', { '@/lib/ratelimit': { researchStudyRatelimit: { limit: async () => ({ success: true }) } }, ...shared, '@/lib/research/images': images }, globals);
  const results = loadTs('../lib/research/results.ts', shared, globals);
  const folders = loadTs('../lib/research/folders.ts', shared, globals);
  const readApi = loadTs('../lib/research/read-api.ts', { ...shared, '@/lib/research/results': results }, globals);
  const tokens = loadTs('../lib/api-tokens.ts', shared, globals);
  const status = (code) => (error) => error.status === code;

  await t.test('there is always an active owner', async () => {
    await client.query(`update app.admins set role = 'viewer' where id = $1`, [member]);
    for (const change of [`set role = 'editor'`, `set is_active = false`]) {
      await assert.rejects(client.query(`update app.admins ${change} where id = $1`, [boss]), /last_owner/);
    }
    await assert.rejects(client.query('delete from app.admins where id = $1', [boss]), /last_owner/);
    // Two owners demoting each other at the same time: one of the two has to lose.
    for (let round = 0; round < 10; round++) {
      await client.query(`update app.admins set role = 'owner' where id in ($1, $2)`, [boss, member]);
      const outcomes = await Promise.allSettled([
        db.execute(require('drizzle-orm').sql`update app.admins set role = 'viewer' where id = ${boss}::uuid`),
        db.execute(require('drizzle-orm').sql`update app.admins set role = 'viewer' where id = ${member}::uuid`),
      ]);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal((await rows(`select count(*)::int as n from app.admins where role = 'owner' and is_active`))[0].n, 1);
    }
    await client.query(`update app.admins set role = 'owner' where id = $1`, [boss]);
    await client.query(`update app.admins set role = 'viewer' where id = $1`, [member]);
    await client.query(`update app.admins set is_active = true, role = 'editor' where id = $1`, [gone]);
  });

  await t.test('the database keeps the accounts the previous code writes and refuses unknown roles', async () => {
    await add('window@example.test', 'member');
    await assert.rejects(add('other@example.test', 'admin'), /admins_role_check/);
  });

  await t.test('folders organise studies and never take them along', async () => {
    const folder = await folders.createFolder('Checkout', boss);
    await assert.rejects(folders.createFolder('  CHECKOUT ', boss), status(409));
    const other = await folders.createFolder('Onboarding', boss);
    await assert.rejects(folders.renameFolder(other.id, 'checkout'), status(409));
    assert.equal((await folders.renameFolder(other.id, 'Alta')).name, 'Alta');
    assert.deepEqual(plain(await folders.listFolders()).map((item) => item.name), ['Alta', 'Checkout']);

    const before = (await service.getStudy(oldStudy));
    await folders.moveStudy(oldStudy, folder.id);
    const moved = await service.getStudy(oldStudy);
    assert.equal(moved.folderId, folder.id);
    assert.equal(moved.revision, before.revision);
    assert.equal(moved.updatedAt.getTime(), before.updatedAt.getTime());
    const copy = await service.duplicateStudy(oldStudy, boss);
    assert.equal(copy.folderId, folder.id);
    await folders.moveStudy(oldStudy, other.id);
    await folders.moveStudy(oldStudy, null);
    await assert.rejects(folders.moveStudy(oldStudy, boss), status(404));
    await assert.rejects(folders.moveStudy(boss, folder.id), status(404));

    await folders.moveStudy(oldStudy, folder.id);
    await folders.deleteFolder(folder.id);
    assert.equal((await rows('select count(*)::int as n from app.research_studies'))[0].n, 2);
    assert.equal((await service.getStudy(oldStudy)).folderId, null);
    assert.equal((await service.getStudy(copy.id)).folderId, null);
    await assert.rejects(folders.deleteFolder(folder.id), status(404));
    await assert.rejects(folders.renameFolder(folder.id, 'x'), status(404));
  });

  await t.test('a token is stored as a hash, follows its creator down and can be revoked', async () => {
    await client.query(`update app.admins set role = 'editor' where id = $1`, [gone]);
    const editor = { id: gone, role: 'editor' };
    const { id, token } = await tokens.createToken(editor, 'asistente');
    assert.match(token, /^trd_[A-Za-z0-9_-]{43}$/);
    const [stored] = await rows('select * from app.api_tokens where id = $1', [id]);
    assert.ok(!JSON.stringify(stored).includes(token.slice(4)), 'the value is not stored');
    assert.match(stored.token_hash, /^[0-9a-f]{64}$/);
    assert.equal((await tokens.findToken(token)).role, 'editor');
    assert.equal(await tokens.findToken(`trd_${'a'.repeat(43)}`), null);

    // Never more than the creator has now, nor more than they had when making it.
    await client.query(`update app.admins set role = 'viewer' where id = $1`, [gone]);
    assert.equal((await tokens.findToken(token)).role, 'viewer');
    await client.query(`update app.admins set role = 'owner' where id = $1`, [gone]);
    assert.equal((await tokens.findToken(token)).role, 'editor');
    await client.query(`update app.admins set is_active = false, role = 'editor' where id = $1`, [gone]);
    assert.equal(await tokens.findToken(token), null);
    await client.query(`update app.admins set is_active = true where id = $1`, [gone]);

    // Somebody else's token is out of reach, except for an owner.
    assert.equal(await tokens.revokeToken(id, { id: member, role: 'viewer' }), false);
    assert.equal((await tokens.listTokens({ id: member, role: 'viewer' })).length, 0);
    assert.equal((await tokens.listTokens({ id: boss, role: 'owner' })).length, 1);
    assert.equal(await tokens.revokeToken(id, { id: boss, role: 'owner' }), true);
    assert.equal(await tokens.findToken(token), null);
    assert.equal((await tokens.listTokens(editor)).length, 0);

    // Removing somebody ends every token; there is a limit per person, also under concurrency.
    const made = await Promise.all(Array.from({ length: tokens.MAX_TOKENS + 3 }, (_, n) => tokens.createToken(editor, `t${n}`)));
    assert.equal(made.filter(Boolean).length, tokens.MAX_TOKENS);
    await tokens.revokeTokensOf(gone);
    assert.equal(await tokens.findToken(made.find(Boolean).token), null);
  });

  await t.test('the read API: token, rate limit per token and the same numbers as the screen', async () => {
    const limited = [];
    let allowed = true;
    const limiter = { limit: async (key) => { limited.push(key); return { success: allowed }; } };
    let session = null;
    const stubs = {
      ...shared, '@/auth': { auth: async () => session }, '@/lib/api-tokens': tokens,
      '@/lib/ratelimit': { researchRatelimit: limiter, researchApiRatelimit: limiter },
      '@/lib/research/service': service, '@/lib/research/results': results, '@/lib/research/folders': folders, '@/lib/research/read-api': readApi,
    };
    const http = loadTs('../lib/research/http.ts', stubs, { process: { env: { KV_REST_API_URL: 'x' } } });
    const route = (path) => loadTs(`../app/api/research/${path}/route.ts`, { ...stubs, '@/lib/research/http': http }, globals);

    const study = await service.createStudy({ title: 'Encuesta MCP', template: 'survey', createdBy: boss });
    await service.publishStudy(study.id, 0, boss).catch(async (error) => {
      throw new Error(JSON.stringify(error.details));
    });
    const started = await service.startSession(study.shareSlug, { isTest: false, userAgent: 'Mozilla/5.0', viewportW: 1200 });
    const block = started.study.blocks.find((item) => item.type === 'open_question');
    const first = started.study.blocks.find((item) => !['welcome', 'thank_you'].includes(item.type));

    const { token } = await tokens.createToken({ id: member, role: 'viewer' }, 'lector');
    const get = (path, query = '', headers = { Authorization: `Bearer ${token}` }) => route(path)
      .GET(new Request(`https://app.test/x${query}`, { headers }), { params: Promise.resolve({ id: study.id }) });

    const found = await (await get('studies', '?q=mcp')).json();
    assert.deepEqual(found.items.map((item) => [item.title, item.status]), [['Encuesta MCP', 'live']]);
    assert.ok(limited.includes(`token:${(await tokens.findToken(token)).tokenId}`), 'limited per token');
    const summary = await (await get('studies/[id]/results')).json();
    assert.equal(summary.started, 1);
    assert.ok(summary.blocks.some((item) => item.blockId === first.id));
    const detail = await (await get('studies/[id]/results', `?view=block&blockId=${first.id}`)).json();
    assert.equal(detail.blockId, first.id);
    const page = await (await get('studies/[id]/results', '?view=responses&raw=1')).json();
    assert.equal(page.total, 1);
    assert.equal(page.next_cursor, null);
    assert.ok(!JSON.stringify(page).includes('token'), 'no session credential in the answers');
    assert.equal((await get('studies/[id]/results', `?view=paths&blockId=${(block ?? first).id}`)).status, 422);
    assert.equal((await get('studies/[id]/results', `?view=block&blockId=${boss}`)).status, 404);
    assert.equal((await get('studies/[id]/results', '?view=nope')).status, 400);
    const csv = await get('studies/[id]/export', '?format=csv');
    assert.equal(csv.status, 200);
    assert.match(await csv.text(), /participante/);
    assert.ok((await rows('select last_used_at from app.api_tokens where last_used_at is not null')).length);

    assert.equal((await get('studies', '', { Authorization: 'Bearer nope' })).status, 401);
    assert.equal((await get('studies', '', { Authorization: `Basic ${token}` })).status, 401);
    // A bad token is not rescued by a session.
    session = { user: { id: boss, role: 'owner' } };
    assert.equal((await get('studies', '', { Authorization: 'Bearer nope' })).status, 401);
    session = null;
    allowed = false;
    assert.equal((await get('studies')).status, 429);
    allowed = true;
    await tokens.revokeTokensOf(member);
    assert.equal((await get('studies')).status, 401);
  });

  await t.test('a guest token keeps the guest scope and ends with the demo', async () => {
    const demo = loadTs('../lib/demo.ts');
    const on = { process: { env: { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true', KV_REST_API_URL: 'x' } } };
    const guestTokens = loadTs('../lib/api-tokens.ts', shared, { ...globals, ...on });
    const guest = (await rows(`insert into app.admins(id, email, password_hash, role) values ($1, $2, '', 'viewer') returning id`, [demo.DEMO_GUEST_ID, demo.GUEST_EMAIL]))[0].id;
    // A token made before the guest rules existed, or by any other path, is still judged as the guest.
    await client.query(`insert into app.api_tokens(admin_id, name, role, token_hash) values ($1, 'old', 'owner', encode(sha256($2::bytea), 'hex'))`, [guest, `trd_${'g'.repeat(43)}`]);
    const token = `trd_${'g'.repeat(43)}`;
    assert.equal(await tokens.findToken(token), null, 'demo off: no guest');
    const { tokenId, ...found } = plain(await guestTokens.findToken(token));
    assert.ok(tokenId);
    assert.deepEqual(found, { id: guest, role: 'viewer', guest: true }, 'never the stored owner role');
    await client.query(`update app.admins set role = 'editor' where id = $1`, [guest]);
    assert.equal(await guestTokens.findToken(token), null, 'a guest promoted by hand is no longer the guest');
    await client.query(`update app.admins set role = 'viewer' where id = $1`, [guest]);

    const limiter = { limit: async () => ({ success: true }) };
    const stubs = {
      ...shared, '@/auth': { auth: async () => null }, '@/lib/api-tokens': guestTokens,
      '@/lib/ratelimit': { researchRatelimit: limiter, researchApiRatelimit: limiter },
      '@/lib/research/service': service, '@/lib/research/results': results, '@/lib/research/folders': folders, '@/lib/research/read-api': readApi,
    };
    const http = loadTs('../lib/research/http.ts', stubs, { ...globals, ...on });
    const route = (path) => loadTs(`../app/api/research/${path}/route.ts`, { ...stubs, '@/lib/research/http': http }, { ...globals, ...on });
    const real = await service.createStudy({ title: 'Real MCP', template: 'survey', createdBy: boss });
    const get = (path, id) => route(path).GET(new Request('https://app.test/x', { headers: { Authorization: `Bearer ${token}` } }), { params: Promise.resolve({ id }) });
    const listed = await (await get('studies')).json();
    assert.ok(!listed.items.some((item) => item.id === real.id), 'the list holds only demo studies');
    assert.equal((await get('studies/[id]/results', real.id)).status, 404);
    assert.equal((await get('studies/[id]/export', real.id)).status, 404);
    // The guest's reads write nothing, not even the token's last use; the member's token above
    // did get its last use written.
    assert.equal((await get('studies')).status, 200);
    assert.deepEqual((await rows('select last_used_at from app.api_tokens where id = $1', [tokenId])).map((row) => row.last_used_at), [null]);
  });
});
