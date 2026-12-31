import { readJson as readBoundedJson } from '@/lib/read-json';
import { apiAccess, type Access } from '@/lib/access';
import { findToken, touchToken } from '@/lib/api-tokens';
import { researchApiRatelimit, researchRatelimit } from '@/lib/ratelimit';
import { clientIp } from '@/lib/client-ip';
import { can, type Role } from '@/lib/roles';
import { ResearchError } from '@/lib/research/service';
import { isDeletedFileError } from '@/lib/storage-deletions';

export const MAX_BODY_BYTES = 100_000;
export const MAX_STUDY_BODY_BYTES = 1_000_000;

/** The signed-in person, holding at least this role. */
export async function requireRole(needed: Role): Promise<Access> {
  const access = await apiAccess(needed);
  if (access instanceof Response) throw new ResearchError(access.status === 403 ? 'forbidden' : 'unauthorized', access.status);
  return access;
}

/**
 * For the few read routes the MCP server uses: a Bearer token or the session. A request that
 * sends a token is judged by the token alone. Routes that write never call this.
 */
export async function requireReader(request: Request): Promise<Access> {
  const header = request.headers.get('authorization');
  if (header === null) return requireRole('viewer');
  await limitPublic(request, researchApiRatelimit);
  const found = header.startsWith('Bearer ') ? await findToken(header.slice(7)) : null;
  if (!found) throw new ResearchError('invalid_token', 401);
  if (!can(found.role, 'viewer')) throw new ResearchError('forbidden', 403);
  await limitKey(`token:${found.tokenId}`, researchApiRatelimit);
  // The guest only reads: not even the token's last use is written for it.
  if (!found.guest) await touchToken(found.tokenId);
  return { id: found.id, role: found.role, guest: found.guest };
}

export async function readJson(request: Request, limit = MAX_BODY_BYTES) {
  if (request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') throw new ResearchError('invalid_input', 415);
  return readBoundedJson(request, limit);
}

/** Public endpoints: same limit and key (client IP) as the existing ones. */
export async function limitPublic(request: Pick<Request, 'headers'>, limiter = researchRatelimit) {
  await limitKey(clientIp(request.headers), limiter);
}

async function limitKey(key: string, limiter: typeof researchRatelimit) {
  // Local development has no Upstash; every deployed environment enforces the limit.
  if (!process.env.KV_REST_API_URL && process.env.NODE_ENV === 'development') return;
  const { success } = await limiter.limit(key);
  if (!success) throw new ResearchError('rate_limited', 429);
}

export function researchResponse(error: unknown) {
  // A study that names an image whose file is being or was deleted (lib/storage-deletions.ts).
  if (isDeletedFileError(error)) return Response.json({ error: 'image_deleted' }, { status: 409 });
  if (!(error instanceof ResearchError)) {
    console.error('Research request failed');
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
  return Response.json(
    { error: error.message, ...(error.details ? { details: error.details } : {}) },
    { status: error.status, ...(error.status === 429 ? { headers: { 'Retry-After': '60' } } : {}) },
  );
}
