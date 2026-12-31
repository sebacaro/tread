import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { prototypeUrl } from '@/lib/prototype-url';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { admins, events, projects, researchResponses, researchSessions, researchStudies, researchTasks, researchVersions } from '@/db/schema';
import {
  blockImages, blocksSchema, checkAnswer, isTask, participantStudy, publicBlocks, templateBlocks, validateBlocks, variantBlock,
  type AnswerStatus, type Block, type BlockError, type PublicStudy, type TemplateId,
} from '@/lib/research/blocks';
import { route, type StoredAnswer } from '@/lib/research/logic';
import { participantPrototype, replay, type TaskClick, type VariantId } from '@/lib/research/tasks';
import { ResearchError } from '@/lib/research/errors';
import { deviceKind, lookOf, safeRedirect, type Settings } from '@/lib/research/settings';
import { imagesExist, imagesOfStudy, removeUnusedImages } from '@/lib/research/images';

import { researchStudyRatelimit } from '@/lib/ratelimit';
import { boundToSeed, demoStudyServed, DEMO_GUEST_ID, GUEST_EMAIL } from '@/lib/demo';
import { SEEDED_PARTICIPANTS, STUDIES, seededParticipant, seededTrackerSession } from '@/lib/demo-seed';

export { ResearchError };

async function limitStudy(id: string) {
  if (!process.env.KV_REST_API_URL && process.env.NODE_ENV === 'development') return;
  if (!(await researchStudyRatelimit.limit(id)).success) throw new ResearchError('rate_limited', 429);
}

const notFound = () => new ResearchError('study_not_found', 404);

/** Reads for the demo guest pass `seeded`: only the participants the demo seed made count. */
export type Seeded = { seeded?: boolean };

/** ids: only these studies (the guest's demo scope); null lists every study. */
export async function listStudies(ids: readonly string[] | null = null, { seeded = false }: Seeded = {}) {
  if (ids && !ids.length) return [];
  const rows = await db.select({
    id: researchStudies.id, title: researchStudies.title, status: researchStudies.status,
    shareSlug: researchStudies.shareSlug, updatedAt: seeded ? researchStudies.createdAt : researchStudies.updatedAt, ownerEmail: admins.email,
    folderId: researchStudies.folderId,
    participants: count(researchSessions.id),
    blockCount: sql<number>`jsonb_array_length(${researchStudies.blocks})`.mapWith(Number),
  }).from(researchStudies)
    .leftJoin(admins, eq(researchStudies.createdBy, admins.id))
    .leftJoin(researchSessions, and(eq(researchSessions.studyId, researchStudies.id), eq(researchSessions.isTest, false), seededParticipant(seeded, researchSessions.id)))
    .where(ids ? inArray(researchStudies.id, [...ids]) : undefined)
    .groupBy(researchStudies.id, admins.email)
    .orderBy(desc(researchStudies.createdAt));
  if (!seeded) return rows;
  return rows.flatMap((row) => {
    const demo = STUDIES.find((study) => study.id === row.id);
    return demo ? [{ ...row, title: demo.title, status: 'live' as const, shareSlug: demo.slug,
      folderId: null, ownerEmail: GUEST_EMAIL, blockCount: demo.blocks.length }] : [];
  });
}

export async function getStudy(id: string, { seeded = false }: Seeded = {}) {
  const [study] = await db.select().from(researchStudies).where(eq(researchStudies.id, id)).limit(1);
  if (!seeded || !study) return study ?? null;
  const demo = STUDIES.find((item) => item.id === id);
  return demo ? { id, title: demo.title, shareSlug: demo.slug, blocks: demo.blocks, settings: {} as Settings,
    status: 'live' as const, folderId: null, revision: 1, version: 1, createdBy: DEMO_GUEST_ID,
    createdAt: study.createdAt, updatedAt: study.createdAt, publishedAt: study.createdAt, stoppedAt: null } : null;
}

export async function createStudy(input: { title: string; template: TemplateId; createdBy: string }) {
  const [study] = await db.insert(researchStudies)
    .values({ title: input.title, blocks: templateBlocks(input.template), createdBy: input.createdBy })
    .returning();
  return study;
}

/** Inserts an imported survey as a draft. Publishing stays a separate action. */
export async function importStudy(input: { title: string; blocks: Block[]; createdBy: string }) {
  const [study] = await db.insert(researchStudies)
    .values({ title: input.title, blocks: input.blocks, createdBy: input.createdBy })
    .returning();
  return study;
}

