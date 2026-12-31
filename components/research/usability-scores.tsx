// MIUS of a mission and SCUS of its screens, with the formulas of lib/research/scores.ts. Server component.
import type { MissionScore } from '@/lib/research/scores';

const decimal = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const percent = (value: number) => `${decimal.format(value)} %`;

export function UsabilityScores({ score }: { score: MissionScore }) {
  return (
    <div className="mt-4 rounded-lg border border-slate-200">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <p>
          <span className="block text-sm text-slate-600">MIUS de la misión</span>
          <span className="text-3xl font-semibold tracking-tight tabular-nums">{decimal.format(score.mius)}</span>
          <span className="text-sm text-slate-600"> de 100</span>
        </p>
        <p className="min-w-0 flex-1 basis-64 text-sm text-slate-600">
          Éxito directo {percent(score.dsr)} más la mitad del indirecto ({percent(score.idsr)}),
          menos {decimal.format(score.misclickPenalty)} por clics fuera de zonas
          y {decimal.format(score.durationPenalty)} por demora.
        </p>
      </div>
      {score.screens.length > 0 && (
        <div className="overflow-x-auto border-t border-slate-200">
          <table className="w-full text-sm">
            <caption className="sr-only">Usabilidad por pantalla (SCUS) de las pantallas del camino esperado</caption>
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600">
                {['Pantalla', 'Visitas', 'SCUS', 'Abandono', 'Clics fuera', 'Tiempo'].map((label, index) => (
                  <th key={label} scope="col" className={`px-3 py-2 font-medium whitespace-nowrap ${index ? 'text-right' : 'text-left'}`}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 tabular-nums">
              {score.screens.map((screen) => (
                <tr key={screen.id}>
                  <th scope="row" className="px-3 py-2 text-left font-medium break-words">{screen.name}</th>
                  <td className="px-3 py-2 text-right">{screen.visits}</td>
                  <td className="px-3 py-2 text-right font-semibold">{decimal.format(screen.scus)}</td>
                  <td className="px-3 py-2 text-right">{percent(screen.dor)}</td>
                  <td className="px-3 py-2 text-right">{percent(screen.mcr)}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">{decimal.format(screen.seconds)} s</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
