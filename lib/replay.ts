import { sessionMutation, type SessionAuthorization } from '@/lib/replay-invitations';
import { createHash } from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { and, asc, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { deleteReplayObject, getReplayObject, isObjectReplayRef, objectStorageEnabled, putReplayObject, replayObjectRef, StorageError } from '@/lib/storage';
import { events, projects, replayChunks, replayUsage, sessions } from '@/db/schema';
import { deleteStoredFile, dropHold, holdReplayUpload, isDeletedFileError, queueDeletions } from '@/lib/storage-deletions';

type Project = typeof projects.$inferSelect;
type Session = typeof sessions.$inferSelect;
type Usage = typeof replayUsage.$inferSelect;
type Chunk = typeof replayChunks.$inferSelect;
type ReplayEvent = { type: number; timestamp: number; data: Record<string, unknown> };

export class ReplayError extends Error {
  constructor(message: string, public status: number, public scope?: 'global' | 'project' | 'session' | 'campaign') {
    super(message);
  }
}

export const MAX_REPLAY_BODY_BYTES = 4500000;
export const MAX_REPLAY_SESSION_BYTES = 20 * 1048576;
export const MAX_REPLAY_SESSION_CHUNKS = 500;
export const MAX_REPLAY_PROJECT_MB = 50;
const MAX_RAW_BYTES = 8 * 1048576;
// How long the object of an upload that could not save its row waits for the tracker's retry.
const RETRY_GRACE_SECONDS = 600;

export function checkReplayQuota(project: Pick<Project, 'replayBytesUsed' | 'replayStorageCapMb'>, usage: Usage, bytes: number, legacy = false) {
  if (usage.totalBytes + bytes > usage.capBytes) return 'global';
  if (project.replayBytesUsed + bytes > (legacy ? project.replayStorageCapMb : Math.min(project.replayStorageCapMb, MAX_REPLAY_PROJECT_MB)) * 1048576) return 'project';
  return null;
}

export function checkReplaySessionQuota(session: Pick<Session, 'replayBytes' | 'replayChunkCount' | 'replayBudgetEnforced'> & Partial<Pick<Session, 'replayCapacityBytes' | 'replayAdmissionEnforced' | 'replayReservationExpiresAt' | 'finishedAt' | 'studyProgress'>>, bytes: number, seq: number) {
  if (!Number.isInteger(seq) || seq < 0 || seq > 2147483647) return true;
  const closed = session.finishedAt || ['completed', 'abandoned'].includes(session.studyProgress?.status ?? '');
  if (session.replayAdmissionEnforced && (session.replayCapacityBytes == null ||
    (!closed && (!session.replayReservationExpiresAt || session.replayReservationExpiresAt.getTime() <= Date.now())))) return true;
  if (session.replayCapacityBytes != null && session.replayBytes + bytes > session.replayCapacityBytes) return true;
  if (session.replayBudgetEnforced === false) return false;
  return seq >= MAX_REPLAY_SESSION_CHUNKS ||
    session.replayChunkCount >= MAX_REPLAY_SESSION_CHUNKS || session.replayBytes + bytes > MAX_REPLAY_SESSION_BYTES;
}

export function isReplaySampled(project: Pick<Project, 'replaySampleRate'>, sessionId: string) {
  const sample = createHash('sha256').update(sessionId.toLowerCase()).digest().readUInt32BE(0) / 0x100000000;
  return sample < Number(project.replaySampleRate);
}

export function resolveReplayDecision(project: Project, session: Session, usage: Usage) {
  const sampleRate = Number(project.replaySampleRate);
  return {
    enabled: Boolean(project.replayEnabled && session.replayConsentedAt && !session.replayDeletedAt &&
      session.replayExpiresAt && session.replayExpiresAt.getTime() > Date.now() &&
      isReplaySampled(project, session.id) && !checkReplaySessionQuota(session, 1, 0) && !checkReplayQuota(project, usage, 1, session.replayBudgetEnforced === false)),
    sampleRate,
    // 15s keeps the pagehide delta small. Empty flushes do not consume chunks.
    // 500 chunks at 15s is about 125 minutes of continuous uploads.
    flushIntervalMs: 15000,
    maxChunkBytes: 900000,
    masking: project.replayMasking,
  };
}

export async function getReplayUsage() {
  const [usage] = await db.select().from(replayUsage).where(eq(replayUsage.id, true));
  if (!usage) throw new Error('replay usage is not initialized');
  return usage;
}

export async function decodeReplayEvents(bytes: Buffer): Promise<{ events: ReplayEvent[]; rawBytes: number }> {
  const parts: Buffer[] = [];
  let rawBytes = 0;
  try {
    await pipeline(Readable.from([bytes]), createGunzip({ chunkSize: 16384 }), new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        rawBytes += chunk.length;
        if (rawBytes > MAX_RAW_BYTES) return callback(new Error('invalid_events'));
        parts.push(chunk);
        callback();
      },
    }));
    const incoming: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!Array.isArray(incoming) || !incoming.length || !incoming.every((event) =>
      event && Number.isInteger(event.type) && event.type >= 0 && event.type <= 6 &&
      typeof event.timestamp === 'number' && Number.isFinite(event.timestamp) &&
      event.timestamp >= 0 && event.timestamp <= 8640000000000000 &&
      event.data && typeof event.data === 'object' && !Array.isArray(event.data))) {
      throw new Error('invalid_events');
    }
    return { events: incoming, rawBytes };
  } catch {
    throw new ReplayError('invalid_events', 400);
  }
}

