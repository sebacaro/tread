import { z } from 'zod';
import { requireRole, researchResponse } from '@/lib/research/http';
import { duplicateStudy, ResearchError } from '@/lib/research/service';

const idOf = async (params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) throw new ResearchError('study_not_found', 404);
  return id.data;
};

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireRole('editor');
    const study = await duplicateStudy(await idOf(params), admin.id);
    return Response.json({ id: study.id }, { status: 201 });
  } catch (error) {
    return researchResponse(error);
  }
}