export async function duplicateStudy(id: string, createdBy: string) {
  const source = await getStudy(id);
  if (!source) throw notFound();
  const ids = new Map(source.blocks.map((block) => [block.id, globalThis.crypto.randomUUID()]));
  const [study] = await db.insert(researchStudies).values({
    title: `${source.title} (copia)`.slice(0, 500),
    // Rules point at blocks of this study, so their targets move to the new ids too.
    blocks: source.blocks.map((block) => ({
      ...block,
      id: ids.get(block.id)!,
      ...(block.rules ? { rules: block.rules.map((rule) => rule.target ? { ...rule, target: ids.get(rule.target) ?? rule.target } : rule) } : {}),
    })),
    settings: source.settings,
    folderId: source.folderId,
    createdBy,
  }).returning();
  return study;
}

/** Real participants admitted so far: what the quota counts. */
export async function countAdmitted(id: string) {
  const [row] = await db.select({ total: count() }).from(researchSessions)
    .where(and(eq(researchSessions.studyId, id), eq(researchSessions.isTest, false)));
  return row.total;
}

/** Settings are not part of a publication: they apply to the next request. */
export async function saveSettings(id: string, settings: Settings) {
  const study = await getStudy(id);
  if (!study) throw notFound();
  if (settings.logo && !(await imagesExist([settings.logo])).has(settings.logo)) throw new ResearchError('invalid_input', 400);
  // The study row is locked so two changes read the logo they replace in turn. The row's trigger
  // queues the logo it drops and refuses one whose file is being or was deleted
  // (db/migrations/0031_file_references.sql), so a check made before the lock cannot go stale.
  const [, result] = await db.batch([
    db.execute(sql`select 1 from app.research_studies where id = ${id}::uuid for update`),
    db.execute<{ old: string | null }>(sql`
      with old as (
        select settings->>'logo' as logo from app.research_studies where id = ${id}::uuid
      ), changed as (
        update app.research_studies set settings = ${JSON.stringify(settings)}::jsonb, updated_at = now() where id = ${id}::uuid returning 1
      )
      select (select logo from old where logo is distinct from ${settings.logo ?? null}::text) as old, (select count(*) from changed) as changed`),
  ]);
  const old = result.rows[0]?.old ?? null;
  if (old) await removeUnusedImages([old]);
}

export async function deleteStudy(id: string) {
  // The triggers queue every image the study, its publications and its uploads stop showing,
  // including one registered after this list was read; the queue retries what this misses.
  const images = await imagesOfStudy(id);
  const [study] = await db.delete(researchStudies).where(eq(researchStudies.id, id)).returning({ id: researchStudies.id });
  if (!study) throw notFound();
  await removeUnusedImages(images);
}

/** Compare-and-swap on revision, so two open builders cannot silently overwrite each other. */
export async function saveStudy(id: string, input: { title: string; blocks: Block[]; revision: number }) {
  const [study] = await db.update(researchStudies)
    .set({ title: input.title, blocks: input.blocks, revision: input.revision + 1, updatedAt: sql`now()` })
    .where(and(eq(researchStudies.id, id), eq(researchStudies.revision, input.revision)))
    .returning();
  if (study) return study;
  if (!await getStudy(id)) throw notFound();
  throw new ResearchError('revision_conflict', 409);
}

/** Tread studies that can back a prototype block. */
export async function listPrototypeProjects(ids: readonly string[] | null = null) {
  if (ids && !ids.length) return [];
  const rows = await db.select({ id: projects.id, name: projects.name, prototypeUrl: projects.prototypeUrl, status: projects.status })
    .from(projects).where(ids ? inArray(projects.id, [...ids]) : undefined).orderBy(desc(projects.createdAt));
  return rows.filter((row) => row.prototypeUrl);
}

// Freeze the linked study's prototype URL: later changes apply on the next publish.
async function resolvePrototypes(blocks: Block[]) {
  const errors: BlockError[] = [];
  const resolved: Block[] = [];
  for (const block of blocks) {
    if (block.type !== 'prototype' || !block.config.projectId) {
      resolved.push(block);
      continue;
    }
    const [project] = await db.select({ url: projects.prototypeUrl, status: projects.status })
      .from(projects).where(eq(projects.id, block.config.projectId)).limit(1);
    if (!project?.url) errors.push({ blockId: block.id, message: 'El estudio de Tread elegido ya no existe o no tiene URL de prototipo.' });
    else if (!prototypeUrl(project.url)) errors.push({ blockId: block.id, message: 'La URL del prototipo del estudio de Tread elegido no es válida: debe ser http o https, sin usuario ni contraseña.' });
    else if (project.status !== 'active') errors.push({ blockId: block.id, message: 'Activa el estudio de Tread en Inicio: si no está activo no registra datos.' });
    resolved.push({ ...block, config: { ...block.config, url: prototypeUrl(project?.url) ?? undefined } });
  }
  return { resolved, errors };
}

