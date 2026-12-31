import { demoProject } from '@/lib/demo';
import { and, desc, eq, gt, isNotNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { projects, sessions, events, screenScreenshots } from '@/db/schema';
import type { ClickLayout } from '@/lib/heatmap-projection';
import { ofStudyVersion } from '@/lib/study-version';
import { mergeScreens } from '@/lib/screen-catalog';
import { seededTrackerSession, SEEDED_TRACKER_SQL } from '@/lib/demo-seed';
import type { Seeded } from '@/lib/research/service';

/** `seeded` (the demo guest) counts only the replay bytes of the sessions the demo seed made. */
export async function getProjectDetail(id: string, { seeded = false }: Seeded = {}) {
  // Invalid route IDs cannot match the UUID column and should also return 404.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return null;
  }

  const [project] = await db
    .select({
      id: projects.id,
      name: projects.name,
      prototypeUrl: projects.prototypeUrl,
      screenshotUrl: projects.screenshotUrl,
      studyType: projects.studyType,
      taskProtocol: projects.taskProtocol,
      status: projects.status,
      replayEnabled: projects.replayEnabled,
      replayBytesUsed: seeded
        ? sql<number>`(select coalesce(sum(s.replay_bytes), 0)::bigint from analytics.sessions s where s.project_id = ${id}::uuid and s.id in (${SEEDED_TRACKER_SQL}))`.mapWith(Number)
        : projects.replayBytesUsed,
      replayStorageCapMb: projects.replayStorageCapMb,
    })
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);

  return project && seeded ? { ...demoProject, replayBytesUsed: project.replayBytesUsed } : project ?? null;
}

/** Whether a session of the project is one the demo seed made: the only kind the demo guest opens. */
export async function isSeededTrackerSession(projectId: string, sessionId: string) {
  const [row] = await db.select({ id: sessions.id }).from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId), seededTrackerSession(true, sessions.id))).limit(1);
  return !!row;
}

export async function getRecentSessions(projectId: string, limit = 50, withReplay = false, { seeded = false }: Seeded = {}) {
  return db
    .select({
      id: sessions.id,
      participant: sessions.participant,
      startedAt: sessions.startedAt,
      finishedAt: sessions.finishedAt,
      totalTimeMs: sessions.totalTimeMs,
      successKind: sessions.successKind,
      isTest: sessions.isTest,
      projectId: sessions.projectId,
      replayChunkCount: sessions.replayChunkCount,
      replayBytes: sessions.replayBytes,
      studyProgress: sessions.studyProgress,
    })
    .from(sessions)
    .where(and(eq(sessions.projectId, projectId), withReplay ? gt(sessions.replayChunkCount, 0) : undefined, seededTrackerSession(seeded, sessions.id)))
    .orderBy(desc(sessions.startedAt))
    .limit(limit);
}

export async function getClickPoints(projectId: string, version: number, includeTests = false, { seeded = false }: Seeded = {}) {
  const clicks = await db
    .select({ x: events.x, y: events.y, hitType: events.hitType, screen: events.screen, meta: events.meta })
    .from(events)
    .innerJoin(sessions, eq(sessions.id, events.sessionId))
    .where(and(
      eq(events.projectId, projectId),
      eq(events.type, 'click'),
      isNotNull(events.x),
      isNotNull(events.y),
      isNotNull(events.hitType),
      includeTests ? undefined : eq(sessions.isTest, false),
      ofStudyVersion(version, sessions.studyProgress),
      seededTrackerSession(seeded, sessions.id),
    ))
    .orderBy(desc(events.ts), desc(events.id))
    .limit(2000);

  return clicks.flatMap((point) => {
    const x = Number(point.x);
    const y = Number(point.y);
    if (
      point.x === null || point.y === null || point.hitType === null ||
      !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1
    ) {
      return [];
    }
    const { frameW, frameH, scrollTop, anchor } = (point.meta ?? {}) as ClickLayout;
    return [{ x, y, hitType: point.hitType, screen: point.screen, frameW, frameH, scrollTop, anchor }];
  });
}

export async function getProjectScreens(projectId: string) {
  return db
    .select({ screen: screenScreenshots.screen, url: screenScreenshots.url })
    .from(screenScreenshots)
    .where(eq(screenScreenshots.projectId, projectId))
    .orderBy(screenScreenshots.screen);
}

export type ScreenElementMetric = {
  key: string;
  label: string;
  kind: 'success' | 'misclick';
  clicks: number;
  clickShare: number;
  avgDurationMs: number | null;
  participants: number;
};

export type ScreenMetric = {
  screen: string;
  participants: number;
  avgDurationMs: number | null;
  successRate: number;
  elements: ScreenElementMetric[];
};

