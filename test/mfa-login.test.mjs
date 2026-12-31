import assert from 'node:assert/strict';
import test from 'node:test';
import { CredentialsSignin } from '@auth/core/errors';
import { ADMIN, setup } from './mfa-harness.mjs';

const enrolled = async (t, options) => {
  const s = setup(options, t);
  const factor = await s.enroll();
  // Enrolling used the current step; the next login happens a step later, as it would in practice.
  s.advance(30_000);
  return { s, ...factor };
};
const challengeOf = async (s) => {
  const result = await s.password();
  assert.ok(result instanceof CredentialsSignin, 'password alone is refused');
  assert.equal(result.code, 'mfa_required');
  return result.challenge;
};

test('without enrollment the password signs in exactly as before', async (t) => {
  const s = setup({}, t);
  const user = await s.password();
  assert.equal(user.id, ADMIN.id);
  assert.equal(user.email, ADMIN.email);
});

test('an enrolled admin gets a signed challenge, never a session, for a right password', async (t) => {
  const { s } = await enrolled(t);
  const result = await s.password();
  assert.ok(result instanceof CredentialsSignin, 'an Auth.js credentials error: no user, so no session or cookie');
  assert.equal(result.code, 'mfa_required');
  assert.equal(result.id, undefined);
  const claims = s.challenge.verifyChallenge(result.challenge);
  assert.equal(claims.adminId, ADMIN.id);
  assert.ok(result.challenge.length < 300);
  assert.equal(s.limit('ratelimit:mfa-user').attempts.size, 0, 'the password step spends no code attempts');
});

test('a wrong password for an enrolled admin looks like any wrong password, not like "needs a code"', async (t) => {
  const { s } = await enrolled(t);
  assert.equal(await s.password('wrong'), null);
  assert.equal(await s.code(undefined, undefined), null);
});

test('a right code with the challenge signs in; the user comes from the database, not from the token', async (t) => {
  const { s, secret } = await enrolled(t);
  const user = await s.code(await challengeOf(s), s.codeAt(secret));
  assert.deepEqual({ ...user }, { id: ADMIN.id, email: ADMIN.email, mfa: true });
});

test('a code works once: the same code, and any older one, is refused afterwards', async (t) => {
  const { s, secret } = await enrolled(t);
  const code = s.codeAt(secret);
  assert.ok(await s.code(await challengeOf(s), code));
  s.advance(5_000);
  assert.equal(await s.code(await challengeOf(s), code), null, 'replay inside the same step');
  assert.equal(await s.code(await challengeOf(s), s.codeAt(secret, -1)), null, 'a step older than the one used');
  assert.ok(await s.code(await challengeOf(s), s.codeAt(secret, 1)), 'the next step is fine');
  assert.equal(await s.code(await challengeOf(s), s.codeAt(secret, 1)), null);
});

test('a code from the step before or after is accepted; two steps away is not', async (t) => {
  for (const [offset, accepted] of [[-1, true], [1, true], [-2, false], [2, false]]) {
    const { s, secret } = await enrolled(t);
    s.advance(30_000); // two steps after enrolling, so the step before is newer than the enrollment's
    const result = await s.code(await challengeOf(s), s.codeAt(secret, offset));
    assert.equal(Boolean(result), accepted, `offset ${offset}`);
  }
});

test('the code used to enrol cannot be used to sign in at once', async (t) => {
  const s = setup({}, t);
  const { secret } = await s.enroll();
  assert.equal(await s.code(await challengeOf(s), s.codeAt(secret)), null);
});

test('concurrent submissions of one code let exactly one through', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  const code = s.codeAt(secret);
  const results = await Promise.all([1, 2, 3, 4].map(() => s.code(token, code, '192.0.2.9')));
  assert.equal(results.filter(Boolean).length, 1);
});

test('recovery codes sign in once each and are stored only as hashes', async (t) => {
  const { s, recoveryCodes } = await enrolled(t);
  assert.equal(recoveryCodes.length, 10);
  const stored = s.store.rows.get(ADMIN.id).recoveryHashes;
  assert.equal(stored.length, 10);
  for (const code of recoveryCodes) assert.ok(!JSON.stringify(stored).includes(code.replaceAll('-', '')));
  assert.ok(await s.code(await challengeOf(s), recoveryCodes[0].toLowerCase()));
  assert.equal(s.store.rows.get(ADMIN.id).recoveryHashes.length, 9);
  assert.equal(await s.code(await challengeOf(s), recoveryCodes[0]), null, 'single use');
  assert.ok(await s.code(await challengeOf(s), recoveryCodes[1]), 'the others still work');
  assert.equal(await s.code(await challengeOf(s), 'AAAA-AAAA-AAAA-AAAA'), null);
});

