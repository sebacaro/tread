import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { z } from 'zod';
import { ReportView } from '@/components/research/report-view';
import { StudyHeader } from '@/components/research/study-header';
import { isDemoStudy } from '@/lib/demo';
import { requirePageRole, requireStudyScope } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';
import { buildReport } from '@/lib/research/report';
import { getReport } from '@/lib/research/reports';
import { getStudyData } from '@/lib/research/service';

export const instant = false;

export default async function ResearchReportPreviewPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const access = await requirePageRole('viewer');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  requireStudyScope(access, id);
  // A demo study's public link shows the seed's data and report, so its preview does too.
  const seeded = !!access.guest || isDemoStudy(id);
  const [data, report] = await Promise.all([getStudyData(id, { seeded }), getReport(id, seeded)]);
  if (!data) notFound();

  return (
    <div className="text-slate-900">
      <StudyHeader study={data.study} current="report" readOnly={!canEdit(access.role)} />
      {/* The same payload a public link gets, so what is previewed is what is shared. */}
      <ReportView report={buildReport(data.study.title, data, report.config)} imageBase="/api/research/images/" />
    </div>
  );
}
