import { boundToSeed, demoProject, GUEST_EMAIL } from '@/lib/demo';
import { randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withdrawReplay } from '@/lib/replay';
import { deleteScreenshot, objectStorageEnabled } from '@/lib/storage';
import { db } from '@/lib/db';
import { admins, projects, screenScreenshots, sessions } from '@/db/schema';
import { SEEDED_TRACKER_SQL } from '@/lib/demo-seed';
import { prototypeUrl } from '@/lib/prototype-url';
import { deleteStoredFile, isDeletedFileError } from '@/lib/storage-deletions';

export type ProjectStatus = (typeof projects.$inferSelect)['status'];
export type StudyType = (typeof projects.$inferSelect)['studyType'];

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return `${base || 'study'}-${randomBytes(3).toString('hex')}`;
}

/** ids: only these projects (the guest's demo scope); null lists every project. */
// What the demo guest counts: only the sessions the demo seed made.
// Spelled out: a lone-table select would render the outer column unqualified, as the inner table's.
const seededParticipants = () => sql<number>`(select count(*)::int from analytics.sessions s where s.project_id = app.projects.id and s.id in (${SEEDED_TRACKER_SQL}))`.mapWith(Number);

export async function seededProjectTotals(id: string) {
  const [row] = await db.select({
    participantCount: seededParticipants(),
    replayBytesUsed: sql<number>`(select coalesce(sum(s.replay_bytes), 0)::bigint from analytics.sessions s where s.project_id = app.projects.id and s.id in (${SEEDED_TRACKER_SQL}))`.mapWith(Number),
  }).from(projects).where(eq(projects.id, id)).limit(1);
  return row ?? { participantCount: 0, replayBytesUsed: 0 };
}

/** seeded: true (the demo guest) counts only the participants the demo seed made. */
export async function listProjectsWithOwner(ids: readonly string[] | null = null, { seeded = false }: { seeded?: boolean } = {}) {
  if (ids && !ids.length) return [];
  const rows = await db
    .select({
      id: projects.id,
      name: projects.name,
      slug: projects.slug,
      status: projects.status,
      studyType: projects.studyType,
      integration: projects.integration,
      screenshotUrl: projects.screenshotUrl,
      participantCount: seeded ? seededParticipants() : projects.participantCount,
      createdAt: projects.createdAt,
      ownerEmail: admins.email,
    })
    .from(projects)
    .leftJoin(admins, eq(projects.createdBy, admins.id))
    .where(ids ? inArray(projects.id, [...ids]) : undefined)
    .orderBy(desc(projects.createdAt));
  if (!seeded) return rows;
  return rows.filter((row) => row.id === demoProject.id).map((row) => ({
    id: row.id, name: demoProject.name, slug: demoProject.slug, status: demoProject.status,
    studyType: demoProject.studyType, integration: demoProject.integration, screenshotUrl: null,
    createdAt: row.createdAt, ownerEmail: GUEST_EMAIL, participantCount: row.participantCount,
  }));
}

export type CatalogChanges = { screenCatalog?: string[]; hotspotCatalog?: string[] };

/**
 * Adds ids to a project's screen and hotspot catalogs, in one statement over the stored lists:
 * concurrent calls each add to what the other wrote, never replace it, and a list that would pass
 * max ids is left as it is. Only ever adds: an id once recorded stays.
 */
export async function appendCatalogs(id: string, changes: CatalogChanges, max: number) {
  const append = (column: 'screen_catalog' | 'hotspot_catalog', ids: string[]) => sql`${sql.raw(column)} = coalesce((
    select case when count(*) <= ${max}::int then jsonb_agg(v order by first) end
    from (select v, min(ord) as first from jsonb_array_elements_text(${sql.raw(column)} || ${JSON.stringify(ids)}::jsonb) with ordinality as t(v, ord) group by v) ids
  ), ${sql.raw(column)})`;
  const sets = [
    ...(changes.screenCatalog ? [append('screen_catalog', changes.screenCatalog)] : []),
    ...(changes.hotspotCatalog ? [append('hotspot_catalog', changes.hotspotCatalog)] : []),
  ];
  if (!sets.length) return;
  await db.execute(sql`update app.projects set ${sql.join(sets, sql`, `)} where id = ${id}::uuid`);
}

