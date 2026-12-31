'use client';
import { useState } from 'react';
import { errorText } from '@/components/error-text';
import type { StudyProgress } from '@/lib/study-protocol';
import { ModeratorLink } from '@/components/moderator-link';
import { Badge, FIELD, FOCUS_RING, PANEL, PANEL_HEADER, PANEL_TITLE, SECONDARY } from '@/components/research/ui';

const labels = ['0 · No logrado', '1 · Parcial', '2 · Logrado'];
const STUDY_STATUS = {
  active: ['info', 'En curso'],
  suspended: ['warning', 'Interrumpido'],
  abandoned: ['warning', 'Abandonado'],
  completed: ['success', 'Finalizado'],
} as const;
const TASK_STATUS = {
  pending: ['neutral', 'Pendiente'],
  active: ['info', 'En curso'],
  completed: ['success', 'Finalizada'],
  interrupted: ['warning', 'Interrumpida'],
} as const;
const date = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function StudyResults({ projectId, initialStudy, editor }: { projectId: string; initialStudy: StudyProgress; editor: boolean }) {
  const [study, setStudy] = useState(initialStudy);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function save(event: React.FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/projects/${projectId}/sessions/${study.sessionId}/tasks/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commandId: crypto.randomUUID(), revision: study.revision, score: fields.get('score') === '' ? null : Number(fields.get('score')), note: fields.get('note') }) });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error);
      setStudy(data.study);
    } catch (e) {
      setError(errorText(e, 'No se pudo guardar.'));
      const r = await fetch(`/api/projects/${projectId}/sessions/${study.sessionId}/tasks`);
      if (r.ok) setStudy((await r.json()).study);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="study-results-heading" className={`${PANEL} text-slate-900`}>
      <div className={PANEL_HEADER}>
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="study-results-heading" className={PANEL_TITLE}>Actividades · versión {study.protocol.version}</h2>
          <Badge tone={STUDY_STATUS[study.status][0]}>{STUDY_STATUS[study.status][1]}</Badge>
        </div>
        {editor && study.status !== 'completed' && <ModeratorLink projectId={projectId} sessionId={study.sessionId} />}
      </div>

      <div className="space-y-4 p-4 sm:px-5">
        <p className="text-sm text-slate-600">Las evaluaciones pendientes no son ceros.</p>
        {error && <p role="alert" className="text-sm text-rose-700">{error} Se recargó el estado. Revisa y reintenta.</p>}

        {study.tasks.map((task) => (
          <article key={task.id} className="rounded-xl border border-slate-200 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 text-sm font-semibold break-words">{study.protocol.tasks.find((d) => d.id === task.id)?.title ?? task.id}</h3>
              <Badge tone={TASK_STATUS[task.status][0]}>{TASK_STATUS[task.status][1]}</Badge>
            </div>
            <p className="mt-1 text-sm text-slate-600 tabular-nums">
              {task.endedBy === 'timer' ? 'Exploró' : task.score === null ? 'Sin calificar' : labels[task.score]}
              {task.startOffsetMs !== null && task.endOffsetMs !== null ? ` · ${Math.round((task.endOffsetMs - task.startOffsetMs) / 1000)} s` : ''}
            </p>
            {!editor && task.note && <p className="mt-2 text-sm break-words text-slate-700">{task.note}</p>}

            {editor && task.status === 'completed' && (
              <form key={study.revision} className="mt-3 grid gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]" onSubmit={(e) => save(e, task.id)}>
                <label className="block text-sm font-medium text-slate-800">
                  Evaluación
                  <select aria-label={`Evaluación ${task.id}`} name="score" defaultValue={task.score ?? ''} className={FIELD}>
                    <option value="">Sin calificar</option>
                    {labels.map((label, i) => <option key={i} value={i}>{label}</option>)}
                  </select>
                </label>
                <label className="block text-sm font-medium text-slate-800">
                  Notas privadas
                  <textarea aria-label={`Notas privadas ${task.id}`} name="note" rows={3} defaultValue={task.note ?? ''} maxLength={5000} className={FIELD} />
                </label>
                <button type="submit" disabled={busy} className={`${SECONDARY} justify-self-start sm:col-start-2`}>Guardar evaluación</button>
              </form>
            )}

            {task.history?.length ? (
              <details className="mt-3 text-sm">
                <summary className={`cursor-pointer rounded font-medium text-slate-800 ${FOCUS_RING}`}>Historial de evaluaciones</summary>
                <ul className="mt-2 divide-y divide-slate-200 text-slate-600">
                  {task.history.map((h, i) => (
                    <li key={i} className="py-2 break-words">
                      {date.format(new Date(h.at))} · {h.author} · {h.previousScore ?? 'Sin calificar'} → {h.score ?? 'Sin calificar'}{h.note ? ` · ${h.note}` : ''}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </article>
        ))}

        {study.interruptions.length > 0 && (
          <p className="text-sm text-slate-600">Interrupciones y reanudaciones: {study.interruptions.length}. Consulta sus marcas en la grabación.</p>
        )}
      </div>
    </section>
  );
}
