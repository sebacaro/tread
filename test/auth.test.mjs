import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import bcrypt from 'bcryptjs';
import { PgDialect } from 'drizzle-orm/pg-core';
import * as authCore from '@auth/core';
import { AuthError, CredentialsSignin } from '@auth/core/errors';
import { loadTs } from './load-ts.mjs';

const schema = loadTs('../db/schema.ts');
const admin = { id: '11111111-1111-4111-8111-111111111111', email: 'team@example.com', role: 'owner', isActive: true, passwordHash: 'hash' };

function setup(row = admin, options = {}) {
  const globals = options.env ? { process: { env: options.env } } : {};
  let now = 0;
  const limits = [];
  const hashes = [];
  const queries = [];
  class Ratelimit {
    static slidingWindow(count, window) { return { count, window }; }
    constructor(config) { this.config = config; this.attempts = new Map(); limits.push(this); }
    async limit(key) {
      if (options.failure === this.config.prefix) throw new Error('Redis unavailable');
      if (options.timeout === this.config.prefix) return { success: true, reason: 'timeout' };
      const { count, window } = this.config.limiter;
      const milliseconds = Number(window.split(' ')[0]) * 60_000;
      const attempts = (this.attempts.get(key) ?? []).filter((time) => time > now - milliseconds);
      // shortcut: exact sliding-window mock; use local Redis when validating SDK window weights.
      const success = attempts.length < count;
      if (success) attempts.push(now);
      this.attempts.set(key, attempts);
      return { success };
    }
  }
  const ratelimits = loadTs('../lib/ratelimit.ts', {
    '@upstash/ratelimit': { Ratelimit }, '@upstash/redis': { Redis: class {} },
  });
  let config;
  let reads = 0;
  let comparisons = 0;
  loadTs('../auth.ts', {
    'next-auth': { default: (value) => { config = value; return {}; }, CredentialsSignin },
    // Nobody is enrolled in these tests; test/mfa-login.test.mjs covers the second factor.
    '@/lib/mfa/store': { isMfaEnabled: async () => false },
    'next-auth/providers/credentials': { default: (options) => ({ id: 'credentials', type: 'credentials', ...options }) },
    'next-auth/providers/google': { default: () => ({ id: 'google' }) },
    bcryptjs: { default: { compare: async (password, hash) => { comparisons++; hashes.push(hash); return password === 'correct'; } } },
    '@/lib/db': { db: { select: () => { reads++; return { from: () => ({ where: (condition) => { queries.push(new PgDialect().sqlToQuery(condition)); return { limit: async () => row ? [row] : [] }; } }) }; } } },
    '@/db/schema': schema,
    '@/lib/ratelimit': ratelimits,
  }, globals);
  return { config, limits, hashes, queries, advance: (ms) => { now += ms; },
    authorize: (email = admin.email, password = 'correct', ip = '192.0.2.1') => config.providers.find((p) => p.id === 'credentials').authorize(
      { email, password }, new Request('https://app.test/api/auth/callback/credentials', { headers: ip ? { 'x-forwarded-for': ip } : {} })),
    get reads() { return reads; }, get comparisons() { return comparisons; } };
}

test('Google joins Credentials and only verified, allowlisted, active emails can sign in', async () => {
  // Without both Google credentials the provider is left out, so no Google door exists.
  assert.deepEqual([...setup().config.providers.map((provider) => provider.id)].sort(), ['credentials', 'guest']);
  assert.equal(setup(admin, { env: { AUTH_GOOGLE_ID: 'id' } }).config.providers.length, 2);
  const s = setup(admin, { env: { AUTH_GOOGLE_ID: 'id', AUTH_GOOGLE_SECRET: 'secret' } });
  assert.equal(s.config.providers.length, 3);
  assert.ok(s.config.providers.some((provider) => provider.id === 'guest'));
  const user = { id: 'google-subject', email: admin.email };
  assert.equal(await s.config.callbacks.signIn({ account: { provider: 'google' }, profile: { email: ' TEAM@example.com ', email_verified: true }, user }), true);
  assert.equal(user.id, admin.id, 'Google subject must never become the local admin ID');
  for (const row of [null, { ...admin, isActive: false }]) {
    const denied = setup(row);
    assert.equal(await denied.config.callbacks.signIn({ account: { provider: 'google' }, profile: { email: admin.email, email_verified: true }, user: {} }), '/login?error=GoogleAccessDenied');
  }
  for (const profile of [{}, { email: admin.email }, { email: admin.email, email_verified: false }, { email_verified: true }]) {
    const denied = setup();
    assert.equal(await denied.config.callbacks.signIn({ account: { provider: 'google' }, profile, user: {} }), '/login?error=GoogleAccessDenied');
    assert.equal(denied.reads, 0);
  }
  assert.equal(await s.config.callbacks.signIn({ account: { provider: 'credentials' }, user: {} }), true);
});

