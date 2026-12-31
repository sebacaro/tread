import { hkdfSync } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

const issuer = 'tread';
const audience = 'replay-admission';
/** A setting left empty in .env (as in .env.example) counts as unset, so it takes its default. */
function setting(name: string, fallback: string) {
  const value = process.env[name]?.trim();
  return value ? value : fallback;
}
export function invitationMode() {
  const mode = setting('REPLAY_INVITATION_MODE', 'off');
  if (!['off', 'observe', 'required'].includes(mode)) throw new Error('invalid invitation mode');
  return mode;
}
export function invitationKeyVersion() { return setting('INVITATION_SIGNING_KEY_VERSION', '1'); }
export function invitationKeyConfigured() { return typeof process.env.INVITATION_SIGNING_KEY === 'string' && Buffer.byteLength(process.env.INVITATION_SIGNING_KEY) >= 32; }
function key(version: string) {
  const current = invitationKeyVersion();
  let previous: unknown;
  try { previous = JSON.parse(setting('INVITATION_SIGNING_PREVIOUS_KEYS', '{}')); } catch { throw new Error('key_missing'); }
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw new Error('key_missing');
  const old = Object.hasOwn(previous, version) ? (previous as Record<string, unknown>)[version] : undefined;
  const secret = version === current ? process.env.INVITATION_SIGNING_KEY : old;
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new Error('key_missing');
  return Buffer.from(hkdfSync('sha256', secret, 'tread-invitations', `replay-admission:v1:${version}`, 32));
}
export type InvitationClaims = { id: string; projectId: string; keyVersion: string; createdAt: Date; expiresAt: Date; revokedAt?: Date | null };
export async function signInvitation(row: InvitationClaims) {
  return new SignJWT({ v: 1, projectId: row.projectId }).setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: row.keyVersion })
    .setIssuer(issuer).setAudience(audience).setJti(row.id).setIssuedAt(Math.floor(row.createdAt.getTime() / 1000))
    .setExpirationTime(Math.floor(row.expiresAt.getTime() / 1000)).sign(key(row.keyVersion));
}
export async function verifyInvitation(token: unknown, projectId: string) {
  if (!token) return { reason: 'invitation_missing', id: null };
  if (typeof token !== 'string' || token.length > 4096) return { reason: 'invitation_invalid', id: null };
  try {
    const { payload, protectedHeader } = await jwtVerify(token, header => {
      if (typeof header.kid !== 'string') throw new Error('missing key version');
      return key(header.kid);
    }, { algorithms: ['HS256'], issuer, audience, requiredClaims: ['jti', 'iat', 'exp'], typ: 'JWT' });
    if (payload.v !== 1 || payload.projectId !== projectId || typeof payload.jti !== 'string' ||
      !/^[0-9a-f-]{36}$/i.test(payload.jti) || Number(payload.iat) > Date.now() / 1000) throw new Error('invalid claims');
    return { reason: null, id: payload.jti, keyVersion: protectedHeader.kid };
  } catch (error) {
    return { reason: error instanceof Error && error.message === 'key_missing' ? 'key_missing' : (error as {code?: string}).code === 'ERR_JWT_EXPIRED' ? 'invitation_expired' : 'invitation_invalid', id: null };
  }
}
export function invitationState(row: InvitationClaims | null, projectId: string, version?: string) {
  if (!row || row.projectId !== projectId || row.keyVersion !== version) return 'invitation_invalid';
  if (row.revokedAt) return 'invitation_revoked';
  if (row.expiresAt.getTime() <= Date.now()) return 'invitation_expired';
  return null;
}
