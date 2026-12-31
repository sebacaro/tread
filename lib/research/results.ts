// Pure aggregation and export of research answers.
import { answerableBlocks, BLOCK_LABELS, isTask, type AnswerValue, type Block, type Option, type PublicStudy } from '@/lib/research/blocks';
import { isCorrectNode, isDirectPath, route, zoneAt, type Outcome, type StoredAnswer } from '@/lib/research/logic';
import type { Filters } from '@/lib/research/filters';
import { missionScore, studyScore } from '@/lib/research/scores';
import { deviceKind } from '@/lib/research/settings';
import { ATTEMPT_LABELS, attemptText, misses, pathNames, taskAttempt, taskGroups, type TaskRow } from '@/lib/research/task-results';

export type SessionRow = {
  id: string; version: number; status: 'in_progress' | 'completed'; isTest: boolean;
  userAgent: string | null; viewportW: number | null; viewportH: number | null;
  consentedAt: Date; startedAt: Date; finishedAt: Date | null;
};
export type ResponseRow = {
  sessionId: string; blockId: string; status: 'completed' | 'skipped';
  value: AnswerValue | null;
  durationMs: number | null; createdAt: Date;
};
export type StudyData = {
  versions: { version: number; snapshot: PublicStudy }[];
  sessions: SessionRow[];
  responses: ResponseRow[];
  tasks?: TaskRow[];
  numberOffset?: number;
};

// Options removed in a later version still count for the people who saw them.
const merge = <T extends { id: string }>(newer: T[], older: T[] | undefined) =>
  [...newer, ...(older ?? []).filter((item) => !newer.some((known) => known.id === item.id))];

function mergeConfig(newer: Block['config'], older: Block['config']): Block['config'] {
  const { options, rows, cards, categories, nodes } = newer;
  return {
    ...newer,
    ...(options ? { options: merge(options, older.options) } : {}),
    ...(rows ? { rows: merge(rows, older.rows) } : {}),
    ...(cards ? { cards: merge(cards, older.cards) } : {}),
    ...(categories ? { categories: merge(categories, older.categories) } : {}),
    ...(nodes ? { nodes: merge(nodes, older.nodes) } : {}),
  };
}

/** Every block participants have ever been shown, newest wording first wins, in publication order. */
export function resultBlocks(versions: StudyData['versions']): Block[] {
  const blocks = new Map<string, Block>();
  for (const { snapshot } of [...versions].sort((a, b) => b.version - a.version)) {
    for (const block of answerableBlocks(snapshot.blocks)) {
      const known = blocks.get(block.id);
      blocks.set(block.id, known ? { ...known, config: mergeConfig(known.config, block.config) } : block);
    }
  }
  return [...blocks.values()];
}

// shortcut: complex studies retain legacy aggregation; extend after equivalent SQL tests exist.
export function supportsSqlSurvey(versions: StudyData['versions']) {
  const supported = new Set(['welcome', 'thank_you', 'context', 'open_question', 'simple_input', 'multiple_choice', 'yes_no', 'legal', 'opinion_scale']);
  return versions.length > 0 && versions.every(({ snapshot }) => snapshot.blocks.every((block) => supported.has(block.type) && !block.rules?.length && block.config.inputType !== 'number'));
}

export type SessionOutcome = Outcome | 'incomplete';
export const OUTCOME_LABELS: Record<SessionOutcome, string> = {
  completed: 'Completa', screened_out: 'Descartada', incomplete: 'Incompleta',
};

function answersBySession(responses: ResponseRow[]) {
  const all = new Map<string, Map<string, StoredAnswer>>();
  for (const response of responses) {
    if (!all.has(response.sessionId)) all.set(response.sessionId, new Map());
    all.get(response.sessionId)!.set(response.blockId, response);
  }
  return all;
}

const utcDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' });

function answered(response: ResponseRow | undefined, expected: string) {
  if (response?.status !== 'completed') return false;
  const value = response.value;
  return !!value?.choices?.includes(expected)
    || (value?.answer !== undefined && expected === (value.answer ? 'yes' : 'no'))
    || (value?.value !== undefined && String(value.value) === expected);
}