// Replica el modelo de Maze: éxito y miss-click comparten el mismo denominador (el primer
// clic de cada participante en esa pantalla), en vez de mezclar una tasa a nivel de sesión
// completa con un conteo de clics de todo el proyecto. "rn = 1" selecciona ese primer clic
// por sesión y pantalla; hit_type='hit' (tocó el hotspot esperado) es SUCCESS, cualquier
// otro clic (stray o miss) es MISCLICK — igual que el badge que muestra Maze por elemento.
export async function getScreenMetrics(projectId: string, version: number, { seeded = false }: Seeded = {}): Promise<ScreenMetric[]> {
  const screenRows = await db.execute<{
    screen: string;
    participants: string;
    avg_duration_ms: string | null;
    success_rate: string;
  }>(sql`
    with first_click as (
      select
        e.session_id,
        e.screen,
        e.hit_type,
        (case when jsonb_typeof(e.meta -> 't') = 'number' then (e.meta ->> 't')::numeric end) as t_ms,
        row_number() over (partition by e.session_id, e.screen order by e.ts, e.id) as rn,
        lag((case when jsonb_typeof(e.meta -> 't') = 'number' then (e.meta ->> 't')::numeric end)) over (partition by e.session_id order by e.ts, e.id) as prev_t_ms
      from analytics.events e
      join analytics.sessions s on s.id = e.session_id
      where e.project_id = ${projectId} and e.type = 'click' and e.screen is not null and not s.is_test
        and ${ofStudyVersion(version, sql`s.study_progress`)} and ${seededTrackerSession(seeded, sql`s.id`)}
    )
    select
      screen,
      count(*) as participants,
      avg(coalesce(t_ms - prev_t_ms, t_ms)) as avg_duration_ms,
      (count(*) filter (where hit_type = 'hit'))::float / greatest(count(*), 1) as success_rate
    from first_click
    where rn = 1
    group by screen
  `);

  const elementRows = await db.execute<{
    screen: string;
    element_key: string;
    label: string;
    kind: 'success' | 'misclick';
    clicks: string;
    avg_duration_ms: string | null;
    participants: string;
  }>(sql`
    with first_click as (
      select
        e.session_id,
        e.screen,
        e.hit_type,
        e.hotspot_id,
        e.meta ->> 'label' as click_label,
        (case when jsonb_typeof(e.meta -> 't') = 'number' then (e.meta ->> 't')::numeric end) as t_ms,
        row_number() over (partition by e.session_id, e.screen order by e.ts, e.id) as rn,
        lag((case when jsonb_typeof(e.meta -> 't') = 'number' then (e.meta ->> 't')::numeric end)) over (partition by e.session_id order by e.ts, e.id) as prev_t_ms
      from analytics.events e
      join analytics.sessions s on s.id = e.session_id
      where e.project_id = ${projectId} and e.type = 'click' and e.screen is not null and not s.is_test
        and ${ofStudyVersion(version, sql`s.study_progress`)} and ${seededTrackerSession(seeded, sql`s.id`)}
    )
    select
      f.screen,
      coalesce(f.hotspot_id, nullif(f.click_label, ''), 'sin-elemento') as element_key,
      coalesce(ts.label, nullif(f.click_label, ''), f.hotspot_id, 'Clic fuera de elemento') as label,
      case when f.hit_type = 'hit' then 'success' else 'misclick' end as kind,
      count(*) as clicks,
      avg(coalesce(f.t_ms - f.prev_t_ms, f.t_ms)) as avg_duration_ms,
      count(distinct f.session_id) as participants
    from first_click f
    left join app.task_steps ts on ts.project_id = ${projectId} and ts.hotspot_id = f.hotspot_id
    where f.rn = 1
    group by
      f.screen,
      coalesce(f.hotspot_id, nullif(f.click_label, ''), 'sin-elemento'),
      coalesce(ts.label, nullif(f.click_label, ''), f.hotspot_id, 'Clic fuera de elemento'),
      case when f.hit_type = 'hit' then 'success' else 'misclick' end
    order by f.screen, clicks desc
  `);

  const participantsByScreen = new Map(screenRows.rows.map((row) => [row.screen, Number(row.participants)]));

  const elementsByScreen = new Map<string, ScreenElementMetric[]>();
  for (const row of elementRows.rows) {
    const total = participantsByScreen.get(row.screen) ?? 0;
    const clicks = Number(row.clicks);
    const list = elementsByScreen.get(row.screen) ?? [];
    list.push({
      key: row.element_key,
      label: row.label,
      kind: row.kind,
      clicks,
      clickShare: total > 0 ? clicks / total : 0,
      avgDurationMs: row.avg_duration_ms != null ? Number(row.avg_duration_ms) : null,
      participants: Number(row.participants),
    });
    elementsByScreen.set(row.screen, list);
  }

  return screenRows.rows.map((row) => ({
    screen: row.screen,
    participants: Number(row.participants),
    avgDurationMs: row.avg_duration_ms != null ? Number(row.avg_duration_ms) : null,
    successRate: Number(row.success_rate),
    elements: elementsByScreen.get(row.screen) ?? [],
  }));
}

// Authoring suggestions include test sessions; analytics queries keep their own filters.
export async function getObservedScreens(projectId: string, { seeded = false }: Seeded = {}): Promise<string[]> {
  const rows = await db.selectDistinct({ screen: events.screen }).from(events)
    .where(and(eq(events.projectId, projectId), isNotNull(events.screen), seededTrackerSession(seeded, events.sessionId)))
    .orderBy(events.screen);
  return rows.flatMap(({ screen }) => screen?.trim() ? [screen] : []);
}

export async function getAvailableScreens(projectId: string, catalog: string[], seeded: Seeded = {}) {
  return mergeScreens(catalog, await getObservedScreens(projectId, seeded));
}