export async function getReplaySession(projectId: string, sessionId: string) {
  const [session] = await db.select().from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId))).limit(1);
  return session ?? null;
}

export async function getReplayChunk(projectId: string, sessionId: string, seq: number) {
  const [chunk] = await db.select({ id: replayChunks.id, sha256: replayChunks.sha256 }).from(replayChunks).where(and(
    eq(replayChunks.projectId, projectId), eq(replayChunks.sessionId, sessionId), eq(replayChunks.seq, seq),
  )).limit(1);
  return chunk ?? null;
}

function databaseError(error: unknown): { code?: string; message: string } {
  if (!(error instanceof Error)) return { message: '' };
  if (error.cause) return databaseError(error.cause);
  return { code: (error as Error & { code?: string }).code, message: error.message };
}

export async function acceptReplayChunk(project: Project, sessionId: string, seq: number, bytes: Buffer, auth?: SessionAuthorization) {
  sessionId = sessionId.toLowerCase();
  if (!project.replayEnabled || project.status !== 'active') throw new ReplayError('replay_disabled', 403);
  const session = await getReplaySession(project.id, sessionId);
  if (!session?.replayConsentedAt || session.replayDeletedAt || !session.replayExpiresAt || session.replayExpiresAt <= new Date()) {
    throw new ReplayError('replay_not_consented', 403);
  }
  const sha256 = createHash('sha256').update(bytes).digest();
  async function alreadyStored() {
    const chunk = await getReplayChunk(project.id, sessionId, seq);
    if (chunk && !chunk.sha256.equals(sha256)) throw new ReplayError('chunk_conflict', 409);
    return Boolean(chunk);
  }
  if (await alreadyStored()) return { seq, duplicate: true };
  if (checkReplaySessionQuota(session, bytes.length, seq)) throw new ReplayError('session_quota_exceeded', 507, 'session');
  const usage = await getReplayUsage();
  const scope = checkReplayQuota(project, usage, bytes.length, session.replayBudgetEnforced === false);
  if (scope) throw new ReplayError('storage_quota_exceeded', 507, scope);
  const decoded = await decodeReplayEvents(bytes);
  const timestamps = decoded.events.map((event) => event.timestamp);
  // Optional object storage when configured; otherwise the payload is committed to Postgres with its index.
  const pathname = `replay/${project.id}/${sessionId}/${seq}.json.gz`;
  const ref = replayObjectRef(pathname);
  let stored: Awaited<ReturnType<typeof putReplayObject>> | undefined;
  let hold: string | null = null;
  // An upload that ends without its row drops only its own hold. The object stays a candidate for
  // a few minutes, so the tracker's retry of the same chunk can still save it; a withdrawal makes
  // it due at once, and the claim deletes it once no upload holds it and no row points at it.
  // The delete below runs only when the object is already due (its recording was withdrawn).
  const release = () => hold ? dropHold(ref, hold, 'replay', RETRY_GRACE_SECONDS)
    .then(() => deleteStoredFile(ref, () => deleteReplayObject(ref)))
    .catch(() => console.error('Replay upload hold could not be dropped')) : undefined;
  if (objectStorageEnabled()) {
    // The hold comes first. It is refused once the recording is withdrawn, while another upload of
    // the same chunk holds it, and once its object is doomed: no object is written that a
    // withdrawal could miss or a deletion could race.
    hold = await holdReplayUpload(ref, project.id, sessionId);
    if (!hold) {
      if ((await getReplaySession(project.id, sessionId))?.replayDeletedAt) throw new ReplayError('replay_not_consented', 403);
      throw new ReplayError('chunk_pending', 429);
    }
    try {
      stored = await putReplayObject(pathname, bytes);
    } catch (error) {
      await release();
      if (await alreadyStored()) return { seq, duplicate: true };
      if (!(error instanceof StorageError)) throw error;
      // Concurrent uploads must never overwrite the winner's payload.
      if (error.message === 'storage_conflict') throw new ReplayError('chunk_pending', 429);
      if (error.status === 507) throw new ReplayError('storage_quota_exceeded', 507, 'global');
      throw new ReplayError('storage_unavailable', 503);
    }
  }
  try {
    await sessionMutation(project.id, sessionId, auth, db.insert(replayChunks).values({
      projectId: project.id, sessionId, seq,
      firstTs: new Date(timestamps.reduce((a, b) => Math.min(a, b))),
      lastTs: new Date(timestamps.reduce((a, b) => Math.max(a, b))),
      eventCount: decoded.events.length, rawBytes: decoded.rawBytes, storedBytes: bytes.length,
      hasFullSnapshot: decoded.events.some((event) => event.type === 2),
      ...(stored ? { blobPathname: stored.ref } : { payload: bytes }), sha256,
    }));
  } catch (error) {
    const possessionDenied = error instanceof Error && error.message === 'session_credential_invalid';
    const detail = databaseError(error);
    // A lost HTTP response may still mean the insert committed.
    let rowMissing = false;
    try {
      if (await alreadyStored()) {
        if (possessionDenied) throw new ReplayError('session_credential_invalid', 409);
        return { seq, duplicate: true };
      }
      rowMissing = true;
    } catch (checkError) {
      if (checkError instanceof ReplayError) throw checkError;
      /* Stop capture when the commit cannot be verified. */
    }
    // The claim deletes the object only once no row points at it, so an unverified commit is safe.
    if (stored || rowMissing) await release();
    if (possessionDenied) throw new ReplayError('session_credential_invalid', 409);
    if (isDeletedFileError(error)) throw new ReplayError('chunk_pending', 429);
    if (detail.code === '23514') {
      if (detail.message.includes('campaign storage quota')) throw new ReplayError('campaign_quota_exceeded', 507, 'campaign');
      if (detail.message.includes('session storage quota')) throw new ReplayError('session_quota_exceeded', 507, 'session');
      if (detail.message.includes('recording disabled')) throw new ReplayError('replay_disabled', 403);
      if (detail.message.includes('global storage quota')) throw new ReplayError('storage_quota_exceeded', 507, 'global');
      if (detail.message.includes('project storage quota')) throw new ReplayError('storage_quota_exceeded', 507, 'project');
      throw new ReplayError('replay_not_consented', 403);
    }
    throw new ReplayError('replay_storage_unavailable', 507);
  }
  // The insert's trigger removed this upload's hold: the row now points at the object.
  return { seq };
}

