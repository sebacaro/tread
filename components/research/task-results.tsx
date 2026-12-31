// Results of prototype tasks and A/B comparisons. Server components.
import { ATTEMPT_LABELS, type TaskGroup } from '@/lib/research/task-results';
import { TASK_OUTCOMES } from '@/lib/research/tasks';
import { Flows } from './flows';
import { ClickMap } from './method-results';

const percent = new Intl.NumberFormat('es', { style: 'percent', maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const share = (count: number, total: number) => percent.format(total ? count / total : 0);
const rate = (value: number | null) => value === null ? '—' : percent.format(value);
const seconds = (ms: number | null) => ms === null ? '—' : `${decimal.format(ms / 1000)} s`;
const count = (value: number | null) => value === null ? '—' : decimal.format(value);
const plural = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

const BAR = { direct: 'bg-emerald-700', indirect: 'bg-emerald-400', unfinished: 'bg-rose-700', abandoned: 'bg-slate-500', explored: 'bg-blue-600' } as const;

/** The rows of the summary, shared by the single prototype and the A/B table. */
function metrics(group: TaskGroup): [string, string][] {
  return [
    ...(group.hasGoal ? [
      ['Éxito', rate(group.successRate)],
      ['Éxito directo', share(group.outcomes.direct, group.attempts)],
      ['Éxito indirecto', share(group.outcomes.indirect, group.attempts)],
      ['Sin completar', share(group.outcomes.unfinished, group.attempts)],
    ] as [string, string][] : [['Terminaron', share(group.outcomes.explored, group.attempts)] as [string, string]]),
    ['Abandono', share(group.outcomes.abandoned, group.attempts)],
    [group.hasGoal ? 'Tiempo mediano con éxito' : 'Tiempo mediano', seconds(group.medianMs)],
    // An external prototype reports no clicks.
    ...(group.screens.length ? [['Clics (mediana)', count(group.medianClicks)], ['Clics fuera de zonas', rate(group.missRate)]] as [string, string][] : []),
  ];
}

function Outcomes({ group }: { group: TaskGroup }) {
  if (!group.attempts) return null;
  const keys = (Object.keys(BAR) as (keyof typeof BAR)[]).filter((key) => group.outcomes[key]);
  const label = (key: keyof typeof BAR) => key === 'explored' ? ATTEMPT_LABELS.explored : TASK_OUTCOMES[key];
  return (
    <>
      <div aria-hidden className="mt-3 flex h-3 overflow-hidden rounded bg-slate-100">
        {keys.map((key) => <span key={key} className={BAR[key]} style={{ width: `${(group.outcomes[key] / group.attempts) * 100}%` }} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {keys.map((key) => (
          <li key={key} className="tabular-nums"><span aria-hidden className={`mr-1.5 inline-block h-3 w-3 rounded-sm ${BAR[key]}`} />{label(key)}: {group.outcomes[key]}</li>
        ))}
      </ul>
    </>
  );
}

function Paths({ group }: { group: TaskGroup }) {
  if (!group.paths.length) return null;
  return (
    <>
      <h4 className="mt-5 text-sm font-semibold">Recorridos más frecuentes</h4>
      <ol className="mt-2 max-h-96 divide-y divide-slate-200 overflow-auto rounded-lg border border-slate-200 text-sm print:max-h-none print:overflow-visible">
        {group.paths.slice(0, 20).map((path, index) => (
          <li key={index} className="flex justify-between gap-3 px-4 py-2.5">
            <span className="min-w-0 break-words">
              {path.label}
              <span className="block text-slate-600">
                {ATTEMPT_LABELS[path.outcome]} · {seconds(path.averageMs)} en promedio
                {group.screens.length > 0 && ` · ${percent.format(path.missRate)} clics fuera`}
              </span>
            </span>
            <span className="shrink-0 tabular-nums text-slate-700">{path.count} · {share(path.count, group.attempts)}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

function Screens({ group, imageBase }: { group: TaskGroup; imageBase: string }) {
  if (!group.screens.length) return null;
  return (
    <>
      <h4 className="mt-5 text-sm font-semibold">Por pantalla</h4>
      <p className="mt-1 text-sm text-slate-600 print:hidden">Abre una pantalla para ver su mapa de clics.</p>
      <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 text-sm">
        {group.screens.map((screen) => (
          <li key={screen.key}>
            <details className="group">
              <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-4 px-4 py-2.5 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600">
                <span className="mr-auto min-w-0 font-medium break-words">
                  <span aria-hidden className="mr-2 inline-block text-slate-500 group-open:rotate-90">›</span>
                  {screen.name}{screen.current ? '' : ' (versión anterior)'}
                </span>
                <span className="tabular-nums text-slate-700">{plural(screen.visitors, 'persona', 'personas')}</span>
                <span className="tabular-nums text-slate-700">{plural(screen.clicks, 'clic', 'clics')} · {share(screen.misses, screen.clicks)} fuera</span>
                {screen.abandonedHere > 0 && <span className="tabular-nums text-rose-800">{plural(screen.abandonedHere, 'abandono', 'abandonos')} aquí</span>}
              </summary>
              <div className="px-4 pb-4">
                <ClickMap image={screen.image} imageBase={imageBase} alt={screen.alt || `Pantalla ${screen.name}`} zones={screen.hotspots.map((spot) => ({ ...spot, label: '' }))} points={screen.points}
                  legend={['Clic en zona clicable', 'Fuera de las zonas', 'Zona clicable']} />
              </div>
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

export function TaskResults({ groups, imageBase }: { groups: TaskGroup[]; imageBase: string }) {
  const open = groups.reduce((total, group) => total + group.open, 0);
  const note = open > 0 && <p className="mt-2 text-sm text-slate-600">{plural(open, 'intento en curso, aún sin contar', 'intentos en curso, aún sin contar')}.</p>;
  if (groups.length === 1) {
    const [group] = groups;
    return (
      <>
        {/* Flex, not grid: five or eight figures both fill their rows. */}
        <dl className="mt-4 flex flex-wrap gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200">
          {metrics(group).map(([label, value]) => (
            <div key={label} className="grow basis-[calc(50%-1px)] bg-white px-4 py-3 sm:basis-[calc(25%-1px)]">
              <dt className="text-sm text-slate-600">{label}</dt>
              <dd className="text-xl font-semibold tracking-tight tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <Outcomes group={group} />
        {note}
        <Screens group={group} imageBase={imageBase} />
        <Paths group={group} />
        <Flows flows={group.flows} />
      </>
    );
  }
  const rows = groups.map(metrics);
  // A side without goal has other rows, so the table goes by name.
  const labels = [...new Set(rows.flatMap((row) => row.map(([label]) => label)))];
  return (
    <>
      <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full text-sm">
          <caption className="sr-only">Comparación de las variantes</caption>
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left">
              <th scope="col" className="px-4 py-2 font-medium text-slate-600">Métrica</th>
              {groups.map((group) => <th key={group.variant} scope="col" className="px-4 py-2 text-right font-semibold">Variante {group.variant}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            <tr>
              <th scope="row" className="px-4 py-2 text-left font-normal text-slate-700">Participantes</th>
              {groups.map((group) => <td key={group.variant} className="px-4 py-2 text-right tabular-nums">{group.attempts}</td>)}
            </tr>
            {labels.map((label) => (
              <tr key={label}>
                <th scope="row" className="px-4 py-2 text-left font-normal text-slate-700">{label}</th>
                {groups.map((group, index) => (
                  <td key={group.variant} className="px-4 py-2 text-right tabular-nums">{group.attempts ? rows[index].find(([name]) => name === label)?.[1] ?? '—' : '—'}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-sm text-slate-600">Compara con cautela si hay pocos participantes: no se calcula significancia estadística.</p>
      {note}
      {groups.map((group) => (
        <section key={group.variant} aria-label={`Variante ${group.variant}`} className="mt-6 border-t border-slate-200 pt-4">
          <h4 className="font-semibold">Variante {group.variant}</h4>
          {!group.attempts && <p className="mt-2 text-sm text-slate-600">Aún no hay intentos contados en esta variante.</p>}
          <Outcomes group={group} />
          <Screens group={group} imageBase={imageBase} />
          <Paths group={group} />
          <Flows flows={group.flows} />
        </section>
      ))}
    </>
  );
}