/** Numbered before filtering, so the list, the detail and the export always agree. */
export function participants(data: StudyData, includeTest: boolean, filters: Filters = {}) {
  const answers = answersBySession(data.responses);
  const snapshots = new Map(data.versions.map((version) => [version.version, version.snapshot]));
  const tasks = new Map((data.tasks ?? []).map((task) => [taskKey(task), task]));
  const byKey = new Map(data.responses.map((response) => [taskKey(response), response]));
  return data.sessions.map((session, index) => {
    const walked = route(snapshots.get(session.version)?.blocks ?? [], answers.get(session.id) ?? new Map());
    const outcome: SessionOutcome = session.status === 'completed' ? walked.outcome ?? 'completed' : 'incomplete';
    return { ...session, number: (data.numberOffset ?? 0) + index + 1, outcome };
  }).filter((session) => {
    if (session.isTest && !includeTest) return false;
    if (filters.device && deviceKind(session.userAgent, session.viewportW) !== filters.device) return false;
    // Days as the team sees them.
    const day = utcDay.format(session.startedAt);
    if ((filters.from && day < filters.from) || (filters.to && day > filters.to)) return false;
    // Every chosen answer has to be there.
    if (filters.answer?.some((pair) => {
      const [blockId, expected] = pair.split(':');
      return !answered(byKey.get(`${session.id}:${blockId}`), expected);
    })) return false;
    if (!filters.outcome) return true;
    // At least one task ended that way.
    return (snapshots.get(session.version)?.blocks ?? []).some((block) => {
      const key = `${session.id}:${block.id}`;
      return isTask(block.type) && taskAttempt(session.id, block, byKey.get(key), tasks.get(key))?.outcome === filters.outcome;
    });
  });
}

const taskKey = (row: { sessionId: string; blockId: string }) => `${row.sessionId}:${row.blockId}`;

/** Blocks of this session's version the participant was shown; the rest were left out by the rules. */
export function shownBlocks(data: StudyData, session: Pick<SessionRow, 'id' | 'version'>): Set<string> {
  const blocks = data.versions.find((version) => version.version === session.version)?.snapshot.blocks ?? [];
  const answers = answersBySession(data.responses.filter((response) => response.sessionId === session.id));
  return new Set(route(blocks, answers.get(session.id) ?? new Map()).path);
}

const DEVICE_NAMES = { desktop: 'escritorio', tablet: 'tablet', mobile: 'móvil' };
export function deviceType({ userAgent, viewportW }: Pick<SessionRow, 'userAgent' | 'viewportW'>) {
  const kind = deviceKind(userAgent, viewportW);
  return kind ? DEVICE_NAMES[kind] : '—';
}

export function durationSeconds(session: { startedAt: Date; finishedAt: Date | null }) {
  return session.finishedAt ? Math.max(0, Math.round((session.finishedAt.getTime() - session.startedAt.getTime()) / 1000)) : null;
}

const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

const labelOf = (list: Option[] | undefined, id: string) => {
  const item = list?.find((candidate) => candidate.id === id);
  return item ? item.label || (item.other ? 'Otro' : 'Sin texto') : 'Opción no disponible';
};

/** Closed answers as labelled counts, so one chart serves every type that has them. */
function countsOf(block: Block, values: AnswerValue[]) {
  if (block.type === 'multiple_choice') {
    return (block.config.options ?? []).map((option) => ({
      label: labelOf(block.config.options, option.id),
      count: values.filter((value) => value.choices?.includes(option.id)).length,
    }));
  }
  const pairs = block.type === 'yes_no' ? [['Sí', (v: AnswerValue) => v.answer === true], ['No', (v: AnswerValue) => v.answer === false]] as const
    : block.type === 'legal' ? [['Aceptado', (v: AnswerValue) => v.accepted === true], ['No aceptado', (v: AnswerValue) => v.accepted === false]] as const
      : [];
  return pairs.map(([label, test]) => ({ label, count: values.filter(test).length }));
}

