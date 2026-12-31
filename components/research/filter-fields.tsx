// The filter controls, with their URL names, for a form that is read as a query.
import type { Filters } from '@/lib/research/filters';
import { DEVICE_LABELS, DEVICES } from '@/lib/research/settings';
import { TASK_OUTCOMES } from '@/lib/research/tasks';
import { FIELD, FOCUS_RING } from './ui';

const LABEL = 'block min-w-36 flex-1 text-sm font-medium text-slate-800';
export type AnswerFilter = { id: string; title: string; choices: { value: string; label: string }[] };

export function FilterFields({ filters, answers, hasTasks }: { filters: Filters; answers: AnswerFilter[]; hasTasks: boolean }) {
  const chosen = filters.answer ?? [];
  return (
    <>
      <div className="flex flex-wrap gap-3">
        {hasTasks && (
          <label className={LABEL}>
            Resultado de tarea
            <select name="outcome" defaultValue={filters.outcome ?? ''} className={FIELD}>
              <option value="">Cualquiera</option>
              {Object.entries(TASK_OUTCOMES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
        )}
        <label className={LABEL}>
          Dispositivo
          <select name="device" defaultValue={filters.device ?? ''} className={FIELD}>
            <option value="">Cualquiera</option>
            {DEVICES.map((value) => <option key={value} value={value}>{DEVICE_LABELS[value]}</option>)}
          </select>
        </label>
        <label className={LABEL}>Desde<input type="date" name="from" defaultValue={filters.from ?? ''} className={FIELD} /></label>
        <label className={LABEL}>Hasta<input type="date" name="to" defaultValue={filters.to ?? ''} className={FIELD} /></label>
      </div>
      {answers.length > 0 && (
        <details open={chosen.length > 0} className="mt-3 rounded-lg border border-slate-200">
          <summary className={`cursor-pointer rounded-lg px-3 py-2 text-sm font-medium ${FOCUS_RING}`}>
            Por respuesta{chosen.length > 0 && ` (${chosen.length})`}
          </summary>
          <div className="max-h-72 space-y-4 overflow-auto px-3 pb-3">
            {answers.map((question) => (
              <fieldset key={question.id}>
                <legend className="text-sm font-semibold break-words">{question.title}</legend>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  {question.choices.map((choice) => (
                    <label key={choice.value} className="flex min-h-8 cursor-pointer items-center gap-2 text-sm">
                      <input type="checkbox" name="answer" value={choice.value} defaultChecked={chosen.includes(choice.value)} className={`h-4 w-4 accent-blue-700 ${FOCUS_RING}`} />
                      {choice.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
            <p className="text-sm text-slate-600">Muestra a quienes dieron todas las respuestas marcadas.</p>
          </div>
        </details>
      )}
    </>
  );
}
