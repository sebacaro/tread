import { DEMO_REPORT_TOKEN } from '@/lib/demo';
import { fromGuest } from '@/lib/guest-request';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { ReportView } from '@/components/research/report-view';
import { researchReportRatelimit } from '@/lib/ratelimit';
import { ResearchError } from '@/lib/research/errors';
import { limitPublic } from '@/lib/research/http';
import { getPublicReport } from '@/lib/research/reports';

export const instant = false;
export const metadata: Metadata = { title: 'Reporte de investigación', robots: { index: false, follow: false } };

export default async function PublicReportPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  try {
    await limitPublic({ headers: await headers() }, researchReportRatelimit);
  } catch (error) {
    if (!(error instanceof ResearchError)) throw error;
    return <main lang="es" className="flex min-h-screen items-center justify-center bg-slate-50 px-6 text-center text-slate-900">
      <p>Demasiadas visitas en poco tiempo. Espera un minuto y vuelve a cargar la página.</p>
    </main>;
  }
  const { token } = await params;
  if (await fromGuest((await headers()).get('cookie')) && token !== DEMO_REPORT_TOKEN) notFound();
  const report = await getPublicReport(token);
  if (!report) notFound();

  return (
    <main lang="es" className="min-h-screen bg-slate-50 print:bg-white">
      <ReportView report={report} imageBase={`/api/research/public/reports/${(await params).token}/images/`} />
    </main>
  );
}
