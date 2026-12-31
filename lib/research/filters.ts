// Filters of the results, read from the URL so they can be shared, exported and saved in a report.
import { z } from 'zod';
import { DEVICE_LABELS, DEVICES } from '@/lib/research/settings';
import { TASK_OUTCOMES, type TaskOutcome } from '@/lib/research/tasks';
import type { Block } from '@/lib/research/blocks';

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const OUTCOMES = Object.keys(TASK_OUTCOMES) as [TaskOutcome, ...TaskOutcome[]];
/** `blockId:answer`: the id of an option, `yes`, `no` or a value of a scale. */
const ANSWER = z.string().regex(/^[0-9a-f-]{36}:[0-9a-z-]{1,36}$/);
export const MAX_ANSWER_FILTERS = 10;

export const filtersSchema = z.object({
  outcome: z.enum(OUTCOMES).optional(),
  device: z.enum(DEVICES).optional(),
  from: DAY.optional(),
  to: DAY.optional(),
  answer: z.array(ANSWER).max(MAX_ANSWER_FILTERS).optional(),
}).strict();
export type Filters = z.infer<typeof filtersSchema>;

type Query = URLSearchParams | Record<string, string | string[] | undefined>;

/** Whatever is not valid is ignored: a hand-edited URL shows more results, never an error. */
export function parseFilters(query: Query): Filters {
  const all = (key: string) => query instanceof URLSearchParams ? query.getAll(key) : [query[key] ?? []].flat();
  const filters: Filters = {};
  for (const key of ['outcome', 'device', 'from', 'to'] as const) {
    const parsed = filtersSchema.shape[key].safeParse(all(key)[0]);
    if (parsed.success && parsed.data) Object.assign(filters, { [key]: parsed.data });
  }
  const answers = all('answer').filter((value) => ANSWER.safeParse(value).success).slice(0, MAX_ANSWER_FILTERS);
  if (answers.length) filters.answer = [...new Set(answers)];
  return filters;
}

export const hasFilters = (filters: Filters) => Object.values(filters).some((value) => value !== undefined);

export function filtersQuery(filters: Filters, includeTest = false) {
  const query = new URLSearchParams(includeTest ? { tests: '1' } : {});
  for (const [key, value] of Object.entries(filters)) for (const item of [value].flat()) query.append(key, item);
  return query.toString();
}

/** Closed questions that can be filtered by, with their possible answers. */
export function answerChoices(blocks: Block[]) {
  return blocks.flatMap((block) => {
    const { options = [], min = 1, max = 5 } = block.config;
    const choices = block.type === 'multiple_choice' ? options.map((option) => [option.id, option.label || (option.other ? 'Otro' : 'Sin texto')])
      : block.type === 'yes_no' ? [['yes', 'Sí'], ['no', 'No']]
        : block.type === 'opinion_scale' ? Array.from({ length: Math.max(0, max - min + 1) }, (_, offset) => [String(min + offset), String(min + offset)])
          : [];
    return choices.length ? [{ block, choices: choices.map(([key, label]) => ({ value: `${block.id}:${key}`, label })) }] : [];
  });
}

const day = (value: string) => value.split('-').reverse().join('-');

/** The filters in words, for the headings of results and reports. */
export function describeFilters(filters: Filters, blocks: Block[]) {
  const answers = new Map(answerChoices(blocks).flatMap(({ block, choices }) => choices.map((choice) => [choice.value, `«${block.title}»: ${choice.label}`])));
  return [
    ...(filters.outcome ? [`Resultado de tarea: ${TASK_OUTCOMES[filters.outcome]}`] : []),
    ...(filters.device ? [`Dispositivo: ${DEVICE_LABELS[filters.device]}`] : []),
    ...(filters.from ? [`Desde el ${day(filters.from)}`] : []),
    ...(filters.to ? [`Hasta el ${day(filters.to)}`] : []),
    ...(filters.answer ?? []).map((value) => answers.get(value) ?? 'Respuesta que ya no existe'),
  ];
}
