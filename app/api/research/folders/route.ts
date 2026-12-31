import { readJson, requireRole, researchResponse } from '@/lib/research/http';
import { createFolder, folderNameSchema } from '@/lib/research/folders';
import { ResearchError } from '@/lib/research/errors';

export async function POST(request: Request) {
  try {
    const access = await requireRole('editor');
    const input = folderNameSchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    return Response.json(await createFolder(input.data.name, access.id), { status: 201 });
  } catch (error) {
    return researchResponse(error);
  }
}