export async function publishStudy(id: string, revision: number, adminId: string) {
  const study = await getStudy(id);
  if (!study) throw notFound();
  if (study.revision !== revision) throw new ResearchError('revision_conflict', 409);
  const parsed = blocksSchema.safeParse(study.blocks);
  if (!parsed.success) throw new ResearchError('invalid_blocks', 422);
  const { resolved, errors } = await resolvePrototypes(parsed.data);
  const found = await imagesExist(parsed.data.flatMap(blockImages));
  for (const block of parsed.data) {
    if (blockImages(block).some((name) => !found.has(name))) errors.push({ blockId: block.id, message: 'Una imagen ya no existe. Súbela de nuevo.' });
  }
  const all = [...validateBlocks(parsed.data), ...errors];
  if (all.length) throw new ResearchError('invalid_blocks', 422, all);
  const snapshot: PublicStudy = { title: study.title, blocks: publicBlocks(resolved) };
  // neon-http has no interactive transactions: status change and snapshot are one statement.
  const result = await db.execute<{ version: number }>(sql`
    with changed as (
      update app.research_studies set status='live', version=version+1, stopped_at=null,
        published_at=coalesce(published_at, now()), updated_at=now()
      where id=${id}::uuid and revision=${revision}
      returning id, version)
    insert into app.research_study_versions(study_id, version, snapshot, published_by)
    select id, version, ${JSON.stringify(snapshot)}::jsonb, ${adminId}::uuid from changed
    returning version`);
  if (!result.rows[0]) throw new ResearchError('revision_conflict', 409);
}

export async function setStudyLive(id: string, live: boolean) {
  const [study] = await db.update(researchStudies)
    .set({ status: live ? 'live' : 'stopped', stoppedAt: live ? null : sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(researchStudies.id, id), eq(researchStudies.status, live ? 'stopped' : 'live')))
    .returning({ id: researchStudies.id });
  if (study) return;
  if (!await getStudy(id)) throw notFound();
  throw new ResearchError('invalid_status', 409);
}

async function getSnapshot(studyId: string, version: number) {
  const [row] = await db.select({ snapshot: researchVersions.snapshot }).from(researchVersions)
    .where(and(eq(researchVersions.studyId, studyId), eq(researchVersions.version, version))).limit(1);
  if (!row) throw notFound();
  return row.snapshot;
}

