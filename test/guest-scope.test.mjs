// The demo guest reads the seeded demo rows and nothing else, and its requests write nothing.
// Handlers and pages run with their real code (as in roles.test.mjs) over a database that trips
// on first use; a refusal must come before any read.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const root = new URL('../', import.meta.url);
const require = createRequire(new URL('package.json', root));
const demo = loadTs('../lib/demo.ts');
const OTHER = '99999999-9999-4999-8999-999999999999';
const GUEST = { user: { id: demo.DEMO_GUEST_ID, email: demo.GUEST_EMAIL, role: 'viewer' } };
const VIEWER = { user: { id: OTHER, email: 'reader@example.com', role: 'viewer' } };

// real: '@/components/...' modules loaded with their own code instead of a stub; 'server' loads
// every component that is not a client component.
function load(path, session, overrides = {}, env = {}, { real = [] } = {}) {
  const component = (name) => {
    if (real !== 'server') return real.includes(name);
    const found = [`${name.slice(2)}.tsx`, `${name.slice(2)}.ts`].map((file) => new URL(file, root)).find((file) => existsSync(file));
    return Boolean(found) && !/^\s*['"]use client['"]/.test(readFileSync(found, 'utf8'));
  };
  const touched = [];
  const trip = (name) => new Proxy({}, { get: (_, key) => { if (key === 'then') return undefined; touched.push(`${name}.${String(key)}`); throw new Error('tripwire'); } });
  const stubs = {
    '@/auth': { auth: async () => session, signOut: async () => {} },
    '@/lib/db': { db: trip('db') },
    '@/lib/ratelimit': new Proxy({}, { get: () => ({ limit: async () => ({ success: true }) }) }),
    'next/server': { connection: async () => {}, NextResponse: { json: (...args) => Response.json(...args) } },
    'next/headers': { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) },
    'next/navigation': {
      redirect: (url) => { throw new Error(`redirect:${url}`); },
      notFound: () => { throw new Error('notFound'); },
      useRouter: () => ({}),
    },
    ...overrides,
  };
  const cache = new Map();
  function run(url) {
    if (cache.has(url.href)) return cache.get(url.href).exports;
    const loaded = { exports: {} };
    cache.set(url.href, loaded);
    const { outputText } = ts.transpileModule(readFileSync(url, 'utf8'), {
      fileName: url.pathname,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    });
    runInNewContext(outputText, {
      module: loaded, exports: loaded.exports, process: { env }, console: { log() {}, error() {}, warn() {} },
      Error, Buffer, Date, URL, URLSearchParams, Request, Response, Headers, FormData, File, Blob,
      ReadableStream, TextEncoder, TextDecoder, AbortSignal, setTimeout, Intl, crypto: globalThis.crypto,
      fetch: async () => { touched.push('fetch'); throw new Error('tripwire'); },
      require: (name) => {
        if (Object.hasOwn(stubs, name)) return stubs[name];
        if ((name.startsWith('@/components/') && !component(name)) || name.startsWith('./')) return new Proxy({}, { get: (_, key) => key === '__esModule' ? true : () => null });
        if (name.startsWith('@/')) {
          const base = name.slice(2);
          const found = [`${base}.ts`, `${base}.tsx`].map((file) => new URL(file, root)).find((file) => existsSync(file));
          assert.ok(found, `unknown module ${name}`);
          return run(found);
        }
        return require(name);
      },
    });
    return loaded.exports;
  }
  return { api: run(new URL(path.split('/').map(encodeURIComponent).join('/'), root)), touched };
}

/**
 * Renders a server component tree the way the server does for its data: every async function
 * component is awaited, children included. Client components are never called (they are stubs
 * or run in the browser), so only server-side reads and writes happen.
 */
async function renderTree(node) {
  if (Array.isArray(node)) { for (const child of node) await renderTree(child); return; }
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'function' && node.type.constructor.name === 'AsyncFunction') return renderTree(await node.type(node.props));
  if (node.props && typeof node.props.children !== 'function') await renderTree(node.props.children);
}

// Values made inside the vm realm compare by structure only once copied out of it.
const plain = (value) => JSON.parse(JSON.stringify(value));
const get = (url = 'https://app.test/x') => new Request(url, { headers: { Origin: 'https://app.test' } });
const P = 'app/api/projects/[id]';
const R = 'app/api/research/studies/[id]';

// Every dashboard read that names one project or one study.
const PROJECT_ROUTES = [`${P}/route.ts`, `${P}/attention/route.ts`, `${P}/heatmap-background/route.ts`, `${P}/flow/route.ts`,
  `${P}/metrics/route.ts`, `${P}/sessions/[sid]/replay/route.ts`, `${P}/sessions/[sid]/replay/chunks/[seq]/route.ts`,
  `${P}/sessions/[sid]/tasks/route.ts`, `${P}/tasks/route.ts`];
const STUDY_ROUTES = [`${R}/export/route.ts`, `${R}/results/route.ts`];

async function call(file, session, id) {
  const { api, touched } = load(file, session);
  const query = file.startsWith(P) ? 'https://app.test/x?screen=home&version=0' : 'https://app.test/x';
  const response = await api.GET(get(query), { params: Promise.resolve({ id, sid: OTHER, seq: '0' }) }).catch(() => null);
  return { status: response?.status ?? 500, touched };
}

for (const file of [...PROJECT_ROUTES, ...STUDY_ROUTES]) {
  test(`guest GET ${file} answers 404 outside the demo before reading anything`, async () => {
    const outside = await call(file, GUEST, OTHER);
    assert.equal(outside.status, 404);
    assert.deepEqual(outside.touched, [], 'the guest reached data outside the demo');
    const inside = await call(file, GUEST, PROJECT_ROUTES.includes(file) ? demo.DEMO_PROJECT_ID : demo.DEMO_NORTHWIND_STUDY_ID);
    if (file.endsWith('/sessions/[sid]/tasks/route.ts') || file.includes('/chunks/[seq]/')) {
      assert.equal(inside.status, 404, 'the seed contains no session tasks or replay chunks');
      assert.deepEqual(inside.touched, []);
    } else assert.ok(inside.touched.length > 0 || inside.status !== 404, 'the demo itself stays readable');
    const viewer = await call(file, VIEWER, OTHER);
    assert.ok(viewer.touched.length > 0, 'other readers keep their access');
  });
}

