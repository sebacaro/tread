'use client';

// Participant side of first click, five second, tree test and card sort. Touch first:
// every action is a tap on a button or a native select, and each one also works with a keyboard.
import { useEffect, useId, useRef, useState } from 'react';
import { MAX_ANSWER_TEXT, MAX_GROUP_NAME, MAX_GROUPS, type AnswerValue, type Block, type CardGroup, type TreeNode } from '@/lib/research/blocks';
import { useT } from './language';
import { FIELD, FOCUS_RING, SECONDARY } from './ui';

type Props = { block: Block; value: AnswerValue; onChange: (value: AnswerValue) => void };

const NOTE = 'mt-5 rounded-lg border border-dashed border-slate-400 bg-slate-50 px-4 py-6 text-center text-sm text-slate-700';

export function shuffled<T>(items: T[]) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useT();
  return (
    <div role="alert" className={NOTE}>
      <p>{t('No se pudo cargar la imagen.')}</p>
      <button type="button" onClick={onRetry} className={`${SECONDARY} mt-3`}>{t('Reintentar')}</button>
    </div>
  );
}

/** Only the first click counts: once it is made the image stops listening. */
export function FirstClick({ block, value, onChange, src }: Props & { src?: string }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  // Keyboard crosshair, as fractions of the image.
  const [cursor, setCursor] = useState({ x: 0.5, y: 0.5 });
  const [keyboard, setKeyboard] = useState(false);
  const shownAt = useRef(0);
  const help = useId();
  const t = useT();
  if (!src) return <p className={NOTE}>{t('Aún no hay imagen.')}</p>;
  if (failed) return <LoadError onRetry={() => { setFailed(false); setAttempt(attempt + 1); }} />;
  const done = value.x !== undefined;

  function record(x: number, y: number) {
    if (done || !shownAt.current) return;
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    onChange({ x: clamp(x), y: clamp(y), ms: Math.round(performance.now() - shownAt.current) });
  }
  const mark = done ? { x: value.x!, y: value.y! } : keyboard ? cursor : null;

  return (
    <div className="mt-5">
      <p id={help} className="mb-2 text-sm text-slate-600">
        {t('Toca o haz clic donde lo harías. Solo cuenta el primero. Con teclado: flechas para mover el punto y Enter para marcar.')}
      </p>
      <div className="relative mx-auto w-fit max-w-full">
        {/* Natural size up to the column width, never cropped: clicks are measured against the whole image. */}
        <img key={attempt} src={src} alt={block.config.imageAlt || t('Imagen de la tarea')} draggable={false}
          onLoad={() => { shownAt.current = performance.now(); }} onError={() => setFailed(true)}
          className="block h-auto max-w-full rounded-lg border border-slate-300 select-none" />
        <button type="button" aria-label={t('Marcar en la imagen')} aria-describedby={help} aria-disabled={done}
          className={`absolute inset-0 touch-manipulation rounded-lg ${done ? 'cursor-default' : 'cursor-crosshair'} ${FOCUS_RING}`}
          onClick={(event) => {
            // detail 0 is Enter or Space: there is no pointer position, the crosshair is used.
            if (event.detail === 0) return record(cursor.x, cursor.y);
            const box = event.currentTarget.getBoundingClientRect();
            record((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
          }}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 0.1 : 0.02;
            const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
            if (!move || done) return;
            event.preventDefault();
            setKeyboard(true);
            setCursor(({ x, y }) => ({ x: Math.min(1, Math.max(0, x + move[0])), y: Math.min(1, Math.max(0, y + move[1])) }));
          }} />
        {mark && (
          <span aria-hidden style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }}
            className="pointer-events-none absolute h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 border-blue-700 bg-blue-600/25 ring-2 ring-white" />
        )}
      </div>
      <p aria-live="polite" className="mt-2 text-sm font-medium text-slate-800">{done ? t('Tu clic quedó registrado.') : ''}</p>
    </div>
  );
}