export async function getLiveStudy(shareSlug: string, { seeded = false }: Seeded = {}) {
  const [study] = await db.select().from(researchStudies).where(eq(researchStudies.shareSlug, shareSlug)).limit(1);
  // A demo slug opens only its demo study, and the demo studies are public only while the demo is on.
  if (!study || !boundToSeed('study', shareSlug, study.id) || study.status === 'draft' || !demoStudyServed(study.id)) throw notFound();
  if (study.status === 'stopped') throw new ResearchError('study_stopped', 410);
  if (seeded) {
    const demo = STUDIES.find((item) => item.id === study.id && item.slug === shareSlug);
    if (!demo) throw notFound();
    return { id: study.id, version: 1, settings: {} as Settings, study: { ...participantStudy({ title: demo.title, blocks: demo.blocks }), look: lookOf({}) }, full: false };
  }
  const { quota } = study.settings;
  return {
    id: study.id,
    version: study.version,
    settings: study.settings,
    study: { ...participantStudy(await getSnapshot(study.id, study.version)), look: lookOf(study.settings) },
    full: !!quota && await countAdmitted(study.id) >= quota,
  };
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function startSession(shareSlug: string, input: { isTest: boolean; userAgent: string | null; viewportW?: number; viewportH?: number }) {
  await limitStudy(shareSlug);
  const live = await getLiveStudy(shareSlug);
  const { devices } = live.settings;
  if (devices) {
    const kind = deviceKind(input.userAgent, input.viewportW ?? null);
    if (!kind || !devices.includes(kind)) throw new ResearchError('device_not_allowed', 403);
  }
  const token = randomBytes(32).toString('base64url');
  const id = randomUUID();
  // The quota is checked and the place taken in one locked transaction, so people arriving at
  // once cannot all take the last place. neon-http has no interactive transactions; a batch is one.
  const [, admitted] = await db.batch([
    db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`quota:${live.id}`}, 0))`),
    db.execute(sql`
      insert into analytics.research_sessions(id, study_id, version, token_hash, is_test, user_agent, viewport_w, viewport_h)
      select ${id}::uuid, s.id, ${live.version}::int, ${hashToken(token)}, ${input.isTest}::boolean, ${input.userAgent}::text,
        ${input.viewportW ?? null}::int, ${input.viewportH ?? null}::int
      from app.research_studies s
      where s.id = ${live.id}::uuid and s.status = 'live' and (
        ${input.isTest}::boolean or s.settings->>'quota' is null
        or (select count(*) from analytics.research_sessions r where r.study_id = s.id and not r.is_test) < (s.settings->>'quota')::int)
      returning id`),
  ]);
  if (!admitted.rows.length) {
    const stopped = (await getStudy(live.id))?.status !== 'live';
    throw new ResearchError(stopped ? 'study_stopped' : 'quota_full', 410);
  }
  return { sessionId: id, token, study: live.study };
}

async function authorizeSession(sessionId: string, token: string) {
  const [session] = await db.select().from(researchSessions).where(eq(researchSessions.id, sessionId)).limit(1);
  if (SEEDED_PARTICIPANTS.some((row) => row.id === sessionId && row.tokenHash === session?.tokenHash)) {
    throw new ResearchError('invalid_session_token', 401);
  }
  const expected = Buffer.from(session?.tokenHash ?? '');
  const actual = Buffer.from(hashToken(token));
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new ResearchError('invalid_session_token', 401);
  }
  if (!demoStudyServed(session.studyId)) throw notFound();
  await limitStudy(session.studyId);
  return session;
}

async function storedAnswers(sessionId: string) {
  const rows = await db.select({ blockId: researchResponses.blockId, status: researchResponses.status, value: researchResponses.value })
    .from(researchResponses).where(eq(researchResponses.sessionId, sessionId));
  return new Map<string, StoredAnswer>(rows.map((row) => [row.blockId, { status: row.status, value: row.value }]));
}

/** Where the participant stands: the block to answer now, or how the session ends. */
function progress(snapshot: PublicStudy, answers: Map<string, StoredAnswer>) {
  const { next, outcome } = route(snapshot.blocks, answers);
  return { next: next?.id ?? null, outcome };
}

export async function resumeSession(sessionId: string, token: string) {
  const session = await authorizeSession(sessionId, token);
  const snapshot = await getSnapshot(session.studyId, session.version);
  const answers = await storedAnswers(sessionId);
  const current = progress(snapshot, answers);
  const study = await getStudy(session.studyId);
  return {
    study: { ...participantStudy(snapshot), look: lookOf(study?.settings ?? {}) },
    status: session.status,
    answered: [...answers.keys()],
    ...current,
    ...(session.status === 'completed' ? redirectOf(study?.settings, current.outcome ?? 'completed') : {}),
  };
}

/**
 * Only whoever finished the study is sent on: somebody screened out must not reach the page that
 * confirms participation. The address is checked again, whatever is stored.
 */
function redirectOf(settings: Settings | undefined, outcome: string) {
  const redirect = outcome === 'completed' && settings?.redirectUrl ? safeRedirect(settings.redirectUrl) : null;
  return redirect ? { redirect } : {};
}

export async function saveAnswer(sessionId: string, token: string, input: { blockId: string; status: AnswerStatus; value?: unknown; durationMs?: number }) {
  const session = await authorizeSession(sessionId, token);
  const snapshot = await getSnapshot(session.studyId, session.version);
  const block = snapshot.blocks.find((candidate) => candidate.id === input.blockId);
  if (!block) throw new ResearchError('block_not_found', 404);
  // An A/B answer is checked against the variant this session was given, never one it names.
  const variant = block.type === 'variant_comparison' ? await assignedVariant(sessionId, block.id) : undefined;
  if (block.type === 'variant_comparison' && !variant && input.status === 'completed') throw new ResearchError('variant_not_assigned', 409);
  const checked = checkAnswer(variantBlock(block, variant), input.status, input.value);
  if (!checked) throw new ResearchError('invalid_answer', 422);
  const value = variant ? { ...checked.value, variant } : checked.value;
  if (session.status !== 'in_progress') throw new ResearchError('session_finished', 409);
  const answers = await storedAnswers(sessionId);
  // A retried request keeps the first stored answer.
  if (!answers.has(block.id)) {
    // Only the block the route asks for: nothing ahead of it, nothing the rules leave out.
    if (route(snapshot.blocks, answers).next?.id !== block.id) throw new ResearchError('block_out_of_order', 409);
    await db.insert(researchResponses).values({
      sessionId, blockId: block.id, status: input.status, value, durationMs: input.durationMs,
    }).onConflictDoNothing();
  }
  // Read back: a concurrent request may have stored a different answer first.
  return progress(snapshot, await storedAnswers(sessionId));
}

async function assignedVariant(sessionId: string, blockId: string): Promise<VariantId | undefined> {
  const [row] = await db.select({ variant: researchTasks.variant }).from(researchTasks)
    .where(and(eq(researchTasks.sessionId, sessionId), eq(researchTasks.blockId, blockId))).limit(1);
  return row?.variant ?? undefined;
}

/**
 * The variant with fewer participants of this publication gets the next one; a tie is drawn.
 * Test sessions are balanced apart. The lock makes simultaneous arrivals queue: neon-http has
 * no interactive transactions, but a batch is one, and each statement sees the previous commits.
 */
async function assignVariant(session: { id: string; studyId: string; version: number; isTest: boolean }, blockId: string) {
  const existing = await assignedVariant(session.id, blockId);
  if (existing) return existing;
  await db.batch([
    db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`${session.studyId}:${blockId}`}, 0))`),
    db.execute(sql`
      insert into analytics.research_tasks(session_id, block_id, variant)
      select ${session.id}::uuid, ${blockId}::uuid, option.id from (values ('A'), ('B')) as option(id)
      order by (
        select count(*) from analytics.research_tasks t join analytics.research_sessions s on s.id = t.session_id
        where t.block_id = ${blockId}::uuid and t.variant = option.id and s.study_id = ${session.studyId}::uuid
          and s.version = ${session.version}::int and s.is_test = ${session.isTest}::boolean), random()
      limit 1
      on conflict (session_id, block_id) do nothing`),
  ]);
  return (await assignedVariant(session.id, blockId))!;
}

