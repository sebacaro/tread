import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { z } from 'zod';
import { ClickMap } from '@/components/research/method-results';
import { LINK, PAGE, PANEL } from '@/components/research/ui';
import { answerableBlocks, BLOCK_LABELS } from '@/lib/research/blocks';
import { answerText, deviceType, durationSeconds, OUTCOME_LABELS, participants, shownBlocks } from '@/lib/research/results';
import { getPrototypeSessions, getStudyData } from '@/lib/research/service';
import { zoneAt } from '@/lib/research/logic';
import { attemptText, taskAttempt } from '@/lib/research/task-results';
import { isTask } from '@/lib/research/blocks';
import { mayReadProject } from '@/lib/demo';
import { requirePageRole, requireStudyScope } from '@/lib/page-access';

export const instant = false;

const when = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export default async function ParticipantResultPage({ params }: { params: Promise<{ id: string; sid: string }> }) {
  await connection();
  const access = await requirePageRole('viewer');
  const { id, sid } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  requireStudyScope(access, id);
  // The guest sees only the participants the demo seed made, never a real visitor's answers.
  const data = await getStudyData(id, { seeded: !!access.guest });
  const session = data && participants(data, true).find((candidate) => candidate.id === sid);
  if (!data || !session) notFound();

  const snapshot = data.versions.find((version) => version.version === session.version)?.snapshot;
  if (!snapshot) notFound();
  const responses = new Map(data.responses.filter((response) => response.sessionId === sid).map((response) => [response.blockId, response]));
  const projectIds = data.study.blocks.flatMap((block) => block.config.projectId && mayReadProject(access, block.config.projectId) ? [block.config.projectId] : []);
  const recordings = await getPrototypeSessions(projectIds, sid, { seeded: !!access.guest });
  const total = durationSeconds(session);
  const shown = shownBlocks(data, session);

  return (
    <div className={`${PAGE} max-w-3xl py-6 text-slate-900`}>
      <Link href={`/research/${id}/results${session.isTest ? '?tests=1' : ''}`} className={`${LINK} text-sm`}>← Resultados de {data.study.title}</Link>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">Participante {session.number}{session.isTest ? ' (prueba)' : ''}</h1>
      <dl className="mt-4 flex flex-wrap gap-x-8 gap-y-3 text-sm">
        {[
          ['Estado', OUTCOME_LABELS[session.outcome]],
          ['Inicio', when.format(session.startedAt)],
          ['Duración', total === null ? '—' : `${total} s`],
          ['Dispositivo', deviceType(session)],
          ['Versión', String(session.version)],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-slate-600">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>

      {recordings.length > 0 && (
        <div className={`${PANEL} mt-6 p-5 text-sm`}>
          <h2 className="font-semibold">Actividad en el prototipo</h2>
          <ul className="mt-2 space-y-1">
            {recordings.map((recording) => (
              <li key={recording.sessionId}>
                <Link href={`/projects/${recording.projectId}/sessions/${recording.sessionId}`} className={LINK}>Ver clicks y grabación en Tread</Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      <h2 className="mt-8 mb-3 text-base font-semibold">Respuestas</h2>
      <ol className={`${PANEL} divide-y divide-slate-200`}>
        {answerableBlocks(snapshot.blocks).map((block, position) => {
          const response = responses.get(block.id);
          const leftOut = session.outcome !== 'incomplete' && !shown.has(block.id);
          const task = data.tasks.find((item) => item.sessionId === sid && item.blockId === block.id);
          // A task left half way has no answer, but it did happen.
          const attempt = !response && task && isTask(block.type) ? taskAttempt(sid, block, undefined, task) : null;
          const answer = leftOut ? '' : attempt ? attemptText(attempt) : answerText(block, response);
          return (
            <li key={block.id} className="p-5">
              <p className="text-xs font-medium text-slate-600">
                {position + 1} · {BLOCK_LABELS[block.type]}
                {response?.durationMs != null ? ` · ${Math.round(response.durationMs / 1000)} s` : ''}
              </p>
              <h3 className="mt-1 font-semibold break-words">{block.title}</h3>
              <p className={`mt-2 max-w-prose whitespace-pre-wrap break-words ${answer && (attempt || response?.status === 'completed') ? '' : 'text-slate-600 italic'}`}>{leftOut ? 'No se mostró por la lógica del estudio' : answer || 'Sin respuesta'}</p>
              {block.type === 'first_click' && block.config.image && !leftOut && response?.value?.x !== undefined && (
                <ClickMap imageBase="/api/research/images/" image={block.config.image} alt={block.config.imageAlt ?? ''} zones={block.config.zones ?? []}
                  points={[{ x: response.value.x, y: response.value.y!, correct: !!zoneAt(block, response.value) }]} />
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