/** The image is visible for a few seconds, once; the question only appears afterwards. */
export function FiveSecond({ block, value, onChange, src, onExpose }: Props & { src?: string; onExpose?: () => void }) {
  const { seconds = 5, question } = block.config;
  const [stage, setStage] = useState<'ready' | 'loading' | 'showing'>('ready');
  const [left, setLeft] = useState(seconds);
  const [failed, setFailed] = useState(false);
  const t = useT();
  const latest = useRef({ value, onChange });
  useEffect(() => { latest.current = { value, onChange }; });
  useEffect(() => {
    if (stage !== 'showing') return;
    const end = performance.now() + seconds * 1000;
    const tick = setInterval(() => setLeft(Math.max(0, Math.ceil((end - performance.now()) / 1000))), 250);
    const hide = setTimeout(() => latest.current.onChange({ ...latest.current.value, seen: true }), seconds * 1000);
    return () => { clearInterval(tick); clearTimeout(hide); };
  }, [stage, seconds]);

  if (value.seen) {
    return (
      <label className="mt-5 block font-medium break-words text-slate-900">
        {question || t('Sin pregunta')}
        <textarea name="answer" autoFocus value={value.text ?? ''} maxLength={MAX_ANSWER_TEXT} rows={5} placeholder={t('Escribe tu respuesta…')}
          onChange={(event) => onChange({ seen: true, text: event.target.value })} className={`${FIELD} mt-2 font-normal sm:text-base`} />
      </label>
    );
  }
  if (!src) return <p className={NOTE}>{t('Aún no hay imagen.')}</p>;
  if (failed) return <LoadError onRetry={() => { setFailed(false); setStage('ready'); }} />;
  if (stage === 'ready') {
    return (
      <div className={NOTE}>
        <p>{seconds === 1 ? t('Vas a ver una imagen durante 1 segundo. Solo se muestra una vez.') : t('Vas a ver una imagen durante {seconds} segundos. Solo se muestra una vez.', { seconds })}</p>
        <button type="button" onClick={() => setStage('loading')} className={`${SECONDARY} mt-4 min-h-12 px-5 text-base`}>{t('Mostrar imagen')}</button>
      </div>
    );
  }
  return (
    <div className="mt-5">
      <p role="status" className="mb-2 text-center text-sm font-medium text-slate-700 tabular-nums">
        {stage === 'loading' ? t('Cargando imagen…') : t('Quedan {left} s', { left })}
      </p>
      {/* The clock starts when the image is on screen, not when it was requested. */}
      <img src={src} alt={block.config.imageAlt || t('Imagen del test')} draggable={false}
        onLoad={(event) => { onExpose?.(); setStage('showing'); event.currentTarget.scrollIntoView({ block: 'nearest' }); }}
        onError={() => setFailed(true)}
        className="mx-auto block h-auto max-h-[70dvh] max-w-full rounded-lg object-contain select-none" />
    </div>
  );
}

const ITEM = `flex min-h-12 w-full touch-manipulation items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-left text-base text-slate-900 ${FOCUS_RING}`;

