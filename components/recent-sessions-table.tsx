import Link from 'next/link';
import type { getRecentSessions } from '@/lib/project-detail';
import { Badge, LINK } from '@/components/research/ui';

type RecentSession = Awaited<ReturnType<typeof getRecentSessions>>[number];

function formatTime(totalTimeMs: number | null) {
  if (totalTimeMs === null) return '—';
  const seconds = Math.floor(totalTimeMs / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const PROGRESS = {
  active: ['info', 'En curso'],
  suspended: ['warning', 'Interrumpida'],
  abandoned: ['warning', 'Abandono por inactividad'],
  completed: ['success', 'Finalizada'],
} as const;

function sessionStatus(session: RecentSession) {
  if (session.studyProgress) return PROGRESS[session.studyProgress.status];
  if (session.finishedAt == null) return ['info', 'En curso'] as const;
  return session.successKind === 'abandoned' ? ['warning', 'Abandonada'] as const : ['success', 'Completada'] as const;
}

export function RecentSessionsTable({ sessions }: { sessions: RecentSession[] }) {
  if (sessions.length === 0) {
    return <p className="px-4 py-10 text-center text-sm text-slate-600">Todavía no hay sesiones registradas.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="mobile-table w-full text-left text-sm">
        <thead className="sr-only bg-slate-50 text-xs text-slate-600 md:not-sr-only">
          <tr>
            <th scope="col" className="px-5 py-3 font-medium">Participante</th>
            <th scope="col" className="px-5 py-3 font-medium">Tiempo</th>
            <th scope="col" className="px-5 py-3 font-medium">Estado</th>
            <th scope="col" className="px-5 py-3 font-medium">Grabación</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {sessions.map((session) => {
            const [tone, status] = sessionStatus(session);
            const href = `/projects/${session.projectId}/sessions/${session.id}`;
            return (
              <tr key={session.id}>
                <td data-label="Participante" className="px-5 py-3 font-medium text-slate-900">
                  <span className="flex flex-wrap items-center gap-2">
                    <Link href={href} className={LINK}>{session.participant?.trim() || 'Anónimo'}</Link>
                    {session.isTest && <Badge tone="warning">Prueba</Badge>}
                  </span>
                </td>
                <td data-label="Tiempo" className="whitespace-nowrap px-5 py-3 text-slate-600 tabular-nums">{formatTime(session.totalTimeMs)}</td>
                <td data-label="Estado" className="whitespace-nowrap px-5 py-3"><Badge tone={tone}>{status}</Badge></td>
                <td data-label="Grabación" className="whitespace-nowrap px-5 py-3 text-slate-600">
                  {session.replayChunkCount > 0 ? <Link href={href} className={LINK}>Ver grabación</Link> : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
