'use client';
import { useCallback, useEffect, useState } from 'react';
import { goalValues, taskDefinitionsSchema, type Protocol, type TaskDefinition } from '@/lib/study-protocol';
import { Badge, FIELD, FieldSelect, LINK, PANEL, PANEL_HEADER, PANEL_TITLE, PRIMARY, QUIET, QUIET_DANGER, SECONDARY } from '@/components/research/ui';
import { screenName, suggestedScreen } from '@/lib/screen-catalog';
import { ModeratorLink } from './moderator-link';
import { requestError, StudySetup } from './study-setup';
import { projectFilterHref, type ProjectSearchParams } from '@/lib/project-filters';

const LABEL = 'block min-w-0 text-sm font-medium text-slate-800';

function hasGoal(task: TaskDefinition) {
  return goalValues(task.condition).length > 0;
}

/** Alinea la meta guardada sin cambiar quién evalúa.
 *
 * [task] - Actividad tal como está en el protocolo o en el formulario.
 *
 * Retorna la misma evaluación y el mismo actor. Elegir una meta en la pantalla sí la pasa a automática. */
function normalizeTask(task: TaskDefinition): TaskDefinition {
  if (task.condition?.type === 'screen') {
    const values = goalValues(task.condition);
    if (!values.length) return { ...task, evaluation: 'manual', condition: undefined };
    return { ...task, condition: { type: 'screen', value: values[0], values }, exploreSeconds: undefined };
  }
  if (task.condition?.type === 'hotspot') {
    const value = goalValues(task.condition)[0];
    if (!value) return { ...task, evaluation: 'manual', condition: undefined };
    return { ...task, condition: { type: 'hotspot', value }, exploreSeconds: undefined };
  }
  return { ...task, evaluation: 'manual', condition: undefined };
}

