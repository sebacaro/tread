import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match.js';
import { loadTs } from './load-ts.mjs';
import { z } from 'zod';

const config = loadTs('../next.config.ts', {}, { __dirname: fileURLToPath(new URL('../', import.meta.url)) }).default;
const rules = await config.headers();
function headers(path) {
  const result = new Headers();
  for (const rule of rules) {
    if (getPathMatch(rule.source)(path)) {
      for (const { key, value } of rule.headers) result.set(key, value);
    }
  }
  return result;
}

const publicPaths = [
  '/tracker.js', '/replay.js', '/study.js', '/_next/static/chunk.js',
  '/api/ingest', '/api/sessions', '/api/sessions/id/finish', '/api/sessions/id/tasks',
  '/api/replay', '/api/replay/withdraw', '/api/research/public/studies/slug',
  '/api/research/public/sessions/id/responses', '/api/research/public/reports/token/images/image.png',
  '/share', '/share/slug', '/s', '/s/slug', '/r', '/r/token',
];

function pages(directory, prefix = '') {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return pages(new URL(`${entry.name}/`, directory), `${prefix}/${entry.name.replace(/\[.*?\]/g, 'id')}`);
    return entry.name === 'page.tsx' ? [prefix || '/'] : [];
  });
}
const dashboardPaths = [...pages(new URL('../app/(dashboard)/', import.meta.url)), '/login'];

test('baseline headers cover every dashboard page, public embed, API and static script', () => {
  for (const path of [...dashboardPaths, ...publicPaths, '/api/auth/callback/google']) {
    const actual = headers(path);
    assert.equal(actual.get('X-Content-Type-Options'), 'nosniff', path);
    assert.equal(actual.get('Referrer-Policy'), /^\/(r|share)(?:\/|$)/.test(path) ? 'no-referrer' : 'strict-origin-when-cross-origin', path);
    assert.equal(actual.get('Permissions-Policy'), 'camera=(), microphone=(), geolocation=()', path);
    assert.equal(actual.get('Strict-Transport-Security'), 'max-age=15552000', path);
  }
});

test('only dashboard pages and login get enforced CSP and enforced anti-framing', () => {
  for (const path of dashboardPaths) {
    const actual = headers(path);
    assert.equal(actual.get('X-Frame-Options'), 'DENY', path);
    assert.equal(actual.get('Content-Security-Policy-Report-Only'), null, path);
    const csp = actual.get('Content-Security-Policy');
    assert.ok(csp, path);
    const directives = new Map(csp.split('; ').map((directive) => {
      const [name, ...values] = directive.split(' ');
      return [name, values.join(' ')];
    }));
    assert.equal(directives.get('default-src'), "'self'");
    assert.equal(directives.get('script-src'), "'self' 'unsafe-inline'");
    assert.equal(directives.get('object-src'), "'none'");
    assert.equal(directives.get('base-uri'), "'self'");
    assert.equal(directives.get('frame-ancestors'), "'none'");
    assert.equal(directives.get('form-action'), "'self' https://accounts.google.com");
    for (const kind of ['style', 'img', 'font', 'media']) assert.ok(directives.get(`${kind}-src`).includes('https:'), `replay ${kind}`);
    assert.equal(directives.get('img-src'), "'self' data: blob: https:");
    assert.equal(directives.get('media-src'), "'self' blob: https:");
    assert.equal(directives.get('worker-src'), "'self' blob:");
    assert.equal(directives.get('frame-src'), "'self' blob: https:");
    assert.equal(directives.get('connect-src'), "'self'");
  }
  for (const path of [...publicPaths, '/api/auth/callback/google', '/api/projects/id', '/researcher', '/administrator']) {
    for (const key of ['X-Frame-Options', 'Content-Security-Policy', 'Content-Security-Policy-Report-Only']) {
      assert.equal(headers(path).get(key), null, `${path}: ${key}`);
    }
  }
});

test('public CORS and secret report referrer rules survive header ordering', () => {
  for (const path of publicPaths.filter((path) => /^\/api\/(ingest|sessions|replay)(\/|$)/.test(path))) {
    const actual = headers(path);
    assert.equal(actual.get('Access-Control-Allow-Origin'), '*', path);
    assert.equal(actual.get('Access-Control-Allow-Methods'), path === '/api/ingest' ? 'GET, POST, OPTIONS' : 'POST, OPTIONS', path);
    assert.equal(actual.get('Access-Control-Allow-Headers'), 'Content-Type, x-project-token, Authorization, x-session-credential, x-moderator-token', path);
  }
  assert.equal(headers('/api/projects/id').get('Access-Control-Allow-Origin'), null);
  for (const path of ['/r', '/r/token', '/r/token/']) {
    assert.equal(headers(path).get('Referrer-Policy'), 'no-referrer', path);
    assert.equal(headers(path).get('X-Robots-Tag'), 'noindex, nofollow', path);
  }
});

test('development alone allows eval for the Next.js debugger', async () => {
  for (const mode of ['development', 'production']) {
    const config = loadTs('../next.config.ts', {}, { __dirname: fileURLToPath(new URL('../', import.meta.url)), process: { env: { NODE_ENV: mode } } }).default;
    const rule = (await config.headers()).find(rule => rule.source === '/login');
    const csp = rule.headers.find(header => header.key === 'Content-Security-Policy').value;
    assert.equal(csp.includes("'unsafe-eval'"), mode === 'development');
    assert.ok(!csp.includes('nonce-'));
  }
});

test('client validation works without probing or compiling Function under CSP', () => {
  const originalFunction = globalThis.Function;
  const originalJitless = z.config().jitless;
  let evalAttempts = 0;
  try {
    globalThis.Function = function () { evalAttempts++; throw new Error('eval blocked by CSP'); };
    loadTs('../instrumentation-client.ts', { zod: { z } });
    assert.equal(z.config().jitless, true);
    const schema = z.object({ name: z.string().min(1) }).strict();
    assert.deepEqual(schema.parse({ name: 'CSP' }), { name: 'CSP' });
    assert.equal(schema.safeParse({ name: '' }).success, false);
    assert.equal(schema.safeParse({ name: 'CSP', extra: true }).success, false);
    assert.equal(evalAttempts, 0);
  } finally {
    globalThis.Function = originalFunction;
    z.config({ jitless: originalJitless });
  }
});
