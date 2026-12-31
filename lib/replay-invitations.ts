import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { replayInvitations, sessions } from '@/db/schema';
import { invitationState, verifyInvitation } from '@/lib/invitation-token';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { BatchItem } from 'drizzle-orm/batch';

export type SessionAuthorization = { digest: string | null; moderator?: boolean };

// Neon HTTP batch is one transaction; the guard's row lock covers the final write.
export async function sessionMutation<T extends BatchItem<'pg'>>(projectId: string, sessionId: string, auth: SessionAuthorization | undefined, query: T): Promise<T['_']['result']> {
  if (!auth) return await (query as T & PromiseLike<T['_']['result']>);
  try {
    const [, result] = await db.batch([db.execute(sql`select analytics.require_session_possession(${projectId}::uuid,${sessionId}::uuid,${auth.digest}::text,${auth.moderator === true}::boolean)`), query]);
    return result;
  } catch (error) {
    let cause: unknown = error;
    while (cause instanceof Error && cause.cause) cause = cause.cause;
    if ((cause as { code?: string })?.code === '42501') throw new Error('session_credential_invalid');
    throw error;
  }
}

export async function validateInvitation(token: unknown, projectId: string) {
  const result = await verifyInvitation(token, projectId);
  if (!result.id) return result;
  const [row] = await db.select().from(replayInvitations).where(and(eq(replayInvitations.id, result.id), eq(replayInvitations.projectId, projectId)));
  return { ...result, reason: invitationState(row ?? null, projectId, result.keyVersion) };
}
export function credentialDigest(value: unknown) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? createHash('sha256').update(value).digest('hex') : null;
}
export async function sessionPossession(request: Request, projectId: string, sessionId: string) {
  const [row] = await db.select({ digest: sessions.sessionCredentialDigest }).from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId)));
  if (!row) return false;
  if (!row.digest) return true;
  const digest = credentialDigest(request.headers.get('x-session-credential'));
  return Boolean(digest && timingSafeEqual(Buffer.from(digest), Buffer.from(row.digest)));
}
export async function manageInvitation(projectId: string, actor: string, version: string, action: string) {
  const rows = await db.execute(sql`select i.*, (select coalesce(sum(greatest(0,replay_capacity_bytes-replay_bytes)),0)
    from analytics.sessions where replay_invitation_id=i.id and replay_deleted_at is null and replay_expires_at>now()
    and replay_reservation_expires_at>now() and finished_at is null and coalesce(study_progress->>'status','') not in ('completed','abandoned')) as reserved_bytes
    from app.manage_replay_invitation(${projectId}::uuid,${actor}::uuid,${version}::text,${action}::text) i`);
  const row = rows.rows[0];
  if (!row) return null;
  return { id: String(row.id), projectId, keyVersion: String(row.key_version), createdAt: new Date(String(row.created_at)),
    expiresAt: new Date(String(row.expires_at)), admittedCount: Number(row.admitted_count), maxAdmissions: Number(row.max_admissions),
    reservedBytes: Number(row.reserved_bytes), bytesUsed: Number(row.bytes_used), bytesBudget: Number(row.bytes_budget) };
}

export async function invitationDiagnostics(projectId: string) {
  const result = await db.execute(sql`select coalesce(replay_invitation_reason,replay_rejection) as reason, count(*)::int as count
    from analytics.sessions where project_id=${projectId}::uuid and coalesce(replay_invitation_reason,replay_rejection) is not null
    group by coalesce(replay_invitation_reason,replay_rejection)`);
  return result.rows as {reason: string; count: number}[];
}
