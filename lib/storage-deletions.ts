// The queue of stored files to delete, and the one rule that keeps storage and the database in
// step (db/migrations/0031_file_references.sql):
// - a file is written only under its upload's own hold, before anything points at it;
// - saving a reference fails for a doomed or deleted file, and otherwise takes the file back;
//   dropping a reference makes the file a candidate (both in database triggers);
// - a file is deleted from storage only after a claim dooms it: under the file's lock, nothing
//   points at it and no upload holds it. A doomed file stays doomed until the store confirms,
//   however many tries that takes, so nothing can point at it again in between.
import { sql } from 'drizzle-orm';
import { db } from '@/lib/db';

/** A recording object (deleted with the recordings' credentials) or any other stored file. */
export type FileKind = 'file' | 'replay';

const list = (urls: string[]) => sql`array[${sql.join(urls.map((url) => sql`${url}`), sql`, `)}]::text[]`;

/** Makes files whose references may be gone candidates for deletion. */
export async function queueDeletions(urls: (string | null | undefined)[], kind: FileKind = 'file') {
  const pending = [...new Set(urls.filter((url): url is string => !!url))];
  if (!pending.length) return;
  await db.execute(sql`select app.queue_files(${list(pending)}, ${kind})`);
}

/** How long a hold lasts. Far longer than any store request, so its upload has surely ended. */
export const UPLOAD_HOLD = sql`interval '1 hour'`;
// A recording chunk's store requests give up after 10 seconds (lib/storage.ts), so its hold is
// short: an upload that died with its hold delays a withdrawal by minutes, not an hour.
export const REPLAY_UPLOAD_HOLD = sql`interval '5 minutes'`;

/**
 * Taken before the file is written. Returns the hold's token, or null when the file is doomed or
 * another upload holds it: this upload must not write it. If the upload never saves a reference,
 * the file is deleted once the hold runs out.
 */
export async function holdUpload(url: string): Promise<string | null> {
  const result = await db.execute<{ token: string | null }>(sql`select app.hold_file(${url}, 'file', ${UPLOAD_HOLD}) as token`);
  return result.rows[0]?.token ?? null;
}

/** The same for a recording object, and only while the session's recording is not withdrawn. */
export async function holdReplayUpload(url: string, projectId: string, sessionId: string): Promise<string | null> {
  const result = await db.execute<{ token: string | null }>(sql`select app.hold_replay_file(${url}, ${projectId}::uuid, ${sessionId}::uuid, ${REPLAY_UPLOAD_HOLD}) as token`);
  return result.rows[0]?.token ?? null;
}

/**
 * An upload that ends without saving its reference drops its own hold, never a later one's. The
 * file becomes a candidate after delaySeconds, so a client retrying the same upload can still save
 * it; a withdrawal makes it due at once.
 */
export async function dropHold(url: string, token: string, kind: FileKind, delaySeconds = 0) {
  await db.execute(sql`select app.drop_hold(${url}, ${token}::uuid, ${kind}, make_interval(secs => ${delaySeconds}))`);
}

export type Deletion = 'deleted' | 'kept' | 'pending' | 'failed';

/**
 * Deletes one queued file from storage when the claim allows it. kept: something points at it or
 * nothing is queued; pending: an upload holds it, it is not due yet, or another statement has it
 * locked; failed: the store refused or did not answer, and the file stays doomed for the retry.
 */
export async function deleteStoredFile(url: string, remove: () => Promise<unknown>): Promise<Deletion> {
  const result = await db.execute<{ state: string }>(sql`select app.claim_file(${url}) as state`);
  const state = result.rows[0]?.state;
  if (state === 'held' || state === 'busy' || state === 'pending') return 'pending';
  if (state !== 'doomed') return 'kept';
  try {
    await remove();
  } catch {
    await db.execute(sql`update app.storage_deletions set attempts = attempts + 1, last_failed_at = now()
      where url = ${url} and deleted_at is null`);
    return 'failed';
  }
  // A tombstone: a late reference to the deleted file is refused for a week.
  await db.execute(sql`update app.storage_deletions set deleted_at = now() where url = ${url} and deleted_at is null`);
  return 'deleted';
}

/** True for the error a reference to a doomed or deleted file raises. */
export function isDeletedFileError(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause.message.includes('storage_file_deleted') || (cause as Error & { code?: string }).code === 'TR001') return true;
  }
  return false;
}

// Due: not deleted, and either doomed (a delete to retry) or a candidate whose time has come and
// that no upload holds (its hold's expiry makes it due).
const DUE = sql`deleted_at is null and (doomed_at is not null or (not_before <= now()
  and not exists (select 1 from app.storage_holds h where h.url = app.storage_deletions.url and h.expires_at > now())))`;

/** Oldest first, so one file the store keeps refusing cannot starve the others forever. */
export async function pendingDeletions(limit = 100): Promise<{ url: string; kind: FileKind }[]> {
  const result = await db.execute<{ url: string; kind: FileKind }>(sql`select url, kind from app.storage_deletions
    where ${DUE} order by last_failed_at asc nulls first, created_at asc limit ${limit}`);
  return result.rows.map((row) => ({ url: row.url, kind: row.kind }));
}

/** Entries due now, failed ones included: what the retention route still has to delete. */
export async function dueDeletions() {
  const result = await db.execute<{ count: string | number }>(sql`select count(*) as count from app.storage_deletions where ${DUE}`);
  return Number(result.rows[0]?.count ?? 0);
}

/**
 * Housekeeping for the retention route, never waiting on a row another statement holds: expired
 * holds become candidates, and tombstones older than a week go.
 */
export async function sweepQueue(limit = 1000) {
  await db.execute(sql`select app.sweep_holds(${limit})`);
  await db.execute(sql`delete from app.storage_deletions where url in (select url from app.storage_deletions
    where deleted_at < now() - interval '7 days' for update skip locked limit ${limit})`);
}
