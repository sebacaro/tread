// What each role may call. Every admin route and page runs with its real code over a database
// that trips on first use: a refused caller must get nothing and reach nothing.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const require = createRequire(new URL('package.json', root));
const ID = '11111111-1111-4111-8111-111111111111';
const ROLES = ['viewer', 'editor', 'owner'];

function load(path, session) {
  const touched = [];
  const trip = (name) => new Proxy({}, { get: (_, key) => { if (key === 'then') return undefined; touched.push(`${name}.${String(key)}`); throw new Error('tripwire'); } });
  const allow = { limit: async () => ({ success: true }) };
  const stubs = {
    '@/auth': { auth: async () => session, signOut: async () => {} },
    '@/lib/db': { db: trip('db') },
    '@/lib/ratelimit': new Proxy({}, { get: () => allow }),
    'next/server': { connection: async () => {}, NextResponse: { json: (...args) => Response.json(...args) } },
    'next/navigation': {
      redirect: (url) => { throw new Error(`redirect:${url}`); },
      notFound: () => { throw new Error('notFound'); },
      useRouter: () => ({}),
    },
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
      module: loaded, exports: loaded.exports, process: { env: {} }, console: { log() {}, error() {}, warn() {} },
      Error, Buffer, Date, URL, URLSearchParams, Request, Response, Headers, FormData, File, Blob,
      ReadableStream, TextEncoder, TextDecoder, AbortSignal, setTimeout, Intl, crypto: globalThis.crypto,
      fetch: async () => { touched.push('fetch'); throw new Error('tripwire'); },
      require: (name) => {
        if (Object.hasOwn(stubs, name)) return stubs[name];
        // Components are only referenced by the tree a page returns, never rendered here.
        if (name.startsWith('@/components/') || name.startsWith('./')) return new Proxy({}, { get: (_, key) => key === '__esModule' ? true : () => null });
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

const session = (role) => role && { user: { id: ID, email: 'x@example.test', role } };

// The weakest role each handler accepts.
const V = 'viewer', E = 'editor';
const project = 'app/api/projects/[id]';
const research = 'app/api/research';
const ROUTES = {
  'app/api/projects/route.ts': { GET: V, POST: E },
  [`${project}/route.ts`]: { GET: V, PATCH: E, DELETE: E },
  [`${project}/attention/route.ts`]: { GET: V },
  [`${project}/heatmap-background/route.ts`]: { GET: V },
  [`${project}/flow/route.ts`]: { GET: V },
  [`${project}/metrics/route.ts`]: { GET: V },
  [`${project}/moderator-link/route.ts`]: { POST: E },
  [`${project}/participant-links/route.ts`]: { GET: E, POST: E },
  [`${project}/screens/route.ts`]: { GET: E },
  [`${project}/screenshot/route.ts`]: { POST: E },
  [`${project}/sessions/route.ts`]: { DELETE: E },
  [`${project}/sessions/[sid]/replay/route.ts`]: { GET: V, DELETE: E },
  [`${project}/sessions/[sid]/replay/chunks/[seq]/route.ts`]: { GET: V },
  [`${project}/sessions/[sid]/tasks/route.ts`]: { GET: V },
  [`${project}/sessions/[sid]/tasks/[tid]/route.ts`]: { PATCH: E },
  [`${project}/share/route.ts`]: { GET: E },
  [`${project}/task-steps/route.ts`]: { POST: E },
  [`${project}/tasks/route.ts`]: { GET: V, PUT: E },
  'app/api/screenshots/[name]/route.ts': { GET: V },
  [`${research}/folders/route.ts`]: { POST: E },
  [`${research}/folders/[id]/route.ts`]: { PATCH: E, DELETE: E },
  [`${research}/images/[name]/route.ts`]: { GET: V },
  [`${research}/studies/route.ts`]: { GET: V, POST: E },
  [`${research}/studies/import/route.ts`]: { POST: E },
  [`${research}/studies/[id]/route.ts`]: { PUT: E, DELETE: E },
  [`${research}/studies/[id]/duplicate/route.ts`]: { POST: E },
  [`${research}/studies/[id]/export/route.ts`]: { GET: V },
  [`${research}/studies/[id]/folder/route.ts`]: { PUT: E },
  [`${research}/studies/[id]/images/route.ts`]: { POST: E },
  [`${research}/studies/[id]/report/route.ts`]: { PUT: E, POST: E },
  [`${research}/studies/[id]/results/route.ts`]: { GET: V },
  [`${research}/studies/[id]/settings/route.ts`]: { PUT: E },
  [`${research}/studies/[id]/status/route.ts`]: { POST: E },
  [`${research}/tokens/route.ts`]: { POST: V },
  [`${research}/tokens/[id]/route.ts`]: { DELETE: V },
};
/** The only handlers a token may call. */
const TOKEN_READABLE = new Set([`GET ${research}/studies/route.ts`, `GET ${research}/studies/[id]/export/route.ts`, `GET ${research}/studies/[id]/results/route.ts`]);
// Participant, tracker, cron and login endpoints: no account involved, each with its own secret.
const PUBLIC = [/^app\/api\/(auth|ingest|replay|sessions|cron)\//, /^app\/api\/research\/public\//];

const files = (directory) => readdirSync(new URL(`${directory}/`, root), { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? files(`${directory}/${entry.name}`) : [`${directory}/${entry.name}`]);

test('every API handler is either public on purpose or listed with a role', () => {
  for (const file of files('app/api').filter((name) => name.endsWith('route.ts'))) {
    if (PUBLIC.some((pattern) => pattern.test(file))) continue;
    const source = readFileSync(new URL(file.split('/').map(encodeURIComponent).join('/'), root), 'utf8');
    const methods = [...source.matchAll(/export (?:async )?(?:function|const) (GET|POST|PUT|PATCH|DELETE)\b/g)].map((match) => match[1]);
    assert.deepEqual(methods.sort(), Object.keys(ROUTES[file] ?? {}).sort(), file);
  }
});

const params = () => ({ params: Promise.resolve({ id: ID, sid: ID, tid: 't1', seq: '0', name: 'x.png' }) });
const request = (method, headers = {}) => new Request('https://app.test/x?label=a', {
  method, headers: { 'Content-Type': 'application/json', Origin: 'https://app.test', ...headers }, ...(method === 'GET' ? {} : { body: '{}' }),
});

async function call(file, method, role, headers) {
  const { api, touched } = load(file, session(role));
  // A handler past its check may crash on the tripwire or on the empty body: that is getting
  // through. A refusal is always a response, so a refused role never ends up here.
  const response = await api[method](request(method, headers), params()).catch(() => null);
  return { status: response?.status ?? 500, touched };
}

for (const [file, methods] of Object.entries(ROUTES)) {
  for (const [method, needed] of Object.entries(methods)) {
    test(`${method} ${file} needs ${needed}`, async () => {
      for (const role of [null, ...ROLES]) {
        const { status, touched } = await call(file, method, role);
        if (ROLES.indexOf(role) >= ROLES.indexOf(needed)) {
          assert.ok(status !== 401 && status !== 403, `${role} was refused with ${status}`);
        } else {
          assert.equal(status, role ? 403 : 401, `${role ?? 'anonymous'} got ${status}`);
          assert.deepEqual(touched, [], `${role ?? 'anonymous'} reached data`);
        }
      }
      if (!TOKEN_READABLE.has(`${method} ${file}`)) {
        const { status, touched } = await call(file, method, null, { Authorization: `Bearer trd_${'a'.repeat(43)}` });
        assert.equal(status, 401, 'a token opened a route that is not for tokens');
        assert.deepEqual(touched, []);
      }
    });
  }
}

const dashboard = 'app/(dashboard)';
const PAGES = {
  [`${dashboard}/page.tsx`]: V,
  [`${dashboard}/projects/[id]/page.tsx`]: V,
  [`${dashboard}/projects/[id]/sessions/[sid]/page.tsx`]: V,
  [`${dashboard}/research/page.tsx`]: V,
  [`${dashboard}/research/access/page.tsx`]: V,
  [`${dashboard}/research/compare/page.tsx`]: V,
  [`${dashboard}/research/[id]/page.tsx`]: V,
  [`${dashboard}/research/[id]/report/page.tsx`]: E,
  [`${dashboard}/research/[id]/report/preview/page.tsx`]: V,
  [`${dashboard}/research/[id]/results/page.tsx`]: V,
  [`${dashboard}/research/[id]/results/[sid]/page.tsx`]: V,
  [`${dashboard}/research/[id]/settings/page.tsx`]: E,
  [`${dashboard}/admin/accounts/page.tsx`]: 'owner',
  [`${dashboard}/admin/security/page.tsx`]: 'owner',
};

test('every dashboard page checks the role before reading anything', async () => {
  assert.deepEqual(files(dashboard).filter((name) => name.endsWith('page.tsx')).sort(), Object.keys(PAGES).sort());
  for (const [file, needed] of Object.entries(PAGES)) {
    for (const role of [null, ...ROLES]) {
      const { api, touched } = load(file, session(role));
      const error = await api.default({ params: Promise.resolve({ id: ID, sid: ID }), searchParams: Promise.resolve({}) })
        .then(() => null, (cause) => cause);
      const refused = /^redirect:/.test(error?.message ?? '');
      const may = ROLES.indexOf(role) >= ROLES.indexOf(needed);
      assert.equal(refused, !may, `${role ?? 'anonymous'} on ${file}: ${error?.message}`);
      if (!may) assert.deepEqual(touched, [], `${role ?? 'anonymous'} reached data on ${file}`);
    }
  }
});