function rankingOf(block: Block, values: AnswerValue[]) {
  if (block.type !== 'ranking') return [];
  return (block.config.options ?? []).map((option) => {
    const positions = values.flatMap((value) => value.order?.includes(option.id) ? [value.order.indexOf(option.id) + 1] : []);
    return {
      id: option.id, label: labelOf(block.config.options, option.id), meanRank: average(positions),
      first: positions.filter((position) => position === 1).length,
    };
  }).sort((a, b) => (a.meanRank ?? Infinity) - (b.meanRank ?? Infinity));
}

function matrixOf(block: Block, values: AnswerValue[]) {
  if (block.type !== 'matrix') return [];
  return (block.config.rows ?? []).map((row) => ({
    id: row.id, label: labelOf(block.config.rows, row.id),
    total: values.filter((value) => value.rows?.[row.id]).length,
    cells: (block.config.options ?? []).map((column) => ({
      id: column.id, label: labelOf(block.config.options, column.id),
      count: values.filter((value) => value.rows?.[row.id] === column.id).length,
    })),
  }));
}

/** An answer next to the block of the version that participant saw: zones and trees are graded against it. */
type Attempt = { sessionId: string; block: Block; value: AnswerValue };

const median = (values: number[]) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/** «Productos › Zapatos» */
export function nodeTrail(block: Block, id: string) {
  const nodes = new Map((block.config.nodes ?? []).map((node) => [node.id, node]));
  const labels: string[] = [];
  for (let node = nodes.get(id); node && labels.length <= nodes.size; node = node.parent ? nodes.get(node.parent) : undefined) {
    labels.unshift(node.label || 'Sin texto');
  }
  return labels.join(' › ') || 'Opción no disponible';
}

const pathText = (block: Block, path: string[]) =>
  path.map((id) => block.config.nodes?.find((node) => node.id === id)?.label || 'Sin texto').join(' → ');

export function treeResult(block: Block, value: AnswerValue) {
  return { correct: isCorrectNode(block, value.node ?? ''), direct: isDirectPath(block, value.path ?? []) };
}

export const TREE_OUTCOMES = {
  direct: 'Éxito directo', indirect: 'Éxito indirecto', failDirect: 'Fallo directo', failIndirect: 'Fallo indirecto',
} as const;
const treeOutcome = ({ correct, direct }: { correct: boolean; direct: boolean }): keyof typeof TREE_OUTCOMES =>
  correct ? direct ? 'direct' : 'indirect' : direct ? 'failDirect' : 'failIndirect';

/** Points are only drawn on the image they were made on, so a replaced image gets its own map. */
function clicksOf(attempts: Attempt[], versions: Block[]) {
  const images = [...new Set([...versions, ...attempts.map((attempt) => attempt.block)].flatMap((block) => block.config.image ?? []))];
  const times = attempts.flatMap((attempt) => attempt.value.ms === undefined ? [] : [attempt.value.ms]);
  return {
    attempts: attempts.length,
    correct: attempts.filter((attempt) => zoneAt(attempt.block, attempt.value)).length,
    averageMs: average(times),
    medianMs: median(times),
    maps: images.map((image) => {
      const own = attempts.filter((attempt) => attempt.block.config.image === image);
      // Newest zones drawn on this image.
      const block = versions.find((candidate) => candidate.config.image === image) ?? own[0].block;
      return {
        image,
        alt: block.config.imageAlt ?? '',
        zones: (block.config.zones ?? []).map((zone) => ({
          ...zone, count: own.filter((attempt) => zoneAt(attempt.block, attempt.value)?.id === zone.id).length,
        })),
        points: own.map((attempt) => ({
          sessionId: attempt.sessionId, x: attempt.value.x!, y: attempt.value.y!, correct: !!zoneAt(attempt.block, attempt.value),
        })),
      };
    }).filter((map, index) => index === 0 || map.points.length),
  };
}

