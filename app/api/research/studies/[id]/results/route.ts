import { z } from 'zod';
import { mayReadStudy } from '@/lib/demo';
import { requireReader, researchResponse } from '@/lib/research/http';
import { readResults, VIEWS } from '@/lib/research/read-api';
import { getStudyData, ResearchError } from '@/lib/research/service';

const querySchema = z.object({
  view: z.enum(VIEWS).default('summary'),
  blockId: z.uuid().optional(),
  cursor: z.string().regex(/^\d{1,9}$/).default('0').transform(Number),
  includeTest: z.enum(['0', '1']).default('0'),
  raw: z.enum(['0', '1']).default('0'),
}).strict();

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireReader(request);
    const id = z.uuid().safeParse((await params).id);
    if (!id.success) throw new ResearchError('study_not_found', 404);
    // A guest reads and exports only the demo studies.
    if (!mayReadStudy(access, id.data)) throw new ResearchError('study_not_found', 404);
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) throw new ResearchError('invalid_input', 400);
    const data = await getStudyData(id.data, { seeded: !!access.guest });
    if (!data) throw new ResearchError('study_not_found', 404);
    const { view, blockId, cursor, includeTest, raw } = query.data;
    return Response.json(
      readResults(data, view, { blockId, cursor, includeTest: includeTest === '1', raw: raw === '1' }),
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return researchResponse(error);
  }
}
