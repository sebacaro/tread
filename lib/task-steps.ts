import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { events, sessions, taskSteps } from '@/db/schema';
import { seededTrackerSession } from '@/lib/demo-seed';

export async function getTaskSteps(projectId: string) {
  return db
    .select({ id: taskSteps.id, hotspotId: taskSteps.hotspotId, stepOrder: taskSteps.stepOrder, label: taskSteps.label })
    .from(taskSteps)
    .where(eq(taskSteps.projectId, projectId))
    .orderBy(asc(taskSteps.stepOrder));
}

export async function setTaskSteps(projectId: string, steps: { hotspotId: string; label?: string }[]) {
  // neon-http is a stateless HTTP driver and doesn't support db.transaction();
  // this is an infrequent admin-only write, so plain sequential statements are fine.
  await db.delete(taskSteps).where(eq(taskSteps.projectId, projectId));
  if (steps.length > 0) {
    await db.insert(taskSteps).values(
      steps.map((step, index) => ({
        projectId,
        hotspotId: step.hotspotId,
        stepOrder: index,
        label: step.label ?? null,
      })),
    );
  }
  return getTaskSteps(projectId);
}

// "direct" = tocó los hotspots del flujo en el orden exacto (puede haber otros
// clics entremedio, pero los hotspots del flujo no se saltean ni se reordenan).
// "indirect" = tocó todos los hotspots del flujo pero en otro orden o con pasos
// de más entre medio que no cambian el conjunto final.
// Si no tocó todos los hotspots del flujo, se deja el success_kind como estaba
// ("declared") — el flujo no se pudo verificar, no es un fallo.
function classifySequence(hitSequence: string[], expected: string[]): 'direct' | 'indirect' | null {
  const hitSet = new Set(hitSequence);
  if (!expected.every((hotspotId) => hitSet.has(hotspotId))) return null;

  const filtered = hitSequence.filter((id) => expected.includes(id));
  // Colapsa repeticiones consecutivas (re-clics sobre el mismo hotspot) antes de comparar orden.
  const dedup = filtered.filter((id, i) => id !== filtered[i - 1]);
  const isExactOrder =
    dedup.length === expected.length && dedup.every((id, i) => id === expected[i]);
  return isExactOrder ? 'direct' : 'indirect';
}

/** persist: false computes the classification without storing it, for callers that only read. */
/** seeded: true (the demo guest) reads only the sessions the demo seed made. */
export async function computeFlow(projectId: string, { persist = true, seeded = false }: { persist?: boolean; seeded?: boolean } = {}) {
  const steps = seeded ? [] : await getTaskSteps(projectId);
  if (steps.length === 0) {
    return { steps: [] as typeof steps, dropoff: [] as { hotspotId: string; label: string | null; reachedCount: number }[], classified: { direct: 0, indirect: 0, unclassified: 0 } };
  }
  const expectedOrder = steps.map((s) => s.hotspotId);

  const declaredSessions = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(
      eq(sessions.projectId, projectId),
      eq(sessions.successKind, 'declared'),
      eq(sessions.isTest, false),
      seededTrackerSession(seeded, sessions.id),
    ));

  let direct = 0;
  let indirect = 0;
  let unclassified = 0;

  for (const session of declaredSessions) {
    const hits = await db
      .select({ hotspotId: events.hotspotId })
      .from(events)
      .where(and(
        eq(events.sessionId, session.id),
        eq(events.type, 'click'),
        eq(events.hitType, 'hit'),
        inArray(events.hotspotId, expectedOrder),
      ))
      .orderBy(asc(events.ts), asc(events.id));

    const sequence = hits.map((h) => h.hotspotId!).filter(Boolean);
    const kind = classifySequence(sequence, expectedOrder);
    if (kind === null) {
      unclassified += 1;
      continue;
    }
    if (kind === 'direct') direct += 1;
    else indirect += 1;

    if (persist) await db.update(sessions).set({ successKind: kind }).where(eq(sessions.id, session.id));
  }

  const dropoffRows = await db.execute<{ hotspot_id: string; reached_count: string }>(sql`
    select e.hotspot_id, count(distinct e.session_id) as reached_count
    from analytics.events e
    join analytics.sessions s on s.id = e.session_id
    where e.project_id = ${projectId} and e.type = 'click' and e.hit_type = 'hit'
      and e.hotspot_id in ${expectedOrder} and not s.is_test and ${seededTrackerSession(seeded, sql`s.id`)}
    group by e.hotspot_id
  `);
  const reachedByHotspot = new Map(dropoffRows.rows.map((r) => [r.hotspot_id, Number(r.reached_count)]));

  return {
    steps,
    dropoff: steps.map((s) => ({
      hotspotId: s.hotspotId,
      label: s.label,
      reachedCount: reachedByHotspot.get(s.hotspotId) ?? 0,
    })),
    classified: { direct, indirect, unclassified },
  };
}
