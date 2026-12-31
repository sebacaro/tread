import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { getStudyMetrics, reconcileStudyInactivity } from '@/lib/study-service';
import { seededTrackerSession } from '@/lib/demo-seed';

export type ProjectMetrics = {
  totalSessions: number;
  testSessions: number;
  avgTaskTimeMs: number | null;
  successRate: number | null;
  mode?: 'legacy' | 'tasks';
  completionRate?: number;
  protocolVersion?: number;
  protocolVersions?: number[];
  tasks?: Awaited<ReturnType<typeof getStudyMetrics>> extends infer T ? T extends {tasks: infer U} ? U : never : never;
  abandonmentRate: number;
};

/**
 * reconcile: false reads without closing stale sessions, for callers that must not write.
 * seeded: true (the demo guest) counts only the sessions the demo seed made.
 */
export async function getProjectMetrics(projectId: string, version?: number, includeTests = false, { reconcile = true, seeded = false }: { reconcile?: boolean; seeded?: boolean } = {}): Promise<ProjectMetrics> {
  if (reconcile) await reconcileStudyInactivity(projectId);
  if (!seeded && version !== 0) { const study = await getStudyMetrics(projectId, version, includeTests, { seeded }); if (study) return study; }
  // Lazy reconciliation: sessions left open (over 30 minutes without a finish) become abandoned
  // before the KPIs are computed, so no scheduled job is needed.
  if (reconcile) await db.execute(sql`
    update analytics.sessions
    set finished_at = now(), success = false, success_kind = 'abandoned'
    where project_id = ${projectId} and study_progress is null and finished_at is null
      and started_at < now() - interval '30 minutes'
  `);

  // Tests are excluded unless an authorized caller explicitly opts in.
  const result = await db.execute<{
    total_sessions: string;
    test_sessions: string;
    avg_task_time_ms: string | null;
    success_rate: string;
    abandonment_rate: string;
  }>(sql`
    select
      count(*) filter (where (${includeTests} or not is_test)) as total_sessions,
      count(*) filter (where is_test) as test_sessions,
      avg(total_time_ms) filter (where finished_at is not null and (${includeTests} or not is_test)) as avg_task_time_ms,
      (count(*) filter (where success and (${includeTests} or not is_test)))::float
        / greatest(count(*) filter (where finished_at is not null and (${includeTests} or not is_test)), 1) as success_rate,
      (count(*) filter (where success_kind = 'abandoned' and (${includeTests} or not is_test)))::float
        / greatest(count(*) filter (where (${includeTests} or not is_test)), 1) as abandonment_rate
    from analytics.sessions
    where project_id = ${projectId} and study_progress is null and ${seededTrackerSession(seeded, sql`id`)}
  `);
  const row = result.rows[0];

  return {
    totalSessions: Number(row?.total_sessions ?? 0),
    testSessions: Number(row?.test_sessions ?? 0),
    avgTaskTimeMs: row?.avg_task_time_ms != null ? Number(row.avg_task_time_ms) : null,
    successRate: Number(row?.success_rate ?? 0),
    abandonmentRate: Number(row?.abandonment_rate ?? 0),
  };
}
