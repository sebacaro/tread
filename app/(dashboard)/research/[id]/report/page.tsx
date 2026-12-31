import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { z } from 'zod';
import { ReportEditor } from '@/components/research/report-editor';
import { StudyHeader } from '@/components/research/study-header';
import { PAGE } from '@/components/research/ui';
import { BLOCK_LABELS, isTask } from '@/lib/research/blocks';
import { answerChoices } from '@/lib/research/filters';
import { requirePageRole } from '@/lib/page-access';
import { getReport } from '@/lib/research/reports';
import { resultBlocks } from '@/lib/research/results';
import { getStudyData } from '@/lib/research/service';

export const instant = false;

export default async function ResearchReportPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  // The editor holds the public link; a viewer goes to what that link would show.
  await requirePageRole('editor', `/research/${encodeURIComponent((await params).id)}/report/preview`);
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [data, report] = await Promise.all([getStudyData(id), getReport(id)]);
  if (!data) notFound();
  const blocks = resultBlocks(data.versions);

  return (
    <div className="text-slate-900">
      <StudyHeader study={data.study} current="report" />
      <div className={`${PAGE} py-6`}>
        {blocks.length === 0 ? (
          <p className="mx-auto max-w-3xl text-sm text-slate-600">Publica el estudio para armar su reporte: se construye con lo publicado y sus respuestas.</p>
        ) : (
          <ReportEditor key={id} studyId={id} config={report.config} token={report.token}
            blocks={blocks.map((block) => ({ id: block.id, title: block.title, kind: BLOCK_LABELS[block.type] }))}
            answers={answerChoices(blocks).map(({ block, choices }) => ({ id: block.id, title: block.title, choices }))}
            hasTasks={blocks.some((block) => isTask(block.type))} />
        )}
      </div>
    </div>
  );
}