export function buildManifest(session: Pick<Session, 'id' | 'taskStartedAt'> & Partial<Pick<Session, 'studyProgress' | 'replayRejection'>>,
  chunks: Pick<Chunk, 'seq' | 'firstTs' | 'lastTs' | 'storedBytes' | 'hasFullSnapshot'>[],
  incoming: Pick<typeof events.$inferSelect, 'type' | 'hitType' | 'screen' | 'meta'>[]) {
  return {
    sessionId: session.id,
    replayRejection: session.replayRejection ?? null,
    taskStartedAt: session.taskStartedAt?.toISOString() ?? null,
    chunks: chunks.map(({ seq, firstTs, lastTs, storedBytes, hasFullSnapshot }) => ({
      seq, firstTs: firstTs.toISOString(), lastTs: lastTs.toISOString(), storedBytes, hasFullSnapshot,
    })),
    markers: [...incoming.flatMap((event) => {
      const t = (event.meta as { t?: unknown } | null)?.t;
      return typeof t === 'number' && Number.isFinite(t) && t >= 0
        ? [{ t, type: event.type, hitType: event.hitType, screen: event.screen }] : [];
    }), ...(session.studyProgress?.tasks.flatMap(task => {
      const label = session.studyProgress?.protocol.tasks.find(def => def.id === task.id)?.title ?? task.id;
      return [
        ...(task.startOffsetMs !== null ? [{t:task.startOffsetMs,type:'task_start',hitType:null,screen:null,label,taskId:task.id}] : []),
        ...(task.endOffsetMs !== null ? [{t:task.endOffsetMs,type:'task_end',hitType:null,screen:null,label,taskId:task.id}] : []),
      ];
    }) ?? []), ...(session.studyProgress?.interruptions.map(item=>({t:item.t,type:'interruption',hitType:null,screen:null,label:item.kind})) ?? [])].sort((a, b) => a.t - b.t),
  };
}

