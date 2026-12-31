import { untrustedText } from '../dist/safety.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTreadRequest } from '../dist/auth.js';

function treadRequest(t, sessionNames = ['authjs.session-token'], base = 'https://tread.test') {
  const state = {
    csrfRequests: 0, logins: [], apiRequests: [],
    apiResponses: [], loginSucceeds: true, csrfStatus: 200, csrfToken: 'csrf-token',
  };
  const previousEmail = process.env.TREAD_ADMIN_EMAIL;
  const previousPassword = process.env.TREAD_ADMIN_PASSWORD;
  process.env.TREAD_ADMIN_EMAIL = 'admin+test@example.com';
  process.env.TREAD_ADMIN_PASSWORD = ' test&password=+ñ ';
  t.after(() => {
    if (previousEmail === undefined) delete process.env.TREAD_ADMIN_EMAIL;
    else process.env.TREAD_ADMIN_EMAIL = previousEmail;
    if (previousPassword === undefined) delete process.env.TREAD_ADMIN_PASSWORD;
    else process.env.TREAD_ADMIN_PASSWORD = previousPassword;
  });
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    requests.push({ url, ...init });
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    const body = init.body;
    if (path === '/api/auth/csrf') {
      state.csrfRequests++;
      const headers = new Headers();
      for (const cookie of [
        '__Host-custom.csrf=csrf%7Chash==; Path=/; HttpOnly; Secure',
        'callback-url=initial; Expires=Wed, 21 Oct 2037 07:28:00 GMT; Path=/',
      ]) headers.append('Set-Cookie', cookie);
      return Response.json({ csrfToken: state.csrfToken }, { status: state.csrfStatus, headers });
    } else if (path === '/api/auth/callback/credentials') {
      state.logins.push({
        method: init.method, cookie: headers.get('Cookie'),
        contentType: headers.get('Content-Type'), form: Object.fromEntries(new URLSearchParams(body)),
      });
      const responseHeaders = new Headers({ Location: '/redirect-target' });
      for (const cookie of [
        'callback-url=updated; Path=/; HttpOnly',
        ...(state.loginSucceeds
          ? sessionNames.map((name, index) => `${name}=session-${state.logins.length}-${index}==; Expires=Wed, 21 Oct 2037 07:28:00 GMT; HttpOnly; Path=/`)
          : sessionNames.map((name) => `${name}=; Max-Age=0; Path=/`)),
      ]) responseHeaders.append('Set-Cookie', cookie);
      return new Response(null, { status: 302, headers: responseHeaders });
    } else {
      state.apiRequests.push({ path, method: init.method, cookie: headers.get('Cookie'), body });
      const next = await (state.apiResponses.shift() ?? { status: 200, body: { ok: true } });
      return Response.json(next.body, { status: next.status });
    }
  });
  const requestJson = createTreadRequest(base);
  return { requestJson, state, requests };
}

const metrics = (requestJson) => requestJson('/api/projects/project/metrics');

for (const sessionNames of [['authjs.session-token'], ['__Secure-authjs.session-token.0', '__Secure-authjs.session-token.1']]) {
  test(`lazy login reuses all cookies, including ${sessionNames.join(', ')}`, async (t) => {
    const { requestJson, state, requests } = treadRequest(t, sessionNames);
    assert.equal(state.csrfRequests, 0);
    const results = await Promise.all([metrics(requestJson), metrics(requestJson)]);
    for (const result of results) {
      assert.deepEqual(result, { ok: true });
    }
    await metrics(requestJson);
    assert.equal(state.csrfRequests, 1);
    assert.equal(state.logins.length, 1);
    assert.deepEqual(state.logins[0], {
      method: 'POST', cookie: '__Host-custom.csrf=csrf%7Chash==; callback-url=initial',
      contentType: 'application/x-www-form-urlencoded',
      form: { email: 'admin+test@example.com', password: ' test&password=+ñ ', csrfToken: 'csrf-token', json: 'true' },
    });
    const cookie = `__Host-custom.csrf=csrf%7Chash==; callback-url=updated; ${sessionNames.map((name, index) => `${name}=session-1-${index}==`).join('; ')}`;
    assert.deepEqual(state.apiRequests.map((request) => request.cookie), [cookie, cookie, cookie]);
    assert.equal(requests.find(({ url }) => url.endsWith('/callback/credentials')).redirect, 'manual');
  });
}

test('401 renews the session once and replays the project POST', async (t) => {
  const { requestJson, state } = treadRequest(t);
  state.apiResponses.push({ status: 401, body: { error: 'expired' } });
  const body = new FormData();
  body.set('name', 'Study');
  assert.deepEqual(await requestJson('/api/projects', { method: 'POST', body }), { ok: true });
  assert.equal(state.logins.length, 2);
  assert.equal(state.apiRequests.length, 2);
  assert.match(state.apiRequests[0].cookie, /authjs\.session-token=session-1-0==/);
  assert.match(state.apiRequests[1].cookie, /authjs\.session-token=session-2-0==/);
  for (const request of state.apiRequests) {
    assert.equal(request.path, '/api/projects');
    assert.equal(request.method, 'POST');
    assert.equal(request.body.get('name'), 'Study');
  }
});

