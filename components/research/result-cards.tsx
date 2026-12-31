// The figures of a study and one card per block, as drawn on the results and on reports. Server components.
import Link from 'next/link';
import { BLOCK_LABELS } from '@/lib/research/blocks';
import type { summarize } from '@/lib/research/results';
import { MethodResults } from './method-results';
import { TaskResults } from './task-results';
import { UsabilityScores } from './usability-scores';
import { LINK, PANEL } from './ui';

type Summary = ReturnType<typeof summarize>;
type Result = Summary['blocks'][number];

const decimal = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('es', { style: 'percent', maximumFractionDigits: 0 });
export const time = (value: number | null) => value === null ? '—' : value < 1 ? '< 1 s' : value < 60 ? `${Math.round(value)} s` : `${Math.floor(value / 60)} min ${Math.round(value % 60)} s`;
export const plural = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

export function SummaryStats({ summary }: { summary: Pick<Summary, 'started' | 'completed' | 'screenedOut' | 'completionRate' | 'averageSeconds' | 'maus'> }) {
  const items = [
    ['Iniciaron', String(summary.started)],
    ['Completaron', String(summary.completed), summary.screenedOut ? plural(summary.screenedOut, 'descartada por las reglas', 'descartadas por las reglas') : ''],
    ['Finalización', summary.completionRate === null ? '—' : percent.format(summary.completionRate)],
    ['Duración media', time(summary.averageSeconds)],
    ...(summary.maus === null ? [] : [['MAUS', decimal.format(summary.maus), 'usabilidad de 0 a 100']]),
  ];
  return (
    // Flex, not grid: four or five figures both fill their rows.
    <dl className={`${PANEL} flex flex-wrap gap-px overflow-hidden bg-slate-200`}>
      {items.map(([label, value, note]) => (
        <div key={label} className="grow basis-[calc(50%-1px)] bg-white px-5 py-4 lg:basis-0">
          <dt className="text-sm text-slate-600">{label}</dt>
          <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
          {note && <dd className="text-sm text-slate-600">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

function Bars({ items, total, label }: { items: { label: string; count: number }[]; total: number; label?: string }) {
  return (
    <ul aria-label={label} className="min-w-0 flex-1 space-y-2">
      {items.map((item, index) => (
        <li key={index} className="text-sm">
          <p className="flex justify-between gap-3">
            <span className="min-w-0 break-words text-slate-800">{item.label}</span>
            <span className="shrink-0 tabular-nums text-slate-700">{item.count} · {percent.format(total ? item.count / total : 0)}</span>
          </p>
          <span aria-hidden className="mt-1 block h-2 rounded bg-slate-100">
            <span className="block h-2 rounded bg-blue-600" style={{ width: `${total ? (item.count / total) * 100 : 0}%` }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ResultCard({ result, position, imageBase, participant, note }: {
  result: Result;
  position: number;
  /** Where the images of the blocks are served from. */
  imageBase: string;
  /** Link to the answers of one person; reports have none. */
  participant?: (sessionId: string) => { href: string; number: number | undefined };
  /** Written by the team for the report. */
  note?: string;
}) {
  return (
    <section className={`${PANEL} p-5`}>
      <p className="text-xs font-medium text-slate-600">{position} · {BLOCK_LABELS[result.block.type]}</p>
      <h3 className="mt-1 font-semibold break-words">{result.block.title}</h3>
      <p className="mt-1 text-sm text-slate-600">
        {result.block.type === 'context' ? plural(result.answered, 'vista', 'vistas') : plural(result.answered, 'respuesta', 'respuestas')}
        {result.skipped ? ` · ${plural(result.skipped, 'omitida', 'omitidas')}` : ''}
        {result.averageDurationMs === null ? '' : ` · ${time(result.averageDurationMs / 1000)} en promedio`}
      </p>

      {note && (
        <div className="mt-3 break-inside-avoid rounded-r-lg border-l-4 border-blue-600 bg-blue-50 px-4 py-3">
          <p className="text-xs font-semibold text-blue-900">Nota del equipo</p>
          <p className="mt-1 max-w-prose text-sm break-words whitespace-pre-wrap text-slate-900">{note}</p>
        </div>
      )}

      {result.block.type === 'opinion_scale' && result.mean !== null && (
        <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-start">
          <p className="shrink-0 sm:w-28">
            <span className="block text-4xl font-semibold tracking-tight tabular-nums">{decimal.format(result.mean)}</span>
            <span className="text-sm text-slate-600">promedio de {result.block.config.min} a {result.block.config.max}</span>
          </p>
          <ul className="min-w-0 flex-1 space-y-1.5">
            {result.distribution.map(([value, total]) => (
              <li key={value} className="flex items-center gap-3 text-sm tabular-nums">
                <span className="w-5 text-right text-slate-600">{value}</span>
                <span aria-hidden className="h-4 flex-1 rounded bg-slate-100">
                  <span className="block h-4 rounded bg-blue-600" style={{ width: `${(total / result.answered) * 100}%` }} />
                </span>
                <span className="w-20 text-slate-700">{total} · {percent.format(total / result.answered)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.counts.length > 0 && result.answered > 0 && (
        <div className="mt-4 flex">
          <Bars items={result.counts} total={result.answered} label={result.block.title} />
        </div>
      )}

      {result.ranking.length > 0 && result.answered > 0 && (
        <ol className="mt-4 divide-y divide-slate-200 rounded-lg border border-slate-200 text-sm">
          {result.ranking.map((item, index) => (
            <li key={item.id} className="flex items-center gap-3 px-4 py-2.5">
              <span aria-hidden className="w-5 font-semibold text-slate-600 tabular-nums">{index + 1}</span>
              <span className="min-w-0 flex-1 break-words">{item.label}</span>
              <span className="text-right tabular-nums text-slate-700">
                {item.meanRank === null ? '—' : `posición media ${decimal.format(item.meanRank)}`}
                <span className="block text-slate-600">{plural(item.first, 'vez primero', 'veces primero')}</span>
              </span>
            </li>
          ))}
        </ol>
      )}

      {result.matrix.length > 0 && result.answered > 0 && (
        <div className="mt-4 space-y-5">
          {result.matrix.map((row) => (
            <div key={row.id} className="flex flex-col gap-2">
              <h4 className="text-sm font-semibold break-words">{row.label}</h4>
              <Bars items={row.cells} total={row.total} label={row.label} />
            </div>
          ))}
        </div>
      )}

      {result.block.type === 'simple_input' && result.mean !== null && (
        <p className="mt-3 text-sm">Promedio: <strong className="tabular-nums">{decimal.format(result.mean)}</strong></p>
      )}

      {!participant && (result.block.type === 'open_question' || result.block.type === 'simple_input') && result.answered > 0 && (
        <p className="mt-3 text-sm text-slate-600">Las respuestas escritas no se muestran en el reporte.</p>
      )}

      <MethodResults result={result} imageBase={imageBase} />
      {result.usability && <UsabilityScores score={result.usability} />}
      {result.tasks && <TaskResults groups={result.tasks} imageBase={imageBase} />}

      {result.block.type === 'multiple_choice' && result.texts.length > 0 && <h4 className="mt-4 text-sm font-semibold">Respuestas en “Otro”</h4>}

      {result.texts.length >= 50 && participant && <p className="mt-3 text-sm text-slate-600">Se muestran hasta 50 respuestas abiertas. La exportación incluye todas.</p>}
      {result.texts.length > 0 && (
        <ul className="mt-4 max-h-96 divide-y divide-slate-200 overflow-auto rounded-lg border border-slate-200 print:max-h-none print:overflow-visible">
          {(participant ? result.texts.slice(0, 50) : result.texts).map((item) => {
            const who = participant?.(item.sessionId);
            return (
              <li key={item.sessionId} className="px-4 py-3">
                <p className="max-w-prose break-words whitespace-pre-wrap">{item.text}</p>
                {who && <Link href={who.href} className={`${LINK} text-sm`}>{who.number === undefined ? 'Ver participante' : `Participante ${who.number}`}</Link>}
              </li>
            );
          })}
        </ul>
      )}

      {result.block.type === 'prototype' && !result.tasks && result.answered > 0 && (
        <p className="mt-3 text-sm"><strong className="tabular-nums">{result.confirmed} de {result.answered}</strong> confirmaron que terminaron la tarea.</p>
      )}
    </section>
  );
}
