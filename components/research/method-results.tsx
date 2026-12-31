// Results of first click, five second, tree test and card sort. Server components.
import { TREE_OUTCOMES, type summarize } from '@/lib/research/results';
import type { Zone } from '@/lib/research/blocks';

type Result = ReturnType<typeof summarize>['blocks'][number];

const percent = new Intl.NumberFormat('es', { style: 'percent', maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('es', { maximumFractionDigits: 1 });
const share = (count: number, total: number) => percent.format(total ? count / total : 0);
const seconds = (ms: number | null) => ms === null ? '—' : `${decimal.format(ms / 1000)} s`;

function Stats({ items }: { items: [string, string, string?][] }) {
  return (
    <dl className={`mt-4 grid gap-px overflow-hidden rounded-lg border border-slate-200 bg-slate-200 ${items.length === 3 ? 'grid-cols-3' : 'grid-cols-2 sm:grid-cols-4'}`}>
      {items.map(([label, value, note]) => (
        <div key={label} className="bg-white px-4 py-3">
          <dt className="text-sm text-slate-600">{label}</dt>
          <dd className="text-xl font-semibold tracking-tight tabular-nums">{value}</dd>
          {note && <dd className="text-sm text-slate-600">{note}</dd>}
        </div>
      ))}
    </dl>
  );
}

type Point = { x: number; y: number; correct: boolean };

/** Zones and clicks over the image. Correct and incorrect differ in shape, not only in colour. */
export function ClickMap({ image, imageBase, alt, zones, points, legend = ['Clic en zona correcta', 'Fuera de las zonas', 'Zona correcta'] }: {
  image: string; imageBase: string; alt: string; zones: Zone[]; points: Point[];
  /** Names of a hit, a miss and a zone. */
  legend?: [string, string, string];
}) {
  return (
    <figure className="mt-4 break-inside-avoid">
      <div className="relative w-fit max-w-full">
        <img src={`${imageBase}${image}`} alt={alt || 'Imagen de la tarea'} loading="lazy" className="block h-auto max-h-[40rem] w-auto max-w-full rounded-lg border border-slate-300" />
        {zones.map((zone, index) => (
          <span key={zone.id} aria-hidden style={{ left: `${zone.x * 100}%`, top: `${zone.y * 100}%`, width: `${zone.w * 100}%`, height: `${zone.h * 100}%` }}
            className="absolute border-2 border-dashed border-emerald-700 bg-emerald-500/15">
            <span className="absolute top-0 left-0 bg-emerald-800 px-1.5 text-xs font-semibold text-white">{index + 1}</span>
          </span>
        ))}
        {points.map((point, index) => (
          <span key={index} aria-hidden style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}
            className={`absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 ring-2 ring-white ${point.correct ? 'rounded-full bg-blue-700/80' : 'rotate-45 border-[3px] border-rose-700 bg-rose-100/60'}`} />
        ))}
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-600">
        <span><span aria-hidden className="mr-1.5 inline-block h-3 w-3 rounded-full bg-blue-700" />{legend[0]}</span>
        <span><span aria-hidden className="mr-1.5 inline-block h-2.5 w-2.5 rotate-45 border-2 border-rose-700" />{legend[1]}</span>
        <span><span aria-hidden className="mr-1.5 inline-block h-3 w-3 border-2 border-dashed border-emerald-700" />{legend[2]}</span>
      </figcaption>
    </figure>
  );
}

function Clicks({ clicks, imageBase }: { clicks: NonNullable<Result['clicks']>; imageBase: string }) {
  if (!clicks.attempts) return null;
  return (
    <>
      <Stats items={[
        ['Acierto', share(clicks.correct, clicks.attempts), `${clicks.correct} de ${clicks.attempts}`],
        ['Tiempo mediano', seconds(clicks.medianMs)],
        ['Tiempo promedio', seconds(clicks.averageMs)],
      ]} />
      {clicks.maps.map((map, index) => (
        <div key={map.image}>
          {clicks.maps.length > 1 && <h4 className="mt-4 text-sm font-semibold">{index === 0 ? 'Imagen actual' : 'Imagen de una versión anterior'}</h4>}
          <ClickMap image={map.image} imageBase={imageBase} alt={map.alt} zones={map.zones} points={map.points} />
          {map.zones.length > 0 && (
            <ul aria-label="Clics por zona" className="mt-2 text-sm text-slate-800">
              {map.zones.map((zone, at) => (
                <li key={zone.id} className="tabular-nums">{at + 1}. {zone.label || 'Zona sin nombre'}: {zone.count} · {share(zone.count, map.points.length)}</li>
              ))}
              <li className="tabular-nums">Fuera de las zonas: {map.points.filter((point) => !point.correct).length}</li>
            </ul>
          )}
        </div>
      ))}
    </>
  );
}

const OUTCOME_BAR = { direct: 'bg-emerald-700', indirect: 'bg-emerald-400', failDirect: 'bg-rose-700', failIndirect: 'bg-rose-400' } as const;

function Tree({ tree }: { tree: NonNullable<Result['tree']> }) {
  if (!tree.attempts) return null;
  const outcomes = Object.keys(TREE_OUTCOMES) as (keyof typeof TREE_OUTCOMES)[];
  return (
    <>
      <Stats items={[
        ['Éxito', share(tree.direct + tree.indirect, tree.attempts), `${tree.direct + tree.indirect} de ${tree.attempts}`],
        ['Éxito directo', share(tree.direct, tree.attempts), 'sin volver atrás'],
        ['Éxito indirecto', share(tree.indirect, tree.attempts), 'volviendo atrás'],
        ['Primera elección correcta', share(tree.firstRight, tree.attempts), `${tree.firstRight} de ${tree.attempts}`],
      ]} />
      <div aria-hidden className="mt-4 flex h-3 overflow-hidden rounded bg-slate-100">
        {outcomes.map((key) => <span key={key} className={OUTCOME_BAR[key]} style={{ width: `${(tree[key] / tree.attempts) * 100}%` }} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate-700">
        {outcomes.map((key) => (
          <li key={key} className="tabular-nums">
            <span aria-hidden className={`mr-1.5 inline-block h-3 w-3 rounded-sm ${OUTCOME_BAR[key]}`} />{TREE_OUTCOMES[key]}: {tree[key]}
          </li>
        ))}
      </ul>

      <h4 className="mt-5 text-sm font-semibold">Respuestas elegidas</h4>
      <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 text-sm">
        {tree.selections.map((item, index) => (
          <li key={index} className="flex justify-between gap-3 px-4 py-2.5">
            <span className="min-w-0 break-words">{item.label}{item.correct && <span className="ml-2 font-medium text-emerald-800">✓ correcta</span>}</span>
            <span className="shrink-0 tabular-nums text-slate-700">{item.count} · {share(item.count, tree.attempts)}</span>
          </li>
        ))}
      </ul>

      <h4 className="mt-5 text-sm font-semibold">Recorridos más frecuentes</h4>
      <ol className="mt-2 max-h-96 divide-y divide-slate-200 overflow-auto rounded-lg border border-slate-200 text-sm print:max-h-none print:overflow-visible">
        {tree.paths.slice(0, 20).map((path, index) => (
          <li key={index} className="flex justify-between gap-3 px-4 py-2.5">
            <span className="min-w-0 break-words">{path.label}<span className="block text-slate-600">{TREE_OUTCOMES[path.outcome]}</span></span>
            <span className="shrink-0 tabular-nums text-slate-700">{path.count} · {share(path.count, tree.attempts)}</span>
          </li>
        ))}
      </ol>
    </>
  );
}

// Light to dark, with white text once the background is dark enough to read it.
const heat = (ratio: number) => ratio >= 0.8 ? 'bg-blue-900 text-white' : ratio >= 0.6 ? 'bg-blue-700 text-white'
  : ratio >= 0.4 ? 'bg-blue-300 text-slate-900' : ratio >= 0.2 ? 'bg-blue-100 text-slate-900' : 'bg-slate-50 text-slate-700';

function Cards({ cards }: { cards: NonNullable<Result['cards']> }) {
  if (!cards.attempts) return null;
  return (
    <>
      <h4 className="mt-4 text-sm font-semibold">Matriz de similitud</h4>
      <p className="mt-1 text-sm text-slate-600">De las personas que ordenaron ambas tarjetas, qué porcentaje las puso en el mismo grupo.</p>
      <div className="mt-2 max-h-[32rem] overflow-auto rounded-lg border border-slate-200 print:max-h-none print:overflow-visible" tabIndex={0} role="region" aria-label="Matriz de similitud, con desplazamiento">
        <table className="border-separate border-spacing-0.5 text-sm">
          <thead>
            <tr>
              <td className="sticky top-0 left-0 z-20 bg-white" />
              {cards.cards.map((card, index) => (
                <th key={card.id} scope="col" title={card.label} className="sticky top-0 z-10 min-w-11 bg-white px-1 py-1 font-semibold text-slate-700">
                  <abbr title={card.label} className="no-underline">{index + 1}</abbr>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cards.cards.map((card, row) => (
              <tr key={card.id}>
                <th scope="row" className="sticky left-0 z-10 max-w-40 min-w-32 bg-white px-2 py-1 text-left font-medium break-words sm:max-w-56">{row + 1}. {card.label}</th>
                {cards.similarity[row].map((cell, column) => {
                  if (row === column) return <td key={column} className="rounded bg-slate-200" />;
                  const ratio = cell ? cell.together / cell.evaluated : null;
                  return (
                    <td key={column} title={cell ? `${card.label} y ${cards.cards[column].label}: ${cell.together} de ${cell.evaluated}` : 'Sin datos'}
                      className={`h-10 rounded px-1 text-center tabular-nums ${ratio === null ? 'text-slate-500' : heat(ratio)}`}>
                      {ratio === null ? '—' : percent.format(ratio)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h4 className="mt-5 text-sm font-semibold">Dónde quedó cada tarjeta</h4>
      <ul className="mt-2 divide-y divide-slate-200 rounded-lg border border-slate-200 text-sm">
        {cards.placements.map((card) => (
          <li key={card.id} className="px-4 py-2.5">
            <p className="font-medium break-words">{card.label}</p>
            <p className="break-words text-slate-700 tabular-nums">
              {card.groups.map((group) => `${group.label} ${share(group.count, cards.attempts)}`).join(' · ') || 'Sin clasificar'}
            </p>
          </li>
        ))}
      </ul>

      {cards.named.length > 0 && (
        <>
          <h4 className="mt-5 text-sm font-semibold">Categorías creadas por participantes</h4>
          <ul className="mt-2 flex flex-wrap gap-2 text-sm">
            {cards.named.map((item) => (
              <li key={item.name} className="rounded-full border border-slate-300 px-3 py-1 break-all">{item.name} <span className="tabular-nums text-slate-600">· {item.count}</span></li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function MethodResults({ result, imageBase }: { result: Result; imageBase: string }) {
  const { block } = result;
  if (result.clicks) return <Clicks clicks={result.clicks} imageBase={imageBase} />;
  if (result.tree) return <Tree tree={result.tree} />;
  if (result.cards) return <Cards cards={result.cards} />;
  if (block.type !== 'five_second' || !block.config.image) return null;
  return (
    <figure className="mt-4">
      <img src={`${imageBase}${block.config.image}`} alt={block.config.imageAlt || 'Imagen del test'} className="h-auto max-h-64 w-auto max-w-full rounded-lg border border-slate-300" />
      <figcaption className="mt-2 text-sm text-slate-600">Se mostró {block.config.seconds ?? 5} s. Pregunta: {block.config.question}</figcaption>
    </figure>
  );
}
