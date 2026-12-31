// The two steps through the real Auth.js core: what the browser can and cannot get from each request.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as authCore from '@auth/core';
import { AuthError, CredentialsSignin } from '@auth/core/errors';
import { ADMIN, setup } from './mfa-harness.mjs';
import { loadTs } from './load-ts.mjs';

async function flow(t) {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network request'); });
  const s = setup({}, t);
  const { secret } = await s.enroll();
  s.advance(60_000);
  const config = { ...s.config, providers: s.config.providers.filter((p) => p.id === 'credentials'),
    basePath: '/api/auth', secret: 'local-test-secret-never-used-outside-tests', trustHost: true, logger: { error() {} } };
  const headers = new Headers({ host: 'app.test', 'x-forwarded-proto': 'https', 'x-forwarded-for': '192.0.2.17' });
  const cookies = new Map();
  const { signIn } = loadTs('../node_modules/next-auth/lib/actions.js', {
    '@auth/core': authCore,
    'next/headers': { headers: async () => headers, cookies: async () => ({ set: (name, value) => cookies.set(name, value) }) },
    'next/navigation': { redirect: (url) => { throw new Error(`NEXT_REDIRECT:${url}`); } },
  }, { Headers, FormData, URLSearchParams });
  const actions = loadTs('../app/login/actions.ts', {
    'next-auth': { AuthError, CredentialsSignin },
    '@/auth': { signIn: (provider, options) => signIn(provider, options, undefined, config) },
    'next/navigation': { redirect: (url) => { throw new Error(`NEXT_REDIRECT:${url}`); } },
  });
  const route = (request) => authCore.Auth(request, config);
  const csrf = await route(new Request('https://app.test/api/auth/csrf', { headers }));
  const { csrfToken } = await csrf.json();
  const cookie = csrf.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  const post = (fields) => route(new Request('https://app.test/api/auth/callback/credentials', {
    method: 'POST', headers: { ...Object.fromEntries(headers), cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...fields, csrfToken }),
  }));
  const form = (fields) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const sessionCookie = (response) => response.headers.getSetCookie().find((value) => /session-token=/.test(value));
  return { s, secret, actions, post, form, cookies, sessionCookie };
}

test('the callback route: a right password for an enrolled admin sets no session and exposes no challenge', async (t) => {
  const { post, sessionCookie } = await flow(t);
  const response = await post({ email: ADMIN.email, password: 'correct' });
  const location = new URL(response.headers.get('location'));
  assert.equal(location.searchParams.get('error'), 'CredentialsSignin');
  assert.equal(location.searchParams.get('code'), 'mfa_required');
  assert.equal(sessionCookie(response), undefined);
  assert.ok(![...location.searchParams.values()].some((value) => value.startsWith('v1.')), 'no token in the URL');
  const wrong = await post({ email: ADMIN.email, password: 'wrong' });
  assert.equal(new URL(wrong.headers.get('location')).searchParams.get('code'), 'credentials');
  assert.equal(sessionCookie(wrong), undefined);
});

test('the callback route: the session cookie appears only with a challenge and a right code', async (t) => {
  const { s, secret, post, sessionCookie } = await flow(t);
  const token = (await s.password()).challenge;
  for (const fields of [{ mfaToken: token, mfaCode: '000000' }, { mfaToken: 'forged', mfaCode: s.codeAt(secret) }, { mfaToken: token }]) {
    const response = await post(fields);
    assert.equal(new URL(response.headers.get('location')).searchParams.get('error'), 'CredentialsSignin');
    assert.equal(sessionCookie(response), undefined);
  }
  const ok = await post({ mfaToken: token, mfaCode: s.codeAt(secret) });
  assert.ok(sessionCookie(ok), 'session cookie after the second step');
  assert.ok(!new URL(ok.headers.get('location'), 'https://app.test').searchParams.has('error'));
  const replay = await post({ mfaToken: token, mfaCode: s.codeAt(secret) });
  assert.equal(sessionCookie(replay), undefined, 'the same code does not open a second session');
});

test('server actions: password step returns the challenge, code step signs in, failures read the same', async (t) => {
  const { s, secret, actions, form, cookies } = await flow(t);
  const first = await actions.loginAction(undefined, form({ email: ADMIN.email, password: 'correct' }));
  assert.equal(typeof first.challenge, 'string');
  assert.equal(first.error, undefined);
  assert.equal(s.challenge.verifyChallenge(first.challenge).adminId, ADMIN.id);
  assert.equal([...cookies.keys()].filter((name) => /session-token/.test(name)).length, 0, 'no session yet');

  const wrongPassword = await actions.loginAction(undefined, form({ email: ADMIN.email, password: 'wrong' }));
  assert.equal(wrongPassword.error, 'Correo o contraseña incorrectos.');
  assert.equal(wrongPassword.challenge, undefined);

  const messages = new Set();
  for (const code of ['000000', 'not a code', '', s.codeAt(secret, 5)]) {
    const failed = await actions.mfaLoginAction(undefined, form({ challenge: first.challenge, code }));
    messages.add(failed.error);
    assert.equal(failed.challenge, first.challenge, 'the person can try again');
  }
  const forged = await actions.mfaLoginAction(undefined, form({ challenge: 'forged', code: s.codeAt(secret) }));
  messages.add(forged.error);
  const missing = await actions.mfaLoginAction(undefined, form({ code: s.codeAt(secret) }));
  messages.add(missing.error);
  assert.equal(messages.size, 1, 'one message for every failure');
  assert.equal([...messages][0], 'Código incorrecto o vencido. Si el problema continúa, vuelve a ingresar tu contraseña.');
  assert.ok(![...cookies.keys()].some((name) => /session-token/.test(name)), 'failures set no session');

  await assert.rejects(actions.mfaLoginAction(undefined, form({ challenge: first.challenge, code: s.codeAt(secret) })), /NEXT_REDIRECT:https:\/\/app\.test\/$/);
  assert.ok([...cookies.keys()].some((name) => /session-token/.test(name)), 'session cookie set by the successful second step');
});