function treeOf(attempts: Attempt[]) {
  const outcomes = { direct: 0, indirect: 0, failDirect: 0, failIndirect: 0 };
  const selections = new Map<string, { label: string; count: number; correct: boolean }>();
  const paths = new Map<string, { label: string; count: number; outcome: keyof typeof TREE_OUTCOMES }>();
  let firstRight = 0;
  for (const { block, value } of attempts) {
    const grade = treeResult(block, value);
    const outcome = treeOutcome(grade);
    outcomes[outcome] += 1;
    const node = value.node!;
    const selection = selections.get(node) ?? { label: nodeTrail(block, node), count: 0, correct: grade.correct };
    selection.count += 1;
    selections.set(node, selection);
    const key = value.path!.join('>');
    const path = paths.get(key) ?? { label: pathText(block, value.path!), count: 0, outcome };
    path.count += 1;
    paths.set(key, path);
    // The first choice was right when it leads to a correct answer.
    const parents = new Map((block.config.nodes ?? []).map((item) => [item.id, item.parent]));
    const rightBranches = new Set<string>();
    for (const item of block.config.nodes ?? []) {
      if (!item.correct) continue;
      for (let id: string | undefined = item.id; id && !rightBranches.has(id); id = parents.get(id)) rightBranches.add(id);
    }
    if (rightBranches.has(value.path![0])) firstRight += 1;
  }
  const byCount = <T extends { count: number }>(map: Map<string, T>) => [...map.values()].sort((a, b) => b.count - a.count);
  return { attempts: attempts.length, ...outcomes, firstRight, selections: byCount(selections), paths: byCount(paths) };
}

/** Similarity: of the people who placed both cards, how many put them in the same group. */
function cardsOf(attempts: Attempt[], block: Block) {
  const cards = block.config.cards ?? [];
  const labels = new Map((block.config.categories ?? []).map((item) => [item.id, item.label || 'Sin texto']));
  // Names typed by participants are the same group when they only differ in case.
  const custom = new Map<string, string>();
  const placements = attempts.map(({ value }) => new Map((value.groups ?? []).flatMap((group) => {
    let key = group.id;
    if (!key) {
      key = `name:${group.name!.toLocaleLowerCase('es')}`;
      if (!custom.has(key)) custom.set(key, group.name!);
    }
    return group.cards.map((card) => [card, key] as const);
  })));
  const nameOf = (key: string) => custom.get(key) ?? labels.get(key) ?? 'Categoría no disponible';
  return {
    attempts: attempts.length,
    cards: cards.map((card) => ({ id: card.id, label: card.label || 'Sin texto' })),
    similarity: cards.map((a) => cards.map((b) => {
      const both = placements.filter((placed) => placed.has(a.id) && placed.has(b.id));
      return both.length ? {
        together: both.filter((placed) => placed.get(a.id) === placed.get(b.id)).length, evaluated: both.length,
      } : null;
    })),
    placements: cards.map((card) => {
      const counts = new Map<string, number>();
      for (const placed of placements) {
        const key = placed.get(card.id);
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return {
        id: card.id, label: card.label || 'Sin texto',
        groups: [...counts].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ label: nameOf(key), count, custom: custom.has(key) })),
      };
    }),
    // Categories participants named, with how many of them used each name.
    named: [...custom].map(([key, name]) => ({
      name, count: placements.filter((placed) => [...placed.values()].includes(key)).length,
    })).sort((a, b) => b.count - a.count),
  };
}

// An optional block of these types can be sent empty; that must not weigh in its percentages.
function blank(block: Block, value: AnswerValue | null) {
  if (block.type === 'simple_input') return !value?.text;
  if (block.type === 'multiple_choice') return !value?.choices?.length;
  if (block.type === 'matrix') return !Object.keys(value?.rows ?? {}).length;
  return ['yes_no', 'ranking', 'first_click', 'five_second', 'tree_test', 'card_sort'].includes(block.type) && !value;
}