test('guest sign-in works only in demo mode, stays a viewer, and cannot use a password', async () => {
  // The seeded guest (lib/demo.ts DEMO_GUEST_ID).
  const guest = { id: '11111111-1111-4111-8111-111111111111', email: 'guest@example.com', role: 'viewer', isActive: true, passwordHash: 'hash' };
  const off = setup(guest);
  assert.equal(await off.config.providers.find((provider) => provider.id === 'guest').authorize(), null);
  const publicOnly = setup(guest, { env: { NEXT_PUBLIC_DEMO_MODE: 'true' } });
  assert.equal(await publicOnly.config.providers.find((provider) => provider.id === 'guest').authorize(), null);
  const on = setup(guest, { env: { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' } });
  const signedIn = await on.config.providers.find((provider) => provider.id === 'guest').authorize();
  assert.equal(signedIn.id, guest.id);
  assert.equal(signedIn.email, guest.email);
  assert.equal(await on.authorize(guest.email, 'correct'), null);
  const token = await on.config.callbacks.jwt({ token: {}, user: { id: guest.id } });
  assert.equal(token.role, 'viewer');
  const promoted = setup({ ...guest, role: 'owner' }, { env: { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' } });
  assert.equal(await promoted.config.callbacks.jwt({ token: { id: guest.id, role: 'owner' } }), null);
  const disabled = setup(guest);
  assert.equal(await disabled.config.callbacks.jwt({ token: { id: guest.id, role: 'viewer' } }), null);
  // An imported account that holds the guest's email under another id is not the demo guest.
  const imported = { ...guest, id: '99999999-9999-4999-8999-999999999999', email: ' Guest@Example.com' };
  const other = setup(imported, { env: { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' } });
  assert.equal(await other.config.providers.find((provider) => provider.id === 'guest').authorize(), null);
  assert.equal(await other.config.callbacks.jwt({ token: { id: imported.id, role: 'viewer' } }), null);
});

test('Credentials still checks bcrypt; missing, inactive and Google-only accounts cannot use passwords', async () => {
  const s = setup();
  assert.equal((await s.authorize()).id, admin.id);
  assert.equal(await s.authorize(admin.email, 'wrong'), null);
  assert.equal(await s.config.providers.find((p) => p.id === 'credentials').authorize({ email: [], password: 'correct' }), null);
  for (const row of [null, { ...admin, isActive: false }, { ...admin, passwordHash: '' }]) {
    const denied = setup(row);
    assert.equal(await denied.authorize(), null);
    assert.equal(denied.comparisons, 1);
  }
});

test('JWT and session use DB identity/role, refresh old roles and revoke disabled or deleted users', async () => {
  const s = setup({ ...admin, role: 'member' });
  const token = await s.config.callbacks.jwt({ token: { id: admin.id, role: 'owner' }, trigger: 'update', session: { user: { role: 'owner' } } });
  assert.equal(token.role, 'editor', 'an account from before roles keeps editing, never more');
  assert.equal(token.id, admin.id);
  const session = await s.config.callbacks.session({ session: { user: {} }, token });
  assert.equal(session.user.role, 'editor');
  assert.equal(session.user.id, admin.id);
  const initial = await setup().config.callbacks.jwt({ token: {}, user: { id: admin.id } });
  assert.equal(initial.role, 'owner');
  for (const row of [null, { ...admin, isActive: false }]) {
    assert.equal(await setup(row).config.callbacks.jwt({ token: { id: admin.id, role: 'owner' } }), null);
  }
  const invalid = setup();
  assert.equal(await invalid.config.callbacks.jwt({ token: {} }), null);
  assert.equal(invalid.reads, 0);
});

test('roles migration turns active members into editors, promotes nobody and only widens the check', () => {
  const migration = readFileSync(new URL('../db/migrations/0015_roles.sql', import.meta.url), 'utf8');
  assert.match(migration, /update app\.admins set role = 'editor' where is_active and role = 'member'/i);
  assert.doesNotMatch(migration, /set role = 'owner'/i);
  assert.match(migration, /check \(role in \('owner', 'member', 'editor', 'viewer'\)\)/i);
  assert.match(migration, /raise exception 'last_owner'/i);
  assert.doesNotMatch(migration, /drop (table|column)|delete from|truncate/i);
});

test('SQL migration defaults existing accounts to active members, constrains roles and canonicalizes identity uniqueness', () => {
  const migration = readFileSync(new URL('../db/migrations/0008_admin_roles.sql', import.meta.url), 'utf8');
  assert.match(migration, /role text not null default 'member'/i);
  assert.match(migration, /check \(role in \('owner', 'member'\)\)/i);
  assert.match(migration, /is_active boolean not null default true/i);
  assert.match(migration, /unique index.*\(lower\(btrim\(email\)\)\)/i);
  assert.doesNotMatch(migration, /^\s*(begin|commit);/im, 'the Neon HTTP migration runner executes each statement in a separate request');
  assert.equal(schema.admins.role.default, 'viewer');
  assert.equal(schema.admins.isActive.default, true);
});


test('login limits before DB/bcrypt: 10 per IP in 10 minutes and 5 per normalized email in 15 minutes', async () => {
  const s = setup();
  assert.equal(s.limits.find((limit) => limit.config.prefix === 'ratelimit:login-ip').config.timeout, 3000);
  assert.equal(s.limits.find((limit) => limit.config.prefix === 'ratelimit:login-email').config.timeout, 3000);
  for (let i = 0; i < 10; i++) assert.ok(await s.authorize(`user${i}@example.com`));
  assert.equal(await s.authorize('another@example.com'), null);
  assert.equal(s.reads, 10);
  assert.equal(s.comparisons, 10);
  s.advance(10 * 60_000);
  assert.ok(await s.authorize('another@example.com'));

  const e = setup();
  for (let i = 0; i < 5; i++) assert.ok(await e.authorize(i % 2 ? ' TEAM@EXAMPLE.COM ' : admin.email, 'correct', `192.0.2.${i}`));
  assert.equal(await e.authorize(admin.email, 'correct', '198.51.100.1'), null);
  assert.equal(e.reads, 5);
  e.advance(10 * 60_000);
  assert.equal(await e.authorize(admin.email, 'correct', '198.51.100.2'), null);
  e.advance(5 * 60_000);
  assert.ok(await e.authorize(admin.email, 'correct', '198.51.100.3'));
});

test('the proxy-appended (last) forwarded address and the missing-IP fallback share their respective budgets', async () => {
  for (const ip of ['192.0.2.1', '']) {
    const s = setup();
    // Entries before the last one come from the client and change on every attempt here.
    for (let i = 0; i < 10; i++) assert.ok(await s.authorize(`user${i}@example.com`, 'correct', ip ? `198.51.100.${i}, ${ip} ` : ''));
    assert.equal(await s.authorize('blocked@example.com', 'correct', ip), null);
    assert.equal(s.reads, 10);
  }
});

test('Redis errors and Upstash fail-open timeout responses reject login before DB or bcrypt', async () => {
  for (const prefix of ['ratelimit:login-ip', 'ratelimit:login-email']) {
    for (const options of [{ failure: prefix }, { timeout: prefix }]) {
      const s = setup(admin, options);
      assert.equal(await s.authorize(), null);
      assert.equal(s.reads, 0);
      assert.equal(s.comparisons, 0);
      if (prefix === 'ratelimit:login-ip') assert.equal(s.limits.find((limit) => limit.config.prefix === 'ratelimit:login-email').attempts.size, 0);
    }
  }
});

test('unknown account and wrong password do the same bcrypt work and return the same public error', async () => {
  class AuthError extends Error {}
  for (const row of [null, admin, { ...admin, isActive: false }, { ...admin, passwordHash: '' }]) {
    const s = setup(row);
    const actions = loadTs('../app/login/actions.ts', {
      'next-auth': { AuthError, CredentialsSignin: AuthError }, 'next/navigation': {},
      '@/auth': { signIn: async () => { assert.equal(await s.authorize(admin.email, 'wrong'), null); throw new AuthError(); } },
    });
    assert.equal((await actions.loginAction(undefined, new FormData())).error, 'Correo o contraseña incorrectos.');
    assert.equal(s.comparisons, 1);
    if (!row?.passwordHash) {
      assert.equal(bcrypt.getRounds(s.hashes[0]), 12);
      assert.equal(await bcrypt.compare('wrong', s.hashes[0]), false);
    }
  }
});


test('failed credentials consume the email budget before another password can be checked', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) assert.equal(await s.authorize(admin.email, 'wrong'), null);
  assert.equal(await s.authorize(), null);
  assert.equal(s.comparisons, 5);
  s.advance(15 * 60_000);
  assert.ok(await s.authorize());
});

test('a blocked IP cannot spend other emails budgets or block their login from another IP', async () => {
  const s = setup();
  for (let i = 0; i < 10; i++) assert.ok(await s.authorize(`user${i}@example.com`));
  const emailLimit = s.limits.find((limit) => limit.config.prefix === 'ratelimit:login-email');
  for (const email of ['victim@example.com', 'another@example.com']) {
    for (let i = 0; i < 5; i++) assert.equal(await s.authorize(email), null);
    assert.equal(emailLimit.attempts.has(email), false);
    assert.ok(await s.authorize(email, 'correct', '198.51.100.99'));
  }
  assert.equal(s.reads, 12);
});

test('credential lookup compares canonical SQL identity with a normalized bound email', async () => {
  const s = setup();
  await s.authorize(' TEAM@EXAMPLE.COM ');
  assert.equal(s.queries[0].sql, 'lower(btrim("app"."admins"."email")) = $1');
  assert.deepEqual(s.queries[0].params, ['team@example.com']);
});

test('form action and callback preserve the IP and share the email budget through Auth.js', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network request'); });
  const s = setup();
  const config = { ...s.config, providers: s.config.providers.filter((p) => p.id === 'credentials'),
    basePath: '/api/auth', secret: 'local-test-secret-never-used-outside-tests', trustHost: true,
    logger: { error: (error) => { assert.ok(error instanceof AuthError); } } };
  const ip = '192.0.2.17';
  const headers = new Headers({ host: 'app.test', 'x-forwarded-proto': 'https', 'x-forwarded-for': ip });
  const { signIn } = loadTs('../node_modules/next-auth/lib/actions.js', {
    '@auth/core': authCore,
    'next/headers': { headers: async () => headers, cookies: async () => ({ set() {} }) },
    'next/navigation': { redirect: () => { throw new Error('unexpected success redirect'); } },
  }, { Headers, FormData, URLSearchParams });
  const actions = loadTs('../app/login/actions.ts', {
    'next-auth': { AuthError, CredentialsSignin: AuthError }, 'next/navigation': {},
    '@/auth': { signIn: (provider, options) => signIn(provider, options, undefined, config) },
  });
  const route = loadTs('../app/api/auth/[...nextauth]/route.ts', {
    '@/auth': { handlers: { GET: (request) => authCore.Auth(request, config), POST: (request) => authCore.Auth(request, config) } },
  });
  const csrfResponse = await route.GET(new Request('https://app.test/api/auth/csrf', { headers }));
  const { csrfToken } = await csrfResponse.json();
  const cookie = csrfResponse.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  for (let i = 0; i < 6; i++) {
    const email = i % 2 ? ' TEAM@EXAMPLE.COM ' : admin.email;
    if (i % 2 === 0) {
      const form = new FormData();
      form.set('email', email);
      form.set('password', 'wrong');
      assert.equal((await actions.loginAction(undefined, form)).error, 'Correo o contraseña incorrectos.');
    } else {
      const response = await route.POST(new Request('https://app.test/api/auth/callback/credentials', {
        method: 'POST', headers: { ...Object.fromEntries(headers), cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ email, password: 'wrong', csrfToken }),
      }));
      assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'CredentialsSignin');
    }
    assert.equal(s.comparisons, Math.min(i + 1, 5));
  }
  const ipLimit = s.limits.find((limit) => limit.config.prefix === 'ratelimit:login-ip');
  assert.equal(ipLimit.attempts.get(ip).length, 6);
  assert.equal(ipLimit.attempts.has('unknown'), false);
});