export type ReplayManifest = ReturnType<typeof buildManifest>;

export async function getReplayManifest(projectId: string, sessionId: string, seeded = false) {
  if (seeded) return buildManifest({ id: sessionId, taskStartedAt: null }, [], []);
  const session = await getReplaySession(projectId, sessionId);
  if (!session) return null;
  if (session.replayDeletedAt || !session.replayConsentedAt || !session.replayExpiresAt || session.replayExpiresAt <= new Date()) return buildManifest(session, [], []);
  const [chunks, markers] = await Promise.all([
    db.select({ seq: replayChunks.seq, firstTs: replayChunks.firstTs, lastTs: replayChunks.lastTs,
      storedBytes: replayChunks.storedBytes, hasFullSnapshot: replayChunks.hasFullSnapshot })
      .from(replayChunks).where(and(eq(replayChunks.projectId, projectId), eq(replayChunks.sessionId, sessionId))).orderBy(asc(replayChunks.seq)),
    db.select({ type: events.type, hitType: events.hitType, screen: events.screen, meta: events.meta })
      .from(events).where(and(eq(events.projectId, projectId), eq(events.sessionId, sessionId))).orderBy(asc(events.ts), asc(events.id)),
  ]);
  return buildManifest(session, chunks, markers);
}

export async function readReplayChunk(projectId: string, sessionId: string, seq: number) {
  const session = await getReplaySession(projectId, sessionId);
  if (!session?.replayConsentedAt || session.replayDeletedAt || !session.replayExpiresAt || session.replayExpiresAt <= new Date()) return null;
  const [chunk] = await db.select({ payload: replayChunks.payload, blobPathname: replayChunks.blobPathname })
    .from(replayChunks).where(and(eq(replayChunks.projectId, projectId), eq(replayChunks.sessionId, sessionId), eq(replayChunks.seq, seq))).limit(1);
  if (!chunk) return null;
  if (chunk.payload) return { statusCode: 200, stream: new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(chunk.payload!)); controller.close(); },
  }) };
  if (!chunk.blobPathname) return null;
  try {
    return await getReplayObject(chunk.blobPathname);
  } catch {
    throw new ReplayError('replay_storage_unavailable', 503);
  }
}

// Shared across a batch so unreachable object storage is not retried object by object.
type StorageOutage = { error?: StorageError };

