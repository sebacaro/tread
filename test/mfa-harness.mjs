// Shared fixture for the second-factor tests: the real auth.ts, TOTP, crypto, challenge and service,
// over an in-memory stand-in for lib/mfa/store.ts (its SQL is checked in mfa-store.test.mjs) and a
// sliding-window Ratelimit mock driven by the same fake clock as Date.now().
import { CredentialsSignin } from '@auth/core/errors';
import { loadTs } from './load-ts.mjs';

export const ADMIN = { id: '11111111-1111-4111-8111-111111111111', email: 'owner@example.com', role: 'owner', isActive: true, passwordHash: 'hash-v1' };
export const KEY = Buffer.alloc(32, 7).toString('base64');
export const START = 1_700_000_010_000; // 10 s into a 30 s step: both neighbours are a full step away from a boundary

const schema = loadTs('../db/schema.ts');

export function memoryStore(clock) {
  const rows = new Map();
  const calls = { reads: 0 };
  const claimed = new Map();
  const row = (id) => { calls.reads++; return rows.get(id); };
  return {
    rows, calls, claimed,
    claimChallenge: async (jti, adminId, expiresAt) => {
      for (const [key, end] of claimed) if (end * 1000 < clock.now) claimed.delete(key);
      if (claimed.has(jti)) return false;
      claimed.set(jti, expiresAt);
      return true;
    },
    PENDING_MINUTES: 15,
    getMfa: async (id) => row(id) && { ...row(id) },
    isMfaEnabled: async (id) => Boolean(row(id)?.enabledAt),
    storePending: async (id, ciphertext) => {
      rows.set(id, { adminId: id, secretCiphertext: null, enabledAt: null, lastUsedStep: null, recoveryHashes: [], ...rows.get(id), pendingSecretCiphertext: ciphertext, pendingAt: new Date(clock.now) });
    },
    activatePending: async (id, pending, step, hashes) => {
      const current = rows.get(id);
      if (!current || current.pendingSecretCiphertext !== pending || clock.now - current.pendingAt.getTime() >= 15 * 60_000) return false;
      rows.set(id, { ...current, secretCiphertext: pending, enabledAt: new Date(clock.now), lastUsedStep: step, recoveryHashes: [...hashes], pendingSecretCiphertext: null, pendingAt: null });
      return true;
    },
    consumeStep: async (id, step) => {
      const current = rows.get(id);
      if (!current?.enabledAt || (current.lastUsedStep !== null && current.lastUsedStep >= step)) return false;
      current.lastUsedStep = step;
      return true;
    },
    consumeRecovery: async (id, entry) => {
      const current = rows.get(id);
      if (!current?.enabledAt || !current.recoveryHashes.includes(entry)) return false;
      current.recoveryHashes = current.recoveryHashes.filter((value) => value !== entry);
      return true;
    },
    deleteMfa: async (id) => { rows.delete(id); },
  };
}

export function setup({ admin = { ...ADMIN }, env = {}, failure, timeout, bcryptOk = (password) => password === 'correct' } = {}, t) {
  const clock = { now: START };
  const originalNow = Date.now;
  Date.now = () => clock.now;
  t?.after(() => { Date.now = originalNow; });

  const limits = [];
  class Ratelimit {
    static slidingWindow(count, window) { return { count, window }; }
    constructor(config) { this.config = config; this.attempts = new Map(); limits.push(this); }
    async limit(key) {
      if (failure === this.config.prefix) throw new Error('Redis unavailable');
      if (timeout === this.config.prefix) return { success: true, reason: 'timeout' };
      const { count, window } = this.config.limiter;
      const milliseconds = Number(window.split(' ')[0]) * 60_000;
      const attempts = (this.attempts.get(key) ?? []).filter((time) => time > clock.now - milliseconds);
      const success = attempts.length < count;
      if (success) attempts.push(clock.now);
      this.attempts.set(key, attempts);
      return { success };
    }
  }
  const ratelimits = loadTs('../lib/ratelimit.ts', { '@upstash/ratelimit': { Ratelimit }, '@upstash/redis': { Redis: class {} } });
  const store = memoryStore(clock);
  const globals = { process: { env: { AUTH_SECRET: 'test-auth-secret-never-used-outside-tests', MFA_ENCRYPTION_KEY: KEY, ...env } } };
  const stubs = {
    bcryptjs: { default: { compare: async (password) => bcryptOk(password) } },
    '@/lib/db': { db: { select: () => ({ from: () => ({ where: () => ({ limit: async () => (admin ? [admin] : []) }) }) }) } },
    '@/db/schema': schema,
    '@/lib/ratelimit': ratelimits,
    '@/lib/mfa/store': store,
  };
  let config;
  loadTs('../auth.ts', {
    ...stubs,
    'next-auth': { default: (value) => { config = value; return {}; }, CredentialsSignin },
    'next-auth/providers/credentials': { default: (options) => ({ id: 'credentials', type: 'credentials', ...options }) },
    'next-auth/providers/google': { default: () => ({ id: 'google' }) },
  }, globals);
  const service = loadTs('../lib/mfa/service.ts', stubs, globals);
  const totp = loadTs('../lib/mfa/totp.ts', stubs, globals);
  const crypto = loadTs('../lib/mfa/crypto.ts', stubs, globals);
  const challenge = loadTs('../lib/mfa/challenge.ts', stubs, globals);
  const provider = config.providers.find((p) => p.id === 'credentials');
  const call = (credentials, ip = '192.0.2.1') => provider.authorize(credentials, new Request('https://app.test/api/auth/callback/credentials', { headers: { 'x-forwarded-for': ip } }));

  return {
    admin, clock, config, limits, store, service, totp, crypto, challenge, stubs, globals,
    advance: (ms) => { clock.now += ms; },
    /** Password step. Resolves to the user, null, or the MfaRequired error that was thrown. */
    password: (password = 'correct', ip) => call({ email: admin.email, password }, ip).catch((error) => error),
    code: (token, code, ip) => call({ mfaToken: token, mfaCode: code }, ip),
    /** Enrolls the admin the way the settings page does. */
    async enroll() {
      await service.beginEnrollment(admin.id);
      const { secret } = await service.pendingEnrollment(admin.id, admin.email);
      const key = totp.base32Decode(secret);
      const recoveryCodes = await service.confirmEnrollment(admin.id, totp.totp(key, clock.now));
      return { secret: key, recoveryCodes };
    },
    codeAt: (secret, offsetSteps = 0) => totp.totp(secret, clock.now + offsetSteps * 30_000),
    limit: (prefix) => limits.find((limit) => limit.config.prefix === prefix),
  };
}
