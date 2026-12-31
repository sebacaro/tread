// Secrets at rest (AES-256-GCM) and recovery codes (salted SHA-256, compared in constant time).
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** Missing or malformed configuration. Always fails closed: there is no fallback key, in any environment. */
export class MfaConfigError extends Error {
  name = 'MfaConfigError';
}

const VERSION = 'v1';
const b64 = (buffer: Uint8Array) => Buffer.from(buffer).toString('base64url');

/**
 * 32 bytes from MFA_ENCRYPTION_KEY, as base64 (`openssl rand -base64 32`) or 64 hex characters.
 * Never derived from another secret and never defaulted, so losing the variable cannot silently
 * weaken or reset anything: enrolled secrets just stay unreadable until it is restored.
 */
export function loadEncryptionKey(env: Record<string, string | undefined> = process.env): Buffer {
  const raw = env.MFA_ENCRYPTION_KEY?.trim();
  if (!raw) throw new MfaConfigError('MFA_ENCRYPTION_KEY is not set');
  const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : /^[A-Za-z0-9+/_-]{42,43}={0,2}$/.test(raw) ? Buffer.from(raw, 'base64') : null;
  if (key?.length !== 32) throw new MfaConfigError('MFA_ENCRYPTION_KEY must be 32 bytes, as base64 or 64 hex characters');
  return key;
}

// The admin id is authenticated data: a ciphertext copied onto another admin's row does not decrypt.
const aad = (adminId: string) => Buffer.from(`tread:mfa:${VERSION}:${adminId}`);

/** `v1.<iv>.<ciphertext>.<tag>`, base64url, with a fresh random 96-bit IV per call. */
export function encryptSecret(secret: Uint8Array, adminId: string, key = loadEncryptionKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(adminId));
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  return [VERSION, b64(iv), b64(ciphertext), b64(cipher.getAuthTag())].join('.');
}

/** The secret, or null when the value was altered, belongs to another admin or was made with another key. */
export function decryptSecret(stored: string, adminId: string, key = loadEncryptionKey()): Buffer | null {
  const [version, iv, ciphertext, tag, extra] = stored.split('.');
  if (version !== VERSION || !iv || !ciphertext || !tag || extra !== undefined) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAAD(aad(adminId));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]);
  } catch {
    return null;
  }
}

// No 0/O/1/I. 16 characters of 5 bits are 80 bits: out of reach of an offline search even with a plain salted hash.
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_LENGTH = 16;
export const RECOVERY_CODE_COUNT = 10;

/** Canonical form of what a person typed (case, spaces and hyphens ignored), or null if it cannot be a recovery code. */
export function normalizeRecoveryCode(input: string): string | null {
  const code = input.replace(/[\s-]+/g, '').toUpperCase();
  return code.length === RECOVERY_LENGTH && [...code].every((char) => RECOVERY_ALPHABET.includes(char)) ? code : null;
}

/** Codes as shown once to the person: XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  return Array.from({ length: count }, () => {
    const chars = Array.from({ length: RECOVERY_LENGTH }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join('');
    return chars.match(/.{4}/g)!.join('-');
  });
}

const digest = (salt: Buffer, code: string) => createHash('sha256').update(salt).update(code).digest();

/** `salt:digest` in hex. Only this is stored. */
export function hashRecoveryCode(code: string): string {
  const canonical = normalizeRecoveryCode(code);
  if (!canonical) throw new Error('invalid recovery code');
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${digest(salt, canonical).toString('hex')}`;
}

/**
 * The stored entry a typed code matches, or null. Every entry is compared, in constant time,
 * so the position of a match (or its absence) is not visible in the time taken.
 */
export function findRecoveryMatch(entries: readonly string[], input: string): string | null {
  const canonical = normalizeRecoveryCode(input);
  if (!canonical) return null;
  let found: string | null = null;
  for (const entry of entries) {
    const [saltHex, digestHex] = entry.split(':');
    if (!saltHex || !digestHex || !/^[0-9a-f]+$/.test(saltHex + digestHex)) continue;
    const expected = Buffer.from(digestHex, 'hex');
    const actual = digest(Buffer.from(saltHex, 'hex'), canonical);
    if (expected.length === actual.length && timingSafeEqual(expected, actual)) found = entry;
  }
  return found;
}