/**
 * Called while a task is on screen: hands out the A/B variant and keeps the clicks so far, so
 * an attempt somebody leaves is still known. Only for the block the route asks for.
 */
export async function trackTask(sessionId: string, token: string, blockId: string, clicks?: TaskClick[]) {
  const session = await authorizeSession(sessionId, token);
  if (session.status !== 'in_progress') throw new ResearchError('session_finished', 409);
  const snapshot = await getSnapshot(session.studyId, session.version);
  const block = snapshot.blocks.find((candidate) => candidate.id === blockId);
  if (!block || !isTask(block.type)) throw new ResearchError('block_not_found', 404);
  if (route(snapshot.blocks, await storedAnswers(sessionId)).next?.id !== block.id) throw new ResearchError('block_out_of_order', 409);
  const variant = block.type === 'variant_comparison' ? await assignVariant(session, block.id) : undefined;
  const source = variantBlock(block, variant).config;
  if (clicks?.length && !replay(source, clicks)) throw new ResearchError('invalid_clicks', 422);
  await db.insert(researchTasks).values({ sessionId, blockId: block.id, clicks: clicks ?? [] }).onConflictDoUpdate({
    target: [researchTasks.sessionId, researchTasks.blockId],
    set: { clicks: sql`excluded.clicks`, updatedAt: sql`now()` },
    // A late request never shortens what is already stored.
    setWhere: sql`jsonb_array_length(excluded.clicks) > jsonb_array_length(${researchTasks.clicks})`,
  });
  return variant ? { config: participantPrototype(source) } : {};
}

export async function finishSession(sessionId: string, token: string) {
  const session = await authorizeSession(sessionId, token);
  const snapshot = await getSnapshot(session.studyId, session.version);
  const { next, outcome } = progress(snapshot, await storedAnswers(sessionId));
  if (session.status !== 'completed') {
    if (next) throw new ResearchError('study_incomplete', 409);
    await db.update(researchSessions).set({ status: 'completed', finishedAt: sql`now()` })
      .where(and(eq(researchSessions.id, sessionId), eq(researchSessions.status, 'in_progress')));
  }
  const settings = (await getStudy(session.studyId))?.settings;
  return { outcome: outcome ?? 'completed', ...redirectOf(settings, outcome ?? 'completed') };
}

