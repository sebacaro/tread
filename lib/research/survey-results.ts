// SQL fast path for survey publications without routing or task analysis.
import { sql, eq, asc } from 'drizzle-orm';
import { db } from '@/lib/db';
import { researchVersions } from '@/db/schema';
import { getStudy, getStudyBatch, type Seeded } from '@/lib/research/service';
import { seededParticipant } from '@/lib/demo-seed';
import { participants, resultBlocks, summarize, supportsSqlSurvey } from '@/lib/research/results';
import { hasFilters, type Filters } from '@/lib/research/filters';

export async function surveyResults(id: string, includeTest: boolean, filters: Filters, offset = 0, { seeded = false }: Seeded = {}) {
  const own = seededParticipant(seeded, sql`id`);
  const ownS = seededParticipant(seeded, sql`s.id`);
  if (seeded || hasFilters(filters)) return null;
  const versions = await db.select({ version: researchVersions.version, snapshot: researchVersions.snapshot })
    .from(researchVersions).where(eq(researchVersions.studyId, id)).orderBy(asc(researchVersions.version));
  if (!supportsSqlSurvey(versions)) return null;
  const study = await getStudy(id);
  if (!study) return null;
  const totals = await db.execute(sql`
    select count(*) filter (where ${includeTest} or not is_test)::int as started,
      count(*) filter (where (${includeTest} or not is_test) and status = 'completed')::int as completed,
      count(*) filter (where is_test)::int as tests,
      avg(greatest(0, round(extract(epoch from (finished_at-started_at)))))
        filter (where (${includeTest} or not is_test) and status = 'completed')::float8 as seconds,
      count(*) filter (where (${includeTest} or not is_test) and status = 'completed')::float8
        / nullif(count(*) filter (where ${includeTest} or not is_test), 0) as rate
    from analytics.research_sessions where study_id = ${id}::uuid and ${own}`);
  const metrics = await db.execute(sql`
    select r.block_id, r.status,
      (r.value - 'text' - 'other') as value, count(*)::int as n, avg(r.duration_ms)::float8 as duration, count(r.duration_ms)::int as timed,
      count(*) filter (where coalesce(r.value->>'text','') <> '')::int as texts
    from analytics.research_responses r join analytics.research_sessions s on s.id=r.session_id
    where s.study_id=${id}::uuid and (${includeTest} or not s.is_test) and ${ownS}
    group by r.block_id, r.status, (r.value - 'text' - 'other'), (coalesce(r.value->>'text','') <> '')`);
  const texts = await db.execute(sql`
    select block_id, session_id, text from (
      select r.block_id, r.session_id, coalesce(nullif(r.value->>'other',''), r.value->>'text') as text,
        row_number() over (partition by r.block_id order by r.created_at, r.session_id) as n
      from analytics.research_responses r join analytics.research_sessions s on s.id=r.session_id
      where s.study_id=${id}::uuid and (${includeTest} or not s.is_test) and ${ownS} and r.status='completed'
        and length(trim(coalesce(nullif(r.value->>'other',''), r.value->>'text',''))) > 0
    ) t where n <= 50`);
  // The constructor supplies all existing card fields; only aggregate values cross the wire.
  const summary = summarize({ versions, sessions: [], responses: [] }, includeTest);
  const total = totals.rows[0];
  Object.assign(summary, { started: Number(total.started), completed: Number(total.completed), screenedOut: 0,
    completionRate: total.rate === null ? null : Number(total.rate), averageSeconds: total.seconds === null ? null : Number(total.seconds) });
  for (const result of summary.blocks) {
    const rows = metrics.rows.filter((row) => row.block_id === result.block.id);
    const answered = rows.filter((row) => row.status === 'completed' && !(result.block.type === 'simple_input' && !Number(row.texts))
      && !(result.block.type === 'multiple_choice' && !(row.value as { choices?: string[] } | null)?.choices?.length)
      && !(['yes_no', 'opinion_scale'].includes(result.block.type) && !row.value));
    result.answered = answered.reduce((sum, row) => sum + Number(result.block.type === 'simple_input' ? row.texts : row.n), 0);
    result.skipped = rows.reduce((sum, row) => sum + Number(row.n), 0) - result.answered;
    const timed = answered.filter((row) => row.duration !== null);
    result.averageDurationMs = timed.length ? timed.reduce((sum, row) => sum + Number(row.duration) * Number(row.timed), 0) / timed.reduce((sum, row) => sum + Number(row.timed), 0) : null;
    const numeric = answered.filter((row) => typeof (row.value as { value?: number } | null)?.value === 'number');
    result.mean = numeric.length ? numeric.reduce((sum, row) => sum + Number((row.value as { value?: number } | null)?.value) * Number(row.n), 0) / numeric.reduce((sum, row) => sum + Number(row.n), 0) : null;
    result.counts = result.counts.map((item, index) => ({ ...item, count: answered.reduce((sum, row) => {
      const value = row.value as { choices?: string[]; answer?: boolean; accepted?: boolean } | null;
      const matches = result.block.type === 'multiple_choice' ? value?.choices?.includes(result.block.config.options![index].id)
        : result.block.type === 'yes_no' ? value?.answer === (index === 0) : value?.accepted === (index === 0);
      return sum + (matches ? Number(row.n) : 0);
    }, 0) }));
    result.distribution = result.distribution.map(([value]) => [value, answered.reduce((sum, row) => sum + ((row.value as { value?: number } | null)?.value === value ? Number(row.n) : 0), 0)]);
    result.texts = texts.rows.filter((row) => row.block_id === result.block.id).map((row) => ({ sessionId: String(row.session_id), text: String(row.text) }));
    result.confirmed = answered.reduce((sum, row) => sum + ((row.value as { confirmed?: boolean } | null)?.confirmed ? Number(row.n) : 0), 0);
  }
  // SQL filters tests before LIMIT while preserving the original participant number.
  const page = await db.execute(sql`
    select id, number from (
      select id, is_test, row_number() over (order by started_at, id)::int as number
      from analytics.research_sessions where study_id=${id}::uuid and ${own}
    ) s where (${includeTest} or not is_test) order by number limit 50 offset ${offset}`);
  const batch = page.rows.length ? await getStudyBatch(id, 0, 50, new Date(), page.rows.map((row) => String(row.id)), { seeded }) : { sessions: [], responses: [], tasks: [] };
  const numbers = new Map(page.rows.map((row) => [String(row.id), Number(row.number)]));
  const list = participants({ versions, ...batch }, true).map((session) => ({ ...session, number: numbers.get(session.id)! }));
  return { study, versions, summary, list, tests: Number(total.tests), blocks: resultBlocks(versions) };
}
