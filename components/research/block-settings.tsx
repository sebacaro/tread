'use client';

// Builder fields of the question types and the conditional logic of any block.
import {
  BLOCK_LABELS, INPUT_TYPES, MAX_CARDS, MAX_CATEGORIES, MAX_OPTIONS, newOption, SORT_TYPES,
  type Block, type InputType, type Option, type SortType,
} from '@/lib/research/blocks';
import { conditionOps, MAX_RULES, RULE_ACTIONS, type Rule, type RuleAction, type RuleOp } from '@/lib/research/logic';
import { ImageUpload, TreeEditor, ZoneEditor, type Configure } from './method-settings';
import { FIELD, FOCUS_RING, QUIET, SECONDARY } from './ui';

const LABEL = 'block text-sm font-medium text-slate-800';
const CHECK = `h-4 w-4 accent-blue-700 ${FOCUS_RING}`;
const INPUT_LABELS: Record<InputType, string> = { text: 'Texto', email: 'Correo', number: 'Número' };
const ACTION_LABELS: Record<RuleAction, string> = { goto: 'Ir a', end: 'Terminar el estudio', screen_out: 'Descartar' };
const SORT_LABELS: Record<SortType, string> = {
  closed: 'Cerrado: con tus categorías', open: 'Abierto: cada persona crea las suyas', hybrid: 'Híbrido: tus categorías y las que creen',
};