const D = 'app/(dashboard)';
const PAGES = {
  [`${D}/projects/[id]/page.tsx`]: 'project', [`${D}/projects/[id]/sessions/[sid]/page.tsx`]: 'project',
  [`${D}/research/[id]/page.tsx`]: 'study', [`${D}/research/[id]/report/preview/page.tsx`]: 'study',
  [`${D}/research/[id]/results/page.tsx`]: 'study', [`${D}/research/[id]/results/[sid]/page.tsx`]: 'study',
};

test('guest pages of one project or study are a 404 outside the demo', async () => {
  for (const [file, kind] of Object.entries(PAGES)) {
    const render = async (session, id) => {
      const { api, touched } = load(file, session);
      const error = await api.default({ params: Promise.resolve({ id, sid: OTHER }), searchParams: Promise.resolve({}) }).then(() => null, (cause) => cause);
      return { error: error?.message, touched };
    };
    const outside = await render(GUEST, OTHER);
    assert.equal(outside.error, 'notFound', file);
    assert.deepEqual(outside.touched, [], `${file} read data for the guest`);
    const inside = await render(GUEST, kind === 'project' ? demo.DEMO_PROJECT_ID : demo.DEMO_KORA_STUDY_ID);
    assert.ok(inside.touched.length > 0, `${file} refused the demo itself`);
  }
});

test('lists give the guest the demo ids and everybody else every row', async () => {
  const seen = [];
  const record = (name, value = []) => async (...args) => { seen.push([name, args[0] ?? null]); return value; };
  const overrides = {
    '@/lib/projects': { listProjectsWithOwner: record('projects') },
    '@/lib/research/service': { listStudies: record('studies'), getStudyData: record('data', null), ResearchError: Error },
    '@/lib/research/folders': { listFolders: record('folders') },
  };
  const surfaces = [
    ['app/api/projects/route.ts', (api) => api.GET()],
    ['app/api/research/studies/route.ts', (api) => api.GET(new Request('https://app.test/x'))],
    [`${D}/page.tsx`, (api) => api.default()],
    [`${D}/research/page.tsx`, (api) => api.default({ searchParams: Promise.resolve({}) })],
    [`${D}/research/compare/page.tsx`, (api) => api.default({ searchParams: Promise.resolve({}) })],
  ];
  for (const [file, invoke] of surfaces) {
    for (const [session, expected] of [[GUEST, demo], [VIEWER, null]]) {
      seen.length = 0;
      const { api, touched } = load(file, session, overrides);
      await invoke(api);
      assert.deepEqual(touched, [], file);
      for (const [name, scope] of seen) {
        if (name === 'folders') assert.ok(!expected, `${file} listed folders for the guest`);
        else if (name === 'projects') assert.deepEqual(plain(scope), expected ? [...demo.DEMO_PROJECT_IDS] : null, file);
        else if (name === 'studies') assert.deepEqual(plain(scope), expected ? [...demo.DEMO_STUDY_IDS] : null, file);
      }
      assert.ok(seen.some(([name]) => name === 'projects' || name === 'studies'), `${file} listed nothing`);
    }
  }
});

test('guest reads never write: metrics and the flow skip their lazy updates', async () => {
  for (const [session, writes] of [[GUEST, false], [{ user: { ...VIEWER.user, role: 'editor' } }, true]]) {
    let metrics, flow;
    const metricsApi = load(`${P}/metrics/route.ts`, session, { '@/lib/metrics': { getProjectMetrics: async (...args) => { metrics = args; return {}; } } }).api;
    assert.equal((await metricsApi.GET(get(), { params: Promise.resolve({ id: demo.DEMO_PROJECT_ID }) })).status, 200);
    assert.deepEqual(plain(metrics.at(-1)), { reconcile: writes, seeded: !writes });
    const flowApi = load(`${P}/flow/route.ts`, session, { '@/lib/task-steps': { computeFlow: async (...args) => { flow = args; return {}; } } }).api;
    assert.equal((await flowApi.GET(get(), { params: Promise.resolve({ id: demo.DEMO_PROJECT_ID }) })).status, 200);
    assert.deepEqual(plain(flow), [demo.DEMO_PROJECT_ID, { persist: writes, seeded: !writes }]);
  }
});

test('the project page a guest opens writes nothing, KPI cards included', async () => {
  const project = { id: demo.DEMO_PROJECT_ID, name: 'Demo', studyType: 'task', taskProtocol: null, replayBytesUsed: 0, replayStorageCapMb: 100,
    replayEnabled: false, status: 'active', prototypeUrl: 'https://proto.example.com/' };
  for (const [session, writes] of [[GUEST, false], [{ user: { ...VIEWER.user, role: 'editor' } }, true]]) {
    const statements = [];
    let reconciled = 0, flow;
    const text = (query) => query.queryChunks.map((chunk) => chunk.queryChunks ? text(chunk) : chunk.value?.join?.('') ?? '').join('?');
    const overrides = {
      '@/lib/db': { db: { execute: async (query) => { statements.push(text(query)); return { rows: [{ total_sessions: '0', test_sessions: '0', avg_task_time_ms: null, success_rate: '0', abandonment_rate: '0' }] }; } } },
      '@/lib/study-service': { reconcileStudyInactivity: async () => { reconciled++; }, getStudyMetrics: async () => null },
      '@/lib/project-detail': { getProjectDetail: async () => project, getClickPoints: async () => [], getRecentSessions: async () => [], getProjectScreens: async () => [], getScreenMetrics: async () => [] },
      '@/lib/task-steps': { computeFlow: async (...args) => { flow = args; return null; }, getTaskSteps: async () => [] },
      '@/lib/replay': { getReplayUsage: async () => ({ totalBytes: 0, capBytes: 1 }) },
    };
    // KpiCards and lib/metrics run with their own code; only their data sources are stubbed.
    const { api } = load(`${D}/projects/[id]/page.tsx`, session, overrides, {}, { real: ['@/components/kpi-cards'] });
    await renderTree(await api.default({ params: Promise.resolve({ id: demo.DEMO_PROJECT_ID }), searchParams: Promise.resolve({}) }));
    assert.ok(statements.some((statement) => /select/i.test(statement)), 'the KPI cards were rendered');
    assert.equal(statements.some((statement) => /\b(update|insert|delete)\b/i.test(statement)), writes, statements.join('\n'));
    assert.equal(reconciled > 0, writes, 'stale task sessions are closed only for non-guests');
    assert.deepEqual(plain(flow[1]), { persist: writes, seeded: !writes });
    // The guest's KPIs count only the sessions the demo seed made.
    assert.equal(statements.some((statement) => /consented_at is null/.test(statement) && /session_credential_digest/.test(statement)), !writes, statements.join("\n"));
  }
});

