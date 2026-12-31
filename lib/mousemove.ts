import { sessionMutation, type SessionAuthorization } from '@/lib/replay-invitations';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { mousemoveGrid, sessions } from '@/db/schema';
import { ofStudyVersion } from '@/lib/study-version';
import { seededTrackerSession } from '@/lib/demo-seed';

type MousemoveCell = { screen: string; gridX: number; gridY: number; count: number };

export async function upsertMousemoveGrid(projectId: string, sessionId: string, cells: MousemoveCell[], auth?: SessionAuthorization) {
  if (cells.length === 0) return;

  // PostgreSQL cannot update the same conflict key twice in one insert.
  const aggregated = new Map<string, MousemoveCell>();
  for (const cell of cells) {
    const key = JSON.stringify([cell.screen, cell.gridX, cell.gridY]);
    const previous = aggregated.get(key);
    if (previous) previous.count = Math.min(2147483647, previous.count + cell.count);
    else aggregated.set(key, { ...cell });
  }

  await sessionMutation(projectId, sessionId, auth, db
    .insert(mousemoveGrid)
    .values(Array.from(aggregated.values(), (cell) => ({ ...cell, projectId, sessionId })))
    .onConflictDoUpdate({
      target: [mousemoveGrid.sessionId, mousemoveGrid.screen, mousemoveGrid.gridX, mousemoveGrid.gridY],
      set: { count: sql`least(2147483647::bigint, ${mousemoveGrid.count}::bigint + excluded.count::bigint)` },
    }));
}

export async function getAttentionGrid(projectId: string, version?: number, includeTests = false, { seeded = false }: { seeded?: boolean } = {}) {
  return db
    .select({
      screen: mousemoveGrid.screen,
      gridX: mousemoveGrid.gridX,
      gridY: mousemoveGrid.gridY,
      count: sql<number>`sum(${mousemoveGrid.count})`.mapWith(Number),
    })
    .from(mousemoveGrid)
    .innerJoin(sessions, eq(sessions.id, mousemoveGrid.sessionId))
    .where(and(
      eq(mousemoveGrid.projectId, projectId),
      includeTests ? undefined : eq(sessions.isTest, false),
      version === undefined ? undefined : ofStudyVersion(version, sessions.studyProgress),
      seededTrackerSession(seeded, sessions.id),
    ))
    .groupBy(mousemoveGrid.screen, mousemoveGrid.gridX, mousemoveGrid.gridY)
    .orderBy(mousemoveGrid.screen, mousemoveGrid.gridX, mousemoveGrid.gridY);
}
