import { z } from 'zod';
import { limitPublic, readJson, researchResponse } from '@/lib/research/http';
import { ResearchError, startSession } from '@/lib/research/service';
import { refuseGuest } from '@/lib/guest-request';

const slugOf = async (params: Promise<{ slug: string }>) => {
  const slug = z.string().regex(/^[a-f0-9]{24}$/).safeParse((await params).slug);
  if (!slug.success) throw new ResearchError('study_not_found', 404);
  return slug.data;
};

const size = z.number().int().positive().max(20000).optional();
const startSchema = z.object({
  consent: z.literal(true),
  isTest: z.boolean(),
  viewportW: size,
  viewportH: size,
}).strict();

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  // The demo guest only reads, here too.
  const refused = await refuseGuest(request);
  if (refused) return refused;
  try {
    await limitPublic(request);
    const slug = await slugOf(params);
    const input = startSchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    const { consent: _consent, ...device } = input.data;
    const session = await startSession(slug, { ...device, userAgent: request.headers.get('user-agent')?.slice(0, 2000) ?? null });
    return Response.json(session, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return researchResponse(error);
  }
}