/** A list of labelled items: options, rows or columns. */
function ItemList({ legend, noun, items, onChange, other, max = MAX_OPTIONS }: {
  legend: string; noun: string; items: Option[]; onChange: (items: Option[]) => void; other?: boolean; max?: number;
}) {
  const regular = items.filter((item) => !item.other);
  const extra = items.find((item) => item.other);
  const list = [...regular, ...(extra ? [extra] : [])];
  const swap = (index: number, delta: number) => {
    const next = [...list];
    [next[index], next[index + delta]] = [next[index + delta], next[index]];
    onChange(next);
  };
  return (
    <fieldset>
      <legend className="text-sm font-medium text-slate-800">{legend}</legend>
      <ul className="mt-1 space-y-2">
        {list.map((item, index) => (
          <li key={item.id} className="flex items-center gap-1">
            <input aria-label={item.other ? 'Texto de la opción Otro' : `${noun} ${index + 1}`} value={item.label} maxLength={500} autoComplete="off"
              placeholder={item.other ? 'Otro' : `${noun} ${index + 1}…`}
              onChange={(event) => onChange(list.map((candidate) => candidate.id === item.id ? { ...candidate, label: event.target.value } : candidate))}
              className={`${FIELD} mt-0 min-w-0 flex-1`} />
            <button type="button" disabled={item.other || index === 0} onClick={() => swap(index, -1)} aria-label={`Subir ${noun.toLowerCase()} ${index + 1}`} className={QUIET}>↑</button>
            <button type="button" disabled={item.other || index >= regular.length - 1} onClick={() => swap(index, 1)} aria-label={`Bajar ${noun.toLowerCase()} ${index + 1}`} className={QUIET}>↓</button>
            <button type="button" onClick={() => onChange(list.filter((candidate) => candidate.id !== item.id))} aria-label={`Quitar ${noun.toLowerCase()} ${index + 1}`} className={`${QUIET} text-rose-700`}>✕</button>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={list.length >= max} onClick={() => onChange([...regular, newOption(), ...(extra ? [extra] : [])])} className={SECONDARY}>Agregar {noun.toLowerCase()}</button>
        {other && !extra && <button type="button" disabled={list.length >= max} onClick={() => onChange([...list, { ...newOption('Otro'), other: true }])} className={QUIET}>Agregar opción “Otro”</button>}
      </div>
    </fieldset>
  );
}

export function TypeSettings({ studyId, block, configure }: { studyId: string; block: Block; configure: Configure }) {
  const { options = [], rows = [], multiple, randomize, maxChoices, inputType = 'text', placeholder, seconds, question, cards = [], categories = [], sort = 'closed' } = block.config;
  if (block.type === 'first_click') {
    return (
      <>
        <ImageUpload studyId={studyId} block={block} configure={configure} />
        <ZoneEditor block={block} configure={configure} />
        <p className="text-sm text-slate-600">El título del bloque es la tarea, por ejemplo: “¿Dónde harías clic para pagar?”. Se mide el primer clic y el tiempo que tarda.</p>
      </>
    );
  }
  if (block.type === 'five_second') {
    return (
      <>
        <ImageUpload studyId={studyId} block={block} configure={configure} />
        <label className={LABEL}>
          Segundos que se muestra la imagen
          <input type="number" inputMode="numeric" min={1} max={60} value={seconds ?? ''}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              configure({ seconds: Number.isInteger(value) && value >= 1 && value <= 60 ? value : undefined });
            }} className={FIELD} />
        </label>
        <label className={LABEL}>
          Pregunta que aparece después
          <input value={question ?? ''} maxLength={500} autoComplete="off" onChange={(event) => configure({ question: event.target.value })} className={FIELD} />
        </label>
      </>
    );
  }
  if (block.type === 'tree_test') return <TreeEditor block={block} configure={configure} />;
  if (block.type === 'card_sort') {
    return (
      <>
        <label className={LABEL}>
          Tipo de clasificación
          <select value={sort} onChange={(event) => configure({ sort: event.target.value as SortType })} className={FIELD}>
            {SORT_TYPES.map((type) => <option key={type} value={type}>{SORT_LABELS[type]}</option>)}
          </select>
        </label>
        <ItemList legend="Tarjetas" noun="Tarjeta" items={cards} max={MAX_CARDS} onChange={(next) => configure({ cards: next })} />
        {sort !== 'open' && <ItemList legend="Categorías" noun="Categoría" items={categories} max={MAX_CATEGORIES} onChange={(next) => configure({ categories: next })} />}
        <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-slate-800">
          <input type="checkbox" checked={randomize === true} onChange={(event) => configure({ randomize: event.target.checked })} className={CHECK} />
          Mostrar las tarjetas en orden aleatorio
        </label>
        <p className="text-sm text-slate-600">Obligatorio: hay que clasificar todas las tarjetas.</p>
      </>
    );
  }
  if (block.type === 'multiple_choice') {
    return (
      <>
        <ItemList legend="Opciones" noun="Opción" items={options} other onChange={(next) => configure({ options: next })} />
        <div className="space-y-3">
          <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-slate-800">
            <input type="checkbox" checked={multiple === true} onChange={(event) => configure({ multiple: event.target.checked, ...(event.target.checked ? {} : { maxChoices: undefined }) })} className={CHECK} />
            Permitir varias respuestas
          </label>
          {multiple && (
            <label className={LABEL}>
              Máximo de opciones <span className="font-normal text-slate-600">(vacío: sin límite)</span>
              <input type="number" inputMode="numeric" min={1} max={options.length || 1} value={maxChoices ?? ''}
                onChange={(event) => {
                  const value = event.target.valueAsNumber;
                  configure({ maxChoices: Number.isInteger(value) && value >= 1 && value <= MAX_OPTIONS ? value : undefined });
                }} className={FIELD} />
            </label>
          )}
          <label className="flex cursor-pointer items-center gap-3 text-sm font-medium text-slate-800">
            <input type="checkbox" checked={randomize === true} onChange={(event) => configure({ randomize: event.target.checked })} className={CHECK} />
            Mostrar en orden aleatorio
          </label>
        </div>
      </>
    );
  }
  if (block.type === 'ranking') return <ItemList legend="Elementos a ordenar" noun="Elemento" items={options} onChange={(next) => configure({ options: next })} />;
  if (block.type === 'matrix') {
    return (
      <>
        <ItemList legend="Filas (lo que se evalúa)" noun="Fila" items={rows} onChange={(next) => configure({ rows: next })} />
        <ItemList legend="Columnas (respuestas posibles)" noun="Columna" items={options} onChange={(next) => configure({ options: next })} />
      </>
    );
  }
  if (block.type === 'simple_input') {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={LABEL}>
          Tipo de dato
          <select value={inputType} onChange={(event) => configure({ inputType: event.target.value as InputType })} className={FIELD}>
            {INPUT_TYPES.map((type) => <option key={type} value={type}>{INPUT_LABELS[type]}</option>)}
          </select>
        </label>
        <label className={LABEL}>
          Texto de ejemplo <span className="font-normal text-slate-600">(opcional)</span>
          <input value={placeholder ?? ''} maxLength={200} autoComplete="off" onChange={(event) => configure({ placeholder: event.target.value })} className={FIELD} />
        </label>
        {inputType === 'email' && <p className="text-sm text-slate-600 sm:col-span-2">El correo identifica a la persona: explica en la descripción para qué lo pides.</p>}
      </div>
    );
  }
  if (block.type === 'legal') {
    return <p className="text-sm text-slate-600">La descripción es el texto legal. La persona marca “He leído y acepto”. Para descartar a quien no acepta, deja el bloque como opcional y agrega una regla.</p>;
  }
  return null;
}