export function TreeTest({ block, value, onChange }: Props) {
  const t = useT();
  const nodes = block.config.nodes ?? [];
  const [at, setAt] = useState<string | undefined>(value.path?.at(-1));
  const current = nodes.find((node) => node.id === at);
  const children = nodes.filter((node) => node.parent === current?.id);
  const hasChildren = (id: string) => nodes.some((node) => node.parent === id);
  const trail: TreeNode[] = [];
  for (let node = current; node && trail.length <= nodes.length; node = nodes.find((item) => item.id === node!.parent)) trail.unshift(node);
  const path = value.path ?? [];
  const chosen = value.node !== undefined && value.node === current?.id;
  const heading = useRef<HTMLParagraphElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    // The pressed button is gone after moving; keep keyboard and screen reader users in place.
    if (moved.current) heading.current?.focus();
    moved.current = false;
  }, [at]);

  function open(node: TreeNode) {
    const next = [...path, node.id];
    moved.current = true;
    setAt(node.id);
    // A final option is the answer until the person goes back.
    onChange({ path: next, ...(hasChildren(node.id) ? {} : { node: node.id }) });
  }
  function back() {
    moved.current = true;
    setAt(current?.parent);
    onChange({ path: current?.parent ? [...path, current.parent] : path });
  }

  return (
    <div className="mt-5">
      <p ref={heading} tabIndex={-1} className="text-sm break-words text-slate-600 outline-none">
        {t('Estás en:')} <span className="font-medium text-slate-900">{[t('Inicio'), ...trail.map((node) => node.label || t('Sin texto'))].join(' › ')}</span>
      </p>
      {current && (
        <button type="button" onClick={back} className={`${SECONDARY} mt-2 min-h-11`}><span aria-hidden>←</span> {t('Volver')}</button>
      )}
      {children.length > 0 && (
        <ul className="mt-2 space-y-2">
          {children.map((node) => (
            <li key={node.id}>
              <button type="button" onClick={() => open(node)} className={`${ITEM} border-slate-400 bg-white hover:border-blue-600`}>
                <span className="min-w-0 break-words">{node.label || t('Sin texto')}</span>
                <span aria-hidden className="shrink-0 text-slate-500">{hasChildren(node.id) ? '›' : '○'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {current && children.length > 0 && !chosen && (
        <button type="button" onClick={() => onChange({ path, node: current.id })} className={`${SECONDARY} mt-3 min-h-11 w-full text-blue-800`}>
          {t('Mi respuesta es «{label}»', { label: current.label })}
        </button>
      )}
      <p aria-live="polite" className={chosen ? 'mt-3 rounded-lg border border-blue-700 bg-blue-50 px-4 py-3 break-words text-blue-950' : ''}>
        {chosen ? t('Tu respuesta: {label}. Continúa o vuelve para cambiarla.', { label: current.label || t('Sin texto') }) : ''}
      </p>
    </div>
  );
}

export function CardSort({ block, value, onChange, shuffle }: Props & { shuffle?: boolean }) {
  const t = useT();
  const { cards = [], categories = [], sort = 'closed', randomize } = block.config;
  // Drawn once: the list must not jump while the person is sorting.
  const [order] = useState(() => shuffle && randomize ? shuffled(cards.map((card) => card.id)) : null);
  const sorted = order ? [...cards].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : cards;
  const fixed = sort === 'open' ? [] : categories;
  const groups = value.groups ?? [];
  const custom = groups.filter((group) => group.id === undefined);
  const piles: CardGroup[] = [
    ...fixed.map((category) => ({ id: category.id, name: category.label, cards: groups.find((group) => group.id === category.id)?.cards ?? [] })),
    ...custom,
  ];
  const placed = new Set(piles.flatMap((pile) => pile.cards));
  const unsorted = sorted.filter((card) => !placed.has(card.id));
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const focusCard = useRef<string | null>(null);
  useEffect(() => {
    if (!focusCard.current) return;
    root.current?.querySelector<HTMLSelectElement>(`[data-card="${focusCard.current}"] select`)?.focus();
    focusCard.current = null;
  });

  // The draft keeps only the cards of each fixed pile; its name belongs to the study.
  const save = (next: CardGroup[]) => onChange({ groups: next.map((pile) => fixed.some((item) => item.id === pile.id) ? { id: pile.id, cards: pile.cards } : pile) });
  const keyOf = (index: number) => piles[index].id ?? `new-${index - fixed.length}`;
  const pileOf = (card: string) => piles.findIndex((pile) => pile.cards.includes(card));

  function move(card: string, key: string) {
    // After sorting from the pending list the next pending card takes focus, so keyboard users keep going.
    const at = unsorted.findIndex((item) => item.id === card);
    focusCard.current = at < 0 ? card : (unsorted[at + 1] ?? unsorted[at - 1])?.id ?? card;
    save(piles.map((pile, index) => ({
      ...pile,
      cards: [...pile.cards.filter((id) => id !== card), ...(keyOf(index) === key ? [card] : [])],
    })));
  }
  function addCategory() {
    const label = name.trim();
    if (!label) return;
    if (piles.some((pile) => pile.name?.trim().toLocaleLowerCase('es') === label.toLocaleLowerCase('es'))) return setError(t('Ya existe una categoría con ese nombre.'));
    setError('');
    setName('');
    save([...piles, { name: label, cards: [] }]);
  }

  const row = (card: { id: string; label: string }) => (
    <li key={card.id} data-card={card.id} draggable onDragStart={(event) => { setDragging(card.id); event.dataTransfer.setData('text/plain', card.label); }}
      onDragEnd={() => setDragging(null)} className="flex flex-col gap-2 rounded-lg border border-slate-300 bg-white p-3 shadow-xs sm:cursor-grab">
      <span className="font-medium break-words">{card.label || t('Sin texto')}</span>
      <select aria-label={t('Mover «{label}» a', { label: card.label })} value={pileOf(card.id) < 0 ? '' : keyOf(pileOf(card.id))} onChange={(event) => move(card.id, event.target.value)}
        className={`${FIELD} mt-0 min-h-11`}>
        <option value="">{t('Sin clasificar')}</option>
        {piles.map((pile, index) => <option key={keyOf(index)} value={keyOf(index)}>{pile.name || t('Sin nombre')}</option>)}
      </select>
    </li>
  );

  return (
    // One drop handler for every pile: the pile is the closest element that names itself.
    <div ref={root} className="mt-5 space-y-4"
      onDragOver={(event) => { if (dragging && (event.target as Element).closest('[data-pile]')) event.preventDefault(); }}
      onDrop={(event) => {
        event.preventDefault();
        const key = (event.target as Element).closest('[data-pile]')?.getAttribute('data-pile');
        if (dragging && key != null) move(dragging, key);
        setDragging(null);
      }}>
      <p className="text-sm text-slate-600">
        {t('Elige una categoría para cada tarjeta.')}{sort !== 'closed' && ` ${t('Puedes crear tus propias categorías.')}`}{' '}
        <span aria-live="polite" className="font-medium text-slate-900 tabular-nums">
          {unsorted.length ? t('Quedan {left} de {total}.', { left: unsorted.length, total: cards.length }) : t('Todas clasificadas.')}
        </span>
      </p>
      {sort !== 'closed' && (
        <div>
          <div className="flex gap-2">
            <input aria-label={t('Nombre de la categoría nueva')} value={name} maxLength={MAX_GROUP_NAME} autoComplete="off" enterKeyHint="done" placeholder={t('Nueva categoría…')}
              onChange={(event) => setName(event.target.value)}
              // Enter must create the category, not send the step.
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addCategory(); } }}
              className={`${FIELD} mt-0 min-h-11 min-w-0 flex-1`} />
            <button type="button" disabled={!name.trim() || piles.length >= MAX_GROUPS} onClick={addCategory} className={`${SECONDARY} min-h-11`}>{t('Crear')}</button>
          </div>
          <p role="alert" className="mt-1 text-sm text-rose-700">{error}</p>
        </div>
      )}
      {unsorted.length > 0 && (
        <section aria-label={t('Sin clasificar')} data-pile="" className="rounded-xl bg-slate-100 p-3">
          <h2 className="mb-2 text-sm font-semibold text-slate-700">{t('Sin clasificar')}</h2>
          <ul className="grid gap-2 sm:grid-cols-2">{unsorted.map(row)}</ul>
        </section>
      )}
      <div className="grid items-start gap-3 sm:grid-cols-2">
        {piles.map((pile, index) => (
          <section key={keyOf(index)} aria-label={pile.name || t('Sin nombre')} data-pile={keyOf(index)} className="rounded-xl border border-slate-300 bg-slate-50 p-3">
            {index < fixed.length ? (
              <h2 className="mb-2 flex justify-between gap-2 text-sm font-semibold break-words">{pile.name || t('Sin texto')}<span className="text-slate-600 tabular-nums">{pile.cards.length}</span></h2>
            ) : (
              <div className="mb-2 flex items-center gap-2">
                <input aria-label={t('Nombre de la categoría')} value={pile.name ?? ''} maxLength={MAX_GROUP_NAME} autoComplete="off"
                  onChange={(event) => save(piles.map((item, at) => at === index ? { ...item, name: event.target.value } : item))}
                  onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
                  className={`${FIELD} mt-0 min-w-0 flex-1 font-semibold`} />
                <button type="button" aria-label={t('Quitar categoría {name}', { name: pile.name ?? '' })} onClick={() => save(piles.filter((_, at) => at !== index))} className={`${SECONDARY} min-h-11 min-w-11`}>✕</button>
              </div>
            )}
            {pile.cards.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-300 px-3 py-3 text-center text-sm text-slate-600">{t('Vacía')}</p>
            ) : (
              <ul className="space-y-2">{pile.cards.flatMap((id) => cards.find((card) => card.id === id) ?? []).map(row)}</ul>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}
