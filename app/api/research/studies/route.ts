import { z } from 'zod';
import { TEMPLATES, type TemplateId } from '@/lib/research/blocks';
import { studyScope } from '@/lib/demo';
import { readJson, requireReader, requireRole, researchResponse } from '@/lib/research/http';
import { listFolders } from '@/lib/research/folders';
import { createStudy, listStudies, ResearchError } from '@/lib/research/service';

const createSchema = z.object({
  title: z.string().trim().min(1).max(500),
  template: z.enum(Object.keys(TEMPLATES) as [TemplateId, ...TemplateId[]]),
}).strict();

/** Studies by name, for the MCP server: it never chooses between similar ones. */
export async function GET(request: Request) {
  try {
    const access = await requireReader(request);
    const q = (new URL(request.url).searchParams.get('q') ?? '').trim().toLocaleLowerCase('es');
    const scope = studyScope(access);
    const [studies, folders] = await Promise.all([listStudies(scope, { seeded: !!access.guest }), scope ? [] : listFolders()]);
    const names = new Map(folders.map((folder) => [folder.id, folder.name]));
    return Response.json({
      items: studies.filter((study) => study.title.toLocaleLowerCase('es').includes(q)).map((study) => ({
        id: study.id, title: study.title, status: study.status, participants: study.participants,
        folder: study.folderId ? names.get(study.folderId) ?? null : null,
      })),
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return researchResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const admin = await requireRole('editor');
    const input = createSchema.safeParse(await readJson(request));
    if (!input.success) throw new ResearchError('invalid_input', 400);
    const study = await createStudy({ ...input.data, createdBy: admin.id });
    return Response.json({ id: study.id }, { status: 201 });
  } catch (error) {
    return researchResponse(error);
  }
}