test('the lazy updates themselves are skipped when asked to', async () => {
  const statements = [];
  const db = { execute: async (query) => { statements.push(query); return { rows: [{}] }; } };
  const metrics = loadTs('../lib/metrics.ts', {
    '@/lib/db': { db }, '@/lib/study-service': { getStudyMetrics: async () => null, reconcileStudyInactivity: async () => statements.push('reconcile') },
  });
  await metrics.getProjectMetrics(demo.DEMO_PROJECT_ID, 0, false, { reconcile: false });
  assert.equal(statements.length, 1, 'only the read ran');
  statements.length = 0;
  await metrics.getProjectMetrics(demo.DEMO_PROJECT_ID, 0, false);
  assert.equal(statements.length, 3, 'reconcile, update and read');
});

test('the guest cannot open uploaded screenshots or study images', async () => {
  const { api } = load('app/api/screenshots/[name]/route.ts', GUEST, {
    '@/lib/storage': { readScreenshot: () => assert.fail('guest accessed storage') },
  });
  const response = await api.GET(get(), { params: Promise.resolve({ name: 'blob-1-x.png' }) });
  assert.equal(response.status, 404);
  let scope = 'unset';
  const images = load('app/api/research/images/[name]/route.ts', GUEST, {
    '@/lib/research/images': { readImage: async (_name, ids) => { scope = ids; return null; } },
  }).api;
  assert.equal((await images.GET(get(), { params: Promise.resolve({ name: '1-x.png' }) })).status, 404);
  assert.equal(scope, 'unset');
  const viewer = load('app/api/research/images/[name]/route.ts', VIEWER, {
    '@/lib/research/images': { readImage: async (_name, ids) => { scope = ids; return null; } },
  }).api;
  await viewer.GET(get(), { params: Promise.resolve({ name: '1-x.png' }) });
  assert.equal(scope, null);
});

const FLAGS = { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' };

test('with the demo flags off, the demo prototype, studies, report and tracker token are not served', async () => {
  for (const env of [{}, { DEMO_MODE: 'true' }]) {
    const { api, touched } = load('app/demo/kora/route.ts', null, {}, env);
    assert.equal((await api.GET()).status, 404);
    assert.deepEqual(touched, []);
  }
  const on = load('app/demo/kora/route.ts', null, {}, FLAGS);
  assert.equal((await on.api.GET().catch(() => null)), null, 'with both flags the route reads the project');
  assert.ok(on.touched.length > 0);

  const project = { id: demo.DEMO_PROJECT_ID, ingestToken: 't' };
  for (const [env, served] of [[{}, false], [FLAGS, true]]) {
    const { api } = load('lib/public-project.ts', null, { '@/lib/projects': { getProjectByToken: async () => project } }, env);
    const result = await api.getPublicProject(new Request('https://app.test/x', { headers: { 'x-project-token': 't' } }), 'ingest');
    assert.equal(Boolean(result.project), served);
    if (!served) assert.equal(result.response.status, 401);
  }

  const row = (values) => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [values] }) }) }) });
  for (const [env, served] of [[{}, false], [FLAGS, true]]) {
    const study = { id: demo.DEMO_NORTHWIND_STUDY_ID, status: 'live', version: 1, settings: {} };
    const service = load('lib/research/service.ts', null, { '@/lib/db': { db: row(study) } }, env).api;
    const error = await service.getLiveStudy(demo.DEMO_NORTHWIND_SLUG).then(() => null, (cause) => cause);
    if (served) assert.notEqual(error?.status, 404);
    else assert.equal(error?.status, 404);

    const report = { studyId: demo.DEMO_NORTHWIND_STUDY_ID, token: demo.DEMO_REPORT_TOKEN, config: {} };
    let loaded = false;
    const reports = load('lib/research/reports.ts', null, {
      '@/lib/db': { db: row(report) }, '@/lib/research/service': { getStudyData: async () => { loaded = true; return null; } },
    }, env).api;
    assert.equal(await reports.getPublicReport(demo.DEMO_REPORT_TOKEN), null);
    assert.equal(loaded, served, 'the demo report is looked up only while the demo is on');
  }
});

// The same scopes against real SQL, when RESEARCH_TEST_PG_URL points to a local server.
const adminUrl = localTestServer();
test('scoped queries return only demo rows in a mixed install', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const pg = require('pg');
  const { randomBytes } = await import('node:crypto');
  const { ddlMigrationFiles } = await import('./migration-files.mjs');
  const { startProxy } = await import('../scripts/local-neon-proxy.mjs');
  const name = `guest_test_${randomBytes(6).toString('hex')}`;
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
  const { seedDemo } = loadTs('../scripts/demo-data.ts', { bcryptjs: { default: require('bcryptjs') } });
  await seedDemo(client, 'https://tread.example.com/demo/kora');
  const { rows: [{ id: owner }] } = await client.query(`insert into app.admins (email, password_hash, role) values ('owner@example.com', 'x', 'owner') returning id`);
  const { rows: [{ id: project }] } = await client.query(`insert into app.projects (name, slug, created_by, prototype_url, screenshot_url, status)
    values ('Private', 'private', $1, 'https://proto.example.com/', '/api/screenshots/blob-1700000000000-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png', 'active') returning id`, [owner]);
  await client.query(`insert into app.screen_screenshots (project_id, screen, url) values ($1, 'home', '/api/screenshots/blob-2-private.png')`, [project]);
  const { rows: [{ id: study }] } = await client.query(`insert into app.research_studies (title, created_by) values ('Private draft', $1) returning id`, [owner]);
  await client.query(`insert into app.research_images (name, study_id, content_type, byte_size, storage, data) values ('1700000000000-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png', $1, 'image/png', 1, 'postgres', '\\x00')`, [study]);

  proxy = await startProxy(url.href, 0, { accept: fake });
  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon(fake), { schema });
  const globals = { crypto: globalThis.crypto };
  const projects = loadTs('../lib/projects.ts', { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/replay': {}, '@/lib/storage': {} }, globals);
  const logic = loadTs('../lib/research/logic.ts', {}, globals);
  const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
  const images = loadTs('../lib/research/images.ts', { '@/lib/db': { db }, '@/lib/research/blocks': blocks, '@/lib/storage': {} }, globals);
  const service = loadTs('../lib/research/service.ts', { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/research/blocks': blocks,
    '@/lib/research/logic': logic, '@/lib/research/images': images, '@/lib/ratelimit': { researchStudyRatelimit: {} } }, globals);

  const ids = (rows) => rows.map((row) => row.id).sort();
  assert.deepEqual(ids(await projects.listProjectsWithOwner(demo.DEMO_PROJECT_IDS)), [demo.DEMO_PROJECT_ID]);
  assert.deepEqual(ids(await projects.listProjectsWithOwner()), [demo.DEMO_PROJECT_ID, project].sort());
  assert.deepEqual(ids(await service.listStudies(demo.DEMO_STUDY_IDS)), [...demo.DEMO_STUDY_IDS].sort());
  assert.equal((await service.listStudies()).length, 3);
  assert.deepEqual(ids(await service.listPrototypeProjects(demo.DEMO_PROJECT_IDS)), [demo.DEMO_PROJECT_ID]);
  assert.equal(await images.readImage('1700000000000-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png', demo.DEMO_STUDY_IDS), null);
  assert.ok(await images.readImage('1700000000000-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png', null));
  assert.ok(await images.readImage('1700000000000-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png', [study]));
});

