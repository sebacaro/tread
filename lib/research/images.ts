// Images of first click and five second blocks and of prototype screens: uploaded by admins, shown to participants
// without a login. Only names registered here can ever be served, so the public route cannot
// reach project screenshots or anything else in the same store.
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { db } from '@/lib/db';
import { IMAGE_NAME } from '@/lib/research/blocks';
import { ResearchError } from '@/lib/research/errors';
import { demoGuestEnabled, DEMO_STUDY_IDS, reservedOwner } from '@/lib/demo';
import { cleanImage, deleteScreenshot, objectStorageEnabled, readScreenshot, storeScreenshot, StorageError } from '@/lib/storage';
import { deleteStoredFile, queueDeletions } from '@/lib/storage-deletions';

/** Under Vercel's 4.5 MB request limit, multipart overhead included. */
export const MAX_IMAGE_BYTES = 4_000_000;
/** Without object storage the bytes stay in Postgres, whose space is scarce. */
export const MAX_POSTGRES_IMAGE_BYTES = 100 * 1024 * 1024;

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };
const SCREENSHOT_ROUTE = '/api/screenshots/';

const storageFailure = (error: unknown) => error instanceof StorageError ? new ResearchError(error.message, error.status) : error;

/**
 * Returns the name blocks use to reference the image. The content decides the type: no SVG.
 * Participants are served these bytes, so both stores keep the image without its metadata.
 */
export async function saveImage(studyId: string, file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) throw new ResearchError('image_too_large', 413);
  const image = await cleanImage(Buffer.from(await file.arrayBuffer()));
  if (!image || !TYPES[image.extension]) throw new ResearchError('unsupported_image_type', 415);
  const { bytes, extension } = image;
  const type = TYPES[extension];
  if (objectStorageEnabled()) {
    let name: string;
    try {
      name = (await storeScreenshot(image)).slice(SCREENSHOT_ROUTE.length);
    } catch (error) {
      throw storageFailure(error);
    }
    // Registering the name releases the upload hold (a trigger, migration 0031): if the insert
    // fails, the hold stays and the retention route deletes the object.
    await db.execute(sql`insert into app.research_images(name, study_id, content_type, byte_size, storage)
      values (${name}, ${studyId}::uuid, ${type}, ${bytes.length}, 'object')`);
    return name;
  }
  const name = `${Date.now()}-${randomUUID()}.${extension}`;
  // The space row is locked for the check, so concurrent uploads take turns and each one sees the
  // bytes the others saved; a trigger on research_images keeps used_bytes exact (migration 0029).
  const result = await db.execute(sql`
    insert into app.research_images(name, study_id, content_type, byte_size, storage, data)
    select ${name}, ${studyId}::uuid, ${type}, ${bytes.length}::int, 'postgres', decode(${bytes.toString('base64')}, 'base64')
    where (select used_bytes from app.research_image_space where id for update) + ${bytes.length}::int <= ${MAX_POSTGRES_IMAGE_BYTES}::bigint
    returning name`);
  if (!result.rows.length) throw new ResearchError('storage_full', 507);
  return name;
}

export type ResearchImage = { bytes: Uint8Array<ArrayBuffer>; contentType: string };

type Row = { content_type: string; storage: 'object' | 'postgres'; data: string | null };

async function load(name: string, where: SQL): Promise<ResearchImage | null> {
  if (!IMAGE_NAME.test(name)) return null;
  const result = await db.execute<Row>(sql`
    select i.content_type, i.storage, encode(i.data, 'base64') as data
    from app.research_images i where i.name = ${name} and ${where}`);
  const row = result.rows[0];
  if (!row) return null;
  if (row.storage === 'postgres') return { bytes: new Uint8Array(Buffer.from(row.data!, 'base64')), contentType: row.content_type };
  try {
    const stored = await readScreenshot(name);
    return stored && { bytes: stored.bytes, contentType: row.content_type };
  } catch (error) {
    throw storageFailure(error);
  }
}

/**
 * Admin views: drafts and results. studyIds limits it to images those studies uploaded or
 * show (the guest's demo scope); null reads any image.
 */
export function readImage(name: string, studyIds: readonly string[] | null = null) {
  if (!studyIds) return load(name, sql`true`);
  if (!studyIds.length) return Promise.resolve(null);
  const ids = sql.join(studyIds.map((id) => sql`${id}::uuid`), sql`, `);
  return load(name, sql`(i.study_id in (${ids}) or exists (
    select 1 from app.research_studies s where s.id in (${ids})
      and (${shows(sql`s.blocks`, '$[*]', name)} or s.settings->>'logo' = ${name})))`);
}

