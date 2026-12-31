// Read tokens for the MCP server. The value is shown once; only its hash is stored.
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { admins, apiTokens } from '@/db/schema';
import { can, lower, normalizeRole, type Role } from '@/lib/roles';
import type { Access } from '@/lib/access';
import { boundToSeed, demoGuestEnabled, isGuestEmail } from '@/lib/demo';

export const TOKEN_PATTERN = /^trd_[A-Za-z0-9_-]{43}$/;
export const MAX_TOKENS = 10;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

/** Null once the person already has the most they may hold. */
export async function createToken(owner: Access, name: string) {
  const token = `trd_${randomBytes(32).toString('base64url')}`;
  const [, created] = await db.batch([
    db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`tokens:${owner.id}`}, 0))`),
    db.execute<{ id: string }>(sql`
      insert into app.api_tokens(admin_id, name, role, token_hash)
      select ${owner.id}::uuid, ${name}::text, ${owner.role}::text, ${hash(token)}::text
      where (select count(*) from app.api_tokens where admin_id = ${owner.id}::uuid and revoked_at is null) < ${MAX_TOKENS}::int
      returning id`),
  ]);
  return created.rows.length ? { id: created.rows[0].id, token } : null;
}

/** An owner sees everybody's; the rest, their own. */
export async function listTokens(viewer: Access) {
  return db.select({
    id: apiTokens.id, name: apiTokens.name, role: apiTokens.role, createdAt: apiTokens.createdAt,
    lastUsedAt: apiTokens.lastUsedAt, email: admins.email, adminId: apiTokens.adminId,
  }).from(apiTokens)
    .innerJoin(admins, eq(apiTokens.adminId, admins.id))
    .where(and(isNull(apiTokens.revokedAt), can(viewer.role, 'owner') ? undefined : eq(apiTokens.adminId, viewer.id)))
    .orderBy(desc(apiTokens.createdAt));
}

export async function revokeToken(id: string, by: Access) {
  const rows = await db.update(apiTokens).set({ revokedAt: sql`now()` })
    .where(and(eq(apiTokens.id, id), isNull(apiTokens.revokedAt), can(by.role, 'owner') ? undefined : eq(apiTokens.adminId, by.id)))
    .returning({ id: apiTokens.id });
  return rows.length > 0;
}

/** Removing somebody ends their tokens for good: adding them again does not bring them back. */
export async function revokeTokensOf(adminId: string) {
  await db.update(apiTokens).set({ revokedAt: sql`now()` }).where(and(eq(apiTokens.adminId, adminId), isNull(apiTokens.revokedAt)));
}

/**
 * Who a token stands for, never with more than its creator has today. A token of the demo guest
 * keeps the guest's limits: it reads only the seeded demo rows, and only while the demo is on.
 */
export async function findToken(token: string): Promise<(Access & { tokenId: string }) | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  const [row] = await db.select({
    tokenId: apiTokens.id, id: admins.id, tokenRole: apiTokens.role, role: admins.role, isActive: admins.isActive,
    email: admins.email,
  }).from(apiTokens)
    .innerJoin(admins, eq(apiTokens.adminId, admins.id))
    .where(and(eq(apiTokens.tokenHash, hash(token)), isNull(apiTokens.revokedAt))).limit(1);
  if (!row?.isActive) return null;
  const guest = isGuestEmail(row.email);
  // Same rule as the session: the guest exists only while the demo is on and stays a viewer.
  if (guest && (!demoGuestEnabled() || row.role !== 'viewer' || !boundToSeed('account', row.email, row.id))) return null;
  const role: Role = guest ? 'viewer' : lower(normalizeRole(row.tokenRole), normalizeRole(row.role));
  return { id: row.id, role, guest, tokenId: row.tokenId };
}

export async function touchToken(id: string) {
  await db.update(apiTokens).set({ lastUsedAt: sql`now()` }).where(eq(apiTokens.id, id));
}