export async function getProjectById(id: string) {
  const [project] = await db.select().from(projects).where(eq(projects.id, id)).limit(1);
  return project ?? null;
}

/** The demo's slug opens only the demo project, even if an import gave it to another one. */
export async function getProjectBySlug(slug: string) {
  const [project] = await db.select().from(projects).where(eq(projects.slug, slug)).limit(1);
  return project && boundToSeed('project', slug, project.id) ? project : null;
}

export async function getProjectByToken(token: string) {
  const [project] = await db.select().from(projects).where(eq(projects.ingestToken, token)).limit(1);
  return project ?? null;
}

export async function createProject(input: {
  name: string;
  studyType: StudyType;
  screenshotUrl?: string | null;
  prototypeUrl?: string | null;
  createdBy: string;
}) {
  const insert = db
    .insert(projects)
    .values({
      name: input.name,
      slug: slugify(input.name),
      studyType: input.studyType,
      replayEnabled: input.studyType === 'task' && (objectStorageEnabled() || Boolean(process.env.DATABASE_URL?.trim())),
      screenshotUrl: input.screenshotUrl ?? null,
      prototypeUrl: input.prototypeUrl == null ? null : storedPrototypeUrl(input.prototypeUrl),
      createdBy: input.createdBy,
    })
    .returning();
  // Saving the screenshot's reference releases its upload hold (a trigger, migration 0031).
  return (await insert)[0];
}

export async function updateProjectStatus(id: string, status: ProjectStatus) {
  const [project] = await db
    .update(projects)
    .set({ status })
    .where(eq(projects.id, id))
    .returning();
  return project ?? null;
}

/** Every write of a prototype address goes through the shared rule, whoever the caller is. */
function storedPrototypeUrl(value: string) {
  const url = prototypeUrl(value);
  if (!url) throw new Error('invalid_prototype_url');
  return url;
}

export async function updateProjectPrototypeUrl(id: string, value: string) {
  const [project] = await db
    .update(projects)
    .set({ prototypeUrl: storedPrototypeUrl(value) })
    .where(eq(projects.id, id))
    .returning();
  return project ?? null;
}

export async function clearProjectSessions(id: string) {
  const ids = await deleteProjectReplays(id);
  const removed = ids.length ? await db.delete(sessions)
    .where(and(eq(sessions.projectId, id), inArray(sessions.id, ids))).returning({ id: sessions.id }) : [];
  const [project] = await db
    .update(projects)
    .set({ participantCount: sql`greatest(0, ${projects.participantCount} - ${removed.length})` })
    .where(eq(projects.id, id))
    .returning();
  return project ?? null;
}

export async function deleteProject(id: string) {
  await db.update(projects).set({ status: 'stopped', replayEnabled: false }).where(eq(projects.id, id));
  await deleteProjectReplays(id);
  // Deleting the rows queues every screenshot they held, a screen's saved meanwhile included (a
  // trigger, migration 0031); the ones read here are deleted now, any other by the retention route.
  const screenshots = await projectScreenshots(id);
  const [project] = await db.delete(projects).where(eq(projects.id, id)).returning();
  await releaseScreenshots(screenshots);
  return project ?? null;
}

// Both writers below run as one transaction that first locks the project row, so two uploads to
// the same project take turns and each reads the reference the other just saved. Triggers
// (migration 0031) queue the replaced file and release the new one's hold in the same statement.
const lockProject = (id: string) => db.execute(sql`select 1 from app.projects where id = ${id}::uuid for update`);

/**
 * onlyIfEmpty: set it only when the project has none, as the fallback for a screen's screenshot.
 * That fallback names a file another upload may have replaced and deleted meanwhile: the database
 * refuses a reference to a deleted file, and the project then keeps no screenshot.
 */
export async function updateProjectScreenshot(id: string, screenshotUrl: string, { onlyIfEmpty = false } = {}) {
  let result;
  try {
    [, result] = await db.batch([lockProject(id), db.execute<{ previous: string | null }>(sql`
      with old as (
        select screenshot_url as url from app.projects where id = ${id}::uuid
          ${onlyIfEmpty ? sql`and screenshot_url is null` : sql``}
      ), changed as (
        update app.projects set screenshot_url = ${screenshotUrl} where id in (select ${id}::uuid from old) returning id
      )
      select (select url from old) as previous, exists (select 1 from changed) as changed`)]);
  } catch (error) {
    if (onlyIfEmpty && isDeletedFileError(error)) return getProjectById(id);
    throw error;
  }
  const previous = result.rows[0]?.previous ?? null;
  await releaseScreenshots([previous]);
  return getProjectById(id);
}