/** Everything the results pages and exports need, loaded at once (there is no pagination). */
export async function getStudyData(id: string, { seeded = false }: Seeded = {}) {
  const study = await getStudy(id, { seeded });
  if (!study) return null;
  const [versions, sessions, responses, tasks] = await Promise.all([
    seeded ? [{ version: 1, snapshot: { title: study.title, blocks: study.blocks } }] : db.select({ version: researchVersions.version, snapshot: researchVersions.snapshot }).from(researchVersions)
      .where(eq(researchVersions.studyId, id)).orderBy(asc(researchVersions.version)),
    db.select().from(researchSessions).where(and(eq(researchSessions.studyId, id), seededParticipant(seeded, researchSessions.id)))
      .orderBy(asc(researchSessions.startedAt), asc(researchSessions.id)),
    db.select({
      sessionId: researchResponses.sessionId, blockId: researchResponses.blockId, status: researchResponses.status,
      value: researchResponses.value, durationMs: researchResponses.durationMs, createdAt: researchResponses.createdAt,
    }).from(researchResponses)
      .innerJoin(researchSessions, eq(researchResponses.sessionId, researchSessions.id))
      .where(and(eq(researchSessions.studyId, id), seededParticipant(seeded, researchSessions.id))),
    seeded ? [] : db.select({
      sessionId: researchTasks.sessionId, blockId: researchTasks.blockId, variant: researchTasks.variant,
      clicks: researchTasks.clicks, createdAt: researchTasks.createdAt, updatedAt: researchTasks.updatedAt,
    }).from(researchTasks)
      .innerJoin(researchSessions, eq(researchTasks.sessionId, researchSessions.id))
      .where(and(eq(researchSessions.studyId, id), seededParticipant(seeded, researchSessions.id))),
  ]);
  return {
    study,
    versions,
    // The token hash never leaves the service.
    sessions: sessions.map(({ tokenHash: _tokenHash, ...session }) => session),
    responses,
    tasks,
  };
}

/**
 * Tread sessions opened from a linked prototype block: the runner passes the research
 * session id as `ref`, which tracker.js stores on its start event.
 */
export async function getPrototypeSessions(projectIds: string[], researchSessionId: string, { seeded = false }: Seeded = {}) {
  if (!projectIds.length) return [];
  const rows = await db.select({ projectId: events.projectId, sessionId: events.sessionId }).from(events)
    .where(and(eq(events.type, 'start'), sql`${events.meta}->>'ref' = ${researchSessionId}`, seededTrackerSession(seeded, events.sessionId)));
  return rows.filter((row) => projectIds.includes(row.projectId));
}

/** Stable numbering precedes filtering; cutoff excludes new arrivals during export. */
export async function getStudyBatch(id: string, offset: number, limit = 50, cutoff = new Date(), sessionIds?: string[], { seeded = false }: Seeded = {}) {
  const sessions = await db.select().from(researchSessions)
    .where(and(eq(researchSessions.studyId, id), sql`${researchSessions.startedAt} <= ${cutoff}`, sessionIds ? inArray(researchSessions.id, sessionIds) : undefined,
      seededParticipant(seeded, researchSessions.id)))
    .orderBy(asc(researchSessions.startedAt), asc(researchSessions.id)).limit(limit).offset(offset);
  const ids = sessions.map((session) => session.id);
  const responses = ids.length ? await db.select().from(researchResponses).where(and(inArray(researchResponses.sessionId, ids), seededParticipant(seeded, researchResponses.sessionId))) : [];
  const tasks = ids.length && !seeded ? await db.select().from(researchTasks).where(inArray(researchTasks.sessionId, ids)) : [];
  return { sessions: sessions.map(({ tokenHash: _tokenHash, ...session }) => session), responses, tasks, numberOffset: offset };
}

export async function getStudyMetadata(id: string, { seeded = false }: Seeded = {}) {
  const study = await getStudy(id, { seeded });
  if (!study) return null;
  const versions = seeded ? [{ version: 1, snapshot: { title: study.title, blocks: study.blocks } }] : await db.select({ version: researchVersions.version, snapshot: researchVersions.snapshot })
    .from(researchVersions).where(eq(researchVersions.studyId, id)).orderBy(asc(researchVersions.version));
  return { study, versions };
}
