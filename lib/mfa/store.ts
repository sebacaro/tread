// The only place that touches app.admin_mfa. Every state change is one conditional statement, so
// two concurrent requests cannot both succeed with the same code, step or recovery entry.
import { and, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { adminMfa } from '@/db/schema';
import { db } from '@/lib/db';

export type MfaRow = typeof adminMfa.$inferSelect;

/** How long a secret waits for its first code before the enrollment has to start again. */
export const PENDING_MINUTES = 15;

export async function getMfa(adminId: string): Promise<MfaRow | undefined> {
  const [row] = await db.select().from(adminMfa).where(eq(adminMfa.adminId, adminId)).limit(1);
  return row;
}

/** Whether this admin must give a second factor. A pending, unconfirmed enrollment does not count. */
export async function isMfaEnabled(adminId: string): Promise<boolean> {
  const [row] = await db.select({ enabledAt: adminMfa.enabledAt }).from(adminMfa).where(eq(adminMfa.adminId, adminId)).limit(1);
  return Boolean(row?.enabledAt);
}

/** Keeps the active secret (if any) valid until the new one is confirmed. */
export async function storePending(adminId: string, ciphertext: string): Promise<void> {
  await db.insert(adminMfa).values({ adminId, pendingSecretCiphertext: ciphertext, pendingAt: sql`now()` })
    .onConflictDoUpdate({ target: adminMfa.adminId, set: { pendingSecretCiphertext: ciphertext, pendingAt: sql`now()`, updatedAt: sql`now()` } });
}

/**
 * Swaps the pending secret in, restarts the replay counter at the step just proven, and stores
 * the new recovery digests (old ones die with the old secret). False if the pending secret changed or expired meanwhile.
 */
export async function activatePending(adminId: string, pendingCiphertext: string, step: number, recoveryHashes: string[]): Promise<boolean> {
  const rows = await db.update(adminMfa).set({
    secretCiphertext: pendingCiphertext, enabledAt: sql`now()`, lastUsedStep: step, recoveryHashes,
    pendingSecretCiphertext: null, pendingAt: null, updatedAt: sql`now()`,
  }).where(and(
    eq(adminMfa.adminId, adminId),
    eq(adminMfa.pendingSecretCiphertext, pendingCiphertext),
    sql`${adminMfa.pendingAt} > now() - ${sql.raw(`interval '${PENDING_MINUTES} minutes'`)}`,
  )).returning({ adminId: adminMfa.adminId });
  return rows.length === 1;
}

/** Accepts a time step once: false when it is not newer than the last accepted one (replay), or when another request got there first. */
export async function consumeStep(adminId: string, step: number): Promise<boolean> {
  const rows = await db.update(adminMfa).set({ lastUsedStep: step, updatedAt: sql`now()` }).where(and(
    eq(adminMfa.adminId, adminId), isNotNull(adminMfa.enabledAt),
    or(isNull(adminMfa.lastUsedStep), lt(adminMfa.lastUsedStep, step)),
  )).returning({ adminId: adminMfa.adminId });
  return rows.length === 1;
}

/** Removes one recovery entry; false if it was already gone (used by a concurrent request). */
export async function consumeRecovery(adminId: string, entry: string): Promise<boolean> {
  const rows = await db.update(adminMfa).set({ recoveryHashes: sql`array_remove(${adminMfa.recoveryHashes}, ${entry}::text)`, updatedAt: sql`now()` }).where(and(
    eq(adminMfa.adminId, adminId), isNotNull(adminMfa.enabledAt), sql`${entry}::text = any(${adminMfa.recoveryHashes})`,
  )).returning({ adminId: adminMfa.adminId });
  return rows.length === 1;
}

export async function deleteMfa(adminId: string): Promise<void> {
  await db.delete(adminMfa).where(eq(adminMfa.adminId, adminId));
}

/**
 * Marks a challenge as spent. True only for the first caller; every later one (and a concurrent one)
 * gets false. The same statement drops challenges that expired, so no separate cleanup job exists.
 */
export async function claimChallenge(jti: string, adminId: string, expiresAtSeconds: number): Promise<boolean> {
  const result = await db.execute(sql`
    with purge as (delete from app.admin_mfa_challenges where expires_at < now())
    insert into app.admin_mfa_challenges (jti, admin_id, expires_at)
    values (${jti}, ${adminId}, to_timestamp(${expiresAtSeconds}::double precision))
    on conflict (jti) do nothing
    returning jti
  `);
  return result.rows.length === 1;
}