test('one recovery code cannot be spent twice by concurrent requests', async (t) => {
  const { s, recoveryCodes } = await enrolled(t);
  const token = await challengeOf(s);
  const results = await Promise.all([1, 2, 3].map(() => s.code(token, recoveryCodes[2], '192.0.2.8')));
  assert.equal(results.filter(Boolean).length, 1);
});

test('every kind of failure returns the same null', async (t) => {
  const { s, secret, recoveryCodes } = await enrolled(t);
  const token = await challengeOf(s);
  const good = s.codeAt(secret);
  const forged = (mutate) => { const [v, body, mac] = token.split('.'); return `${v}.${mutate(JSON.parse(Buffer.from(body, 'base64url').toString()))}.${mac}`; };
  const reencode = (claims) => Buffer.from(JSON.stringify(claims)).toString('base64url');
  const attempts = [
    [token, '000000'], [token, ''], [token, '12345'], [token, 'x'.repeat(100)], [token, 12345], [token, undefined],
    [forged((c) => reencode({ ...c, sub: '22222222-2222-4222-8222-222222222222' })), good],
    [forged((c) => reencode({ ...c, exp: c.exp + 3600 })), good],
    [token.slice(0, -2) + 'AA', good], [token + 'x', good], ['garbage', good], ['', good], [{ not: 'a string' }, good],
    ['v1..', good], [token.replace(/^v1/, 'v2'), good],
  ];
  for (const [attempted, code] of attempts) {
    s.advance(1000);
    assert.equal(await s.code(attempted, code, `198.51.100.${attempts.indexOf([attempted, code])}`), null);
  }
  assert.equal(s.store.rows.get(ADMIN.id).recoveryHashes.length, recoveryCodes.length, 'nothing was spent');
});

test('the challenge lasts five minutes and a changed password ends it', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  s.advance(5 * 60_000 - 1000);
  const fresh = s.codeAt(secret);
  assert.ok(await s.code(token, fresh), 'still inside five minutes');
  const second = await enrolled(t);
  const old = await challengeOf(second.s);
  second.s.advance(5 * 60_000 + 1000);
  assert.equal(await second.s.code(old, second.s.codeAt(second.secret)), null, 'expired');
  const third = await enrolled(t);
  const pending = await challengeOf(third.s);
  third.s.admin.passwordHash = 'hash-v2';
  assert.equal(await third.s.code(pending, third.s.codeAt(third.secret)), null, 'password changed after the first step');
});

test('disabled accounts and accounts whose factor was removed cannot finish', async (t) => {
  const a = await enrolled(t);
  const token = await challengeOf(a.s);
  a.s.admin.isActive = false;
  assert.equal(await a.s.code(token, a.s.codeAt(a.secret)), null);
  const b = await enrolled(t);
  const other = await challengeOf(b.s);
  await b.s.service.disableMfa(ADMIN.id);
  assert.equal(await b.s.code(other, b.s.codeAt(b.secret)), null);
});

test('a challenge is worthless as a password and a password step is worthless as a code step', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  assert.equal(await s.password(token), null);
  assert.equal(await s.code(token, 'correct'), null);
  // Sending both: only the second step runs, and the password is not consulted.
  const user = await s.code(token, s.codeAt(secret));
  assert.ok(user);
  const mixed = await (async () => { try { return await s.config.providers.find((p) => p.id === 'credentials').authorize({ email: ADMIN.email, password: 'correct', mfaToken: 'garbage', mfaCode: '000000' }, new Request('https://app.test/x')); } catch (e) { return e; } })();
  assert.equal(mixed, null);
});

test('5 attempts per account in 15 minutes, successful or not, then it unlocks', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  for (let i = 0; i < 5; i++) assert.equal(await s.code(token, '000000', `203.0.113.${i}`), null);
  assert.equal(await s.code(token, s.codeAt(secret), '203.0.113.50'), null, 'a right code is refused while the budget is spent');
  assert.equal(s.store.rows.get(ADMIN.id).lastUsedStep < s.totp.timeStep(s.clock.now), true, 'and it was not spent');
  s.advance(15 * 60_000 + 1000);
  const next = await challengeOf(s);
  assert.ok(await s.code(next, s.codeAt(secret)));
});

