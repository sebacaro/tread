'use client';

import { useState } from 'react';
import { errorText } from '@/components/error-text';
import { FIELD, PANEL, PANEL_HEADER, PANEL_TITLE, PRIMARY, SECONDARY } from '@/components/research/ui';

type Step = { hotspotId: string; label: string | null };
type Dropoff = { hotspotId: string; label: string | null; reachedCount: number };
type FlowResponse = {
  steps: Step[];
  dropoff: Dropoff[];
  classified: { direct: number; indirect: number; unclassified: number };
};

export function TaskFlowPanel({
  projectId,
  initialSteps,
  initialFlow,
  editor,
}: {
  editor: boolean;
  projectId: string;
  initialSteps: Step[];
  initialFlow: FlowResponse | null;
}) {
  const [rows, setRows] = useState<Step[]>(initialSteps.length > 0 ? initialSteps : [{ hotspotId: '', label: '' }]);
  const [flow, setFlow] = useState<FlowResponse | null>(initialFlow);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateRow(index: number, patch: Partial<Step>) {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const steps = rows.filter((r) => r.hotspotId.trim());
      const res = await fetch(`/api/projects/${projectId}/task-steps`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ steps }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? 'No se pudo guardar');
      await loadFlow();
    } catch (err) {
      setError(errorText(err, 'No se pudo guardar. Inténtalo de nuevo.'));
    } finally {
      setBusy(false);
    }
  }

  async function loadFlow() {
    const res = await fetch(`/api/projects/${projectId}/flow`);
    if (res.ok) setFlow(await res.json());
  }

  return (
    <section aria-labelledby="flow-heading" className={`${PANEL} overflow-hidden`}>
      <div className={PANEL_HEADER}><h2 id="flow-heading" className={PANEL_TITLE}>Pasos esperados de la tarea</h2></div>
      <div className="space-y-3 p-4 sm:px-5">
        <p className="max-w-3xl text-sm text-pretty text-slate-600">
          El indicador «Éxito» de arriba cuenta cualquier camino hasta el resultado definido. Estos pasos
          definen el camino esperado. {editor && 'Configúralos para medirlo. '}Abajo se ve cuántas sesiones
          exitosas pasaron por aquí y cuántas llegaron de otra forma.
        </p>
        {!editor && !initialSteps.length && <p className="text-sm text-slate-600">Sin pasos definidos.</p>}
        {editor && <>{rows.map((row, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-2">
            <input
              value={row.hotspotId}
              onChange={(e) => updateRow(i, { hotspotId: e.target.value })}
              aria-label={`Atributo data-hotspot del paso ${i + 1}`}
              placeholder={`Atributo data-hotspot del paso ${i + 1}`}
              spellCheck={false}
              className={`${FIELD} mt-0`}
            />
            <input
              value={row.label ?? ''}
              onChange={(e) => updateRow(i, { label: e.target.value })}
              aria-label={`Etiqueta del paso ${i + 1}`}
              placeholder="Etiqueta (opcional)"
              className={`${FIELD} mt-0`}
            />
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setRows((prev) => [...prev, { hotspotId: '', label: '' }])} className={SECONDARY}>
            Agregar paso
          </button>
          <button type="button" onClick={save} disabled={busy} className={PRIMARY}>
            {busy ? 'Guardando…' : 'Guardar y calcular'}
          </button>
        </div></>}
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}

        {flow && flow.steps.length > 0 && (
          <div className="border-t border-slate-200 pt-4">
            {(() => {
              const { direct, indirect, unclassified } = flow.classified;
              const total = direct + indirect + unclassified;
              const viaExpected = direct + indirect;
              return (
                <>
                  <p className="mb-1 text-sm font-medium text-slate-900">
                    De las sesiones exitosas, {total === 0 ? '—' : `${viaExpected} de ${total}`} pasaron
                    por este camino.
                  </p>
                  <p className="mb-3 text-xs text-slate-600">
                    Directo: {direct} · Indirecto: {indirect} · Llegaron por otro camino: {unclassified}
                  </p>
                </>
              );
            })()}
            <ul className="divide-y divide-slate-200">
              {flow.dropoff.map((step, i) => (
                <li key={step.hotspotId} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0 break-words text-slate-700">
                    {i + 1}. {step.label || step.hotspotId}
                  </span>
                  <span className="shrink-0 text-slate-600 tabular-nums">{step.reachedCount} {step.reachedCount === 1 ? 'sesión' : 'sesiones'}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
