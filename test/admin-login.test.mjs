import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';

async function runScript(args, password = 'long-password!') {
  const queries = [];
  const exits = [];
  const messages = [];
  loadTs('../scripts/create-admin.ts', {
    bcryptjs: { default: { hash: async (_password, cost) => { assert.equal(cost, 12); return 'hashed'; } } },
    '@neondatabase/serverless': { neonConfig: {}, neon: () => ({ query: async (query, params) => { queries.push({ query, params }); return [{ id: 'local-id', email: params[0], role: params[2] }]; } }) },
  }, {
    process: {
      argv: ['node', 'script', ...args],
      env: { DATABASE_URL: 'postgres://test:test@localhost/test', NEON_LOCAL_PROXY: 'http://127.0.0.1:4444/sql' },
      exit: (code) => exits.push(code),
      stdin: {
        isTTY: true,
        setRawMode() {},
        resume() {},
        pause() {},
        setEncoding() {},
        on(event, listener) { if (event === 'data') queueMicrotask(() => listener(password + '\n')); },
        off() {},
      },
      stdout: { isTTY: true, write() { return true; } },
    },
    console: { log: (...args) => messages.push(args.join(' ')), error: (...args) => messages.push(args.join(' ')) },
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { queries, exits, messages };
}

test('CLI takes a role, keeps the current one when omitted, hashes passwords and reactivates on conflict', async () => {
  for (const role of [undefined, 'viewer', 'editor', 'owner']) {
    const s = await runScript([' TEAM@example.com ', ...(role ? [role] : [])]);
    assert.equal(s.exits.length, 0);
    assert.deepEqual(Array.from(s.queries[0].params), ['team@example.com', 'hashed', role ?? null]);
    assert.match(s.queries[0].query, /coalesce\(\$3::text, 'viewer'\)/);
    assert.match(s.queries[0].query, /on conflict \(lower\(btrim\(email\)\)\)/i);
    assert.match(s.queries[0].query, /role = coalesce\(\$3::text, app\.admins\.role\)/i);
    assert.match(s.queries[0].query, /is_active = true/i);
  }
});

test('CLI rejects invalid roles, emails or missing arguments before touching the database', async () => {
  for (const args of [[], ['bad'], ['team@example.com', 'admin'], ['team@example.com', 'member'], ['team@example.com', 'owner', 'extra'], ['team@example.com', 'long-password!']]) {
    const s = await runScript(args);
    assert.deepEqual(s.exits, [1]);
    assert.deepEqual(s.queries, []);
  }
});

test('login page maps OAuth denials and errors to clear messages without reflecting query strings', async () => {
  const page = loadTs('../app/login/page.tsx', {
    'next/server': { connection: async () => {} },
    './login-form': { default: () => null },
  });
  const denied = await page.default({ searchParams: Promise.resolve({ error: 'GoogleAccessDenied' }) });
  assert.match(denied.props.oauthError, /habilitada/);
  const mfa = await page.default({ searchParams: Promise.resolve({ error: 'GoogleMfaRequired' }) });
  assert.match(mfa.props.oauthError, /contraseña y código/);
  assert.doesNotMatch(mfa.props.oauthError, /habilitada/);
  const failed = await page.default({ searchParams: Promise.resolve({ error: '<script>unknown</script>' }) });
  assert.match(failed.props.oauthError, /No se pudo/);
  assert.doesNotMatch(failed.props.oauthError, /script/);
});

test('Google has its own login form, independent of required Credentials fields', () => {
  const { default: LoginForm } = loadTs('../app/login/login-form.tsx', {
    react: { ...React, useActionState: () => [undefined, '/credentials-action', false] },
    'next/image': { default: () => null },
    './actions': { loginAction: () => {}, googleLoginAction: '/google-action' },
  });
  assert.equal(typeof LoginForm, 'function');
  const html = renderToStaticMarkup(React.createElement(LoginForm, { oauthError: 'Cuenta no habilitada', googleEnabled: true }));
  assert.equal((html.match(/<form /g) ?? []).length, 2);
  assert.match(html, /action="\/google-action"[^>]*>[\s\S]*Continuar con Google/);
  assert.match(html, /role="alert"/);
  // Without Google credentials the button is not offered at all.
  const passwordOnly = renderToStaticMarkup(React.createElement(LoginForm, {}));
  assert.equal((passwordOnly.match(/<form /g) ?? []).length, 1);
  assert.doesNotMatch(passwordOnly, /Google/);
});

test('Google server action starts Google with a fixed dashboard redirect; Credentials errors remain in Spanish', async () => {
  class AuthError extends Error {}
  const calls = [];
  const google = { process: { env: { AUTH_GOOGLE_ID: 'id', AUTH_GOOGLE_SECRET: 'secret' } } };
  const unconfigured = loadTs('../app/login/actions.ts', {
    'next-auth': { AuthError, CredentialsSignin: AuthError },
    '@/auth': { signIn: async (...args) => { calls.push(args); } },
    'next/navigation': { redirect: (url) => { throw new Error(`redirect:${url}`); } },
  });
  await assert.rejects(unconfigured.googleLoginAction(), /redirect:\/login$/);
  assert.equal(calls.length, 0, 'no Google sign-in without its credentials');
  const actions = loadTs('../app/login/actions.ts', {
    'next-auth': { AuthError, CredentialsSignin: AuthError },
    '@/auth': { signIn: async (...args) => { calls.push(args); } },
    'next/navigation': { redirect: (url) => { throw new Error(`redirect:${url}`); } },
  }, google);
  assert.equal(typeof actions.googleLoginAction, 'function');
  await actions.googleLoginAction();
  assert.equal(calls[0][0], 'google');
  assert.equal(calls[0][1].redirectTo, '/');
  const failed = loadTs('../app/login/actions.ts', {
    'next-auth': { AuthError, CredentialsSignin: AuthError }, '@/auth': { signIn: async () => { throw new AuthError(); } },
    'next/navigation': { redirect: (url) => { throw new Error(`redirect:${url}`); } },
  }, google);
  assert.equal((await failed.loginAction(undefined, new FormData())).error, 'Correo o contraseña incorrectos.');
  await assert.rejects(failed.googleLoginAction(), /redirect:\/login\?error=GoogleSignIn/);
});


test('CLI rejects passwords below 14 characters before database access; accepts exactly 14', async () => {
  for (const password of ['', 'short', 'x'.repeat(13)]) {
    const s = await runScript(['team@example.com'], password);
    assert.deepEqual(s.exits, [1]);
    assert.deepEqual(s.queries, []);
  }
  assert.equal((await runScript(['team@example.com'], 'x'.repeat(14))).queries.length, 1);
});