function opLabel(block: Block, op: RuleOp) {
  if (op === 'always') return 'Siempre';
  if (op === 'is' && block.type === 'first_click') return 'El primer clic';
  if (op === 'is' && block.type === 'card_sort') return 'Puso la tarjeta';
  if (op === 'is') return block.type === 'multiple_choice' ? 'Eligió' : block.type === 'legal' ? 'La persona' : block.type === 'matrix' ? 'En la fila' : 'La respuesta es';
  if (op === 'is_not') return 'No eligió';
  if (op === 'first') return 'Puso en primer lugar';
  if (op === 'gte') return 'La respuesta es al menos';
  if (op === 'lte') return 'La respuesta es como máximo';
  if (op === 'contains') return 'La respuesta contiene';
  return 'La respuesta es igual a';
}

/** Sensible starting point for a condition, so most rules only need the action. */
function withDefaults(block: Block, rule: Rule): Rule {
  if (rule.op === 'always') return { op: rule.op, action: rule.action, target: rule.target };
  if (block.type === 'yes_no' || block.type === 'legal' || block.type === 'first_click' || block.type === 'tree_test') return { ...rule, value: true };
  if (block.type === 'card_sort') return { ...rule, row: block.config.cards?.[0]?.id, value: block.config.categories?.[0]?.id };
  if (block.type === 'multiple_choice' || block.type === 'ranking') return { ...rule, value: block.config.options?.[0]?.id };
  if (block.type === 'matrix') return { ...rule, row: block.config.rows?.[0]?.id, value: block.config.options?.[0]?.id };
  if (block.type === 'opinion_scale') return { ...rule, value: block.config.min };
  return { ...rule, value: undefined };
}

function ConditionValue({ block, rule, onChange }: { block: Block; rule: Rule; onChange: (patch: Partial<Rule>) => void }) {
  const { options = [], rows = [], cards = [], categories = [] } = block.config;
  const select = (label: string, value: string, items: Option[], patch: (id: string) => Partial<Rule>) => (
    <select aria-label={label} value={value} onChange={(event) => onChange(patch(event.target.value))} className={`${FIELD} mt-0`}>
      <option value="">Elige…</option>
      {items.map((item, index) => <option key={item.id} value={item.id}>{item.label || `Sin texto ${index + 1}`}</option>)}
    </select>
  );
  if (block.type === 'multiple_choice' || block.type === 'ranking') return select('Opción', String(rule.value ?? ''), options, (value) => ({ value }));
  if (block.type === 'matrix') {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        {select('Fila', rule.row ?? '', rows, (row) => ({ row }))}
        {select('Columna', String(rule.value ?? ''), options, (value) => ({ value }))}
      </div>
    );
  }
  if (block.type === 'card_sort') {
    return (
      <div className="grid gap-2 sm:grid-cols-2">
        {select('Tarjeta', rule.row ?? '', cards, (row) => ({ row }))}
        {select('En la categoría', String(rule.value ?? ''), categories, (value) => ({ value }))}
      </div>
    );
  }
  if (['yes_no', 'legal', 'first_click', 'tree_test'].includes(block.type)) {
    const [yes, no] = block.type === 'legal' ? ['Aceptó', 'No aceptó']
      : block.type === 'first_click' ? ['Cayó en una zona correcta', 'Cayó fuera de las zonas']
        : block.type === 'tree_test' ? ['Es correcta', 'Es incorrecta'] : ['Sí', 'No'];
    return (
      <select aria-label="Respuesta" value={String(rule.value)} onChange={(event) => onChange({ value: event.target.value === 'true' })} className={`${FIELD} mt-0`}>
        <option value="true">{yes}</option>
        <option value="false">{no}</option>
      </select>
    );
  }
  const numeric = block.type === 'opinion_scale' || block.config.inputType === 'number';
  return (
    <input aria-label="Valor a comparar" type={numeric ? 'number' : 'text'} inputMode={numeric ? 'decimal' : 'text'} step="any" autoComplete="off" maxLength={500}
      value={rule.value === undefined ? '' : String(rule.value)}
      onChange={(event) => onChange({ value: !numeric ? event.target.value : Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined })}
      className={`${FIELD} mt-0`} />
  );
}