test('10 attempts per address in 10 minutes; forged tokens cost the sender, not the account', async (t) => {
  const { s, secret } = await enrolled(t);
  for (let i = 0; i < 10; i++) assert.equal(await s.code(`forged-${i}`, '000000', '203.0.113.7'), null);
  assert.equal(s.limit('ratelimit:mfa-user').attempts.size, 0, 'forged tokens never reach an account budget');
  const token = await challengeOf(s);
  assert.equal(await s.code(token, s.codeAt(secret), '203.0.113.7'), null, 'blocked address');
  assert.equal(s.limit('ratelimit:mfa-user').attempts.size, 0, 'a blocked address does not spend the account budget either');
  assert.ok(await s.code(token, s.codeAt(secret), '203.0.113.8'), 'another address is unaffected');
  s.advance(10 * 60_000 + 1000);
  assert.equal(await s.code('forged', '000000', '203.0.113.7'), null);
  assert.equal(s.limit('ratelimit:mfa-ip').attempts.get('203.0.113.7').length, 1, 'the window slid');
});

test('the limiters are configured as documented and wait at most three seconds for Redis', async (t) => {
  const s = setup({}, t);
  const ip = s.limit('ratelimit:mfa-ip').config, user = s.limit('ratelimit:mfa-user').config;
  assert.deepEqual([ip.limiter.count, ip.limiter.window, ip.timeout], [10, '10 m', 3000]);
  assert.deepEqual([user.limiter.count, user.limiter.window, user.timeout], [5, '15 m', 3000]);
});

test('Redis errors and Upstash fail-open timeouts refuse the code without touching the database', async (t) => {
  for (const prefix of ['ratelimit:mfa-ip', 'ratelimit:mfa-user']) {
    for (const mode of ['failure', 'timeout']) {
      const { s, secret } = await enrolled(t, { [mode]: prefix });
      s.store.calls.reads = 0;
      const token = s.challenge.createChallenge({ adminId: ADMIN.id, passwordFingerprint: s.challenge.passwordFingerprint(ADMIN.passwordHash) });
      assert.equal(await s.code(token, s.codeAt(secret)), null, `${prefix} ${mode}`);
      assert.equal(s.store.calls.reads, 0, 'the factor was never read');
      assert.equal(s.store.rows.get(ADMIN.id).lastUsedStep < s.totp.timeStep(s.clock.now), true);
    }
  }
});

test('a database error during the second step refuses the login and leaves the details out of the logs', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  s.store.getMfa = async () => { throw new Error('connection reset by 10.0.0.5'); };
  const log = [];
  const original = console.error;
  console.error = (...args) => log.push(args.join(' '));
  try { assert.equal(await s.code(token, s.codeAt(secret)), null); } finally { console.error = original; }
  assert.match(log.join('\n'), /second step failed closed/);
  assert.ok(!log.join('\n').includes('10.0.0.5'));
});