// Every dashboard page and read a guest can open, rendered with the real code (server components
// included) against a seeded database, through a Postgres role that may only read. Any write on a
// guest view fails the request.
test('guest views run under a read-only database role', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const pg = require('pg');
  const { randomBytes } = await import('node:crypto');
  const { ddlMigrationFiles } = await import('./migration-files.mjs');
  const { startProxy } = await import('../scripts/local-neon-proxy.mjs');
  const seedData = loadTs('../scripts/demo-data.ts', { bcryptjs: { default: require('bcryptjs') } });
  const name = `guest_ro_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  const reader = new URL(url.href);
  reader.username = `${name}_reader`;
  reader.password = randomBytes(24).toString('hex');
  const fake = 'postgres://user:pw@db.localtest.invalid/db';
  const proxies = [];
  t.after(async () => {
    for (const proxy of proxies) await proxy.close();
    await client.end();
    await admin.query(`drop database ${name} with (force)`);
    await admin.query(`drop role if exists ${reader.username}`);
    await admin.end();
  });
  await client.connect();
  const migrations = new URL('../db/migrations/', import.meta.url);
  for (const file of ddlMigrationFiles(migrations)) await client.query(readFileSync(new URL(file, migrations), 'utf8'));
  await seedData.seedDemo(client, 'https://tread.example.com/demo/kora');
  // A task session left open: the lazy reconciliation would close it on a page view.
  const stale = '88888888-8888-4888-8888-888888888888';
  await client.query(`insert into analytics.sessions (id, project_id, started_at, viewport_w, viewport_h, user_agent, is_test)
    values ($1, $2, now() - interval '2 hours', 390, 844, 'Demo Browser', false)`, [stale, demo.DEMO_PROJECT_ID]);
  await admin.query(`create role ${reader.username} login password '${reader.password}'`);
  await client.query(`grant usage on schema app, analytics to ${reader.username};
    grant select on all tables in schema app, analytics to ${reader.username}`);

  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  const schema = loadTs('../db/schema.ts');
  // Each role gets its own bridge; the driver picks it per query through the endpoint function.
  const readOnly = await startProxy(reader.href, 0, { accept: fake });
  const writer = await startProxy(url.href, 0, { accept: fake });
  proxies.push(readOnly, writer);
  let endpoint = readOnly.url;
  neonConfig.fetchEndpoint = () => endpoint;
  const db = drizzle(neon(fake), { schema });
  const overrides = {
    '@/lib/db': { db },
    'next/headers': { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, getAll: () => [] }) },
  };
  const env = { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' };
  const render = async (file, session, params = {}) => {
    const { api } = load(file, session, overrides, env, { real: 'server' });
    await renderTree(await api.default({ params: Promise.resolve(params), searchParams: Promise.resolve({}) }));
  };

  const [northwind, kora, project] = [demo.DEMO_NORTHWIND_STUDY_ID, demo.DEMO_KORA_STUDY_ID, demo.DEMO_PROJECT_ID];
  const { NORTHWIND_SESSION_IDS, DEMO_SESSION_IDS } = seedData;
  const pages = [
    [`${D}/page.tsx`], [`${D}/research/page.tsx`], [`${D}/research/compare/page.tsx`], [`${D}/research/access/page.tsx`],
    [`${D}/research/[id]/page.tsx`, { id: northwind }], [`${D}/research/[id]/page.tsx`, { id: kora }],
    [`${D}/research/[id]/report/preview/page.tsx`, { id: northwind }],
    [`${D}/research/[id]/results/page.tsx`, { id: northwind }], [`${D}/research/[id]/results/page.tsx`, { id: kora }],
    [`${D}/research/[id]/results/[sid]/page.tsx`, { id: northwind, sid: NORTHWIND_SESSION_IDS[0] }],
    [`${D}/projects/[id]/page.tsx`, { id: project }],
    [`${D}/projects/[id]/sessions/[sid]/page.tsx`, { id: project, sid: DEMO_SESSION_IDS[0] }],
  ];
  for (const [file, params] of pages) await render(file, GUEST, params).catch((error) => assert.fail(`${file} ${JSON.stringify(params ?? {})}: ${error.message}`));

  for (const file of PROJECT_ROUTES) {
    const { api } = load(file, GUEST, overrides, env);
    const response = await api.GET(get('https://app.test/x?screen=home&version=0'), { params: Promise.resolve({ id: project, sid: DEMO_SESSION_IDS[0], seq: '0' }) });
    assert.ok(response.status < 500, `${file} answered ${response.status}`);
  }
  for (const file of STUDY_ROUTES) {
    const { api } = load(file, GUEST, overrides, env);
    const response = await api.GET(get(), { params: Promise.resolve({ id: northwind }) });
    assert.equal(response.status, 200, `${file} answered ${response.status}`);
  }
  const open = async () => (await client.query('select finished_at from analytics.sessions where id = $1', [stale])).rows[0].finished_at;
  assert.equal(await open(), null, 'guest views left the stale session open');

  // The role really refuses writes, and an editor's view does write.
  const editor = { user: { id: demo.DEMO_GUEST_ID, email: 'editor@example.com', role: 'editor' } };
  await assert.rejects(render(`${D}/projects/[id]/page.tsx`, editor, { id: project }), (error) => /permission denied/.test(String(error.cause?.message ?? error.message)));
  endpoint = writer.url;
  await render(`${D}/projects/[id]/page.tsx`, editor, { id: project });
  assert.notEqual(await open(), null, 'an editor view closes the stale session');
});

// A real visitor can answer a demo study and use the demo prototype. What they leave is for the
// people who run the install: the guest and the public demo report see only what the seed made.
test('a real visitor of the demo is hidden from the guest and the public demo report', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const pg = require('pg');
  const { randomBytes, randomUUID } = await import('node:crypto');
  const { ddlMigrationFiles } = await import('./migration-files.mjs');
  const { startProxy } = await import('../scripts/local-neon-proxy.mjs');
  const seedData = loadTs('../scripts/demo-data.ts', { bcryptjs: { default: require('bcryptjs') } });
  const name = `guest_seeded_${randomBytes(6).toString('hex')}`;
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
  await seedData.seedDemo(client, 'https://tread.example.com/demo/kora');

  const [northwind, project] = [demo.DEMO_NORTHWIND_STUDY_ID, demo.DEMO_PROJECT_ID];
  const SECRET = 'Respuesta de una visita real';
  // A real participant of the Northwind demo study (a random token, so a hash the seed never makes).
  const { rows: [{ id: participant }] } = await client.query(`insert into analytics.research_sessions
    (study_id, version, token_hash, status, is_test, started_at, finished_at) values ($1, 1, $2, 'completed', false, now(), now()) returning id`,
    [northwind, randomBytes(32).toString('hex')]);
  for (const [block, value] of [['1', { answer: true }], ['2', { value: 4 }], ['3', { text: SECRET }]]) {
    await client.query(`insert into analytics.research_responses (session_id, block_id, status, value, duration_ms)
      values ($1, $2, 'completed', $3::jsonb, 900)`, [participant, `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${block}`, JSON.stringify(value)]);
  }
  // A real tracker session of the demo prototype: consented, with a click and a recording.
  const visit = randomUUID();
  await client.query(`insert into analytics.sessions (id, project_id, started_at, finished_at, task_started_at, total_time_ms, success, success_kind,
      viewport_w, viewport_h, user_agent, is_test, consented_at, replay_consented_at, replay_expires_at, replay_chunk_count, replay_bytes)
    values ($1, $2, now(), now(), now(), 1000, true, 'direct', 390, 844, 'Real Browser', false, now(), now(), now() + interval '7 days', 1, 777)`, [visit, project]);
  await client.query(`insert into analytics.events (session_id, project_id, type, hit_type, x, y, screen, ts, meta)
    values ($1, $2, 'click', 'hit', 0.5, 0.5, 'menu', now(), '{"t":1000,"frameW":390,"frameH":844}'::jsonb)`, [visit, project]);
  // A trigger counts the participant; the recording's bytes are counted when its chunks arrive.
  await client.query('update app.projects set replay_bytes_used = 777 where id = $1', [project]);

  proxy = await startProxy(url.href, 0, { accept: fake });
  const { neon, neonConfig } = require('@neondatabase/serverless');
  const { drizzle } = require('drizzle-orm/neon-http');
  neonConfig.fetchEndpoint = proxy.url;
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon(fake), { schema });
  const overrides = {
    '@/lib/db': { db },
    'next/headers': { headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, getAll: () => [] }) },
  };
  const env = { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' };
  // Somebody who runs the install, next to the guest.
  const READER = { user: { id: demo.DEMO_GUEST_ID, email: 'reader@example.com', role: 'viewer' } };
  const body = async (file, session, params, query = '') => {
    const { api } = load(file, session, overrides, env);
    const response = await api.GET(get(`https://app.test/x${query}`), { params: Promise.resolve(params) });
    return { status: response.status, text: await response.text() };
  };
  const both = async (check) => { await check(GUEST, true); await check(READER, false); };

  await both(async (session, guest) => {
    const who = guest ? 'guest' : 'reader';
    // Results, both export formats and the study list.
    for (const [file, query] of [[`${R}/results/route.ts`, '?view=responses&raw=1'], [`${R}/export/route.ts`, ''], [`${R}/export/route.ts`, '?format=json']]) {
      const { status, text } = await body(file, session, { id: northwind }, query);
      assert.equal(status, 200, `${who} ${file}${query}`);
      assert.equal(text.includes(SECRET), !guest, `${who} ${file}${query}`);
      assert.equal(text.includes(participant), !guest, `${who} ${file}${query} names the participant`);
    }
    const studies = JSON.parse((await body('app/api/research/studies/route.ts', session, {})).text).items;
    assert.equal(studies.find((study) => study.id === northwind).participants, guest ? 8 : 9, `${who} study list`);

    // Project totals, KPIs and lists.
    const shown = JSON.parse((await body(`${P}/route.ts`, session, { id: project })).text).project;
    assert.deepEqual([shown.participantCount, shown.replayBytesUsed], guest ? [6, 0] : [7, 777], `${who} project totals`);
    const listed = JSON.parse((await body('app/api/projects/route.ts', session, {})).text);
    assert.equal(listed.projects.find((row) => row.id === project).participantCount, guest ? 6 : 7, `${who} project list`);
    const metrics = JSON.parse((await body(`${P}/metrics/route.ts`, session, { id: project }, '?version=0')).text);
    assert.equal(metrics.totalSessions, guest ? 6 : 7, `${who} KPIs`);
    const candidates = JSON.parse((await body(`${P}/heatmap-background/route.ts`, session, { id: project }, '?screen=menu&version=0')).text).candidates;
    assert.equal(candidates.some((candidate) => candidate.sessionId === visit), !guest, `${who} heatmap recordings`);
    const detail = load('lib/project-detail.ts', session, overrides, env).api;
    const seeded = { seeded: guest };
    assert.equal((await detail.getRecentSessions(project, 50, false, seeded)).some((row) => row.id === visit), !guest, `${who} recent sessions`);
    assert.equal((await detail.getClickPoints(project, 0, false, seeded)).length, guest ? 24 : 25, `${who} heatmap clicks`);
    assert.equal((await detail.getScreenMetrics(project, 0, seeded)).find((row) => row.screen === 'menu').participants, guest ? 6 : 7, `${who} screen metrics`);
    assert.equal((await detail.getProjectDetail(project, seeded)).replayBytesUsed, guest ? 0 : 777, `${who} replay usage`);

    // One real session or participant, opened by id.
    for (const file of [`${P}/sessions/[sid]/replay/route.ts`, `${P}/sessions/[sid]/tasks/route.ts`, `${P}/sessions/[sid]/replay/chunks/[seq]/route.ts`]) {
      const { status } = await body(file, session, { id: project, sid: visit, seq: '0' });
      if (guest) assert.equal(status, 404, `guest ${file}`);
    }
    const page = load(`${D}/research/[id]/results/[sid]/page.tsx`, session, overrides, env, { real: 'server' }).api;
    const opened = page.default({ params: Promise.resolve({ id: northwind, sid: participant }) });
    if (guest) await assert.rejects(opened, /notFound/, 'guest participant page');
    else await renderTree(await opened);
    const replay = load(`${D}/projects/[id]/sessions/[sid]/page.tsx`, session, overrides, env, { real: 'server' }).api;
    if (guest) await assert.rejects(replay.default({ params: Promise.resolve({ id: project, sid: visit }) }), /notFound/, 'guest session page');
  });

  // The survey readers behind the results page, and the public demo report.
  const survey = load('lib/research/survey-results.ts', GUEST, overrides, env).api;
  const owned = JSON.stringify(await survey.surveyResults(northwind, false, {}, 0));
  const guestView = JSON.stringify(await survey.surveyResults(northwind, false, {}, 0, { seeded: true }));
  assert.ok(owned.includes(SECRET) && !guestView.includes(SECRET), 'survey results');
  const reports = load('lib/research/reports.ts', null, overrides, env).api;
  assert.equal(await reports.publicReportImage(demo.DEMO_REPORT_TOKEN, 'unseeded.png'), null);
  const report = JSON.stringify(await reports.getPublicReport(demo.DEMO_REPORT_TOKEN));
  assert.ok(report.length > 2 && !report.includes(SECRET) && !report.includes(participant), 'the public demo report shows only seeded participants');

  // The team edits the demo report: a date filter, a hidden block and a private note. The guest's
  // view and the public demo report keep the seed's report; the team still sees its own edits.
  const seedReport = await reports.getPublicReport(demo.DEMO_REPORT_TOKEN);
  const firstBlock = seedReport.blocks[0].result.block.id;
  const teamNote = 'Team-only note about the demo';
  const edited = { hidden: [firstBlock], notes: { [seedReport.blocks[1].result.block.id]: teamNote }, filters: { from: '2099-01-01' } };
  await client.query('update app.research_reports set config=$2 where study_id=$1', [northwind, JSON.stringify(edited)]);
  const guestReports = load('lib/research/reports.ts', GUEST, overrides, env).api;
  assert.deepEqual(plain(await guestReports.getReport(northwind, true)), { config: { hidden: [], notes: {}, filters: {} }, token: demo.DEMO_REPORT_TOKEN });
  assert.deepEqual(plain((await guestReports.getReport(northwind)).config), edited, 'the team still reads its own edits');
  const afterEdit = await reports.getPublicReport(demo.DEMO_REPORT_TOKEN);
  assert.deepEqual(plain(afterEdit), plain(seedReport), 'the public demo report ignores the team edits');
  assert.ok(!JSON.stringify(afterEdit).includes(teamNote) && afterEdit.blocks.some((block) => block.result.block.id === firstBlock));
  // Revoking still removes the public demo report, and the guest sees no link.
  await client.query('update app.research_reports set token=null where study_id=$1', [northwind]);
  assert.equal(await reports.getPublicReport(demo.DEMO_REPORT_TOKEN), null);
  assert.equal((await guestReports.getReport(northwind, true)).token, null);
  await client.query('update app.research_reports set token=$2, config=$3 where study_id=$1', [northwind, demo.DEMO_REPORT_TOKEN, JSON.stringify({ hidden: [], notes: {}, filters: {} })]);

  // Edit both the draft and its first publication, plus project settings, after seeding.
  const privateLabel = 'Edited for an internal review';
  await client.query('update app.projects set name=$2, allowed_origin=$2, screenshot_url=$2, prototype_url=$2 where id=$1', [project, privateLabel]);
  await client.query("update app.research_studies set title=$2, settings=jsonb_build_object('redirectUrl',$2::text) where id=$1", [northwind, privateLabel]);
  await client.query("update app.research_study_versions set snapshot=jsonb_set(snapshot,'{title}',to_jsonb($2::text)) where study_id=$1", [northwind, privateLabel]);
  for (const [file, params, query] of [
    [`${P}/route.ts`, { id: project }], ['app/api/projects/route.ts', {}],
    ['app/api/research/studies/route.ts', {}], [`${R}/export/route.ts`, { id: northwind }, '?format=json'],
  ]) {
    assert.equal((await body(file, GUEST, params, query)).text.includes(privateLabel), false, file);
    assert.equal((await body(file, READER, params, query)).text.includes(privateLabel), true, file);
  }
  const service = load('lib/research/service.ts', GUEST, overrides, env).api;
  const live = await service.getLiveStudy(demo.DEMO_NORTHWIND_SLUG, { seeded: true });
  assert.equal(live.study.title, 'Northwind Beans: pedido para llevar');
  await assert.rejects(service.resumeSession(seedData.NORTHWIND_SESSION_IDS[0], `${northwind}:0`), /invalid_session_token/);

  // On the public link the guest saves nothing, while an anonymous participant still starts a session.
  const participants = async () => (await client.query('select count(*)::int n from analytics.research_sessions where study_id = $1', [northwind])).rows[0].n;
  const start = (session) => load('app/api/research/public/studies/[slug]/sessions/route.ts', session, overrides, env).api.POST(
    new Request('https://app.test/x', { method: 'POST', headers: { Origin: 'https://app.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ consent: true, isTest: false }) }),
    { params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG }) });
  const before = await participants();
  assert.equal((await start(GUEST)).status, 403);
  assert.equal(await participants(), before, 'the guest started no session');
  const started = await start(null);
  assert.equal(started.status, 201, await started.clone().text());
  assert.equal(await participants(), before + 1, 'an anonymous participant still starts one');
});

