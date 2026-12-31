import { sql, type SQLWrapper } from 'drizzle-orm';

/** Sessions of one activity version. Version 0 is every session that ran without activities. */
export function ofStudyVersion(version: number, progress: SQLWrapper) {
  return version === 0 ? sql`${progress} is null` : sql`${progress}->'protocol'->>'version' = ${String(version)}`;
}
