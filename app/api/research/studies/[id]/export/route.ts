import { z } from 'zod';
import { mayReadStudy } from '@/lib/demo';
import { requireReader, researchResponse } from '@/lib/research/http';
import { parseFilters } from '@/lib/research/filters';
import { exportBatches, exportRaw } from '@/lib/research/results';
import { getStudyBatch, getStudyMetadata, getStudyData, ResearchError } from '@/lib/research/service';

export const maxDuration = 300;

const idOf = async (params: Promise<{ id: string }>) => {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) throw new ResearchError('study_not_found', 404);
  return id.data;
};

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const access = await requireReader(request);
    const id = await idOf(params);
    // A guest reads and exports only the demo studies.
    if (!mayReadStudy(access, id)) throw new ResearchError('study_not_found', 404);
    // The guest exports only the participants the demo seed made.
    const seeded = { seeded: !!access.guest };
    const data = await getStudyMetadata(id, seeded);
    if (!data) throw new ResearchError('study_not_found', 404);
    const query = new URL(request.url).searchParams;
    const includeTest = query.get('includeTest') === '1';
    const raw = query.get('format') === 'json';
    const filters = parseFilters(query);
    // shortcut: task JSON analysis still loads all answers; replace when a SQL reducer preserves its metrics.
    const legacy = raw && data.versions.some(({ snapshot }) => snapshot.blocks.some((block) => ['prototype', 'variant_comparison', 'first_click', 'tree_test', 'card_sort'].includes(block.type)));
    const cutoff = new Date();
    const chunks = exportBatches(data, (offset) => getStudyBatch(id, offset, 50, cutoff, undefined, seeded), includeTest, filters, raw);
    const body = legacy ? JSON.stringify(exportRaw(data.study, (await getStudyData(id, seeded))!, includeTest, filters)) : new ReadableStream({
      async pull(controller) {
        try {
          const next = await chunks.next();
          if (next.done) controller.close();
          else controller.enqueue(new TextEncoder().encode(next.value));
        } catch (error) { controller.error(error); }
      },
      async cancel() { await chunks.return(); },
    });
    return new Response(body, {
      headers: {
        'Content-Type': raw ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="investigacion-${data.study.shareSlug}.${raw ? 'json' : 'csv'}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return researchResponse(error);
  }
}