// Public write routes need no sign-in; one that carries the guest's is refused before anything runs.
const PUBLIC_WRITES = ['app/api/research/public/studies/[slug]/sessions/route.ts', 'app/api/research/public/sessions/[id]/responses/route.ts',
  'app/api/research/public/sessions/[id]/finish/route.ts', 'app/api/research/public/sessions/[id]/tasks/[blockId]/route.ts',
  'app/api/ingest/route.ts', 'app/api/sessions/route.ts', 'app/api/sessions/[id]/finish/route.ts', 'app/api/sessions/[id]/tasks/route.ts',
  'app/api/replay/route.ts', 'app/api/replay/withdraw/route.ts'];
test('every public write route refuses the guest and stays open to anonymous participants', async () => {
  const found = [];
  for (const dir of ['app/api']) {
    const { readdirSync, statSync } = await import('node:fs');
    const walk = (path) => readdirSync(new URL(path, root)).forEach((entry) => {
      const next = `${path}/${entry}`;
      if (statSync(new URL(next, root)).isDirectory()) walk(next);
      else if (entry === 'route.ts') found.push(next);
    });
    walk(dir);
  }
  // Any write handler without a sign-in check is a public write and must be in the list.
  const open = found.filter((file) => {
    const source = readFileSync(new URL(file, root), 'utf8');
    return /export (async function|const) (POST|PUT|PATCH|DELETE)/.test(source) && !/apiAccess|requireReader|requireRole|auth\(\)|handlers/.test(source);
  });
  assert.deepEqual(open.sort(), [...PUBLIC_WRITES].sort());

  const id = '11111111-1111-4111-8111-111111111112';
  const post = (body = '{}') => new Request('https://app.test/x', { method: 'POST', headers: { Origin: 'https://app.test', 'Content-Type': 'application/json', 'x-project-token': 'token' }, body });
  const params = { params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG, id, blockId: id }) };
  for (const file of PUBLIC_WRITES) {
    const guest = load(file, GUEST);
    const refused = await guest.api.POST(post(), params);
    assert.equal(refused.status, 403, file);
    assert.equal((await refused.json()).error, 'guest_read_only', file);
    assert.deepEqual(guest.touched, [], `${file} reached data for the guest`);
    // A signed-in member of the team, or nobody, goes on to the real handler.
    for (const session of [null, VIEWER]) {
      const other = load(file, session);
      const response = await other.api.POST(post(), params).catch(() => null);
      if (response) assert.notEqual(response.status === 403 && (await response.clone().json().catch(() => ({}))).error, 'guest_read_only', file);
    }
  }
});

