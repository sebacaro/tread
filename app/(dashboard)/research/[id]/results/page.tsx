import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { z } from 'zod';
import { FilterFields } from '@/components/research/filter-fields';
import { plural, ResultCard, SummaryStats, time } from '@/components/research/result-cards';
import { EmptyState, LINK, PAGE, PANEL, PRIMARY, SECONDARY, StatusBadge, StudyTabs } from '@/components/research/ui';
import { isTask } from '@/lib/research/blocks';
import { answerChoices, filtersQuery, hasFilters, parseFilters } from '@/lib/research/filters';
import { getReport } from '@/lib/research/reports';
import { deviceType, durationSeconds, OUTCOME_LABELS, participants, resultBlocks, summarize } from '@/lib/research/results';
import { surveyResults } from '@/lib/research/survey-results';
import { getStudyData } from '@/lib/research/service';
import { requirePageRole, requireStudyScope } from '@/lib/page-access';
import { canEdit } from '@/lib/roles';

export const instant = false;

const when = new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

const OUTCOME_STYLE = { completed: 'text-emerald-800', screened_out: 'text-slate-700', incomplete: 'text-amber-800' };

export default async function ResearchResultsPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const access = await requirePageRole('viewer');
  const editor = canEdit(access.role);
  const { id } = await params;
  const query = await searchParams;
  const includeTest = query.tests === '1';
  const filters = parseFilters(query);
  const filtered = hasFilters(filters);
  if (!z.uuid().safeParse(id).success) notFound();
  requireStudyScope(access, id);
  const offset = typeof query.offset === 'string' && /^\d{1,9}$/.test(query.offset) ? Number(query.offset) : 0;
  // The guest sees only the participants the demo seed made, never a real visitor's answers.
  const seeded = { seeded: !!access.guest };
  const survey = await surveyResults(id, includeTest, filters, offset, seeded);
  const data = survey ? { ...survey, sessions: [], responses: [] } : await getStudyData(id, seeded);
  if (!data) notFound();

  const summary = survey?.summary ?? summarize(data, includeTest, filters);
  const list = survey?.list ?? participants(data, includeTest, filters);
  // Whether there is anything to filter at all, whatever the filters leave.
  const total = survey?.summary.started ?? participants(data, includeTest).length;
  const blocks = resultBlocks(data.versions);
  const answers = answerChoices(blocks).map(({ block, choices }) => ({ id: block.id, title: block.title, choices }));
  const report = await getReport(id, !!access.guest);
  const tests = survey?.tests ?? data.sessions.filter((session) => session.isTest).length;
  const numberOf = new Map(list.map((session) => [session.id, session.number]));
  const matching = survey?.summary.started ?? list.length;
  const base = `/research/${id}/results`;
  const download = (format: string) => {
    const exported = new URLSearchParams(filtersQuery(filters));
    exported.set('format', format);
    if (includeTest) exported.set('includeTest', '1');
    return `/api/research/studies/${id}/export?${exported}`;
  };
  const href = (tests: boolean) => {
    const params = filtersQuery(filters, tests);
    return params ? `${base}?${params}` : base;
  };

  return (
    <div className="text-slate-900">
      <div className="border-b border-slate-200 bg-white">
        <div className={`${PAGE} pt-5`}>
          <Link href="/research" className={`${LINK} text-sm`}>← Investigación</Link>
          <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-3 px-2">
              <h1 className="min-w-0 text-xl font-semibold tracking-tight break-words sm:text-2xl">{data.study.title}</h1>
              <StatusBadge status={data.study.status} />
            </div>
            {matching > 0 && (
              <div className="flex flex-wrap gap-2">
                <a href={download('json')} download className={SECONDARY}>Exportar JSON</a>
                <a href={download('csv')} download className={PRIMARY}>Exportar CSV</a>
              </div>
            )}
          </div>
          <div className="mt-3"><StudyTabs id={id} current="results" readOnly={!editor} /></div>
        </div>
      </div>

      <div className={`${PAGE} space-y-6 py-6`}>
        {tests > 0 && (
          <p className="text-sm text-slate-700">
            {includeTest ? `Incluye ${plural(tests, 'sesión de prueba', 'sesiones de prueba')}.` : `No incluye ${plural(tests, 'sesión de prueba', 'sesiones de prueba')}.`}{' '}
            <Link href={href(!includeTest)} className={LINK}>{includeTest ? 'Ocultar pruebas' : 'Incluir pruebas'}</Link>
          </p>
        )}

        {total > 0 && (
          // The key resets the uncontrolled fields when the filters are cleared.
          <form key={filtersQuery(filters, includeTest)} action={base} className={`${PANEL} p-4`} aria-label="Filtros">
            {includeTest && <input type="hidden" name="tests" value="1" />}
            <FilterFields filters={filters} answers={answers} hasTasks={blocks.some((block) => isTask(block.type))} />
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button type="submit" className={SECONDARY}>Filtrar</button>
              {filtered && <Link href={includeTest ? `${base}?tests=1` : base} className={`${LINK} text-sm`}>Quitar filtros</Link>}
              {filtered && <p className="text-sm text-slate-700" role="status">{list.length} de {plural(total, 'participante', 'participantes')}. La exportación usa estos filtros.</p>}
            </div>
          </form>
        )}

        {filtered && total > 0 && matching === 0 ? (
          <EmptyState title="Nadie coincide con estos filtros">
            <p>Prueba con un rango de fechas más amplio o quita algún filtro.</p>
          </EmptyState>
        ) : matching === 0 ? (
          <EmptyState title="Todavía no hay respuestas">
            <p>{data.study.status === 'draft'
              ? editor ? 'Publica el estudio y comparte su link para empezar a recibirlas.' : 'El estudio todavía no está publicado.'
              : 'Comparte el link público. Las respuestas aparecen aquí.'}</p>
            <Link href={`/research/${id}`} className={SECONDARY}>{!editor ? 'Ver el contenido' : data.study.status === 'draft' ? 'Ir a publicar' : 'Ver el link'}</Link>
          </EmptyState>
        ) : (
          <>
            <SummaryStats summary={summary} />

            <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
              <div className="min-w-0 space-y-4">
                <h2 className="text-base font-semibold">Resultados por bloque</h2>
                {summary.blocks.map((result, position) => (
                  <ResultCard key={result.block.id} result={result} position={position + 1} imageBase="/api/research/images/"
                    note={report.config.notes[result.block.id]}
                    participant={(sessionId) => ({ href: `${base}/${sessionId}`, number: numberOf.get(sessionId) })} />
                ))}
              </div>

              <section aria-labelledby="participants-heading">
                <h2 id="participants-heading" className="mb-4 text-base font-semibold">Participantes</h2>
                <ul className={`${PANEL} max-h-[40rem] divide-y divide-slate-200 overflow-auto`}>
                  {(survey ? list : list.slice(offset, offset + 50)).map((session) => (
                    <li key={session.id}>
                      <Link href={`${base}/${session.id}`} className="block px-4 py-3 hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600">
                        <span className="flex items-center justify-between gap-2">
                          <span className="font-medium text-blue-700">Participante {session.number}</span>
                          <span className={`text-sm font-medium ${OUTCOME_STYLE[session.outcome]}`}>{OUTCOME_LABELS[session.outcome]}</span>
                        </span>
                        <span className="block text-sm text-slate-600">
                          {when.format(session.startedAt)} · {deviceType(session)}
                          {session.status === 'completed' ? ` · ${time(durationSeconds(session))}` : ''}
                          {session.isTest ? ' · prueba' : ''}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <nav aria-label="Páginas de participantes" className="mt-3 flex gap-4 text-sm">
                  {offset > 0 && <Link className={LINK} href={`${href(includeTest)}${href(includeTest).includes('?') ? '&' : '?'}offset=${Math.max(0, offset - 50)}`}>Anteriores</Link>}
                  {offset + 50 < (survey ? total : list.length) && <Link className={LINK} href={`${href(includeTest)}${href(includeTest).includes('?') ? '&' : '?'}offset=${offset + 50}`}>Siguientes</Link>}
                </nav>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
