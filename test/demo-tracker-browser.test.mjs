// The demo prototype in a real browser: Chrome decides which cookies each request carries, and the
// server learns who is calling only from the Cookie header that actually arrives. The route and
// API handlers are the real ones; only their data layer is replaced by recorders.
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromePath, renderInChrome } from './browser.mjs';
import { loadTs } from './load-ts.mjs';

const demo = loadTs('../lib/demo.ts');
const FLAGS = { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' };
const GUEST_COOKIE = 'guest-session';
const project = {
  id: demo.DEMO_PROJECT_ID, slug: demo.DEMO_PROJECT_SLUG, status: 'active', ingestToken: 'demo-ingest-token',
  replayEnabled: false, replayRetentionDays: 14, taskProtocol: null, screenCatalog: [], hotspotCatalog: [],
};

function server() {
  const cookies = new AsyncLocalStorage();
  const writes = [];
  const requests = [];
  // Stands in for Auth.js decoding its JWT cookie: the identity comes only from the received header.
  const auth = async () => {
    const header = cookies.getStore() ?? '';
    const token = header.split(/;\s*/).find((pair) => pair.startsWith('authjs.session-token='))?.split('=')[1];
    return token === GUEST_COOKIE ? { user: { id: demo.DEMO_GUEST_ID, email: demo.GUEST_EMAIL, role: 'viewer' } } : null;
  };
  const allow = { limit: async () => ({ success: true, reset: 0 }) };
  const globals = { process: { env: FLAGS }, crypto: globalThis.crypto, Headers, AbortSignal, setTimeout };
  const shared = {
    '@/auth': { auth },
    'next/server': { connection: async () => {}, NextResponse: { json: (...args) => Response.json(...args) } },
    '@/lib/ratelimit': new Proxy({}, { get: () => allow }),
    '@/lib/public-project': { getPublicProject: async (request) => request.headers.get('x-project-token') === project.ingestToken
      ? { project, ip: '127.0.0.1' } : { response: Response.json({ error: 'unauthorized' }, { status: 401 }) } },
    '@/lib/replay-invitations': { credentialDigest: () => null, validateInvitation: async () => null, sessionPossession: async () => true },
    '@/lib/sessions': {
      isSessionId: (value) => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value),
      upsertSession: async (input) => { writes.push({ kind: 'session', id: input.sessionId }); return { id: input.sessionId, projectId: project.id }; },
      insertEvents: async (_project, _session, events) => { writes.push({ kind: 'events', types: events.map((event) => event.type) }); },
    },
    '@/lib/mousemove': { upsertMousemoveGrid: async () => { writes.push({ kind: 'mousemove' }); } },
    '@/lib/ingest-budget': { reserveIngestBudget: async () => true },
    '@/lib/db': { db: { update: () => ({ set: () => ({ where: async () => { writes.push({ kind: 'catalog' }); } }) }) } },
    '@/db/schema': loadTs('../db/schema.ts'),
    '@/lib/invitation-token': { invitationMode: () => 'off', invitationKeyConfigured: () => false },
    '@/lib/study-protocol': { createStudyProgress: () => undefined, publicStudyProgress: (value) => value },
    '@/lib/study-service': { getSessionStudy: async () => null, verifyModeratorToken: async () => {}, reconcileStudyInactivity: async () => {} },
    '@/lib/replay': { admitReplay: async () => null, isReplaySampled: () => false, getReplayUsage: async () => ({}), resolveReplayDecision: () => ({ enabled: false }) },
    '@/lib/projects': { getProjectBySlug: async () => project },
  };
  const routes = {
    'GET /demo/kora': loadTs('../app/demo/kora/route.ts', shared, globals).GET,
    'GET /api/ingest': loadTs('../app/api/ingest/route.ts', shared, globals).GET,
    'POST /api/ingest': loadTs('../app/api/ingest/route.ts', shared, globals).POST,
    'POST /api/sessions': loadTs('../app/api/sessions/route.ts', shared, globals).POST,
  };

  async function handle(incoming, outgoing) {
    const path = incoming.url.split('?')[0];
    const handler = routes[`${incoming.method} ${path}`];
    const chunks = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const headers = new Headers(Object.entries(incoming.headers).map(([name, value]) => [name, String(value)]));
    const request = new Request(`http://${incoming.headers.host}${incoming.url}`, {
      method: incoming.method, headers, body: ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks),
    });
    const response = handler ? await cookies.run(incoming.headers.cookie ?? '', () => handler(request)) : new Response(null, { status: 404 });
    if (path.startsWith('/api/')) requests.push({ method: incoming.method, path, cookie: incoming.headers.cookie ?? null, status: response.status });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    return true;
  }
  return { handle, writes, requests, routes, cookies };
}