test('the public study link is a preview for the guest and the normal flow for everybody else', async () => {
  const study = { title: 'Demo', blocks: [], look: {} };
  for (const [session, previewed] of [[GUEST, true], [null, false], [VIEWER, false]]) {
    let read = 0;
    const { api } = load('app/s/[slug]/page.tsx', session, { '@/lib/research/service': { getLiveStudy: async () => { read++; return { study }; } } });
    const element = await api.default({ params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG }), searchParams: Promise.resolve({}) });
    assert.equal(element.props.slug, demo.DEMO_NORTHWIND_SLUG);
    assert.deepEqual(element.props.preview && plain(element.props.preview), previewed ? study : undefined);
    assert.equal(read, previewed ? 1 : 0, 'only the guest page reads the study on the server');
  }
  // A stopped or missing study falls back to the participant page, which explains it.
  const { api } = load('app/s/[slug]/page.tsx', GUEST, { '@/lib/research/service': { getLiveStudy: async () => { throw new Error('study_stopped'); } } });
  const element = await api.default({ params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG }), searchParams: Promise.resolve({}) });
  assert.equal(element.props.preview, undefined);
});

test('the guest preview reads the study under the same per-address limit as the public study endpoint', async () => {
  const study = { title: 'Demo', blocks: [], look: {} };
  const route = readFileSync(new URL('app/api/research/public/studies/[slug]/route.ts', root), 'utf8');
  assert.match(route, /await limitPublic\(request\);\s*const \{ study, full \} = await getLiveStudy/, 'the endpoint this mirrors');
  for (const allowed of [true, false]) {
    const keys = [];
    let read = 0;
    const { api } = load('app/s/[slug]/page.tsx', GUEST, {
      '@/lib/research/service': { getLiveStudy: async () => { read++; return { study }; } },
      '@/lib/ratelimit': new Proxy({}, { get: (_, name) => ({ limit: async (key) => { keys.push([name, key]); return { success: allowed }; } }) }),
      'next/headers': { headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.7' }), cookies: async () => ({ get: () => undefined }) },
    }, { TRUST_PROXY: 'true' });
    const element = await api.default({ params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG }), searchParams: Promise.resolve({}) });
    assert.deepEqual(keys, [['researchRatelimit', '203.0.113.7']], 'the same limiter and key as limitPublic on the endpoint');
    assert.equal(read, allowed ? 1 : 0, 'over the limit, the study is not read');
    assert.equal(Boolean(element.props.preview), allowed);
    assert.equal(element.props.slug, demo.DEMO_NORTHWIND_SLUG);
  }
});

