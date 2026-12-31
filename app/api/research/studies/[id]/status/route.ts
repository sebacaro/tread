import { z } from 'zod';
import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { publishStudy, ResearchError, setStudyLive } from '@/lib/research/service';

const idOf = async (params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) throw new ResearchError('study_not_found', 404);
  return id.data;
};

const statusSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('publish'), revision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal('stop') }).strict(),
  z.object({ action: z.literal('resume') }).strict(),
]);

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireRole('editor');
    const id = await idOf(params);
    const input = statusSchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    if (input.data.action === 'publish') await publishStudy(id, input.data.revision, admin.id);
    else await setStudyLive(id, input.data.action === 'resume');
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}
