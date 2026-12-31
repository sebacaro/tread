import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const ID = '11111111-1111-4111-8111-111111111111';

class ResearchError extends Error {
  constructor(message, status, details) { super(message); this.status = status; this.details = details; }
}

function setup({ user = { id: ID, role: 'editor' }, allowed = true, env = { KV_REST_API_URL: 'x' } } = {}) {
  const calls = [];
  const limited = [];
  const record = (name, result) => async (...args) => { calls.push([name, ...args]); return result; };
  const service = {
    ResearchError,
    createStudy: record('create', { id: ID }),
    saveStudy: record('save', { revision: 2 }),
    deleteStudy: record('delete'),
    duplicateStudy: record('duplicate', { id: ID }),
    publishStudy: record('publish'),
    setStudyLive: record('live'),
    getStudyData: record('data', null),
    getLiveStudy: record('getLive', { study: { title: 't', blocks: [] } }),
    startSession: record('start', { sessionId: ID, token: 'secret', study: {} }),
    saveAnswer: record('answer'),
    resumeSession: record('resume', {}),
    finishSession: record('finish'),
    trackTask: record('track', {}),
  };
  const limiter = { limit: async (key) => { limited.push(key); return { success: allowed }; } };
  const ratelimit = { researchRatelimit: limiter, researchTaskRatelimit: limiter };
  const http = loadTs('../lib/research/http.ts', {
    '@/auth': { auth: async () => user && { user } },
    '@/lib/ratelimit': ratelimit,
    '@/lib/research/service': service,
    '@/lib/api-tokens': {},
  }, { process: { env } });
  const stubs = { '@/lib/research/survey-results': { surveyResults: async () => null },
    '@/lib/research/folders': {}, '@/lib/research/http': http, '@/lib/research/service': service, '@/lib/research/blocks': blocks, '@/lib/ratelimit': ratelimit,
    '@/lib/research/results': loadTs('../lib/research/results.ts', { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic }, globals),
  };
  const route = (path) => loadTs(`../app/api/research/${path}/route.ts`, stubs, globals);
  return { route, calls, limited };
}

const request = (body, headers = {}) => new Request('https://app.test/x', {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
});
const context = (params) => ({ params: Promise.resolve(params) });

test('every admin route rejects anonymous requests before touching data', async () => {
  const { route, calls } = setup({ user: null });
  const responses = [
    await route('studies').POST(request({ title: 'a', template: 'blank' })),
    await route('studies/[id]').PUT(request({}), context({ id: ID })),
    await route('studies/[id]').DELETE(request({}), context({ id: ID })),
    await route('studies/[id]/duplicate').POST(request({}), context({ id: ID })),
    await route('studies/[id]/status').POST(request({ action: 'stop' }), context({ id: ID })),
    await route('studies/[id]/export').GET(new Request('https://app.test/x'), context({ id: ID })),
  ];
  assert.deepEqual(responses.map((r) => r.status), [401, 401, 401, 401, 401, 401]);
  assert.equal(calls.length, 0);
});

