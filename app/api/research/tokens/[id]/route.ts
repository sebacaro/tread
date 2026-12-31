import { z } from 'zod';
import { revokeToken } from '@/lib/api-tokens';
import { requireRole, researchResponse } from '@/lib/research/http';
import { ResearchError } from '@/lib/research/errors';

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireRole('viewer');
    // One session read decides both the role and whether this is the guest.
    if (access.guest) throw new ResearchError('forbidden', 403);
    const id = z.uuid().safeParse((await params).id);
    // Somebody else's token looks like a missing one to whoever may not revoke it.
    if (!id.success || !await revokeToken(id.data, access)) throw new ResearchError('token_not_found', 404);
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}
