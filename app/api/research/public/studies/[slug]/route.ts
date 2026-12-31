import { fromGuest } from '@/lib/guest-request';
import { z } from 'zod';
import { limitPublic, researchResponse } from '@/lib/research/http';
import { getLiveStudy, ResearchError } from '@/lib/research/service';

const slugOf = async (params: Promise<{ slug: string }>) => {
  const slug = z.string().regex(/^[a-f0-9]{24}$/).safeParse((await params).slug);
  if (!slug.success) throw new ResearchError('study_not_found', 404);
  return slug.data;
};

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    await limitPublic(request);
    const { study, full } = await getLiveStudy(await slugOf(params), { seeded: await fromGuest(request.headers.get('cookie')) });
    return Response.json({ study, full }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return researchResponse(error);
  }
}