// An image can sit anywhere under a block's config: the block itself, its screens or a variant's.
const shows = (blocks: SQL, path: '$.blocks[*]' | '$[*]', name: string) =>
  sql`jsonb_path_exists(${blocks}, ${`${path}.config.**.image ? (@ == $name)`}::jsonpath, jsonb_build_object('name', ${name}::text))`;

/**
 * Participant views: only an image the live publication of this study shows. An earlier
 * publication counts while somebody who started it in the last day is still answering.
 */
export function readPublicImage(shareSlug: string, name: string) {
  // The demo studies are public only while the demo is on.
  const served = demoGuestEnabled() ? sql`true` : sql`s.id not in (${sql.join(DEMO_STUDY_IDS.map((id) => sql`${id}::uuid`), sql`, `)})`;
  // A demo slug shows only its demo study's images.
  const owner = reservedOwner('study', shareSlug);
  const bound = owner ? sql`and s.id = ${owner}::uuid` : sql``;
  return load(name, sql`exists (
    select 1 from app.research_studies s
    where s.share_slug = ${shareSlug} ${bound} and s.status = 'live' and ${served} and (s.settings->>'logo' = ${name} or exists (
      select 1 from app.research_study_versions v
      where v.study_id = s.id and ${shows(sql`v.snapshot`, '$.blocks[*]', name)}
        and (v.version = s.version or exists (
          select 1 from analytics.research_sessions r
          where r.study_id = s.id and r.version = v.version and r.status = 'in_progress'
            and r.started_at > now() - interval '24 hours')))))`);
}

/** Public report: only an image of a publication of one of the blocks the report includes. */
export function readReportImage(token: string, blockIds: string[], name: string) {
  if (!blockIds.length) return Promise.resolve(null);
  return load(name, sql`exists (
    select 1 from app.research_reports p
    join app.research_study_versions v on v.study_id = p.study_id,
    jsonb_array_elements(v.snapshot->'blocks') block
    where p.token = ${token}
      and block->>'id' in (${sql.join(blockIds.map((id) => sql`${id}`), sql`, `)})
      and ${sql`jsonb_path_exists(block, '$.config.**.image ? (@ == $name)'::jsonpath, jsonb_build_object('name', ${name}::text))`})`);
}

export async function imagesExist(names: string[]) {
  if (!names.length) return new Set<string>();
  const result = await db.execute<{ name: string }>(sql`
    select name from app.research_images where name in (${sql.join(names.map((name) => sql`${name}`), sql`, `)})`);
  return new Set(result.rows.map((row) => row.name));
}

/** Images a study uploaded or ever showed; ask before deleting it. */
export async function imagesOfStudy(studyId: string) {
  const result = await db.execute<{ name: string }>(sql`
    select name from app.research_images where study_id = ${studyId}::uuid
    union
    select image #>> '{}' from app.research_studies s, jsonb_path_query(s.blocks, '$[*].config.**.image') image
      where s.id = ${studyId}::uuid
    union
    select image #>> '{}' from app.research_study_versions v, jsonb_path_query(v.snapshot, '$.blocks[*].config.**.image') image
      where v.study_id = ${studyId}::uuid
    union
    select settings->>'logo' from app.research_studies where id = ${studyId}::uuid and settings->>'logo' is not null`);
  return result.rows.map((row) => row.name);
}

/** Whether a queued name is a research image (otherwise it is a project screenshot). */
export async function isResearchImage(name: string) {
  return (await imagesExist([name])).has(name);
}

/** Queues images whose references may be gone; removeUnusedImages or its retry finishes them. */
export async function queueImageDeletions(names: (string | null | undefined)[]) {
  await queueDeletions(names.filter((name): name is string => !!name).map((name) => SCREENSHOT_ROUTE + name));
}

/**
 * Removes the ones no study or publication shows any more: copies of a study share images. An
 * object the store fails to delete keeps its row and a queue entry, and the retention route
 * retries it; one that is shown again is kept and leaves the queue.
 */
export async function removeUnusedImages(names: string[], signal?: AbortSignal) {
  let failed = 0;
  // Queued first, then deleted only under a claim that finds no study or publication showing it
  // (lib/storage-deletions.ts): an image picked again meanwhile is kept.
  await queueImageDeletions(names);
  for (const name of new Set(names)) {
    const result = await deleteStoredFile(SCREENSHOT_ROUTE + name, async () => {
      const found = await db.execute<{ storage: string }>(sql`select storage from app.research_images where name = ${name}`);
      if (found.rows[0]?.storage === 'object') await deleteScreenshot(SCREENSHOT_ROUTE + name, signal);
      await db.execute(sql`delete from app.research_images where name = ${name}`);
    });
    if (result === 'failed') {
      failed++;
      console.error('Research image could not be deleted from storage; it is queued for another try');
    }
  }
  return failed;
}
