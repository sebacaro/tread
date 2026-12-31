import Link from 'next/link';
import { connection } from 'next/server';
import { notFound } from 'next/navigation';
import { requirePageRole, requireProjectScope } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';
import { isSessionId } from '@/lib/sessions';
import { getProjectDetail, isSeededTrackerSession } from '@/lib/project-detail';
import { getReplayManifest } from '@/lib/replay';
import { getSessionStudy } from '@/lib/study-service';
import { StudyResults } from '@/components/study-results';
import { ReplayPlayer } from '@/components/replay-player';
import { EmptyState, LINK, PAGE, PANEL } from '@/components/research/ui';

export const instant = false;

export default async function SessionReplayPage({ params }: { params: Promise<{ id: string; sid: string }> }) {
  await connection();
  const access = await requirePageRole('viewer');
  const editor = canEdit(access.role);
  const { id, sid } = await params;
  if (!isSessionId(id) || !isSessionId(sid)) notFound();
  requireProjectScope(access, id);
  // The guest opens only the sessions the demo seed made.
  if (access.guest && !await isSeededTrackerSession(id, sid)) notFound();
  const [project, manifest, study] = await Promise.all([getProjectDetail(id, { seeded: !!access.guest }), getReplayManifest(id, sid, access.guest), access.guest ? null : getSessionStudy(id, sid)]);
  if (!project || !manifest) notFound();
  return (
    <div className={`${PAGE} space-y-6 py-8 text-slate-900`}>
      <header>
        <Link href={`/projects/${id}`} className={`${LINK} inline-block max-w-full break-words text-sm`}>← {project.name}</Link>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Grabación de sesión</h1>
        <p className="mt-1 text-sm text-slate-600">Revisa el recorrido de la persona participante y los momentos de la sesión.</p>
      </header>
      {study && <StudyResults projectId={id} initialStudy={study} editor={editor} />}
      {manifest.replayRejection && <p role="status" className="text-sm text-amber-800">Grabación rechazada por límite de capacidad o admisión ({manifest.replayRejection}). Los clics siguen disponibles.</p>}
      <section aria-label="Visor de grabación" className={manifest.chunks.length ? `${PANEL} overflow-hidden` : undefined}>
        {manifest.chunks.length ? <>
          <div className="border-b border-slate-200 px-4 py-4 sm:px-5"><h2 className="font-semibold">Reproducción</h2></div>
          <ReplayPlayer projectId={id} manifest={manifest} editor={editor} />
        </> : <EmptyState title="Sin grabación disponible"><p>Esta sesión no tiene grabación disponible. Sus resultados pueden evaluarse igualmente.</p></EmptyState>}
      </section>
    </div>
  );
}
