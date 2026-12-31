// From which screen to which people went: origins on the left, destinations on the right. Server component.
import type { TaskGroup } from '@/lib/research/task-results';

const WIDTH = 640;
const NODE = 10;
const GAP = 10;
/** Height of one person; small studies get thick bands, large ones stay compact. */
const UNIT = (total: number) => Math.min(28, 260 / total);
const MAX_FLOWS = 30;
const short = (text: string) => text.length > 24 ? `${text.slice(0, 23)}…` : text;

function column(flows: TaskGroup['flows'], side: 'from' | 'to', unit: number) {
  const totals = new Map<string, number>();
  for (const flow of flows) totals.set(flow[side], (totals.get(flow[side]) ?? 0) + flow.count);
  let y = 0;
  return new Map([...totals].sort((a, b) => b[1] - a[1]).map(([name, count]) => {
    const node = { name, count, y, height: Math.max(count * unit, 2), used: 0 };
    y += Math.max(node.height, 16) + GAP;
    return [name, node];
  }));
}

export function Flows({ flows }: { flows: TaskGroup['flows'] }) {
  const shown = flows.slice(0, MAX_FLOWS);
  if (!shown.length) return null;
  const unit = UNIT(shown.reduce((total, flow) => total + flow.count, 0));
  const origins = column(shown, 'from', unit);
  const targets = column(shown, 'to', unit);
  const height = Math.max(...[...origins.values(), ...targets.values()].map((node) => node.y + Math.max(node.height, 16)));
  const left = 170;
  const right = WIDTH - 170;
  return (
    <>
      <h4 className="mt-5 text-sm font-semibold">De una pantalla a otra</h4>
      <p className="mt-1 text-sm text-slate-600">
        Origen a la izquierda, destino a la derecha. El grosor es la cantidad de veces.
        {flows.length > shown.length && ` Se muestran los ${MAX_FLOWS} pasos más frecuentes.`}
      </p>
      <svg viewBox={`0 0 ${WIDTH} ${height}`} className="mt-2 h-auto w-full break-inside-avoid max-sm:hidden print:block" aria-hidden>
        {shown.map((flow) => {
          const from = origins.get(flow.from)!;
          const to = targets.get(flow.to)!;
          const thickness = Math.max(flow.count * unit, 2);
          const y1 = from.y + from.used + thickness / 2;
          const y2 = to.y + to.used + thickness / 2;
          from.used += thickness;
          to.used += thickness;
          const middle = (left + right) / 2;
          return <path key={`${flow.from}>${flow.to}`} d={`M${left} ${y1}C${middle} ${y1} ${middle} ${y2} ${right} ${y2}`} fill="none" strokeWidth={thickness} className="stroke-blue-600/35" />;
        })}
        {[...origins.values()].map((node) => (
          <g key={node.name}>
            <rect x={left - NODE} y={node.y} width={NODE} height={node.height} className="fill-slate-700" />
            <text x={left - NODE - 6} y={node.y + node.height / 2} textAnchor="end" dominantBaseline="middle" className="fill-slate-800 text-[13px]">{short(node.name)}</text>
          </g>
        ))}
        {[...targets.values()].map((node) => (
          <g key={node.name}>
            <rect x={right} y={node.y} width={NODE} height={node.height} className="fill-slate-700" />
            <text x={right + NODE + 6} y={node.y + node.height / 2} dominantBaseline="middle" className="fill-slate-800 text-[13px]">{short(node.name)}</text>
          </g>
        ))}
      </svg>
      {/* The same figures as text: narrow screens and screen readers. */}
      <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 text-sm sm:sr-only print:sr-only">
        {shown.map((flow) => (
          <li key={`${flow.from}>${flow.to}`} className="flex justify-between gap-3 px-4 py-2">
            <span className="min-w-0 break-words">{flow.from} → {flow.to}</span>
            <span className="shrink-0 tabular-nums text-slate-700">{flow.count}</span>
          </li>
        ))}
      </ul>
    </>
  );
}