export async function withdrawReplay(projectId: string, sessionId: string, outage: StorageOutage = {}, auth?: SessionAuthorization) {
  // Uploads store ids in lower case; the request may not.
  projectId = projectId.toLowerCase();
  sessionId = sessionId.toLowerCase();
  // Close consent first: from here no upload can take a hold on this session's objects
  // (holdReplayUpload locks the session row). A retry keeps the date of the first deletion.
  const [session] = await sessionMutation(projectId, sessionId, auth, db.update(sessions).set({ replayDeletedAt: sql`coalesce(${sessions.replayDeletedAt}, now())` })
    .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId))).returning({ id: sessions.id, projectId: sessions.projectId }));
  if (!session) return false;
  // Rows go first: their trigger queues every object in the same statement.
  await sessionMutation(projectId, sessionId, auth, db.delete(replayChunks)
    .where(and(eq(replayChunks.projectId, projectId), eq(replayChunks.sessionId, sessionId))));
  // Every object of the session still to delete, whatever the store: row objects, uploads that
  // never saved a row, objects an earlier try could not delete, and recordings from the old Blob
  // store. The ids come from the database, so a session id sent in capitals finds them all.
  const pattern = `%replay/${session.projectId}/${session.id}/%`;
  const files = await db.execute<{ url: string }>(sql`select url from app.session_replay_files(${pattern}) as url`);
  let storageError: StorageError | undefined;
  for (const { url } of files.rows) {
    if (outage.error && isObjectReplayRef(url)) {
      storageError = outage.error;
      continue;
    }
    // An upload that started before consent closed still holds its object: it is deleted once
    // that upload ends (its row is refused), by the upload itself or by the retention route.
    await deleteStoredFile(url, () => deleteReplayObject(url).catch((error) => {
      if (error instanceof StorageError) storageError = outage.error = error;
      throw error;
    }));
  }
  // Done only when the database says so: no object of the session left to delete, none held.
  const left = await db.execute<{ count: string | number }>(sql`select
      (select count(*) from app.storage_deletions where kind = 'replay' and url ilike ${pattern} and deleted_at is null)
    + (select count(*) from app.storage_holds where kind = 'replay' and url ilike ${pattern} and expires_at > now()) as count`);
  if (Number(left.rows[0]?.count ?? 0) === 0) return true;
  // What is left stays queued, so the request or the retention route can retry.
  if (storageError) throw storageError;
  // An upload still in flight: the caller retries once it has ended.
  throw new StorageError('replay_deletion_pending', 503);
}

/**
 * Deletes recordings that expired, and retries withdrawals that left chunks behind. A session
 * already purged (deleted, no chunk left) is skipped, so its deletion date stays the first one;
 * objects it could not delete stay queued for the retention route (lib/storage-retry.ts).
 */
export async function purgeExpiredReplays() {
  const remaining = sql`exists (select 1 from analytics.replay_chunks c where c.session_id = analytics.sessions.id)`;
  const expired = await db.select({ id: sessions.id, projectId: sessions.projectId }).from(sessions).where(and(
    isNotNull(sessions.replayConsentedAt),
    or(
      and(isNull(sessions.replayDeletedAt), lte(sessions.replayExpiresAt, new Date())),
      and(isNotNull(sessions.replayDeletedAt), remaining),
    ),
  ));
  let purged = 0;
  let failed = 0;
  const outage: StorageOutage = {};
  for (const session of expired) {
    try {
      await withdrawReplay(session.projectId, session.id, outage);
      purged++;
    } catch {
      failed++;
    }
  }
  return { purged, failed };
}

// Session and project locks in SQL make admission atomic with concurrent uploads.
export async function admitReplay(projectId: string, sessionId: string, rejection: string | null, invitation?: { id: string | null; reason: string | null; observe: boolean }, auth?: SessionAuthorization) {
  if (invitation) await sessionMutation(projectId, sessionId, auth, db.execute(sql`select analytics.admit_invited_replay(${projectId}::uuid, ${sessionId}::uuid, ${invitation.id}::uuid, ${rejection}::text, ${invitation.reason}::text, ${invitation.observe}::boolean)`));
  else await sessionMutation(projectId, sessionId, auth, db.execute(sql`select analytics.admit_replay(${projectId}::uuid, ${sessionId}::uuid, ${rejection}::text)`));
  const session = await getReplaySession(projectId, sessionId);
  if (!session) throw new Error('replay session missing');
  if (session.replayRejection) console.warn('[Tread replay] admission_rejected');
  return session;
}

export async function recordReplayQuotaRejection(projectId: string, sessionId: string, scope: string, auth?: SessionAuthorization) {
  console.warn('[Tread replay] quota_rejected');
  try {
    await sessionMutation(projectId, sessionId, auth, db.update(sessions).set({ replayRejection: `${scope}_quota_exceeded` })
      .where(and(eq(sessions.id, sessionId), eq(sessions.projectId, projectId))));
  } catch { console.warn('[Tread replay] quota_diagnostic_unavailable'); }
}

/**
 * Deletes stored recording objects that no chunk row points at, queued first (see
 * lib/storage-deletions.ts). A failure leaves the entry for the retention route; returns how many failed.
 */
export async function releaseReplayObjects(refs: string[], signal?: AbortSignal) {
  await queueDeletions(refs, 'replay');
  let failed = 0;
  for (const ref of new Set(refs)) {
    if (await deleteStoredFile(ref, () => deleteReplayObject(ref, signal)) === 'failed') {
      failed++;
      console.error('A recording object could not be deleted from storage; it is queued for another try');
    }
  }
  return failed;
}