export function summarize(data: StudyData, includeTest: boolean, filters: Filters = {}) {
  const list = participants(data, includeTest, filters);
  const ids = new Set(list.map((session) => session.id));
  const responses = data.responses.filter((response) => ids.has(response.sessionId));
  const completed = list.filter((session) => session.outcome === 'completed');
  // Newest first, so the first match is the current wording and zones.
  const versions = [...data.versions].sort((a, b) => b.version - a.version)
    .map(({ version, snapshot }) => ({ version, blocks: new Map(snapshot.blocks.map((block) => [block.id, block])) }));
  const versionBlocks = new Map(versions.map(({ version, blocks }) => [version, blocks]));
  const versionOf = new Map(list.map((session) => [session.id, session.version]));
  const tasks = new Map((data.tasks ?? []).map((task) => [taskKey(task), task]));
  const byKey = new Map(responses.map((response) => [taskKey(response), response]));
  const blocks = resultBlocks(data.versions);
  const results = {
    started: list.length,
    completed: completed.length,
    screenedOut: list.filter((session) => session.outcome === 'screened_out').length,
    completionRate: list.length ? completed.length / list.length : null,
    averageSeconds: average(completed.map((session) => durationSeconds(session)!).filter((value) => value !== null)),
    blocks: blocks.map((block) => {
      const all = responses.filter((response) => response.blockId === block.id);
      const answered = all.filter((response) => response.status === 'completed' && !blank(block, response.value));
      const values = answered.flatMap((response) => response.value ? [response.value] : []);
      const numeric = block.type === 'simple_input' && block.config.inputType === 'number';
      const numbers = values.flatMap((value) => typeof value.value === 'number' ? [value.value] : numeric && value.text ? [Number(value.text)] : []);
      const distribution = new Map<number, number>();
      if (block.type === 'opinion_scale') {
        for (let n = block.config.min!; n <= block.config.max!; n++) distribution.set(n, 0);
        for (const n of numbers) distribution.set(n, (distribution.get(n) ?? 0) + 1);
      }
      const attempts: Attempt[] = answered.flatMap((response) => {
        const own = versionBlocks.get(versionOf.get(response.sessionId)!)?.get(block.id);
        return own && response.value ? [{ sessionId: response.sessionId, block: own, value: response.value }] : [];
      });
      // Everybody who was on the task, answered or not.
      const tried = isTask(block.type) ? list.flatMap((session) => {
        const own = versionBlocks.get(session.version)?.get(block.id);
        const key = `${session.id}:${block.id}`;
        return own ? taskAttempt(session.id, own, byKey.get(key), tasks.get(key)) ?? [] : [];
      // Filtering by outcome also leaves out the other attempts of those same people.
      }).filter((attempt) => !filters.outcome || attempt.outcome === filters.outcome) : [];
      return {
        block,
        tasks: isTask(block.type) ? taskGroups(block, tried) : null,
        // An A/B comparison does not count towards the scores.
        usability: block.type === 'prototype' ? missionScore(tried) : null,
        clicks: block.type === 'first_click' ? clicksOf(attempts, versions.flatMap(({ blocks }) => blocks.get(block.id) ?? [])) : null,
        tree: block.type === 'tree_test' ? treeOf(attempts) : null,
        cards: block.type === 'card_sort' ? cardsOf(attempts, block) : null,
        answered: answered.length,
        skipped: all.length - answered.length,
        averageDurationMs: average(answered.flatMap((response) => response.durationMs === null ? [] : [response.durationMs])),
        mean: average(numbers),
        distribution: [...distribution].sort((a, b) => a[0] - b[0]),
        counts: countsOf(block, values),
        ranking: rankingOf(block, values),
        matrix: matrixOf(block, values),
        texts: answered.flatMap((response) => {
          const text = block.type === 'multiple_choice' ? response.value?.other : response.value?.text;
          return text?.trim() ? [{ sessionId: response.sessionId, text }] : [];
        }),
        confirmed: answered.filter((response) => response.value?.confirmed).length,
      };
    }),
  };
  return { ...results, maus: studyScore(results.blocks.map((block) => block.usability)) };
}

