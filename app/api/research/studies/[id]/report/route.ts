import { z } from 'zod';
import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { reportConfigSchema } from '@/lib/research/report';
import { saveReport, shareReport } from '@/lib/research/reports';
import { getStudy, ResearchError } from '@/lib/research/service';

type Context = { params: Promise<{ id: string }> };

async function studyId(params: Context['params']) {
  await requireRole('editor');
  const id = z.uuid().safeParse((await params).id);
  if (!id.success || !await getStudy(id.data)) throw new ResearchError('study_not_found', 404);
  return id.data;
}

export async function PUT(request: Request, { params }: Context) {
  try {
    const id = await studyId(params);
    const input = reportConfigSchema.safeParse(await readJson(request, 500_000));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    await saveReport(id, input.data);
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}

export async function POST(request: Request, { params }: Context) {
  try {
    const id = await studyId(params);
    const input = z.object({ shared: z.boolean() }).strict().safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    return Response.json({ token: await shareReport(id, input.data.shared) });
  } catch (error) {
    return researchResponse(error);
  }
}