test('a public write fails closed when the sign-in cannot be read but a session cookie is there', async () => {
  // Auth.js answers null for an expired, tampered or otherwise unreadable session, and may throw.
  const unreadable = {
    throws: { '@/auth': { auth: async () => { throw new Error('session store down'); } } },
    null: { '@/auth': { auth: async () => null } },
    'no user': { '@/auth': { auth: async () => ({ expires: '2099-01-01' }) } },
  };
  const id = '11111111-1111-4111-8111-111111111112';
  const params = { params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG, id, blockId: id }) };
  const post = (cookie) => new Request('https://app.test/x', {
    method: 'POST', body: '{}',
    headers: { Origin: 'https://app.test', 'Content-Type': 'application/json', 'x-project-token': 'token', ...(cookie ? { Cookie: cookie } : {}) },
  });
  const refusal = async (response) => response && (await response.clone().json().catch(() => ({}))).error;
  for (const file of PUBLIC_WRITES) {
    for (const [how, stub] of Object.entries(unreadable)) {
      for (const cookie of ['authjs.session-token=abc', 'a=1; __Secure-authjs.session-token.0=abc', '__Host-authjs.session-token=abc']) {
        if (file === 'app/api/replay/withdraw/route.ts') {
          // Withdrawing only deletes: an expired or unreadable sign-in must not keep a recording.
          const { api } = load(file, null, stub);
          const response = await api.POST(post(cookie), params).catch(() => null);
          assert.ok(!['guest_read_only', 'session_unreadable'].includes(await refusal(response)), `${file}, auth ${how}, ${cookie}`);
          continue;
        }
        const { api, touched } = load(file, null, stub);
        const refused = await api.POST(post(cookie), params);
        assert.equal(refused.status, 403, `${file}, auth ${how}, ${cookie}`);
        assert.equal((await refused.json()).error, 'session_unreadable');
        assert.deepEqual(touched, [], `${file} reached data with an unreadable sign-in`);
      }
      // No sign-in cookie: an anonymous participant, who goes on to the real handler.
      for (const cookie of [null, 'theme=dark', 'authjs.session-token=', 'xauthjs.session-token=abc', 'authjs.csrf-token=abc']) {
        const { api } = load(file, null, stub);
        const response = await api.POST(post(cookie), params).catch(() => null);
        assert.ok(!['guest_read_only', 'session_unreadable'].includes(await refusal(response)), `${file}, auth ${how}, ${cookie}`);
      }
    }
    // A readable team sign-in with its cookie is not refused either.
    const { api } = load(file, VIEWER);
    const response = await api.POST(post('authjs.session-token=abc'), params).catch(() => null);
    assert.ok(!['guest_read_only', 'session_unreadable'].includes(await refusal(response)), `${file} with a team sign-in`);
  }
  // The study link and the demo prototype: the same rule picks the preview and the tracker-free page.
  const study = { title: 'Demo', blocks: [], look: {} };
  for (const stub of Object.values(unreadable)) {
    for (const [cookie, previewed] of [['authjs.session-token=abc', true], [null, false]]) {
      const { api } = load('app/s/[slug]/page.tsx', null, {
        ...stub, 'next/headers': { headers: async () => new Headers(cookie ? { cookie } : {}) },
        '@/lib/research/service': { getLiveStudy: async () => ({ study }) },
      });
      const element = await api.default({ params: Promise.resolve({ slug: demo.DEMO_NORTHWIND_SLUG }), searchParams: Promise.resolve({}) });
      assert.equal(Boolean(element.props.preview), previewed, String(cookie));
    }
  }
});

