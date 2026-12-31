import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { z } from 'zod';
import { Builder } from '@/components/research/builder';
import { StudyContent } from '@/components/research/study-content';
import { getStudy, listPrototypeProjects } from '@/lib/research/service';
import { lookOf } from '@/lib/research/settings';
import { projectScope } from '@/lib/demo';
import { requirePageRole, requireStudyScope } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';

export const instant = false;

export default async function ResearchBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const access = await requirePageRole('viewer');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  requireStudyScope(access, id);
  const [study, projects] = await Promise.all([getStudy(id, { seeded: !!access.guest }), access.guest ? [] : listPrototypeProjects(projectScope(access))]);
  if (!study) notFound();

  const { title, status, shareSlug, revision, blocks, settings } = study;
  if (!canEdit(access.role)) return <StudyContent study={{ id: study.id, title, status, shareSlug, blocks, look: lookOf(settings) }} projects={projects} />;
  return <Builder key={study.id} study={{ id: study.id, title, status, shareSlug, revision, blocks, look: lookOf(settings) }} projects={projects} />;
}
