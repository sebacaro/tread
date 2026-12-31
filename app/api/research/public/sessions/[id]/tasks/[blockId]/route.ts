import { z } from 'zod';
import { researchTaskRatelimit } from '@/lib/ratelimit';
import { limitPublic, readJson, researchResponse } from '@/lib/research/http';
import { ResearchError, trackTask } from '@/lib/research/service';
import { clicksSchema } from '@/lib/research/tasks';
import { refuseGuest } from '@/lib/guest-request';

const bodySchema = z.object({ clicks: clicksSchema.optional() }).strict();

export async function POST(request: Request, { params }: { params: Promise<{ id: string; blockId: string }> }) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  try {
    await limitPublic(request, researchTaskRatelimit);
    const { id, blockId } = await params;
    const token = request.headers.get('x-session-token');
    if (!z.uuid().safeParse(id).success || !token || token.length > 200) throw new ResearchError('invalid_session_token', 401);
    if (!z.uuid().safeParse(blockId).success) throw new ResearchError('block_not_found', 404);
    const input = bodySchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    return Response.json(await trackTask(id, token, blockId, input.data.clicks), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return researchResponse(error);
  }
}
