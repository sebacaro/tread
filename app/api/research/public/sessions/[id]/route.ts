import { fromGuest } from '@/lib/guest-request';
import { z } from 'zod';
import { limitPublic, researchResponse } from '@/lib/research/http';
import { ResearchError, resumeSession } from '@/lib/research/service';

const credentials = async (request: Request, params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  const token = request.headers.get('x-session-token');
  if (!id.success || !token || token.length > 200) throw new ResearchError('invalid_session_token', 401);
  return [id.data, token] as const;
};

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await limitPublic(request);
    if (await fromGuest(request.headers.get('cookie'))) throw new ResearchError('invalid_session_token', 401);
    return Response.json(await resumeSession(...await credentials(request, params)), { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return researchResponse(error);
  }
}
