// Second step of a password sign-in. Runs inside authorize, so a session exists only if this returns a user.
import { eq } from 'drizzle-orm';
import { admins } from '@/db/schema';
import { db } from '@/lib/db';
import { passwordFingerprint, verifyChallenge } from '@/lib/mfa/challenge';
import { allowMfaIp, allowMfaUser } from '@/lib/mfa/limits';
import { assertMfaConfig, verifySecondFactor } from '@/lib/mfa/service';
import { claimChallenge } from '@/lib/mfa/store';

/**
 * Every failure (bad, forged or expired token, wrong or replayed code, limits, disabled account,
 * a rate limit or database error) is the same null, so nothing tells an attacker which check stopped them.
 *
 * A correct code also claims the challenge's jti, so a token opens at most one session.
 *
 * Order matters: the address budget first (garbage tokens still cost the sender), then the token
 * (a forged one never reaches anybody's account budget), then the account budget, then the database.
 */
export async function authorizeSecondFactor(token: unknown, code: unknown, ip: string, nowMs = Date.now()): Promise<{ id: string; email: string; mfa: true } | null> {
  try {
    if (typeof token !== 'string' || typeof code !== 'string' || code.length > 64) return null;
    // Production without MFA_ENCRYPTION_KEY: stop with a clear log line, before spending anyone's budget.
    assertMfaConfig(process.env, true);
    if (!(await allowMfaIp(ip))) return null;
    const challenge = verifyChallenge(token, nowMs);
    if (!challenge) return null;
    if (!(await allowMfaUser(challenge.adminId))) return null;
    const [admin] = await db.select().from(admins).where(eq(admins.id, challenge.adminId)).limit(1);
    // A changed password ends challenges issued before it.
    if (!admin?.isActive || !admin.passwordHash || passwordFingerprint(admin.passwordHash) !== challenge.passwordFingerprint) return null;
    if (!(await verifySecondFactor(admin.id, code, nowMs))) return null;
    // Single use: a wrong code leaves the challenge retryable (inside the attempt limits), a right one
    // spends it here, atomically, so the same token never opens a second session.
    if (!(await claimChallenge(challenge.jti, admin.id, challenge.expiresAt))) return null;
    // `mfa` ends up in the session token: a session without it is not accepted for an enrolled admin.
    return { id: admin.id, email: admin.email, mfa: true };
  } catch (error) {
    console.error(error instanceof Error && error.message === 'MFA_ENCRYPTION_KEY is not set'
      ? '[mfa] MFA_ENCRYPTION_KEY is not set' : '[mfa] second step failed closed');
    return null;
  }
}
