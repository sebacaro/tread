import { z } from 'zod';
import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { deleteFolder, folderNameSchema, renameFolder } from '@/lib/research/folders';
import { ResearchError } from '@/lib/research/errors';

type Context = { params: Promise<{ id: string }> };

const idOf = async (params: Context['params']) => {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) throw new ResearchError('folder_not_found', 404);
  return id.data;
};

export async function PATCH(request: Request, { params }: Context) {
  try {
    await requireRole('editor');
    const id = await idOf(params);
    const input = folderNameSchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    return Response.json(await renameFolder(id, input.data.name));
  } catch (error) {
    return researchResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: Context) {
  try {
    await requireRole('editor');
    await deleteFolder(await idOf(params));
    return Response.json({ ok: true });
  } catch (error) {
    return researchResponse(error);
  }
}
