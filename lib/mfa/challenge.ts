// The only state between "password accepted" and "code accepted": a short signed token. It is not
// a session and grants nothing by itself; the second step still needs a valid code.
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { authSecret } from '@/lib/auth-secret';
import { MfaConfigError } from '@/lib/mfa/crypto';

export const CHALLENGE_TTL_SECONDS = 5 * 60;
const VERSION = 'v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Derived from AUTH_SECRET (or the legacy NEXTAUTH_SECRET, as Auth.js reads it) with its own label, so the key never signs anything else and a token
// cannot be confused with an Auth.js cookie.
function signingKey(env: Record<string, string | undefined>): Buffer {
  const secret = authSecret(env);
  if (!secret) throw new MfaConfigError('AUTH_SECRET is not set');
  return Buffer.from(hkdfSync('sha256', secret, 'tread-mfa-challenge', VERSION, 32));
}

const sign = (key: Buffer, body: string) => createHmac('sha256', key).update(`${VERSION}.${body}`).digest();

/** Changes when the password does, which ends any challenge issued before the change. */
export const passwordFingerprint = (passwordHash: string) =>
  createHash('sha256').update('tread-mfa-pv').update(passwordHash).digest('hex').slice(0, 16);

export type Challenge = { adminId: string; passwordFingerprint: string };
/** What a verified token carries: who, and the identity and end of life of this one token (for single use). */
export type VerifiedChallenge = Challenge & { jti: string; expiresAt: number };

export function createChallenge(challenge: Challenge, nowMs = Date.now(), env: Record<string, string | undefined> = process.env): string {
  const issued = Math.floor(nowMs / 1000);
  const body = Buffer.from(JSON.stringify({
    sub: challenge.adminId, pv: challenge.passwordFingerprint, iat: issued, exp: issued + CHALLENGE_TTL_SECONDS, jti: randomBytes(8).toString('hex'),
  })).toString('base64url');
  return `${VERSION}.${body}.${sign(signingKey(env), body).toString('base64url')}`;
}

/** The challenge when the token is ours, intact and unexpired; null for anything else, without saying which. */
export function verifyChallenge(token: unknown, nowMs = Date.now(), env: Record<string, string | undefined> = process.env): VerifiedChallenge | null {
  if (typeof token !== 'string' || token.length > 600) return null;
  const [version, body, mac, extra] = token.split('.');
  if (version !== VERSION || !body || !mac || extra !== undefined) return null;
  const expected = sign(signingKey(env), body);
  const actual = Buffer.from(mac, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
    const now = Math.floor(nowMs / 1000);
    if (typeof claims.sub !== 'string' || !UUID.test(claims.sub) || typeof claims.pv !== 'string') return null;
    if (typeof claims.jti !== 'string' || !/^[0-9a-f]{16}$/.test(claims.jti)) return null;
    if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)) return null;
    if (claims.exp <= now || claims.iat > now + 30 || claims.exp - claims.iat > CHALLENGE_TTL_SECONDS) return null;
    return { adminId: claims.sub, passwordFingerprint: claims.pv, jti: claims.jti, expiresAt: claims.exp };
  } catch {
    return null;
  }
}
