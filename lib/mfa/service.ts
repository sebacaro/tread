// Second-factor rules: who needs one, how a code is checked and spent, and enrollment.
import { normalizeRole } from '@/lib/roles';
import { decryptSecret, encryptSecret, loadEncryptionKey, findRecoveryMatch, generateRecoveryCodes, hashRecoveryCode } from '@/lib/mfa/crypto';
import { base32Encode, generateSecret, matchTotp, otpauthUri } from '@/lib/mfa/totp';
import { activatePending, consumeRecovery, consumeStep, deleteMfa, getMfa, isMfaEnabled, PENDING_MINUTES, storePending } from '@/lib/mfa/store';

export const MFA_ISSUER = 'Tread';

/** MFA_REQUIRED_FOR_OWNER=1 makes owners sign in with a password only through a second factor. */
export const mfaForcedForOwners = (env: Record<string, string | undefined> = process.env) => env.MFA_REQUIRED_FOR_OWNER === '1';

/**
 * Production must not run MFA without its key: with the flag on, or for an enrolled admin, a missing
 * or malformed MFA_ENCRYPTION_KEY stops the sign-in with an error that names the variable (never a
 * value). Elsewhere (development, tests) the key is only needed by the code that uses it.
 */
export function assertMfaConfig(env: Record<string, string | undefined>, enrolled: boolean) {
  if (env.NODE_ENV !== 'production' || !(enrolled || mfaForcedForOwners(env))) return;
  loadEncryptionKey(env);
}

/**
 * What a correct password still needs before it becomes a session.
 * - challenge: the admin enrolled, so a code is asked.
 * - blocked: owner without MFA while it is forced. Password sign-in is refused (Google still works,
 *   and so does enrolling through it), so the flag is only turned on once the owners are enrolled.
 * - none: nothing, as before this feature.
 */
export async function passwordRequirement(admin: { id: string; role: unknown }, env: Record<string, string | undefined> = process.env): Promise<'none' | 'challenge' | 'blocked'> {
  const enrolled = await isMfaEnabled(admin.id);
  assertMfaConfig(env, enrolled);
  if (enrolled) return 'challenge';
  return mfaForcedForOwners(env) && normalizeRole(admin.role) === 'owner' ? 'blocked' : 'none';
}

/**
 * Checks a TOTP code or a recovery code for an enrolled admin and spends it.
 * A TOTP step is accepted once and never an older one; a recovery code is removed on use. Both
 * are single conditional UPDATEs, so a concurrent duplicate loses. False, with no reason, for everything else.
 */
export async function verifySecondFactor(adminId: string, input: string, nowMs = Date.now()): Promise<boolean> {
  const row = await getMfa(adminId);
  if (!row?.enabledAt || !row.secretCiphertext) return false;
  if (/^\d{6}$/.test(input.replace(/[\s-]+/g, ''))) {
    const secret = decryptSecret(row.secretCiphertext, adminId);
    if (!secret) {
      console.error('[mfa] the stored secret cannot be decrypted (wrong MFA_ENCRYPTION_KEY or altered row)');
      return false;
    }
    const step = matchTotp(secret, input.replace(/[\s-]+/g, ''), nowMs);
    return step !== null && consumeStep(adminId, step);
  }
  const entry = findRecoveryMatch(row.recoveryHashes, input);
  return entry !== null && consumeRecovery(adminId, entry);
}

export type Enrollment = { secret: string; uri: string };

export async function beginEnrollment(adminId: string): Promise<void> {
  await storePending(adminId, encryptSecret(generateSecret(), adminId));
}

const pendingFresh = (pendingAt: Date | null, nowMs: number) => pendingAt !== null && nowMs - pendingAt.getTime() < PENDING_MINUTES * 60_000;

/** The secret waiting for its first code, to show as QR and text. Null when there is none or it expired. */
export async function pendingEnrollment(adminId: string, email: string, nowMs = Date.now()): Promise<Enrollment | null> {
  const row = await getMfa(adminId);
  if (!row?.pendingSecretCiphertext || !pendingFresh(row.pendingAt, nowMs)) return null;
  const secret = decryptSecret(row.pendingSecretCiphertext, adminId);
  return secret ? { secret: base32Encode(secret), uri: otpauthUri(secret, email, MFA_ISSUER) } : null;
}

/** Activates the pending secret if the first code is right. Returns the recovery codes, shown once, or null. */
export async function confirmEnrollment(adminId: string, code: string, nowMs = Date.now()): Promise<string[] | null> {
  const row = await getMfa(adminId);
  if (!row?.pendingSecretCiphertext || !pendingFresh(row.pendingAt, nowMs)) return null;
  const secret = decryptSecret(row.pendingSecretCiphertext, adminId);
  const step = secret ? matchTotp(secret, code.replace(/[\s-]+/g, ''), nowMs) : null;
  if (step === null) return null;
  const codes = generateRecoveryCodes();
  return await activatePending(adminId, row.pendingSecretCiphertext, step, codes.map(hashRecoveryCode)) ? codes : null;
}

export const disableMfa = deleteMfa;
export { isMfaEnabled };