export function answerText(block: Block, response: ResponseRow | undefined) {
  if (!response) return '';
  if (response.status === 'skipped') return 'Omitida';
  const value = response.value;
  const { options, rows } = block.config;
  switch (block.type) {
    case 'open_question':
    case 'simple_input':
    case 'five_second': return value?.text ?? '';
    case 'first_click': {
      if (value?.x === undefined) return '';
      const zone = zoneAt(block, value);
      return `${zone ? `Correcto${zone.label ? ` (${zone.label})` : ''}` : 'Fuera de las zonas'} · x ${percent(value.x)} %, y ${percent(value.y!)} % · ${value.ms} ms`;
    }
    case 'tree_test':
      return value?.node ? `${nodeTrail(block, value.node)} · ${TREE_OUTCOMES[treeOutcome(treeResult(block, value))]}` : '';
    case 'card_sort':
      return (value?.groups ?? []).map((group) => {
        const name = group.name ?? labelOf(block.config.categories, group.id!);
        return `${name}: ${group.cards.map((id) => labelOf(block.config.cards, id)).join(', ')}`;
      }).join(' | ');
    case 'opinion_scale': return value?.value === undefined ? '' : String(value.value);
    case 'prototype': {
      if (!block.config.screens) return value?.confirmed ? 'Finalización confirmada' : 'Sin confirmar';
      const attempt = taskAttempt(response.sessionId, block, response, undefined);
      return attempt ? attemptText(attempt) : '';
    }
    case 'multiple_choice':
      return (value?.choices ?? []).map((id) => options?.find((option) => option.id === id)?.other && value?.other
        ? `${labelOf(options, id)}: ${value.other}` : labelOf(options, id)).join('; ');
    case 'yes_no': return value?.answer === undefined ? '' : value.answer ? 'Sí' : 'No';
    case 'legal': return value?.accepted === undefined ? '' : value.accepted ? 'Aceptado' : 'No aceptado';
    case 'ranking': return (value?.order ?? []).map((id, index) => `${index + 1}. ${labelOf(options, id)}`).join('; ');
    // Row order of the block, not of the stored JSON.
    case 'matrix': return (rows ?? []).flatMap((row) => value?.rows?.[row.id]
      ? [`${labelOf(rows, row.id)}: ${labelOf(options, value.rows[row.id])}`] : []).join('; ');
    case 'variant_comparison': {
      const attempt = taskAttempt(response.sessionId, block, response, undefined);
      return attempt ? attemptText(attempt) : '';
    }
    default: return 'Visto';
  }
}

const percent = (fraction: number) => Math.round(fraction * 1000) / 10;

/** Extra CSV columns so these answers can be analysed without parsing text. */
function extraColumns(block: Block): [string, (own: Block, value: AnswerValue) => string | number][] {
  if (block.type === 'first_click') return [
    ['x %', (_, value) => value.x === undefined ? '' : percent(value.x)],
    ['y %', (_, value) => value.y === undefined ? '' : percent(value.y)],
    ['acierto', (own, value) => value.x === undefined ? '' : zoneAt(own, value) ? 'sí' : 'no'],
    ['tiempo_ms', (_, value) => value.ms ?? ''],
  ];
  if (block.type === 'tree_test') return [
    ['resultado', (own, value) => value.node ? TREE_OUTCOMES[treeOutcome(treeResult(own, value))] : ''],
    ['recorrido', (own, value) => value.path ? pathText(own, value.path) : ''],
  ];
  return [];
}

type ReadTask = (attempt: NonNullable<ReturnType<typeof taskAttempt>>) => string | number;
const TASK_COLUMNS: [string, ReadTask][] = [
  ['variante', (attempt) => attempt.variant ?? ''],
  ['resultado', (attempt) => ATTEMPT_LABELS[attempt.outcome]],
  ['recorrido', pathNames],
  ['clics', (attempt) => attempt.run?.clicks.length ?? ''],
  ['clics_fuera_de_zonas', (attempt) => attempt.run ? misses(attempt.run) : ''],
  ['tiempo_ms', (attempt) => attempt.ms ?? ''],
];

