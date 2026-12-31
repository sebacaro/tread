// Conditional rules of a block and the route they produce. Client-safe and dependency-free:
// the server decides with it, the builder preview simulates with it.
import type { AnswerStatus, AnswerValue, Block } from '@/lib/research/blocks';

export const RULE_OPS = ['always', 'is', 'is_not', 'eq', 'gte', 'lte', 'contains', 'first'] as const;
export type RuleOp = (typeof RULE_OPS)[number];
export const RULE_ACTIONS = ['goto', 'end', 'screen_out'] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
export type Rule = { op: RuleOp; value?: string | number | boolean; row?: string; action: RuleAction; target?: string };
export const MAX_RULES = 10;

/** 'screened_out' is derived from the stored answers, so it needs no column of its own. */
export type Outcome = 'completed' | 'screened_out';
export type StoredAnswer = { status: AnswerStatus; value: AnswerValue | null };

const fixed = (block: Block) => block.type === 'welcome' || block.type === 'thank_you';

export function conditionOps(block: Block): RuleOp[] {
  switch (block.type) {
    case 'multiple_choice': return ['is', 'is_not', 'always'];
    case 'yes_no':
    case 'legal':
    case 'matrix': return ['is', 'always'];
    case 'ranking': return ['first', 'always'];
    case 'first_click':
    case 'tree_test': return ['is', 'always'];
    case 'card_sort': return block.config.sort === 'open' ? ['always'] : ['is', 'always'];
    case 'five_second': return ['contains', 'eq', 'always'];
    case 'opinion_scale': return ['eq', 'gte', 'lte', 'always'];
    case 'simple_input': return block.config.inputType === 'number' ? ['eq', 'gte', 'lte', 'always'] : ['eq', 'contains', 'always'];
    default: return ['always'];
  }
}

/** The correct zone a first click landed in. */
export function zoneAt(block: Block, value: AnswerValue | null) {
  const { x, y } = value ?? {};
  if (x === undefined || y === undefined) return undefined;
  return block.config.zones?.find((zone) => x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h);
}

export function isCorrectNode(block: Block, id: string) {
  return !!block.config.nodes?.find((node) => node.id === id)?.correct;
}

/** Direct means straight down the tree, never going back or switching branch. */
export function isDirectPath(block: Block, path: string[]) {
  const parents = new Map((block.config.nodes ?? []).map((node) => [node.id, node.parent]));
  return path.every((id, index) => parents.get(id) === path[index - 1]);
}

/** A skipped or empty answer only matches 'always'. */
export function matches(block: Block, rule: Rule, answer: StoredAnswer): boolean {
  if (rule.op === 'always') return true;
  const value = answer.value;
  if (answer.status !== 'completed' || !value) return false;
  if (block.type === 'multiple_choice') {
    if (!value.choices?.length) return false;
    const chosen = value.choices.includes(String(rule.value));
    return rule.op === 'is_not' ? !chosen : chosen;
  }
  if (block.type === 'yes_no') return value.answer === rule.value;
  if (block.type === 'legal') return value.accepted === rule.value;
  if (block.type === 'matrix') return value.rows?.[rule.row ?? ''] === rule.value;
  if (block.type === 'ranking') return value.order?.[0] === rule.value;
  if (block.type === 'first_click') return value.x !== undefined && (zoneAt(block, value) !== undefined) === rule.value;
  if (block.type === 'tree_test') return value.node !== undefined && isCorrectNode(block, value.node) === rule.value;
  if (block.type === 'card_sort') return !!value.groups?.find((group) => group.id === rule.value)?.cards.includes(rule.row ?? '');
  const numeric = block.type === 'opinion_scale' || block.config.inputType === 'number';
  if (numeric) {
    const number = block.type === 'opinion_scale' ? value.value : value.text ? Number(value.text) : undefined;
    if (number === undefined || typeof rule.value !== 'number') return false;
    return rule.op === 'gte' ? number >= rule.value : rule.op === 'lte' ? number <= rule.value : number === rule.value;
  }
  const text = (value.text ?? '').trim().toLocaleLowerCase('es');
  const wanted = String(rule.value ?? '').trim().toLocaleLowerCase('es');
  if (!text || !wanted) return false;
  return rule.op === 'contains' ? text.includes(wanted) : text === wanted;
}

/**
 * Walks the study from the start using the stored answers. `next` is the block the participant
 * has to answer now; when it is null the session can be finished with `outcome`. `path` lists
 * the blocks the participant has been shown, so answers elsewhere never authorize a jump.
 */
export function route(blocks: Block[], answers: ReadonlyMap<string, StoredAnswer>): { next: Block | null; outcome: Outcome | null; path: string[] } {
  const steps = blocks.filter((block) => !fixed(block));
  const path: string[] = [];
  let index = 0;
  while (index < steps.length) {
    const block = steps[index];
    path.push(block.id);
    const answer = answers.get(block.id);
    if (!answer) return { next: block, outcome: null, path };
    const rule = block.rules?.find((candidate) => matches(block, candidate, answer));
    if (rule?.action === 'end') break;
    if (rule?.action === 'screen_out') return { next: null, outcome: 'screened_out', path };
    if (rule?.action === 'goto') {
      const target = steps.findIndex((candidate) => candidate.id === rule.target);
      // Jumps only go forward, which rules out loops. A thank_you target ends the study.
      if (target > index) { index = target; continue; }
      if (blocks.some((candidate) => candidate.id === rule.target && candidate.type === 'thank_you')) break;
    }
    index += 1;
  }
  return { next: null, outcome: 'completed', path };
}

/** Why a rule cannot be published, or null. */
export function ruleProblem(blocks: Block[], block: Block, rule: Rule): string | null {
  if (!conditionOps(block).includes(rule.op)) return 'la condición no sirve para este tipo de bloque';
  if (rule.op !== 'always') {
    const isOption = block.config.options?.some((option) => option.id === rule.value);
    if (block.type === 'multiple_choice' || block.type === 'ranking') {
      if (!isOption) return 'elige una opción';
    } else if (block.type === 'matrix') {
      if (!block.config.rows?.some((row) => row.id === rule.row) || !isOption) return 'elige una fila y una columna';
    } else if (block.type === 'card_sort') {
      if (!block.config.cards?.some((card) => card.id === rule.row) || !block.config.categories?.some((item) => item.id === rule.value)) {
        return 'elige una tarjeta y una categoría';
      }
    } else if (block.type === 'yes_no' || block.type === 'legal' || block.type === 'first_click' || block.type === 'tree_test') {
      if (typeof rule.value !== 'boolean') return 'elige la respuesta';
    } else if (block.type === 'opinion_scale' || block.config.inputType === 'number') {
      if (typeof rule.value !== 'number' || !Number.isFinite(rule.value)) return 'escribe un número';
    } else if (typeof rule.value !== 'string' || !rule.value.trim()) {
      return 'escribe el texto a comparar';
    }
  }
  if (rule.action === 'goto') {
    const from = blocks.findIndex((candidate) => candidate.id === block.id);
    const to = blocks.findIndex((candidate) => candidate.id === rule.target);
    if (to < 0) return 'elige el bloque de destino';
    if (to <= from) return 'el destino debe estar después de este bloque';
  }
  return null;
}