test('a second 401 is returned unchanged without another retry', async (t) => {
  const { requestJson, state } = treadRequest(t);
  state.apiResponses.push(
    { status: 401, body: { error: 'expired' } },
    { status: 401, body: { error: 'still unauthorized' } },
  );
  await assert.rejects(metrics(requestJson), { message: 'Tread API returned HTTP 401: ' + untrustedText('{"error":"still unauthorized"}') });
  assert.equal(state.logins.length, 2);
  assert.equal(state.apiRequests.length, 2);
});

test('other HTTP errors are returned without renewing or retrying', async (t) => {
  const { requestJson, state } = treadRequest(t);
  state.apiResponses.push({ status: 403, body: { error: 'forbidden' } });
  await assert.rejects(metrics(requestJson), { message: 'Tread API returned HTTP 403: ' + untrustedText('{"error":"forbidden"}') });
  assert.equal(state.logins.length, 1);
  assert.equal(state.apiRequests.length, 1);
});

test('failed login rejects empty session cookies, hides secrets and can be retried later', async (t) => {
  const { requestJson, state } = treadRequest(t);
  state.loginSucceeds = false;
  await assert.rejects(metrics(requestJson), { message: 'Login failed — check TREAD_ADMIN_EMAIL/TREAD_ADMIN_PASSWORD' });
  assert.equal(state.apiRequests.length, 0);
  state.loginSucceeds = true;
  assert.deepEqual(await metrics(requestJson), { ok: true });
  assert.equal(state.logins.length, 2);
});

test('unavailable CSRF endpoint does not send credentials and allows a later login', async (t) => {
  const { requestJson, state } = treadRequest(t);
  state.csrfStatus = 503;
  await assert.rejects(metrics(requestJson));
  assert.equal(state.logins.length, 0);
  state.csrfStatus = 200;
  state.csrfToken = '';
  await assert.rejects(metrics(requestJson));
  assert.equal(state.logins.length, 0);
  state.csrfToken = 'csrf-token';
  assert.deepEqual(await metrics(requestJson), { ok: true });
  assert.equal(state.csrfRequests, 3);
});

test('a delayed 401 from the previous session reuses the completed renewal', async (t) => {
  const { requestJson, state } = treadRequest(t);
  await metrics(requestJson);
  let release;
  const delayedResponse = new Promise((resolve) => { release = resolve; });
  state.apiResponses.push(delayedResponse, { status: 401, body: { error: 'expired' } });
  const delayedRequest = metrics(requestJson);
  await metrics(requestJson);
  assert.equal(state.logins.length, 2);
  release({ status: 401, body: { error: 'expired' } });
  assert.deepEqual(await delayedRequest, { ok: true });
  assert.equal(state.logins.length, 2);
  assert.match(state.apiRequests.at(-1).cookie, /session-2-0==/);
});

test('simultaneous 401 responses share one renewal', async (t) => {
  const { requestJson, state } = treadRequest(t);
  await metrics(requestJson);
  state.apiResponses.push(
    { status: 401, body: { error: 'expired' } },
    { status: 401, body: { error: 'expired' } },
  );
  assert.deepEqual(await Promise.all([metrics(requestJson), metrics(requestJson)]), [{ ok: true }, { ok: true }]);
  assert.equal(state.logins.length, 2);
});

test('callback cookies without a session are a login failure', async (t) => {
  const { requestJson, state } = treadRequest(t, []);
  await assert.rejects(metrics(requestJson), { message: 'Login failed — check TREAD_ADMIN_EMAIL/TREAD_ADMIN_PASSWORD' });
  assert.equal(state.apiRequests.length, 0);
});

test('missing email or password fails lazily without any HTTP requests', async (t) => {
  const { requestJson, requests } = treadRequest(t);
  for (const key of ['TREAD_ADMIN_EMAIL', 'TREAD_ADMIN_PASSWORD']) {
    const value = process.env[key];
    delete process.env[key];
    await assert.rejects(metrics(requestJson), /TREAD_ADMIN_EMAIL.*TREAD_ADMIN_PASSWORD/);
    process.env[key] = value;
  }
  assert.equal(requests.length, 0);
});

test('a remote clear-text base never receives the admin password or cookie', async (t) => {
  const { requestJson, requests } = treadRequest(t, undefined, 'http://tread.test');
  await assert.rejects(metrics(requestJson), /TREAD_API_BASE must use https/);
  assert.equal(requests.length, 0);
});

for (const base of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
  test(`loopback ${base} may use http`, async (t) => {
    const { requestJson, state } = treadRequest(t, undefined, base);
    assert.deepEqual(await metrics(requestJson), { ok: true });
    assert.equal(state.logins.length, 1);
  });
}

test('an unsafe base is rejected before any request', () => {
  for (const base of ['file:///tmp/x', 'https://user:secret@tread.test', 'https://tread.test/?a=1', 'https://tread.test/#x']) {
    assert.throws(() => createTreadRequest(base), /TREAD_API_BASE/);
  }
});
