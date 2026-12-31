import { z } from 'zod';
import { limitPublic, researchResponse } from '@/lib/research/http';
import { finishSession, ResearchError } from '@/lib/research/service';
import { refuseGuest } from '@/lib/guest-request';

const credentials = async (request: Request, params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  const token = request.headers.get('x-session-token');
  if (!id.success || !token || token.length > 200) throw new ResearchError('invalid_session_token', 401);
  return [id.data, token] as const;
};

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  try {
    await limitPublic(request);
    return Response.json({ ok: true, ...await finishSession(...await credentials(request, params)) });
  } catch (error) {
    return researchResponse(error);
  }
}
