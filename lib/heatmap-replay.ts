import { and, desc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import { db } from '@/lib/db';
import { events, sessions } from '@/db/schema';
import { ofStudyVersion } from '@/lib/study-version';
import { seededTrackerSession } from '@/lib/demo-seed';

// One event per session keeps the candidate list bounded even for long recordings.
export async function getHeatmapReplayCandidates(projectId: string, screen: string, version: number, includeTests = false, { seeded = false }: { seeded?: boolean } = {}) {
  const rows = await db.selectDistinctOn([sessions.id], {
    sessionId: sessions.id, taskStartedAt: sessions.taskStartedAt, meta: events.meta,
  }).from(sessions).innerJoin(events, eq(events.sessionId, sessions.id)).where(and(
    eq(sessions.projectId, projectId), eq(events.projectId, projectId), eq(events.screen, screen),
    eq(events.type, 'click'), includeTests ? undefined : eq(sessions.isTest, false), ofStudyVersion(version, sessions.studyProgress),
    isNotNull(sessions.replayConsentedAt), isNull(sessions.replayDeletedAt),
    gt(sessions.replayExpiresAt, new Date()), gt(sessions.replayChunkCount, 0),
    seededTrackerSession(seeded, sessions.id),
  )).orderBy(desc(sessions.id), events.ts, events.id).limit(3);
  return rows.flatMap(row => {
    const { t, scrollTop } = (row.meta ?? {}) as { t?: unknown; scrollTop?: unknown };
    return row.taskStartedAt && typeof t === 'number' && Number.isFinite(t) && t >= 0
      ? [{ sessionId: row.sessionId, timestamp: row.taskStartedAt.getTime() + t, offsetMs: t, scrollTop: typeof scrollTop === 'number' && Number.isFinite(scrollTop) && scrollTop >= 0 ? scrollTop : 0 }] : [];
  });
}