test('token issuance and revocation read the session once', async () => {
  // A second read that finds nobody must not turn the guest into somebody allowed.
  for (const [file, method] of [['app/api/research/tokens/route.ts', 'POST'], ['app/api/research/tokens/[id]/route.ts', 'DELETE']]) {
    let reads = 0;
    const { api, touched } = load(file, null, { '@/auth': { auth: async () => (reads++ === 0 ? GUEST : null) } });
    const request = new Request('https://app.test/x', { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'mcp' }) });
    const response = await api[method](request, { params: Promise.resolve({ id: OTHER }) });
    assert.equal(response.status, 403, file);
    assert.equal(reads, 1, `${file} read the session ${reads} times`);
    assert.deepEqual(touched, [], `${file} reached the database for the guest`);
  }
  // A team viewer reaches the token store.
  const { api, touched } = load('app/api/research/tokens/route.ts', VIEWER);
  await api.POST(new Request('https://app.test/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'mcp' }) })).catch(() => null);
  assert.ok(touched.some((name) => name.startsWith('db.')), 'a viewer gets to createToken');
});

// A restored or imported row can hold a value the demo reserves. Each reserved value opens only
// the seeded row it was made for, with the demo on or off.
test('reserved demo tokens, slugs and the guest email reach only their seeded rows', async () => {
  const { PgDialect } = require('drizzle-orm/pg-core');
  const row = (values) => ({ select: () => ({ from: () => ({ where: () => ({ limit: async () => [values] }) }) }) });
  const ON = { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' };
  for (const env of [{}, ON]) {
    // The demo report token on a real study's report.
    let loaded = false;
    const reports = load('lib/research/reports.ts', null, {
      '@/lib/db': { db: row({ studyId: OTHER, token: demo.DEMO_REPORT_TOKEN, config: {} }) },
      '@/lib/research/service': { getStudyData: async () => { loaded = true; return null; } },
    }, env).api;
    assert.equal(await reports.getPublicReport(demo.DEMO_REPORT_TOKEN), null);
    await assert.rejects(reports.publicReportImage(demo.DEMO_REPORT_TOKEN, 'x.png'), /report_not_found/);
    assert.equal(loaded, false, 'the real study is never read through the demo token');

    // A demo study slug on a real live study.
    const service = load('lib/research/service.ts', null, { '@/lib/db': { db: row({ id: OTHER, status: 'live', version: 1, settings: {} }) } }, env).api;
    for (const slug of [demo.DEMO_NORTHWIND_SLUG, demo.DEMO_KORA_SLUG]) {
      assert.equal((await service.getLiveStudy(slug).then(() => null, (error) => error))?.status, 404, slug);
    }

    // The demo project slug on a real project.
    const projects = load('lib/projects.ts', null, { '@/lib/db': { db: row({ id: OTHER, slug: demo.DEMO_PROJECT_SLUG }) } }, env).api;
    assert.equal(await projects.getProjectBySlug(demo.DEMO_PROJECT_SLUG), null);
  }
  // The seeded rows still open through their values.
  const reports = load('lib/research/reports.ts', null, {
    '@/lib/db': { db: row({ studyId: demo.DEMO_NORTHWIND_STUDY_ID, token: demo.DEMO_REPORT_TOKEN, config: {} }) },
    '@/lib/research/service': { getStudyData: async () => null },
  }, ON).api;
  assert.equal(await reports.getPublicReport(demo.DEMO_REPORT_TOKEN), null, 'no data, but the lookup went through');
  const projects = load('lib/projects.ts', null, { '@/lib/db': { db: row({ id: demo.DEMO_PROJECT_ID, slug: demo.DEMO_PROJECT_SLUG }) } }, ON).api;
  assert.equal((await projects.getProjectBySlug(demo.DEMO_PROJECT_SLUG)).id, demo.DEMO_PROJECT_ID);
  // Public study images: a demo slug is tied to its study id in the query itself.
  let query;
  const NAME = `1700000000000-${crypto.randomUUID()}.png`;
  const images = load('lib/research/images.ts', null, { '@/lib/db': { db: { execute: async (value) => { query = new PgDialect().sqlToQuery(value); return { rows: [] }; } } } }, ON).api;
  await images.readPublicImage(demo.DEMO_KORA_SLUG, NAME);
  assert.match(query.sql, /s\.share_slug = \$\d+ and s\.id = \$\d+::uuid/);
  assert.ok(query.params.includes(demo.DEMO_KORA_STUDY_ID));
  await images.readPublicImage('c3c3c3c3c3c3c3c3c3c3c3c3', NAME);
  assert.doesNotMatch(query.sql, /s\.id = \$\d+::uuid/);
  // The helper itself, for the guest account too.
  assert.equal(demo.boundToSeed('account', ' GUEST@example.com ', OTHER), false);
  assert.equal(demo.boundToSeed('account', demo.GUEST_EMAIL, demo.DEMO_GUEST_ID), true);
  assert.equal(demo.boundToSeed('report', 'someOtherToken', OTHER), true);
  assert.equal(demo.boundToSeed('study', 'constructor', OTHER), true);
});
