import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { z } from 'zod';
import { SettingsForm } from '@/components/research/settings-form';
import { StudyHeader } from '@/components/research/study-header';
import { PAGE } from '@/components/research/ui';
import { requirePageRole } from '@/lib/page-access';
import { countAdmitted, getStudy } from '@/lib/research/service';

export const instant = false;

export default async function ResearchSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  await requirePageRole('editor', '/research');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [study, admitted] = await Promise.all([getStudy(id), countAdmitted(id)]);
  if (!study) notFound();

  return (
    <div className="text-slate-900">
      <StudyHeader study={study} current="settings" />
      <div className={`${PAGE} py-6`}>
        <SettingsForm key={study.id} studyId={study.id} settings={study.settings} admitted={admitted} />
      </div>
    </div>
  );
}