export function RulesEditor({ block, blocks, onChange }: { block: Block; blocks: Block[]; onChange: (rules: Rule[] | undefined) => void }) {
  const rules = block.rules ?? [];
  const ops = conditionOps(block);
  const later = blocks.slice(blocks.findIndex((candidate) => candidate.id === block.id) + 1);
  const save = (next: Rule[]) => onChange(next.length ? next : undefined);
  const update = (index: number, patch: Partial<Rule>) => save(rules.map((rule, at) => at === index ? { ...rule, ...patch } : rule));
  return (
    <fieldset className="border-t border-slate-200 pt-4">
      <legend className="sr-only">Lógica condicional</legend>
      <h3 className="text-sm font-semibold text-slate-900">Lógica</h3>
      <p className="mt-1 text-sm text-slate-600">
        {rules.length ? 'Se aplica la primera regla que se cumpla. Si ninguna se cumple, sigue el bloque siguiente.' : 'Sin reglas: después de este bloque sigue el siguiente.'}
      </p>
      <ol className="mt-2 space-y-3">
        {rules.map((rule, index) => (
          <li key={index} className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-800">Regla {index + 1}</span>
              <button type="button" onClick={() => save(rules.filter((_, at) => at !== index))} className={`${QUIET} text-rose-700`}>Quitar</button>
            </div>
            <select aria-label={`Condición de la regla ${index + 1}`} value={rule.op}
              onChange={(event) => update(index, withDefaults(block, { ...rule, op: event.target.value as RuleOp }))} className={`${FIELD} mt-0`}>
              {ops.map((op) => <option key={op} value={op}>{opLabel(block, op)}</option>)}
              {!ops.includes(rule.op) && <option value={rule.op}>{opLabel(block, rule.op)} (ya no aplica)</option>}
            </select>
            {rule.op !== 'always' && <ConditionValue block={block} rule={rule} onChange={(patch) => update(index, patch)} />}
            <div className="grid gap-2 sm:grid-cols-2">
              <select aria-label={`Acción de la regla ${index + 1}`} value={rule.action}
                onChange={(event) => update(index, { action: event.target.value as RuleAction, target: undefined })} className={`${FIELD} mt-0`}>
                {RULE_ACTIONS.map((action) => <option key={action} value={action}>Entonces: {ACTION_LABELS[action]}</option>)}
              </select>
              {rule.action === 'goto' && (
                <select aria-label={`Destino de la regla ${index + 1}`} value={rule.target ?? ''} onChange={(event) => update(index, { target: event.target.value || undefined })} className={`${FIELD} mt-0`}>
                  <option value="">Elige el bloque…</option>
                  {later.map((target) => (
                    <option key={target.id} value={target.id}>{blocks.indexOf(target) + 1}. {target.title || BLOCK_LABELS[target.type]}</option>
                  ))}
                </select>
              )}
            </div>
          </li>
        ))}
      </ol>
      <button type="button" disabled={rules.length >= MAX_RULES} className={`${SECONDARY} mt-3`}
        onClick={() => save([...rules, withDefaults(block, { op: ops[0], action: 'goto' })])}>
        Agregar regla
      </button>
    </fieldset>
  );
}