export async function upsertScreenScreenshot(projectId: string, screen: string, url: string) {
  const [, result] = await db.batch([lockProject(projectId), db.execute<{ previous: string | null; project_id: string; screen: string; url: string; updated_at: string }>(sql`
    with old as (
      select url from app.screen_screenshots where project_id = ${projectId}::uuid and screen = ${screen}
    ), changed as (
      insert into app.screen_screenshots (project_id, screen, url) values (${projectId}::uuid, ${screen}, ${url})
      on conflict (project_id, screen) do update set url = excluded.url, updated_at = now()
      returning project_id, screen, url, updated_at
    )
    select (select url from old) as previous, changed.* from changed`)]);
  const [row] = result.rows;
  await releaseScreenshots([row?.previous]);
  return row && { projectId: row.project_id, screen: row.screen, url: row.url, updatedAt: new Date(row.updated_at) };
}

/**
 * Deletes queued screenshots that nothing points at any more. The new one is already saved, so
 * a storage failure does not fail the upload: the queue entry stays and the retention route
 * retries it. Also how that route retries them.
 */
export async function releaseScreenshots(urls: (string | null | undefined)[], signal?: AbortSignal) {
  let failed = 0;
  for (const url of new Set(urls)) {
    if (!url) continue;
    if (await deleteStoredFile(url, () => deleteScreenshot(url, signal)) === 'failed') {
      failed++;
      console.error('A screenshot could not be deleted from storage; it is queued for another try');
    }
  }
  return failed;
}

async function projectScreenshots(projectId: string) {
  const own = await db.select({ url: projects.screenshotUrl }).from(projects).where(eq(projects.id, projectId));
  const screens = await db.select({ url: screenScreenshots.url }).from(screenScreenshots)
    .where(eq(screenScreenshots.projectId, projectId));
  return [...new Set([...own, ...screens].map((row) => row.url).filter((url): url is string => !!url))];
}

async function deleteProjectReplays(projectId: string) {
  const recorded = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.projectId, projectId));
  for (const session of recorded) await withdrawReplay(projectId, session.id);
  return recorded.map((session) => session.id);
}

export const replayConfigSchema = z.object({
  replayEnabled: z.boolean().optional(),
  replaySampleRate: z.number().min(0).max(1).multipleOf(0.001).optional(),
  replayRetentionDays: z.number().int().positive().max(14).optional(),
  replayStorageCapMb: z.number().int().positive().max(50).optional(),
  replayMasking: z.object({
    maskAllInputs: z.literal(true).optional(),
    maskTextSelector: z.string().trim().min(1).max(2000).nullable().optional(),
    blockSelector: z.string().trim().min(1).max(2000).nullable().optional(),
  }).strict().optional(),
});

type ReplayConfig = z.infer<typeof replayConfigSchema>;

export function canUpdateReplayMasking(current: typeof projects.$inferSelect.replayMasking, patch: NonNullable<ReplayConfig['replayMasking']>) {
  return (['maskTextSelector', 'blockSelector'] as const).every((key) =>
    !current[key] || patch[key] === undefined || patch[key] === current[key]);
}

export async function updateProjectReplay(id: string, input: ReplayConfig) {
  const current = await getProjectById(id);
  if (!current) return null;
  if (input.replayMasking && !canUpdateReplayMasking(current.replayMasking, input.replayMasking)) {
    throw new Error('replay_masking_cannot_be_weakened');
  }
  const [project] = await db.update(projects).set({
    ...input,
    replaySampleRate: input.replaySampleRate?.toFixed(3),
    replayMasking: input.replayMasking ? { ...current.replayMasking, ...input.replayMasking, maskAllInputs: true } : undefined,
  }).where(and(eq(projects.id, id), eq(projects.replayMasking, current.replayMasking))).returning();
  if (!project) throw new Error('replay_config_changed');
  return project;
}