test('losing MFA_ENCRYPTION_KEY refuses codes (and the log says why) instead of skipping the second factor', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  const other = setup({ env: { MFA_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') } }, t);
  other.store.rows.set(ADMIN.id, s.store.rows.get(ADMIN.id));
  const log = [];
  const original = console.error;
  console.error = (...args) => log.push(args.join(' '));
  try { assert.equal(await other.code(token, other.codeAt(secret)), null); } finally { console.error = original; }
  assert.match(log.join('\n'), /cannot be decrypted/);
});

test('without the key a recovery code still works, so a lost key is not a lockout', async (t) => {
  const { s, recoveryCodes } = await enrolled(t);
  const token = await challengeOf(s);
  const other = setup({ env: { MFA_ENCRYPTION_KEY: '' } }, t);
  other.store.rows.set(ADMIN.id, s.store.rows.get(ADMIN.id));
  assert.ok(await other.code(token, recoveryCodes[0]));
});

test('a database error while deciding whether a code is needed does not let the password through', async (t) => {
  const { s } = await enrolled(t);
  s.store.isMfaEnabled = async () => { throw new Error('connection reset'); };
  await assert.rejects(s.config.providers.find((p) => p.id === 'credentials').authorize({ email: ADMIN.email, password: 'correct' }, new Request('https://app.test/x')), /connection reset/);
});

test('MFA_REQUIRED_FOR_OWNER=1 refuses passwords from owners without MFA, and only from them', async (t) => {
  const warnings = [];
  const original = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const owner = setup({ env: { MFA_REQUIRED_FOR_OWNER: '1' } }, t);
    assert.equal(await owner.password(), null);
    assert.match(warnings.join('\n'), /MFA_REQUIRED_FOR_OWNER/);
    const editor = setup({ env: { MFA_REQUIRED_FOR_OWNER: '1' }, admin: { ...ADMIN, role: 'editor' } }, t);
    assert.ok((await editor.password()).id, 'editors are not forced');
    const legacy = setup({ env: { MFA_REQUIRED_FOR_OWNER: '1' }, admin: { ...ADMIN, role: 'member' } }, t);
    assert.ok((await legacy.password()).id);
    for (const value of ['0', 'true', '']) assert.ok((await setup({ env: { MFA_REQUIRED_FOR_OWNER: value } }, t).password()).id, `flag "${value}" is not "1"`);
    const forcedAndEnrolled = setup({ env: { MFA_REQUIRED_FOR_OWNER: '1' } }, t);
    await forcedAndEnrolled.enroll();
    assert.equal((await forcedAndEnrolled.password()).code, 'mfa_required');
  } finally { console.warn = original; }
});

test('Google is refused for an enrolled admin and unchanged for one without MFA', async (t) => {
  const google = (s, extra = {}) => {
    const user = {};
    return s.config.callbacks.signIn({ account: { provider: 'google' }, profile: { email: ADMIN.email, email_verified: true, ...extra }, user }).then((result) => ({ result, user }));
  };
  const plain = setup({}, t);
  const open = await google(plain);
  assert.equal(open.result, true);
  assert.equal(open.user.id, ADMIN.id);

  const { s } = await enrolled(t);
  const refused = await google(s);
  assert.equal(refused.result, '/login?error=GoogleMfaRequired');
  assert.equal(refused.user.id, undefined, 'no identity is attached to a refused sign-in');
  // Same refusal for case and spacing variants of the address, and the same fail-closed rules otherwise.
  assert.equal((await google(s, { email: ` ${ADMIN.email.toUpperCase()} ` })).result, '/login?error=GoogleMfaRequired');
  assert.equal((await google(s, { email_verified: false })).result, '/login?error=GoogleAccessDenied');
  s.store.isMfaEnabled = async () => { throw new Error('connection reset'); };
  await assert.rejects(google(s), /connection reset/, 'a database error does not turn into a Google session');
});

test('the session token records the second factor, and an enrolled admin without it is signed out', async (t) => {
  const { s } = await enrolled(t);
  const jwt = (args) => s.config.callbacks.jwt(args);
  const fromCode = await jwt({ token: {}, user: { id: ADMIN.id, mfa: true } });
  assert.equal(fromCode.mfa, true);
  assert.equal((await jwt({ token: { id: ADMIN.id, role: 'owner', mfa: true } })).id, ADMIN.id, 'later requests keep it');
  for (const args of [{ token: { id: ADMIN.id, role: 'owner' } }, { token: { id: ADMIN.id, mfa: false } }, { token: {}, user: { id: ADMIN.id } }, { token: {}, user: { id: ADMIN.id, mfa: 'true' } }]) {
    assert.equal(await jwt(args), null, JSON.stringify(args));
  }
  // The claim is not taken from the old token when a new session starts.
  assert.equal(await jwt({ token: { id: ADMIN.id, mfa: true }, user: { id: ADMIN.id } }), null);
  // Without enrollment nothing changes, with or without the claim.
  const plain = setup({}, t);
  assert.equal((await plain.config.callbacks.jwt({ token: { id: ADMIN.id } })).id, ADMIN.id);
  assert.equal((await plain.config.callbacks.jwt({ token: {}, user: { id: ADMIN.id } })).mfa, false);
  // Enrolling while signed in with a password ends that session: the next request needs the code.
  await plain.enroll();
  assert.equal(await plain.config.callbacks.jwt({ token: { id: ADMIN.id, mfa: false } }), null);
});

test('a challenge opens one session at most: a wrong code leaves it usable, a right one spends it', async (t) => {
  const { s, secret } = await enrolled(t);
  const token = await challengeOf(s);
  assert.equal(await s.code(token, '000000'), null);
  const user = await s.code(token, s.codeAt(secret));
  assert.deepEqual({ ...user }, { id: ADMIN.id, email: ADMIN.email, mfa: true });
  assert.equal(s.store.claimed.size, 1);
  // The next step's code, a recovery code, and the same code again: none of them can reuse the token.
  s.advance(30_000);
  assert.equal(await s.code(token, s.codeAt(secret)), null, 'next code, same token');
  assert.equal(await s.code(token, s.codeAt(secret, 1)), null);
  assert.equal(s.store.claimed.size, 1);
  // (Both refused attempts still spent their codes: a right code is spent before the challenge is checked.)
  s.advance(60_000);
  assert.ok(await s.code(await challengeOf(s), s.codeAt(secret)), 'a new challenge still works');
});

test('a spent challenge is refused even with a recovery code, and a failed code never spends it', async (t) => {
  const { s, recoveryCodes } = await enrolled(t);
  const token = await challengeOf(s);
  for (let i = 0; i < 3; i++) assert.equal(await s.code(token, '000000', `198.51.100.${i}`), null);
  assert.equal(s.store.claimed.size, 0, 'failures leave no mark');
  assert.ok(await s.code(token, recoveryCodes[0]));
  assert.equal(await s.code(token, recoveryCodes[1]), null);
  assert.equal(s.store.rows.get(ADMIN.id).recoveryHashes.length, 8, 'the refused attempt still spent its (valid) recovery code');
});

test('two requests with different valid codes and one challenge: exactly one session', async (t) => {
  const { s, secret, recoveryCodes } = await enrolled(t);
  const token = await challengeOf(s);
  const results = await Promise.all([s.code(token, s.codeAt(secret), '192.0.2.40'), s.code(token, recoveryCodes[0], '192.0.2.41')]);
  assert.equal(results.filter(Boolean).length, 1);
});

test('production without MFA_ENCRYPTION_KEY refuses password sign-in for enrolled admins and when the flag is on, naming the variable only', async (t) => {
  const key = 'MFA_ENCRYPTION_KEY';
  const enrolledDevelopment = await enrolled(t);
  // The same rows, now read by a production deployment that lost its key.
  const production = setup({ env: { NODE_ENV: 'production', [key]: '' } }, t);
  production.store.rows.set(ADMIN.id, enrolledDevelopment.s.store.rows.get(ADMIN.id));
  const failure = await production.password();
  assert.ok(failure instanceof Error && !(failure instanceof CredentialsSignin), 'an explicit error, not a session and not a "needs a code"');
  assert.match(failure.message, /MFA_ENCRYPTION_KEY is not set/);
  assert.doesNotMatch(failure.message, /AUTH_SECRET|test-auth-secret/);
  const token = enrolledDevelopment.s.challenge.createChallenge({ adminId: ADMIN.id, passwordFingerprint: enrolledDevelopment.s.challenge.passwordFingerprint(ADMIN.passwordHash) });
  const log = [];
  const original = console.error;
  console.error = (...args) => log.push(args.join(' '));
  try { assert.equal(await production.code(token, enrolledDevelopment.recoveryCodes[0]), null, 'not even a recovery code'); } finally { console.error = original; }
  assert.match(log.join('\n'), /MFA_ENCRYPTION_KEY is not set/);

  // Flag on, nobody enrolled yet: same refusal, instead of a silent block later.
  const forced = setup({ env: { NODE_ENV: 'production', MFA_REQUIRED_FOR_OWNER: '1', [key]: 'not-a-key' } }, t);
  const error = await forced.password();
  assert.match(error.message, /must be 32 bytes/);
  assert.ok(!error.message.includes('not-a-key'), 'the value is never echoed');

  // Production with a good key, or without the feature in use, is unaffected.
  assert.ok((await setup({ env: { NODE_ENV: 'production', [key]: '' } }, t).password()).id, 'nobody enrolled, flag off: no key needed');
  const configured = await enrolled(t, { env: { NODE_ENV: 'production' } });
  assert.equal((await configured.s.password()).code, 'mfa_required');
});
