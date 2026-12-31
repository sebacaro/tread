import { HeatmapTestToggle } from '@/components/heatmap-test-toggle';
import Link from 'next/link';
import { getProjectMetrics } from '@/lib/metrics';
import { PANEL, PANEL_HEADER, PANEL_TITLE, pill } from '@/components/research/ui';
import { projectFilterHref, type ProjectSearchParams } from '@/lib/project-filters';

function formatTime(ms: number | null) {
  if (ms == null) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

function formatPct(ratio: number) {
  return `${Math.round(ratio * 100)}%`;
}

/**
 * readOnly (the demo guest) reads the KPIs without closing stale sessions;
 * seeded (the demo guest too) counts only the sessions the demo seed made.
 */
export async function KpiCards({ projectId, protocolVersion, includeTests = false, editor = false, readOnly = false, seeded = false, searchParams }: { projectId: string; protocolVersion?: number; includeTests?: boolean; editor?: boolean; readOnly?: boolean; seeded?: boolean; searchParams: ProjectSearchParams }) {
  const metrics = await getProjectMetrics(projectId, protocolVersion, includeTests, { reconcile: !readOnly, seeded });

  const cards = [
    { label: 'Sesiones', value: String(metrics.totalSessions) },
    { label: 'Tiempo promedio', value: formatTime(metrics.avgTaskTimeMs) },
    { label: metrics.mode === 'tasks' ? 'Finalización' : 'Éxito', value: formatPct(metrics.mode === 'tasks' ? metrics.completionRate ?? 0 : metrics.successRate ?? 0), hint: metrics.mode === 'tasks' ? 'Cierre técnico; no equivale a lograr todas las actividades' : 'Cualquier camino hasta el resultado — ver detalle abajo' },
    { label: 'Abandono', value: formatPct(metrics.abandonmentRate) },
  ];

  const headings = ['Actividad', 'Intentadas', 'Sin intentar', 'Finalizadas', 'Exploró', 'Calificadas', 'Pendientes', 'Logradas', 'Parciales', 'No logradas', 'Logro'];

  return (
    <div>
      {editor && <HeatmapTestToggle enabled={includeTests} descriptionId="results-tests-description" />}
      {includeTests && <p role="status" className="mb-3 text-sm text-amber-900">Los KPIs y los resultados por actividad incluyen sesiones de prueba.</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className={`${PANEL} p-4`}>
            <div className="text-sm text-slate-600">{card.label}</div>
            <div className="mt-1 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">{card.value}</div>
            {card.hint && <div className="mt-1 text-xs text-slate-500">{card.hint}</div>}
          </div>
        ))}
      </div>
      {metrics.mode === 'tasks' && (
        <section className={`${PANEL} mt-6 overflow-hidden`}>
          <div className={PANEL_HEADER}>
            <h2 className={PANEL_TITLE}>Resultados por actividad · versión {metrics.protocolVersion}</h2>
            <nav aria-label="Versión de las actividades" className="flex flex-wrap gap-1">
              {metrics.protocolVersions?.map((v) => (
                <Link key={v} href={projectFilterHref(projectId, searchParams, 'protocolVersion', String(v))} aria-current={v === metrics.protocolVersion ? 'page' : undefined} className={pill(v === metrics.protocolVersion)}>
                  {v === 0 ? 'Histórico sin actividades' : `Versión ${v}`}
                </Link>
              ))}
            </nav>
          </div>
          <div className="overflow-x-auto">
            <table className="mobile-table w-full text-left text-sm">
              <thead className="sr-only bg-slate-50 text-xs text-slate-600 md:not-sr-only">
                <tr>{headings.map((heading) => <th scope="col" className="px-3 py-3 font-medium" key={heading}>{heading}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {metrics.tasks?.map((task) => (
                  <tr key={task.id}>
                    {[task.title, task.attempted, task.unattempted, task.completed, task.explored, task.evaluated, task.pending, task.achieved, task.partial, task.notAchieved, task.successRate === null ? '—' : formatPct(task.successRate)].map((value, i) => (
                      <td key={headings[i]} data-label={headings[i]} className="px-3 py-3 text-slate-700 tabular-nums">{value}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-slate-200 px-4 py-3 text-xs text-slate-600 sm:px-5">Logro = evaluaciones con 2 / evaluaciones disponibles. Sin evaluar no cuenta como cero.</p>
        </section>
      )}
      {metrics.testSessions > 0 && (
        <p className="mt-2 text-xs text-slate-600">
          {includeTests ? 'Incluye' : 'No incluye'} {metrics.testSessions} {metrics.testSessions === 1 ? 'sesión' : 'sesiones'} de prueba (marcadas con <span className="rounded-full bg-amber-50 px-1.5 py-0.5 text-amber-900">Prueba</span> en la tabla de abajo).
        </p>
      )}
    </div>
  );
}
