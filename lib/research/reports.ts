// Saved reports and their public link.
import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '@/lib/db';
import { researchReports } from '@/db/schema';
import { boundToSeed, DEMO_REPORT_TOKEN, demoStudyServed, isDemoStudy } from '@/lib/demo';
import { ResearchError } from '@/lib/research/errors';
import { readReportImage } from '@/lib/research/images';
import { buildReport, emptyReport, type ReportConfig } from '@/lib/research/report';
import { resultBlocks } from '@/lib/research/results';
import { getStudyData } from '@/lib/research/service';

/** 32 random bytes in base64url. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The demo report as the seed made it: no filter, no hidden block, no note. What the team saves
 * on a demo study (its dates, its filters) is real editing and stays out of the guest's view and
 * the public demo report, which show synthetic data only.
 */
export const DEMO_REPORT_CONFIG = emptyReport;

export async function getReport(studyId: string, seeded = false): Promise<{ config: ReportConfig; token: string | null }> {
  const [row] = await db.select({ config: researchReports.config, token: researchReports.token })
    .from(researchReports).where(eq(researchReports.studyId, studyId)).limit(1);
  if (seeded) return { config: DEMO_REPORT_CONFIG(), token: row?.token === DEMO_REPORT_TOKEN && boundToSeed('report', row.token, studyId) ? DEMO_REPORT_TOKEN : null };
  return { config: { ...emptyReport(), ...row?.config }, token: row?.token ?? null };
}

export async function saveReport(studyId: string, config: ReportConfig) {
  await db.insert(researchReports).values({ studyId, config })
    .onConflictDoUpdate({ target: researchReports.studyId, set: { config, updatedAt: sql`now()` } });
}

/** Sharing again keeps the link; revoking forgets it, so a later share makes a different one. */
export async function shareReport(studyId: string, shared: boolean) {
  const token = shared ? randomBytes(32).toString('base64url') : null;
  const [row] = await db.insert(researchReports).values({ studyId, config: emptyReport(), token })
    .onConflictDoUpdate({
      target: researchReports.studyId,
      set: { token: shared ? sql`coalesce(${researchReports.token}, excluded.token)` : null, updatedAt: sql`now()` },
    })
    .returning({ token: researchReports.token });
  return row.token;
}

async function byToken(token: string) {
  if (!TOKEN.test(token)) return null;
  const [row] = await db.select().from(researchReports).where(eq(researchReports.token, token)).limit(1);
  // The demo's token opens only the demo study's report, even if an import put it on another one;
  // and the demo report is public only while the demo is on.
  if (!row || !boundToSeed('report', token, row.studyId) || !demoStudyServed(row.studyId)) return null;
  // The public demo report shows only what the demo seed made, never a real visitor's answers.
  const data = await getStudyData(row.studyId, { seeded: isDemoStudy(row.studyId) });
  // A revoked demo link is gone (no row has it); a live one shows the seed's report, not the team's edits.
  return data && { data, config: isDemoStudy(row.studyId) ? DEMO_REPORT_CONFIG() : { ...emptyReport(), ...row.config } };
}

export async function getPublicReport(token: string) {
  const found = await byToken(token);
  return found && buildReport(found.data.study.title, found.data, found.config);
}

export async function publicReportImage(token: string, name: string) {
  const found = await byToken(token);
  if (!found) throw new ResearchError('report_not_found', 404);
  if (isDemoStudy(found.data.study.id)) return null;
  const hidden = new Set(found.config.hidden);
  return readReportImage(token, resultBlocks(found.data.versions).map((block) => block.id).filter((id) => !hidden.has(id)), name);
}
