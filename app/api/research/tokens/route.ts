import { z } from 'zod';
import { createToken, MAX_TOKENS } from '@/lib/api-tokens';
import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { ResearchError } from '@/lib/research/errors';

export async function POST(request: Request) {
  try {
    // Any signed-in role may make a read token, except the demo guest.
    const access = await requireRole('viewer');
    // One session read decides both the role and whether this is the guest.
    if (access.guest) throw new ResearchError('forbidden', 403);
    const input = z.object({ name: z.string().trim().min(1).max(100) }).strict().safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    const created = await createToken(access, input.data.name);
    if (!created) throw new ResearchError('too_many_tokens', 409, [{ blockId: null, message: `El máximo es ${MAX_TOKENS}.` }]);
    return Response.json(created, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return researchResponse(error);
  }
}