// Spreadsheet apps run cells that start like a formula.
function csvCell(value: unknown) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s]*[=+\-@]|^[\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export function exportCsv(data: StudyData, includeTest: boolean, filters: Filters = {}) {
  const blocks = resultBlocks(data.versions);
  // Task columns for the blocks that ever had screens or variants.
  const tasked = new Set(data.versions.flatMap(({ snapshot }) => snapshot.blocks
    .filter((block) => block.type === 'variant_comparison' || block.config.screens).map((block) => block.id)));
  const columns = (block: Block) => tasked.has(block.id) ? TASK_COLUMNS : [];
  const rows = [[
    'participante', 'id_sesion', 'estado', 'prueba', 'version', 'inicio', 'fin', 'duracion_s', 'dispositivo',
    ...blocks.flatMap((block) => {
      const title = block.title || BLOCK_LABELS[block.type];
      return [title, ...[...extraColumns(block), ...columns(block)].map(([suffix]) => `${title} (${suffix})`)];
    }),
  ]];
  const tasks = new Map((data.tasks ?? []).map((task) => [taskKey(task), task]));
  const byKey = new Map(data.responses.map((response) => [`${response.sessionId}:${response.blockId}`, response]));
  const snapshots = new Map(data.versions.map((version) => [version.version, new Map(version.snapshot.blocks.map((block) => [block.id, block]))]));
  const status = { completed: 'completada', screened_out: 'descartada', incomplete: 'incompleta' };
  for (const session of participants(data, includeTest, filters)) {
    const own = snapshots.get(session.version);
    const shown = shownBlocks(data, session);
    rows.push([
      String(session.number), session.id, status[session.outcome],
      session.isTest ? 'sí' : 'no', String(session.version), session.startedAt.toISOString(),
      session.finishedAt?.toISOString() ?? '', String(durationSeconds(session) ?? ''), deviceType(session),
      // Labels come from the version this participant saw.
      ...blocks.flatMap((block) => {
        const version = own?.get(block.id) ?? block;
        const response = byKey.get(`${session.id}:${block.id}`);
        const attempt = tasked.has(block.id) && own?.has(block.id)
          ? taskAttempt(session.id, version, response, tasks.get(`${session.id}:${block.id}`)) : null;
        const first = session.outcome !== 'incomplete' && own?.has(block.id) && !shown.has(block.id)
          ? 'No mostrada'
          // A task left half way has no answer, but it did happen.
          : answerText(version, response) || (attempt ? attemptText(attempt) : '');
        return [
          first,
          ...extraColumns(block).map(([, read]) => response?.value ? String(read(version, response.value)) : ''),
          ...columns(block).map(([, read]) => attempt ? String(read(attempt)) : ''),
        ];
      }),
    ]);
  }
  // BOM keeps accents readable in Excel.
  return `﻿${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

export function exportRaw(study: { id: string; title: string }, data: StudyData, includeTest: boolean, filters: Filters = {}) {
  const summary = summarize(data, includeTest, filters);
  return {
    study: { id: study.id, title: study.title },
    filters,
    maus: summary.maus,
    // Computed metrics of the blocks whose raw answers are not enough on their own.
    analysis: summary.blocks
      .filter((result) => result.clicks || result.tree || result.cards || result.tasks)
      .map(({ block, clicks, tree, cards, tasks, usability }) => ({ blockId: block.id, type: block.type, ...(clicks ?? tree ?? cards ?? { groups: tasks, usability }) })),
    versions: data.versions,
    sessions: participants(data, includeTest, filters).map((session) => ({
      ...session,
      responses: data.responses.filter((response) => response.sessionId === session.id),
      tasks: (data.tasks ?? []).filter((task) => task.sessionId === session.id),
    })),
  };
}

/** One pull produces at most 50 sessions; backpressure and cancellation stop further reads. */
export async function* exportBatches(
  head: Pick<StudyData, 'versions'> & { study: { id: string; title: string } },
  fetchBatch: (offset: number) => Promise<Omit<StudyData, 'versions'>>,
  includeTest: boolean, filters: Filters, raw: boolean,
) {
  const empty = { ...head, sessions: [], responses: [] };
  if (raw) {
    const metadata = exportRaw(head.study, empty, includeTest, filters);
    yield JSON.stringify(metadata).replace(/"sessions":\[\]\}$/, '"sessions":[');
  } else yield exportCsv(empty, includeTest, filters);
  let first = true;
  for (let offset = 0; ; offset += 50) {
    const batch = await fetchBatch(offset);
    if (!batch.sessions.length) break;
    const data = { ...head, ...batch };
    if (raw) {
      for (const session of exportRaw(head.study, data, includeTest, filters).sessions) {
        yield `${first ? '' : ','}${JSON.stringify(session)}`;
        first = false;
      }
    } else {
      const csv = exportCsv(data, includeTest, filters);
      // CSV headers can contain newlines, so remove the exact serialized header.
      yield csv.slice(exportCsv(empty, includeTest, filters).length);
    }
    if (batch.sessions.length < 50) break;
  }
  if (raw) yield ']}';
}