test('admin routes validate input', async () => {
  const { route, calls } = setup();
  assert.equal((await route('studies').POST(request({ title: ' ', template: 'blank' }))).status, 400);
  assert.equal((await route('studies').POST(request({ title: 'a', template: 'nope' }))).status, 400);
  assert.equal((await route('studies').POST(request('{', {}))).status, 400);
  assert.equal((await route('studies').POST(request('a=1', { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal((await route('studies/[id]').PUT(request({ title: 'a', blocks: [{}], revision: 0 }), context({ id: ID }))).status, 400);
  assert.equal((await route('studies/[id]').DELETE(request({}), context({ id: 'x' }))).status, 404);
  assert.equal((await route('studies/[id]/status').POST(request({ action: 'publish' }), context({ id: ID }))).status, 400);
  assert.equal(calls.length, 0);
  const created = await route('studies').POST(request({ title: ' Uno ', template: 'survey' }));
  assert.equal(created.status, 201);
  assert.deepEqual(plain(calls[0][1]), { title: 'Uno', template: 'survey', createdBy: ID });
});

const SLUG = 'a'.repeat(24);
const BLOCK = '22222222-2222-4222-8222-222222222222';
const token = { 'x-session-token': 'secret' };

test('public routes are rate limited per client IP', async () => {
  const { route, calls, limited } = setup({ allowed: false });
  const responses = [
    await route('public/studies/[slug]').GET(new Request('https://app.test/x', { headers: { 'x-forwarded-for': '9.9.9.9' } }), context({ slug: SLUG })),
    await route('public/studies/[slug]/sessions').POST(request({ consent: true, isTest: false }), context({ slug: SLUG })),
    await route('public/sessions/[id]').GET(new Request('https://app.test/x', { headers: token }), context({ id: ID })),
    await route('public/sessions/[id]/responses').POST(request({ blockId: BLOCK, status: 'completed' }, token), context({ id: ID })),
    await route('public/sessions/[id]/finish').POST(request({}, token), context({ id: ID })),
    await route('public/sessions/[id]/tasks/[blockId]').POST(request({}, token), context({ id: ID, blockId: BLOCK })),
  ];
  for (const response of responses) {
    assert.equal(response.status, 429);
    assert.equal(response.headers.get('retry-after'), '60');
  }
  assert.equal(limited[0], '9.9.9.9');
  assert.equal(calls.length, 0);
});

test('rate limit is skipped only in local development without Upstash', async () => {
  for (const [env, status] of [[{ NODE_ENV: 'development' }, 200], [{ NODE_ENV: 'production' }, 429], [{}, 429]]) {
    const { route } = setup({ allowed: false, env });
    const response = await route('public/studies/[slug]').GET(new Request('https://app.test/x'), context({ slug: SLUG }));
    assert.equal(response.status, status);
  }
});

test('public routes require consent, well formed input and a session token', async () => {
  const { route, calls } = setup();
  const start = route('public/studies/[slug]/sessions');
  assert.equal((await start.POST(request({ consent: false, isTest: false }), context({ slug: SLUG }))).status, 400);
  assert.equal((await start.POST(request({ consent: true, isTest: false, extra: 1 }), context({ slug: SLUG }))).status, 400);
  assert.equal((await start.POST(request({ consent: true, isTest: false }), context({ slug: '../x' }))).status, 404);
  const answers = route('public/sessions/[id]/responses');
  assert.equal((await answers.POST(request({ blockId: BLOCK, status: 'completed' }), context({ id: ID }))).status, 401);
  assert.equal((await answers.POST(request({ blockId: 'x', status: 'completed' }, token), context({ id: ID }))).status, 400);
  assert.equal((await answers.POST(request({ blockId: BLOCK, status: 'completed', value: { html: 'x' } }, token), context({ id: ID }))).status, 400);
  assert.equal((await answers.POST(request('x'.repeat(100_001), token), context({ id: ID }))).status, 413);
  assert.equal(calls.length, 0);
  assert.equal((await answers.POST(request({ blockId: BLOCK, status: 'completed', value: { value: 3 } }, token), context({ id: ID }))).status, 200);
  assert.deepEqual(plain(calls[0].slice(1)), [ID, 'secret', { blockId: BLOCK, status: 'completed', value: { value: 3 } }]);
});

test('task progress needs a token and clicks within bounds', async () => {
  const { route, calls } = setup();
  const task = route('public/sessions/[id]/tasks/[blockId]');
  const send = (body, headers = token, blockId = BLOCK) => task.POST(request(body, headers), context({ id: ID, blockId }));
  const click = { s: BLOCK, x: 0.5, y: 0.5, t: 10 };
  assert.equal((await send({}, {})).status, 401);
  assert.equal((await send({}, token, 'x')).status, 404);
  assert.equal((await send({ clicks: [{ ...click, x: 2 }] })).status, 400);
  assert.equal((await send({ clicks: Array(501).fill(click) })).status, 400);
  assert.equal((await send({ variant: 'A' })).status, 400);
  assert.equal((await send('x'.repeat(100_001))).status, 413);
  assert.equal(calls.length, 0);
  assert.equal((await send({ clicks: [click] })).status, 200);
  assert.deepEqual(plain(calls[0].slice(1)), [ID, 'secret', BLOCK, [click]]);
});

test('sidebar links to the native Investigación page; Usuarios stays owner-only', async () => {
  for (const role of ['member', 'owner']) {
    const link = loadTs('../components/sidebar-link.tsx', {
      'next/link': { default: (props) => React.createElement('a', props) },
      'next/navigation': { usePathname: () => '/research/abc' },
    });
    const layout = loadTs('../app/(dashboard)/layout.tsx', {
      '@/auth': { auth: async () => ({ user: { id: ID, email: 'a@example.com', role } }), signOut: async () => {} },
      '@/components/sidebar-link': link,
      'next/server': { connection: async () => {} },
      'next/image': { default: () => null },
    });
    const html = renderToStaticMarkup(await layout.default({ children: null }));
    assert.match(html, /<a href="\/research" aria-current="page"[^>]*>Investigación<\/a>/);
    assert.ok(html.indexOf('Inicio') < html.indexOf('Investigación'));
    assert.equal(html.includes('Usuarios'), role === 'owner');
    assert.equal(html.includes('/api/sso'), false);
  }
});
