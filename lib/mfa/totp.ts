// TOTP (RFC 6238) over HOTP (RFC 4226), on node:crypto only. No dependency: it is ~60 lines and the
// RFC test vectors in test/mfa-totp.test.mjs pin its behaviour.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type TotpAlgorithm = 'sha1' | 'sha256' | 'sha512';

export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
/** Steps accepted before and after the current one (clock drift of ±30 s). */
export const TOTP_WINDOW = 1;
// 160 bits, the HMAC-SHA1 block recommendation of RFC 4226 §4.
const SECRET_BYTES = 20;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Strict RFC 4648 decoding (spaces, hyphens and padding ignored). Null when the text is not Base32. */
export function base32Decode(text: string): Buffer | null {
  const clean = text.replace(/[\s-]+/g, '').replace(/=+$/, '').toUpperCase();
  if (!clean || /[^A-Z2-7]/.test(clean)) return null;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Buffer.from(bytes);
}

export function generateSecret(): Buffer {
  return randomBytes(SECRET_BYTES);
}

/** HOTP value for one counter (RFC 4226 §5.3 dynamic truncation), zero-padded to `digits`. */
export function hotp(secret: Uint8Array, counter: number | bigint, digits = TOTP_DIGITS, algorithm: TotpAlgorithm = 'sha1'): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac(algorithm, secret).update(message).digest();
  const offset = hmac[hmac.length - 1] & 15;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export const timeStep = (nowMs: number, period = TOTP_PERIOD_SECONDS) => Math.floor(nowMs / 1000 / period);

export function totp(secret: Uint8Array, nowMs: number, digits = TOTP_DIGITS, algorithm: TotpAlgorithm = 'sha1', period = TOTP_PERIOD_SECONDS): string {
  return hotp(secret, timeStep(nowMs, period), digits, algorithm);
}

/**
 * The time step a submitted code belongs to, within ±window of now, or null.
 * Every candidate is compared in constant time and none short-circuits, so timing does not say
 * which step (or how many digits) matched. Replay protection is the caller's: it must refuse a
 * step that is not newer than the last one it accepted.
 */
export function matchTotp(secret: Uint8Array, code: string, nowMs: number, window = TOTP_WINDOW): number | null {
  if (!new RegExp(`^\\d{${TOTP_DIGITS}}$`).test(code)) return null;
  const submitted = Buffer.from(code);
  const current = timeStep(nowMs);
  let matched: number | null = null;
  for (let step = current - window; step <= current + window; step++) {
    const expected = Buffer.from(hotp(secret, step));
    if (timingSafeEqual(expected, submitted)) matched = step;
  }
  return matched;
}

/** otpauth:// key URI (Google Authenticator format). SHA1, 6 digits and 30 s are the defaults, so they are left out. */
export function otpauthUri(secret: Uint8Array, account: string, issuer: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${base32Encode(secret)}&issuer=${encodeURIComponent(issuer)}`;
}
