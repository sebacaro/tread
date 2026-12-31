// The report as its readers see it, on screen and on paper. Server component.
import type { Report } from '@/lib/research/report';
import { PrintButton } from './print-button';
import { ResultCard, SummaryStats } from './result-cards';
import { EmptyState, PANEL } from './ui';

export function ReportView({ report, imageBase }: { report: Report; imageBase: string }) {
  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 px-4 py-8 text-slate-900 sm:px-8 print:max-w-none print:p-0">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-600">Reporte de investigación</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight break-words">{report.title}</h1>
          {report.filters.length > 0 && <p className="mt-1 text-sm break-words text-slate-600">Datos filtrados: {report.filters.join(' · ')}</p>}
        </div>
        <PrintButton />
      </header>
      <SummaryStats summary={report.summary} />
      {report.summary.started === 0 ? (
        <EmptyState title="Todavía no hay respuestas">
          <p>Las cifras aparecen cuando haya participantes que cumplan los filtros del reporte.</p>
        </EmptyState>
      ) : report.blocks.map(({ result, note }, index) => (
        <ResultCard key={result.block.id} result={result} position={index + 1} imageBase={imageBase} note={note} />
      ))}
      {report.blocks.length === 0 && <p className={`${PANEL} p-5 text-sm text-slate-600`}>Este reporte no incluye bloques.</p>}
      <p className="text-xs text-slate-600">
        Cifras agregadas, sin sesiones de prueba. No incluye respuestas escritas ni datos que identifiquen a participantes.
      </p>
    </div>
  );
}