const skip = !chromePath && 'Chrome not found (set CHROME_PATH)';

test('a signed-in guest viewing the demo prototype records nothing; an anonymous visitor does', { skip }, async (t) => {
  const app = server();
  // The page as an anonymous visitor gets it, kept as a static copy: a cached page, or any other
  // prototype served by Tread itself, still carries the tracker.
  const withTracker = await (await app.cookies.run('', () => app.routes['GET /demo/kora'](new Request('http://app.test/demo/kora')))).text();
  assert.match(withTracker, /tracker\.js/);
  const browser = await renderInChrome({
    routes: {
      '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url)) },
      '/cached-kora': { type: 'text/html', body: withTracker },
    },
    handle: app.handle,
  });
  t.after(browser.close);
  const open = async (path) => {
    await browser.send('Page.enable');
    await browser.send('Page.navigate', { url: `${browser.origin}${path}` });
    await browser.waitFor(`location.pathname === ${JSON.stringify(path)} && document.readyState === 'complete'`);
  };
  const consentAndBrowse = async () => {
    await browser.waitFor(`document.getElementById('pt-consent')`);
    await browser.evaluate(`(async () => {
      document.getElementById('pt-consent').click();
      document.querySelector('#pt-overlay button').click();
      for (const target of ['menu', 'pago']) document.querySelector('[data-go="' + target + '"]').click();
      window.PrototypeTracker.finish();
      await new Promise((resolve) => setTimeout(resolve, 300));
    })()`);
  };

  // Anonymous visitor: the tracker runs and the visit is recorded.
  await open('/demo/kora');
  await consentAndBrowse();
  const deadline = Date.now() + 5000;
  while (!app.writes.some((write) => write.kind === 'events') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(app.writes.some((write) => write.kind === 'session'), 'the anonymous session is recorded');
  assert.ok(app.writes.some((write) => write.kind === 'events' && write.types.includes('click')), 'its clicks are recorded');
  // The tracker's own completion mark may travel; a sign-in never does for an anonymous visitor.
  assert.ok(app.requests.every((request) => !/authjs/.test(request.cookie ?? '')), JSON.stringify(app.requests));
  assert.equal(app.requests.find((request) => request.path === '/api/sessions').status, 201);

  // The browser now holds the guest sign-in, as after "Entrar como invitado".
  await browser.send('Network.enable');
  // Forget the first visit's completion mark, so the tracker would start again.
  await browser.send('Network.clearBrowserCookies');
  await browser.evaluate('localStorage.clear()');
  await browser.send('Network.setCookie', { name: 'authjs.session-token', value: GUEST_COOKIE, url: browser.origin, httpOnly: true, sameSite: 'Lax' });
  app.writes.length = 0;
  app.requests.length = 0;

  // The guest opens the demo prototype: no tracker on the page, no request, nothing recorded.
  await open('/demo/kora');
  assert.equal(await browser.evaluate(`Boolean(document.querySelector('script[src*="tracker.js"]') || window.PrototypeTracker)`), false);
  assert.match(await browser.evaluate(`document.querySelector('[role=status]').textContent`), /no registra/);
  await browser.evaluate(`(async () => {
    for (const target of ['menu', 'pago']) document.querySelector('[data-go="' + target + '"]').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
  })()`);
  assert.deepEqual(app.requests, []);
  assert.deepEqual(app.writes, []);

  // A same-origin page that still embeds the tracker: the browser now sends the guest cookie, the
  // server refuses the session and the tracker stops. Only the read-only status check succeeds.
  await open('/cached-kora');
  await consentAndBrowse();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const session = app.requests.find((request) => request.path === '/api/sessions');
  assert.ok(session, 'the tracker tried to start a session');
  assert.match(session.cookie, new RegExp(`authjs\\.session-token=${GUEST_COOKIE}`), 'the browser sent the sign-in');
  assert.equal(session.status, 403);
  assert.deepEqual(app.requests.filter((request) => request.method === 'POST' && request.status !== 403), [], 'no write was accepted');
  assert.deepEqual(app.writes, []);
});
