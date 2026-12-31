import { z } from 'zod';
import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { moveStudy } from '@/lib/research/folders';
import { ResearchError } from '@/lib/research/errors';

export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireRole('editor');
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) throw new ResearchError('study_not_found', 404);
    const input = z.object({ folderId: z.uuid().nullable() }).strict().safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    await moveStudy(id.data, input.data.folderId);
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}
