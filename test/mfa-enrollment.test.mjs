import assert from 'node:assert/strict';
import test from 'node:test';
import { ADMIN, setup } from './mfa-harness.mjs';
import { loadTs } from './load-ts.mjs';

test('enrollment stores the secret encrypted, shows it as QR text, and enforces nothing until the first code is verified', async (t) => {
  const s = setup({}, t);
  await s.service.beginEnrollment(ADMIN.id);
  const row = s.store.rows.get(ADMIN.id);
  assert.match(row.pendingSecretCiphertext, /^v1\./);
  assert.equal(row.secretCiphertext, null);
  assert.equal(row.enabledAt, null);
  const enrollment = await s.service.pendingEnrollment(ADMIN.id, ADMIN.email);
  assert.match(enrollment.secret, /^[A-Z2-7]{32}$/, '160 bits as Base32');
  assert.ok(!row.pendingSecretCiphertext.includes(enrollment.secret));
  const uri = new URL(enrollment.uri);
  assert.equal(uri.searchParams.get('secret'), enrollment.secret);
  assert.equal(decodeURIComponent(uri.pathname), `/Tread:${ADMIN.email}`);
  // Pending is not enrolled: the password still signs in on its own.
  assert.ok((await s.password()).id);
});

test('the first code activates MFA, shows ten recovery codes once and stores only their hashes', async (t) => {
  const s = setup({}, t);
  await s.service.beginEnrollment(ADMIN.id);
  const { secret } = await s.service.pendingEnrollment(ADMIN.id, ADMIN.email);
  const key = s.totp.base32Decode(secret);
  assert.equal(await s.service.confirmEnrollment(ADMIN.id, '000000'), null, 'a wrong code activates nothing');
  assert.equal(s.store.rows.get(ADMIN.id).enabledAt, null);
  const codes = await s.service.confirmEnrollment(ADMIN.id, s.totp.totp(key, s.clock.now));
  assert.equal(codes.length, 10);
  const row = s.store.rows.get(ADMIN.id);
  assert.ok(row.enabledAt && row.secretCiphertext && !row.pendingSecretCiphertext);
  assert.equal(row.recoveryHashes.length, 10);
  assert.ok(!JSON.stringify(row).includes(codes[0].replaceAll('-', '')));
  assert.equal(s.crypto.decryptSecret(row.secretCiphertext, ADMIN.id).toString('hex'), key.toString('hex'));
  assert.equal(await s.service.pendingEnrollment(ADMIN.id, ADMIN.email), null, 'nothing pending any more');
  assert.equal((await s.password()).code, 'mfa_required');
});

test('an enrollment that waits more than 15 minutes starts over', async (t) => {
  const s = setup({}, t);
  await s.service.beginEnrollment(ADMIN.id);
  const { secret } = await s.service.pendingEnrollment(ADMIN.id, ADMIN.email);
  s.advance(15 * 60_000 + 1000);
  assert.equal(await s.service.pendingEnrollment(ADMIN.id, ADMIN.email), null);
  assert.equal(await s.service.confirmEnrollment(ADMIN.id, s.totp.totp(s.totp.base32Decode(secret), s.clock.now)), null);
  assert.ok((await s.password()).id, 'and nobody was locked in');
});

test('re-enrolling keeps the old factor working until the new one is confirmed, then retires it and its recovery codes', async (t) => {
  const s = setup({}, t);
  const first = await s.enroll();
  s.advance(60_000);
  await s.service.beginEnrollment(ADMIN.id);
  s.advance(30_000);
  assert.equal((await s.password()).code, 'mfa_required', 'still enforced while the new secret is pending');
  assert.ok(await s.code((await s.password()).challenge, s.codeAt(first.secret)), 'the previous deployment still signs in');
  s.advance(30_000);
  const { secret } = await s.service.pendingEnrollment(ADMIN.id, ADMIN.email);
  const next = s.totp.base32Decode(secret);
  const codes = await s.service.confirmEnrollment(ADMIN.id, s.codeAt(next));
  assert.equal(codes.length, 10);
  s.advance(16 * 60_000); // the password budget (5 per 15 minutes) starts over
  assert.equal(await s.code((await s.password()).challenge, s.codeAt(first.secret)), null, 'the old secret is gone');
  assert.equal(await s.code((await s.password()).challenge, first.recoveryCodes[0]), null, 'and so are its recovery codes');
  assert.ok(await s.code((await s.password()).challenge, codes[0]));
  s.advance(60_000);
  assert.ok(await s.code((await s.password()).challenge, s.codeAt(next)));
});

test('disabling removes the secret and every recovery code', async (t) => {
  const s = setup({}, t);
  await s.enroll();
  await s.service.disableMfa(ADMIN.id);
  assert.equal(s.store.rows.has(ADMIN.id), false);
  assert.ok((await s.password()).id);
});

