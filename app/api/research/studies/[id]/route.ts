import { z } from 'zod';
import { blocksSchema } from '@/lib/research/blocks';
import { MAX_STUDY_BODY_BYTES, readJson, requireRole, researchResponse } from '@/lib/research/http';
import { deleteStudy, ResearchError, saveStudy } from '@/lib/research/service';

type Context = { params: Promise<{ id: string }> };

const idOf = async (params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) throw new ResearchError('study_not_found', 404);
  return id.data;
};

const saveSchema = z.object({
  title: z.string().trim().min(1).max(500),
  blocks: blocksSchema,
  revision: z.number().int().nonnegative(),
}).strict();

export async function PUT(request: Request, { params }: Context) {
  try {
    await requireRole('editor');
    const id = await idOf(params);
    const input = saveSchema.safeParse(await readJson(request, MAX_STUDY_BODY_BYTES));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    const study = await saveStudy(id, input.data);
    return Response.json({ revision: study.revision });
  } catch (error) {
    return researchResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    await requireRole('editor');
    await deleteStudy(await idOf(params));
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}
