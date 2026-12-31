import Link from 'next/link';
import { connection } from 'next/server';
import { z } from 'zod';
import { time } from '@/components/research/result-cards';
import { EmptyState, FIELD, LINK, PAGE, PANEL, SECONDARY } from '@/components/research/ui';
import { comparisonFigures } from '@/lib/research/compare';
import { studyScope } from '@/lib/demo';
import { requirePageRole } from '@/lib/page-access';
import { getStudyData, listStudies } from '@/lib/research/service';

export const instant = false;

const decimal = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat('es', { style: 'percent', maximumFractionDigits: 0 });
const score = (value: number | null) => value === null ? '—' : decimal.format(value);

type Figures = ReturnType<typeof comparisonFigures>;
const ROWS: [string, (figures: Figures) => string][] = [
  ['Iniciaron', (figures) => String(figures.started)],
  ['Completaron', (figures) => String(figures.completed)],
  ['Finalización', (figures) => figures.completionRate === null ? '—' : percent.format(figures.completionRate)],
  ['Duración media', (figures) => time(figures.averageSeconds)],
  ['MAUS', (figures) => score(figures.maus)],
];

export default async function ResearchComparePage({ searchParams }: { searchParams: Promise<{ a?: string; b?: string }> }) {
  await connection();
  const access = await requirePageRole('viewer');
  // Only studies in the list can be compared, so a guest compares demo studies only.
  const [studies, query] = await Promise.all([listStudies(studyScope(access), { seeded: !!access.guest }), searchParams]);
  const chosen = [query.a, query.b].map((id) => studies.find((study) => study.id === z.uuid().safeParse(id).data));
  const [a, b] = chosen;
  const ready = a && b && a.id !== b.id;
  const data = ready ? await Promise.all([getStudyData(a.id, { seeded: !!access.guest }), getStudyData(b.id, { seeded: !!access.guest })]) : [];
  const sides = data.flatMap((item) => item ? [{ study: item.study, figures: comparisonFigures(item) }] : []);

  return (
    <div className={`${PAGE} py-8 text-slate-900`}>
      <Link href="/research" className={`${LINK} text-sm`}>← Investigación</Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Comparar estudios</h1>
      <p className="mt-1 text-sm text-slate-600">Dos estudios lado a lado, sin sesiones de prueba.</p>

      <form action="/research/compare" className={`${PANEL} mt-6 flex flex-col gap-3 p-4 sm:flex-row sm:items-end`}>
        {(['a', 'b'] as const).map((key, index) => (
          <label key={key} className="min-w-0 flex-1 text-sm font-medium text-slate-800">
            {index ? 'Comparar con' : 'Estudio'}
            <select name={key} required defaultValue={chosen[index]?.id ?? ''} className={FIELD}>
              <option value="" disabled>Elige un estudio</option>
              {studies.map((study) => <option key={study.id} value={study.id}>{study.title}</option>)}
            </select>
          </label>
        ))}
        <button type="submit" className={SECONDARY}>Comparar</button>
      </form>

      {sides.length < 2 ? (
        <div className="mt-6">
          <EmptyState title={a && b ? 'Elige dos estudios distintos' : 'Elige dos estudios'}>
            <p>Verás participación, duración y puntajes de usabilidad de cada uno.</p>
          </EmptyState>
        </div>
      ) : (
        <>
          <div className={`${PANEL} mt-6 overflow-x-auto`}>
            <table className="w-full table-fixed text-sm">
              <caption className="sr-only">Cifras generales de los dos estudios</caption>
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  <th scope="col" className="w-1/3 px-3 py-2 text-left font-medium text-slate-600 sm:px-4">Métrica</th>
                  {sides.map(({ study }) => (
                    <th key={study.id} scope="col" className="px-3 py-2 text-right font-semibold break-words sm:px-4">
                      <Link href={`/research/${study.id}/results`} className={LINK}>{study.title}</Link>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {ROWS.map(([label, value]) => (
                  <tr key={label}>
                    <th scope="row" className="px-3 py-2 text-left font-normal text-slate-700 sm:px-4">{label}</th>
                    {sides.map(({ study, figures }) => <td key={study.id} className="px-3 py-2 text-right tabular-nums sm:px-4">{value(figures)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
            {sides.map(({ study, figures }) => (
              <section key={study.id} className={`${PANEL} min-w-0 p-4`}>
                <h2 className="font-semibold break-words">Misiones de {study.title}</h2>
                {figures.missions.length === 0 && <p className="mt-2 text-sm text-slate-600">Sin misiones de prototipo con intentos contados.</p>}
                <ul className="mt-2 divide-y divide-slate-200">
                  {figures.missions.map((mission) => (
                    <li key={mission.id} className="py-3">
                      <p className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 font-medium break-words">{mission.title}</span>
                        <span className="shrink-0 tabular-nums">MIUS <strong>{decimal.format(mission.mius)}</strong></span>
                      </p>
                      <p className="text-sm text-slate-600 tabular-nums">
                        {mission.attempts} {mission.attempts === 1 ? 'intento' : 'intentos'} · éxito directo {decimal.format(mission.dsr)} % · indirecto {decimal.format(mission.idsr)} %
                        {mission.seconds === null ? '' : ` · ${time(mission.seconds)}`}
                      </p>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <p className="mt-4 text-sm text-slate-600">Con pocos participantes las diferencias pueden ser azar: no se calcula significancia estadística.</p>
        </>
      )}
    </div>
  );
}