// The settings page: owner only, a current code to re-enrol or disable, the same budgets as login.
async function settings(t, { role = 'owner', env } = {}) {
  const s = setup({ env }, t);
  const redirects = [];
  const actions = loadTs('../app/(dashboard)/admin/security/actions.ts', {
    ...s.stubs,
    '@/auth': { auth: async () => (role ? { user: { id: ADMIN.id, role } } : null) },
    'next/headers': { headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.5' }) },
    'next/navigation': { redirect: (url) => { redirects.push(url); throw new Error(`redirect:${url}`); } },
  }, s.globals);
  const form = (fields = {}) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const go = async (promise) => { try { return await promise; } catch (error) { if (!/^redirect:/.test(error.message)) throw error; return error.message.slice(9); } };
  return { s, actions, form, go, redirects };
}

test('settings actions turn away anyone who is not an owner', async (t) => {
  for (const [role, target] of [[null, '/login'], ['editor', '/'], ['viewer', '/']]) {
    const { s, actions, form, go } = await settings(t, { role });
    assert.equal(await go(actions.startEnrollmentAction(form())), target);
    assert.equal(await go(actions.disableMfaAction(form({ code: '123456' }))), target);
    assert.deepEqual(await actions.confirmEnrollmentAction(undefined, form({ code: '123456' })).catch((e) => e.message), `redirect:${target}`);
    assert.equal(s.store.rows.size, 0);
  }
});

test('first enrollment needs no code; without MFA_ENCRYPTION_KEY it refuses to start', async (t) => {
  const { s, actions, form, go } = await settings(t);
  assert.equal(await go(actions.startEnrollmentAction(form())), '/admin/security');
  assert.ok(s.store.rows.get(ADMIN.id).pendingSecretCiphertext);
  const missing = await settings(t, { env: { MFA_ENCRYPTION_KEY: '' } });
  assert.equal(await missing.go(missing.actions.startEnrollmentAction(missing.form())), '/admin/security?error=config');
  assert.equal(missing.s.store.rows.size, 0);
});

test('confirming returns recovery codes once; wrong codes get one fixed message', async (t) => {
  const { s, actions, form, go } = await settings(t);
  await go(actions.startEnrollmentAction(form()));
  const { secret } = await s.service.pendingEnrollment(ADMIN.id, ADMIN.email);
  for (const code of ['000000', '', 'abcdef']) assert.equal((await actions.confirmEnrollmentAction(undefined, form({ code }))).error, 'Código incorrecto o vencido.');
  assert.equal((await actions.confirmEnrollmentAction(undefined, new FormData())).error, 'Código incorrecto o vencido.');
  const done = await actions.confirmEnrollmentAction(undefined, form({ code: s.totp.totp(s.totp.base32Decode(secret), s.clock.now) }));
  assert.equal(done.recoveryCodes.length, 10);
  assert.equal(done.error, undefined);
});

test('re-enrolling and disabling both need a current code, and a wrong one changes nothing', async (t) => {
  const { s, actions, form, go } = await settings(t);
  await go(actions.startEnrollmentAction(form()));
  const pending = await s.service.pendingEnrollment(ADMIN.id, ADMIN.email);
  const secret = s.totp.base32Decode(pending.secret);
  await actions.confirmEnrollmentAction(undefined, form({ code: s.totp.totp(secret, s.clock.now) }));
  s.advance(60_000);
  const before = JSON.stringify(s.store.rows.get(ADMIN.id));
  for (const action of [actions.startEnrollmentAction, actions.disableMfaAction]) {
    for (const fields of [{}, { code: '000000' }, { code: 'x'.repeat(100) }]) {
      assert.equal(await go(action(form(fields))), '/admin/security?error=code');
    }
  }
  assert.equal(JSON.stringify(s.store.rows.get(ADMIN.id)), before, 'nothing changed');
  s.advance(1000);
  // Different budgets than the failed attempts above would suggest: five attempts were used, so wait them out.
  s.advance(15 * 60_000);
  assert.equal(await go(actions.startEnrollmentAction(form({ code: s.totp.totp(secret, s.clock.now) }))), '/admin/security');
  assert.ok(s.store.rows.get(ADMIN.id).pendingSecretCiphertext, 're-enrollment started');
  assert.ok(s.store.rows.get(ADMIN.id).enabledAt, 'the old factor stays active');
  s.advance(30_000);
  assert.equal(await go(actions.disableMfaAction(form({ code: s.totp.totp(secret, s.clock.now) }))), '/admin/security?success=disabled');
  assert.equal(s.store.rows.has(ADMIN.id), false);
});

test('a recovery code can authorise disabling, once', async (t) => {
  const { s, actions, form, go } = await settings(t);
  const { recoveryCodes } = await s.enroll();
  s.advance(60_000);
  assert.equal(await go(actions.disableMfaAction(form({ code: recoveryCodes[0] }))), '/admin/security?success=disabled');
  assert.equal(s.store.rows.has(ADMIN.id), false);
});

test('code checks in settings spend the same per-account and per-address budgets as login', async (t) => {
  const { s, actions, form, go } = await settings(t);
  await s.enroll();
  s.advance(60_000);
  for (let i = 0; i < 5; i++) assert.equal(await go(actions.disableMfaAction(form({ code: '000000' }))), '/admin/security?error=code');
  assert.equal(s.limit('ratelimit:mfa-user').attempts.get(ADMIN.id).length, 5);
  assert.equal(s.limit('ratelimit:mfa-ip').attempts.get('203.0.113.5').length, 5);
});

test('with the limiter failing the settings refuse codes too (fail closed)', async (t) => {
  const { s, actions, form, go } = await settings(t);
  const { secret } = await s.enroll();
  s.advance(60_000);
  s.limit('ratelimit:mfa-user').limit = async () => { throw new Error('database unavailable'); };
  assert.equal(await go(actions.disableMfaAction(form({ code: s.codeAt(secret) }))), '/admin/security?error=code');
  assert.ok(s.store.rows.has(ADMIN.id));
});
