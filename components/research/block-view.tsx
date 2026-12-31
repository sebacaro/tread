'use client';

// How a block looks to a participant. Used by the runner and by the builder preview.
import { useEffect, useId, useRef, useState } from 'react';
import { MAX_SHORT_TEXT, type AnswerValue, type Block, type Option } from '@/lib/research/blocks';
import { useT } from './language';
import { CardSort, FirstClick, FiveSecond, shuffled, TreeTest } from './method-inputs';
import { PrototypePlayer } from './prototype-player';
import { FIELD, FOCUS_RING, LINK } from './ui';

const CHOICE = 'flex min-h-12 cursor-pointer touch-manipulation items-center gap-3 rounded-lg border border-slate-400 px-4 py-2.5 text-base text-slate-900 hover:border-blue-600 has-checked:border-blue-700 has-checked:bg-blue-50 has-disabled:cursor-not-allowed has-disabled:border-slate-300 has-disabled:text-slate-500';
const INPUT = `h-5 w-5 shrink-0 accent-blue-700 ${FOCUS_RING}`;

export function BlockView({ block, value, onChange, shuffle, prototype, headingRef, imageBase, onExpose }: {
  block: Block;
  value: AnswerValue;
  onChange: (value: AnswerValue) => void;
  /** Participants get the random order the block asks for; the builder preview keeps the written one. */
  shuffle?: boolean;
  /** URL to embed, or a placeholder node where loading the prototype is not wanted. */
  prototype?: string | React.ReactNode;
  headingRef?: React.Ref<HTMLHeadingElement>;
  /** Route that serves the block images: public for participants, private for admins. */
  imageBase: string;
  /** The five second image is about to be seen: it must not be shown again after a reload. */
  onExpose?: () => void;
}) {
  const t = useT();
  // Two views of one block can be open at once; their radio groups must not merge.
  const group = useId();
  const { min = 1, max = 5, minLabel, maxLabel, instructions, options = [], rows = [], inputType = 'text', image } = block.config;
  const src = image ? `${imageBase}/${image}` : undefined;
  return (
    <>
      <h1 ref={headingRef} tabIndex={-1} className="text-xl font-semibold tracking-tight text-balance break-words text-slate-900 outline-none sm:text-2xl">
        {block.title || t('Sin título')}
      </h1>
      {block.description && <p className="mt-2 max-w-prose whitespace-pre-wrap break-words text-slate-700">{block.description}</p>}

      {block.type === 'open_question' && (
        <textarea name="answer" aria-label={block.title} value={value.text ?? ''} maxLength={20000} rows={6} placeholder={t('Escribe tu respuesta…')}
          onChange={(event) => onChange({ text: event.target.value })} className={`${FIELD} mt-5 sm:text-base`} />
      )}

      {block.type === 'simple_input' && (
        <input name="answer" aria-label={block.title} value={value.text ?? ''} maxLength={MAX_SHORT_TEXT}
          // A number input would drop "3,5" and change on scroll; the keyboard is what matters.
          type={inputType === 'email' ? 'email' : 'text'} inputMode={inputType === 'number' ? 'decimal' : inputType === 'email' ? 'email' : 'text'}
          autoComplete={inputType === 'email' ? 'email' : 'off'} autoCapitalize={inputType === 'email' ? 'none' : undefined} spellCheck={inputType === 'text'}
          enterKeyHint="next" placeholder={block.config.placeholder || (inputType === 'email' ? t('nombre@example.com') : inputType === 'number' ? '0' : t('Escribe tu respuesta…'))}
          onChange={(event) => onChange({ text: event.target.value })} className={`${FIELD} mt-5 min-h-12 sm:text-base`} />
      )}

      {block.type === 'multiple_choice' && <Choices block={block} group={group} value={value} onChange={onChange} shuffle={shuffle} />}

      {block.type === 'yes_no' && (
        <fieldset className="mt-5">
          <legend className="sr-only">{block.title}</legend>
          <div className="grid grid-cols-2 gap-2">
            {([[true, t('Sí')], [false, t('No')]] as const).map(([answer, label]) => (
              <label key={label} className={`${CHOICE} justify-center font-semibold`}>
                <input type="radio" name={group} checked={value.answer === answer} onChange={() => onChange({ answer })} className={INPUT} />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      {block.type === 'legal' && (
        <label className={`${CHOICE} mt-5 items-start py-4`}>
          <input type="checkbox" checked={value.accepted === true} onChange={(event) => onChange({ accepted: event.target.checked })} className={`${INPUT} mt-0.5`} />
          <span>{t('He leído y acepto.')}</span>
        </label>
      )}

      {block.type === 'first_click' && <FirstClick key={src} block={block} value={value} onChange={onChange} src={src} />}
      {block.type === 'five_second' && <FiveSecond key={src} block={block} value={value} onChange={onChange} src={src} onExpose={onExpose} />}
      {block.type === 'tree_test' && <TreeTest block={block} value={value} onChange={onChange} />}
      {block.type === 'card_sort' && <CardSort block={block} value={value} onChange={onChange} shuffle={shuffle} />}

      {block.type === 'ranking' && <Ranking options={options} order={value.order} onChange={(order) => onChange({ order })} />}

      {block.type === 'matrix' && (
        <div className="mt-5 space-y-5">
          {rows.map((row) => (
            <fieldset key={row.id}>
              <legend className="mb-2 font-medium break-words text-slate-900">{row.label || t('Sin texto')}</legend>
              <div className="flex flex-wrap gap-2">
                {options.map((column) => (
                  <label key={column.id} className={`${CHOICE} min-h-11 flex-1 basis-24 gap-2 px-2.5 text-sm`}>
                    <input type="radio" name={`${group}-${row.id}`} checked={value.rows?.[row.id] === column.id}
                      onChange={() => onChange({ rows: { ...value.rows, [row.id]: column.id } })} className={INPUT} />
                    <span className="min-w-0 break-words">{column.label || t('Sin texto')}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      )}

      {block.type === 'opinion_scale' && max > min && (
        <fieldset className="mt-5">
          <legend className="sr-only">{block.title}</legend>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(3rem,1fr))] gap-2">
            {Array.from({ length: max - min + 1 }, (_, offset) => min + offset).map((n) => (
              <label key={n} className="flex h-12 cursor-pointer touch-manipulation items-center justify-center rounded-lg border border-slate-400 text-base font-semibold text-slate-800 tabular-nums hover:border-blue-600 has-checked:border-blue-700 has-checked:bg-blue-700 has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-blue-600">
                <input type="radio" name={group} value={n} checked={value.value === n} onChange={() => onChange({ value: n })} className="sr-only" />
                {n}
              </label>
            ))}
          </div>
          {(minLabel || maxLabel) && (
            <div className="mt-2 flex justify-between gap-4 text-sm text-slate-600">
              <span>{minLabel && `${min}: ${minLabel}`}</span>
              <span className="text-right">{maxLabel && `${max}: ${maxLabel}`}</span>
            </div>
          )}
        </fieldset>
      )}

      {(block.type === 'prototype' || block.type === 'variant_comparison') && (
        <>
          {instructions && <p className="mt-3 max-w-prose rounded-lg bg-blue-50 px-4 py-3 whitespace-pre-wrap break-words text-blue-950">{instructions}</p>}
          {block.config.screens ? (
            <PrototypePlayer config={block.config} value={value} onChange={onChange} imageBase={imageBase} />
          ) : typeof prototype === 'string' ? (
            <>
              <iframe src={prototype} title={t('Prototipo')} sandbox="allow-scripts allow-same-origin allow-forms allow-modals" referrerPolicy="no-referrer"
                className="mt-4 h-[65dvh] min-h-96 w-full rounded-lg border border-slate-300 bg-white" />
              <a href={prototype} target="_blank" rel="noopener noreferrer" className={`${LINK} mt-2 inline-block py-1 text-sm`}>
                {t('¿No se ve? Abrir en otra pestaña')}
              </a>
            </>
          ) : prototype ?? <p className="mt-4 text-sm text-slate-600">{t('El prototipo no está configurado.')}</p>}
        </>
      )}
    </>
  );
}

function Choices({ block, group, value, onChange, shuffle }: {
  block: Block; group: string; value: AnswerValue; onChange: (value: AnswerValue) => void; shuffle?: boolean;
}) {
  const t = useT();
  const { options = [], multiple = false, maxChoices, randomize } = block.config;
  // Drawn once: the list must not move while the person is choosing. "Otro" stays last.
  const [order] = useState(() => shuffle && randomize ? shuffled(options.map((option) => option.id)) : null);
  const position = (option: Option) => option.other ? Infinity : order ? order.indexOf(option.id) : 0;
  const list = [...options].sort((a, b) => position(a) === position(b) ? 0 : position(a) - position(b));
  const chosen = value.choices ?? [];
  const limit = multiple && maxChoices && maxChoices < options.length ? maxChoices : null;
  const toggle = (id: string) => onChange({
    ...value,
    choices: multiple ? (chosen.includes(id) ? chosen.filter((item) => item !== id) : [...chosen, id]) : [id],
  });
  return (
    <fieldset className="mt-5">
      <legend className="sr-only">{block.title}</legend>
      {multiple && (
        <p className="mb-2 text-sm text-slate-600" aria-live="polite">
          {limit ? t('Elige hasta {limit}. Llevas {count}.', { limit, count: chosen.length }) : t('Puedes elegir más de una.')}
        </p>
      )}
      <div className="space-y-2">
        {list.map((option) => {
          const checked = chosen.includes(option.id);
          return (
            <div key={option.id}>
              <label className={CHOICE}>
                <input type={multiple ? 'checkbox' : 'radio'} name={group} checked={checked}
                  disabled={!checked && limit !== null && chosen.length >= limit} onChange={() => toggle(option.id)} className={INPUT} />
                <span className="min-w-0 break-words">{option.label || (option.other ? t('Otro') : t('Sin texto'))}</span>
              </label>
              {option.other && checked && (
                <input name="other" aria-label={t('Escribe tu respuesta')} autoFocus value={value.other ?? ''} maxLength={MAX_SHORT_TEXT} autoComplete="off"
                  placeholder={t('¿Cuál?')} onChange={(event) => onChange({ ...value, other: event.target.value })} className={`${FIELD} mt-2 min-h-12 sm:text-base`} />
              )}
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

const MOVE = `flex h-11 w-11 shrink-0 touch-manipulation items-center justify-center rounded-lg border border-slate-400 text-lg text-slate-800 hover:bg-slate-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-300 ${FOCUS_RING}`;

/** Buttons instead of dragging: they work with a thumb, a keyboard and a screen reader. */
function Ranking({ options, order, onChange }: { options: Option[]; order?: string[]; onChange: (order: string[]) => void }) {
  const t = useT();
  const ids = order ?? options.map((option) => option.id);
  const list = ids.flatMap((id) => options.find((option) => option.id === id) ?? []);
  const [announcement, setAnnouncement] = useState('');
  const moved = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!moved.current) return;
    // Reordering moves the node and drops focus; at either end the pressed button is disabled.
    const [id, direction] = moved.current.split(':');
    const buttons = [...root.current!.querySelectorAll<HTMLButtonElement>(`[data-option="${id}"] button`)];
    const pressed = buttons[direction === 'up' ? 0 : 1];
    (pressed?.disabled ? buttons.find((button) => !button.disabled) : pressed)?.focus();
    moved.current = null;
  });
  function move(index: number, delta: number) {
    const next = list.map((option) => option.id);
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    moved.current = `${list[index].id}:${delta < 0 ? 'up' : 'down'}`;
    setAnnouncement(t('{label}: posición {at} de {total}.', { label: list[index].label, at: index + delta + 1, total: list.length }));
    onChange(next);
  }
  return (
    <div ref={root} className="mt-5">
      <p className="mb-2 text-sm text-slate-600">{t('Ordena de mayor a menor preferencia con las flechas.')}</p>
      <ol className="space-y-2">
        {list.map((option, index) => (
          <li key={option.id} data-option={option.id} className="flex items-center gap-3 rounded-lg border border-slate-300 bg-white p-2 pl-3">
            <span aria-hidden className="w-5 shrink-0 text-center font-semibold text-slate-600 tabular-nums">{index + 1}</span>
            <span className="min-w-0 flex-1 break-words">{option.label || t('Sin texto')}</span>
            <button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label={t('Subir {label}', { label: option.label })} className={MOVE}><span aria-hidden>↑</span></button>
            <button type="button" disabled={index === list.length - 1} onClick={() => move(index, 1)} aria-label={t('Bajar {label}', { label: option.label })} className={MOVE}><span aria-hidden>↓</span></button>
          </li>
        ))}
      </ol>
      <p aria-live="polite" className="sr-only">{announcement}</p>
    </div>
  );
}