export function StudyTaskEditor({ projectId, protocol, prototypeUrl = null, searchParams }: { projectId: string; protocol: Protocol | null; prototypeUrl?: string | null; searchParams: ProjectSearchParams }) {
  const [tasks, setTasks] = useState<TaskDefinition[]>(() => (protocol?.tasks ?? []).map(normalizeTask));
  const [saved, setSaved] = useState(protocol);
  const [screens, setScreens] = useState<string[]>([]);
  const [hotspots, setHotspots] = useState<string[]>([]);
  const [screenError, setScreenError] = useState('');
  const [loadingScreens, setLoadingScreens] = useState(true);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const update = (i: number, patch: Partial<TaskDefinition>) => setTasks(rows => rows.map((row, n) => n === i ? { ...row, ...patch } : row));
  const refreshScreens = useCallback(() => fetch(`/api/projects/${projectId}/screens`, { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) throw new Error(requestError(response.status, 'No se pudieron cargar las pantallas. Inténtalo de nuevo.'));
      const data = await response.json();
      setScreens(data.screens);
      setHotspots(data.hotspots ?? []);
      setScreenError('');
    })
    .catch(e => setScreenError(e instanceof TypeError ? 'No se pudieron cargar las pantallas. Revisa tu conexión.' : e.message))
    .finally(() => setLoadingScreens(false)), [projectId]);
  useEffect(() => {
    let attempts = 0;
    let pending = false;
    const poll = async () => {
      if (document.visibilityState === 'hidden' || pending || attempts >= 60) return;
      attempts += 1;
      pending = true;
      await refreshScreens();
      pending = false;
    };
    void poll();
    const timer = setInterval(() => { void poll(); }, 5000);
    const resume = () => { void poll(); };
    document.addEventListener('visibilitychange', resume);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', resume); };
  }, [refreshScreens]);
  function fieldError(i: number, field: string) {
    const text = fields[`${i}.${field}`];
    return text ? <span role="alert" className="block text-sm text-rose-700">{text}</span> : null;
  }
  return <section aria-labelledby="task-editor-heading" className={PANEL}>
    <div className={PANEL_HEADER}>
      <h2 id="task-editor-heading" className={PANEL_TITLE}>Actividades del estudio</h2>
      <Badge>{saved?.version ? `Versión ${saved.version}` : 'Sin versión guardada'}</Badge>
    </div>
    <div className="space-y-4 p-4 sm:px-5">
      <StudySetup projectId={projectId} tasks={saved?.tasks ?? []} prototypeUrl={prototypeUrl} observed={screens.length > 0} screenControls={<>
      <button type="button" className={SECONDARY} disabled={loadingScreens} onClick={() => { setLoadingScreens(true); setScreenError(''); void refreshScreens(); }}>{loadingScreens ? 'Cargando pantallas…' : 'Actualizar pantallas'}</button>
      {!loadingScreens && !screens.length && !screenError && <p className="text-sm text-slate-600">Abre tu prototipo una vez y vuelve. Detectaré las pantallas solo.</p>}
      {!!screens.length && <p role="status" className="text-sm text-slate-600">Detecté {screens.length} pantallas</p>}
      {screenError && <p role="alert" className="text-sm text-rose-700">{screenError}</p>}
      </>}>
      <p className="text-sm text-slate-600">Los cambios se aplican solo a sesiones nuevas. Las sesiones anteriores conservan sus tareas.</p>
      {!tasks.length && <p className="text-sm text-slate-600">Agrega la primera tarea para comenzar.</p>}
      {tasks.map((task, i) => <fieldset key={task.id} className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-4" disabled={busy}>
        <legend className="sr-only">Tarea {i + 1}</legend>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 text-sm font-semibold break-words">{i + 1}. {task.title || 'Nueva tarea'}</h3>
          <div className="flex gap-1">
            <button type="button" disabled={i === 0} className={QUIET} onClick={() => setTasks(rows => { const copy = [...rows]; [copy[i - 1], copy[i]] = [copy[i], copy[i - 1]]; return copy; })}>Subir</button>
            <button type="button" className={QUIET_DANGER} onClick={() => setTasks(rows => rows.filter((_, n) => n !== i))}>Quitar tarea</button>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className={LABEL}>Título<input value={task.title} maxLength={200} aria-invalid={!!fields[`${i}.title`]} onChange={e => update(i, { title: e.target.value })} className={FIELD} />{fieldError(i, 'title')}</label>
          <label className={LABEL}>Instrucciones para el participante<textarea rows={3} value={task.instructions} maxLength={5000} aria-invalid={!!fields[`${i}.instructions`]} onChange={e => update(i, { instructions: e.target.value })} className={FIELD} />{fieldError(i, 'instructions')}</label>
          <div className={LABEL}>Meta: pantalla o zona
            <div aria-label={`Meta de la tarea ${i + 1}`} className="mt-2 max-h-64 space-y-2 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2">
              <p className="px-2 text-xs text-slate-500">Pantallas. Puedes marcar más de una: llegar a cualquiera es éxito.</p>
              {[...new Set([...screens, ...(task.condition?.type === 'screen' ? goalValues(task.condition) : [])])].filter(screen => screen.trim()).map(screen => <label key={screen} className="flex cursor-pointer items-center gap-3 rounded p-2 hover:bg-slate-50">
                <input type="checkbox" checked={task.condition?.type === 'screen' && goalValues(task.condition).includes(screen)} onChange={e => {
                  const next = new Set(task.condition?.type === 'screen' ? goalValues(task.condition) : []);
                  if (e.target.checked) next.add(screen); else next.delete(screen);
                  const values = [...next];
                  update(i, values.length ? { condition: { type: 'screen', value: values[0], values }, evaluation: 'automatic', completionActor: 'participant', exploreSeconds: undefined } : { condition: undefined, evaluation: 'manual' });
                }} />
                <span className="min-w-0 break-words"><span className="block">{screenName(screen)} {suggestedScreen(screens, task.title, task.instructions) === screen && <Badge>Sugerida</Badge>}</span><span className="block text-xs font-normal text-slate-500">{screen}</span></span>
              </label>)}
              <div role="radiogroup" aria-label={`Zona o sin meta de la tarea ${i + 1}`}>
              <p className="px-2 text-xs text-slate-500">Zonas</p>
              {[...new Set([...hotspots, ...(task.condition?.type === "hotspot" ? [task.condition.value ?? ''] : [])])].filter(id => id.trim()).map(id => <label key={id} className="flex cursor-pointer items-center gap-3 rounded p-2 hover:bg-slate-50">
                <input type="radio" name={`goal-${task.id}`} checked={task.condition?.type === "hotspot" && task.condition.value === id} onChange={() => update(i, { condition: { type: "hotspot", value: id }, evaluation: "automatic", completionActor: "participant", exploreSeconds: undefined })} />
                <span className="min-w-0 break-words"><span className="block">{screenName(id)}</span><span className="block text-xs font-normal text-slate-500">{id}</span></span>
              </label>)}
              <label className="flex cursor-pointer items-center gap-3 p-2"><input type="radio" name={`goal-${task.id}`} checked={!hasGoal(task)} onChange={() => update(i, { condition: undefined, evaluation: 'manual' })} />Sin meta: evaluación manual</label>
              </div>
            </div>
            {!hasGoal(task) && task.completionActor === 'participant' && <label className="mt-3 block text-sm font-medium">Tiempo de exploración<FieldSelect value={task.exploreSeconds ?? ''} onChange={e => update(i, { exploreSeconds: e.target.value ? Number(e.target.value) as 15 | 30 | 60 : undefined })}><option value="">Sin límite</option><option value="15">15 segundos</option><option value="30">30 segundos</option><option value="60">60 segundos</option></FieldSelect><span className="block text-xs font-normal text-slate-600">El participante no ve la cuenta. Al cumplirse, la actividad termina y cuenta como exploración, no como fracaso.</span></label>}
            {!loadingScreens && !screens.length && <p className="mt-2 text-xs font-normal text-slate-600">Aún no hay pantallas. Abre tu prototipo y vuelve</p>}
            {fieldError(i, "condition")}
            <span className="block text-xs font-normal text-slate-600">Marca una o más pantallas, o una zona, para evaluar automáticamente. Las sugerencias no se asignan solas.</span>
          </div>
          <label className={LABEL}>Criterio privado (opcional)<textarea rows={2} maxLength={5000} value={task.criterion ?? ''} className={FIELD} onChange={e => update(i, { criterion: e.target.value })} />{fieldError(i, 'criterion')}</label>
        </div>
        <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Opciones avanzadas</summary><div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className={LABEL}>Quién termina<FieldSelect value={task.completionActor} onChange={e => update(i, { completionActor: e.target.value as TaskDefinition['completionActor'], ...(e.target.value === 'moderator' ? { evaluation: 'manual', condition: undefined, exploreSeconds: undefined } : {}) })}><option value="participant">Participante</option><option value="moderator">Especialista</option></FieldSelect></label>
          <label className={LABEL}>Tipo de meta<FieldSelect value={task.condition?.type ?? 'screen'} onChange={e => {
            const type = e.target.value as 'screen' | 'hotspot';
            const values = goalValues(task.condition);
            update(i, type === 'hotspot'
              ? { condition: { type, value: values[0] ?? '' }, exploreSeconds: undefined }
              : { condition: values.length ? { type: 'screen', value: values[0], values } : undefined, exploreSeconds: undefined });
          }}><option value="screen">Pantalla</option><option value="hotspot">Zona</option></FieldSelect></label>
          {task.condition?.type === "hotspot" && <label className={LABEL}>Zona<input value={task.condition.value} maxLength={200} className={FIELD} onChange={e => update(i, { condition: { type: "hotspot", value: e.target.value }, exploreSeconds: undefined })} /></label>}
          <label className={LABEL}>Evaluación<FieldSelect value={normalizeTask(task).evaluation} onChange={e => update(i, { evaluation: e.target.value as TaskDefinition['evaluation'], ...(e.target.value === 'manual' ? { condition: undefined } : { completionActor: 'participant', exploreSeconds: undefined, condition: task.condition ?? { type: 'screen', value: '' } }) })}><option value="manual">Manual</option><option value="automatic" disabled={!hasGoal(task)}>Automática</option></FieldSelect>{!hasGoal(task) && <span className="block text-xs font-normal text-slate-600">Elige una meta para evaluar automáticamente</span>}</label>
        </div></details>
      </fieldset>)}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {message && <p role="status" className="text-sm text-slate-600">{message}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || tasks.length >= 50} className={SECONDARY} onClick={() => setTasks(rows => [...rows, { id: `t-${crypto.randomUUID()}`, title: '', instructions: '', criterion: '', completionActor: 'participant', evaluation: 'manual' }])}>Agregar tarea</button>
        <button type="button" disabled={busy} className={PRIMARY} onClick={async () => {
          setError(''); setMessage(''); setFields({});
          const normalized = tasks.map(normalizeTask);
          const parsed = taskDefinitionsSchema.safeParse(normalized);
          if (!parsed.success) {
            const errors: Record<string, string> = {};
            for (const issue of parsed.error.issues) {
              const field = String(issue.path[1] ?? '');
              errors[`${String(issue.path[0])}.${field}`] = field === 'title' ? 'Escribe un título de hasta 200 caracteres.' : field === 'instructions' ? 'Escribe las instrucciones (hasta 5000 caracteres).' : field === 'criterion' ? 'Usa hasta 5000 caracteres.' : 'Revisa este campo.';
            }
            setFields(errors); setError('Revisa los campos indicados antes de guardar.'); return;
          }
          setBusy(true);
          try {
            const response = await fetch(`/api/projects/${projectId}/tasks`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tasks: parsed.data }) });
            if (!response.ok) throw new Error(requestError(response.status, 'No se pudo guardar. Tus cambios siguen aquí; inténtalo de nuevo.'));
            const data = await response.json(); setSaved(data.protocol); setTasks(data.protocol.tasks.map(normalizeTask)); setMessage('Nueva versión guardada. Copia el prompt actualizado si cambiaste las tareas.');
          } catch (e) { setError(e instanceof Error && !(e instanceof TypeError) ? e.message : 'No se pudo guardar. Tus cambios siguen aquí.'); }
          finally { setBusy(false); }
        }}>{busy ? 'Guardando…' : 'Guardar tareas'}</button>
        {!!saved?.tasks.length && <ModeratorLink projectId={projectId} />}
      </div>
      </StudySetup>
      <nav className="flex flex-wrap gap-4 text-sm" aria-label="Consultar versiones"><a className={LINK} href={projectFilterHref(projectId, searchParams, 'protocolVersion', null)}>Resultados actuales</a><a className={LINK} href={projectFilterHref(projectId, searchParams, 'protocolVersion', '0')}>Histórico sin actividades</a></nav>
    </div>
  </section>;
}
