// Folders group studies. Flat, shared by the team; they never own what is inside them.
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '@/lib/db';
import { researchFolders, researchStudies } from '@/db/schema';
import { ResearchError } from '@/lib/research/errors';

export const folderNameSchema = z.object({ name: z.string().trim().min(1).max(200) }).strict();

const notFound = () => new ResearchError('folder_not_found', 404);
// Postgres refuses a second folder with the same name, whatever the case: 23505.
function taken(error: unknown): never {
  for (let cause = error as { code?: string; cause?: unknown } | undefined; cause; cause = cause.cause as typeof cause) {
    if (cause.code === '23505') throw new ResearchError('folder_exists', 409);
  }
  throw error;
}

export async function listFolders() {
  return db.select({ id: researchFolders.id, name: researchFolders.name })
    .from(researchFolders).orderBy(asc(sql`lower(${researchFolders.name})`));
}

export async function createFolder(name: string, createdBy: string) {
  const [folder] = await db.insert(researchFolders).values({ name, createdBy })
    .returning({ id: researchFolders.id, name: researchFolders.name }).catch(taken);
  return folder;
}

export async function renameFolder(id: string, name: string) {
  const [folder] = await db.update(researchFolders).set({ name }).where(eq(researchFolders.id, id))
    .returning({ id: researchFolders.id, name: researchFolders.name }).catch(taken);
  if (!folder) throw notFound();
  return folder;
}

/** The foreign key takes the studies out of the folder; none is deleted. */
export async function deleteFolder(id: string) {
  const [folder] = await db.delete(researchFolders).where(eq(researchFolders.id, id)).returning({ id: researchFolders.id });
  if (!folder) throw notFound();
}

/** Organising is not editing: neither the revision nor "updated" change. */
export async function moveStudy(studyId: string, folderId: string | null) {
  // One statement, so a folder deleted meanwhile moves nothing instead of failing half way.
  const [study] = await db.update(researchStudies).set({ folderId })
    .where(folderId
      ? sql`${researchStudies.id} = ${studyId} and exists (select 1 from app.research_folders where id = ${folderId})`
      : eq(researchStudies.id, studyId))
    .returning({ id: researchStudies.id });
  if (study) return;
  const [existing] = await db.select({ id: researchStudies.id }).from(researchStudies).where(eq(researchStudies.id, studyId)).limit(1);
  throw existing ? notFound() : new ResearchError('study_not_found', 404);
}
