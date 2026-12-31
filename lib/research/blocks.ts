// Block model shared by the builder, the participant runner and the server.
// Client-safe: only depends on zod, the rules and the prototype tasks.
import { z } from 'zod';
import {
  clicksSchema, IMAGE_NAME, participantPrototype, prototypeFields, prototypeProblems, replay, VARIANT_IDS, variantSchema,
  type Prototype, type TaskClick, type Variant, type VariantId,
} from '@/lib/research/tasks';
import type { Look } from '@/lib/research/settings';
import { MAX_RULES, RULE_ACTIONS, RULE_OPS, ruleProblem } from '@/lib/research/logic';
import { prototypeUrl } from '@/lib/prototype-url';

export const BLOCK_TYPES = [
  'welcome', 'context', 'open_question', 'opinion_scale', 'prototype', 'thank_you',
  'multiple_choice', 'yes_no', 'simple_input', 'legal', 'ranking', 'matrix',
  'first_click', 'five_second', 'tree_test', 'card_sort', 'variant_comparison',
] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export const BLOCK_LABELS: Record<BlockType, string> = {
  welcome: 'Bienvenida', context: 'Contexto', open_question: 'Pregunta abierta',
  opinion_scale: 'Escala de opinión', prototype: 'Tarea de prototipo', thank_you: 'Agradecimiento',
  multiple_choice: 'Selección múltiple', yes_no: 'Sí o no', simple_input: 'Respuesta corta',
  legal: 'Consentimiento legal', ranking: 'Ranking', matrix: 'Matriz',
  first_click: 'Primer clic', five_second: 'Test de 5 segundos', tree_test: 'Tree test', card_sort: 'Card sort',
  variant_comparison: 'Comparación A/B',
};
export const ADDABLE_TYPES: BlockType[] = [
  'context', 'multiple_choice', 'yes_no', 'open_question', 'simple_input', 'opinion_scale',
  'ranking', 'matrix', 'legal', 'first_click', 'five_second', 'tree_test', 'card_sort', 'prototype', 'variant_comparison',
];
export const MAX_BLOCKS = 50;
export const MAX_ANSWER_TEXT = 20000;
export const MAX_SHORT_TEXT = 500;
export const MAX_OPTIONS = 30;
export const INPUT_TYPES = ['text', 'email', 'number'] as const;
export type InputType = (typeof INPUT_TYPES)[number];
export const SORT_TYPES = ['closed', 'open', 'hybrid'] as const;
export type SortType = (typeof SORT_TYPES)[number];
export const MAX_ZONES = 10;
export const MAX_NODES = 200;
export const MAX_CARDS = 60;
export const MAX_CATEGORIES = 20;
export const MAX_GROUPS = 40;
export const MAX_GROUP_NAME = 100;
export const MAX_PATH = 500;
export { IMAGE_NAME };

const optionSchema = z.object({ id: z.uuid(), label: z.string().max(500), other: z.boolean().optional() }).strict();
export type Option = z.infer<typeof optionSchema>;

const unit = z.number().min(0).max(1);
// Zones are fractions of the image, so they hold at any display size.
const zoneSchema = z.object({ id: z.uuid(), label: z.string().max(100), x: unit, y: unit, w: unit, h: unit }).strict();
export type Zone = z.infer<typeof zoneSchema>;
const nodeSchema = z.object({ id: z.uuid(), label: z.string().max(200), parent: z.uuid().optional(), correct: z.boolean().optional() }).strict();
export type TreeNode = z.infer<typeof nodeSchema>;

const ruleSchema = z.object({
  op: z.enum(RULE_OPS),
  value: z.union([z.string().max(MAX_SHORT_TEXT), z.number(), z.boolean()]).optional(),
  row: z.uuid().optional(),
  action: z.enum(RULE_ACTIONS),
  target: z.uuid().optional(),
}).strict();

// Drafts may be incomplete, so this only fixes the shape; validateBlocks() decides what can be published.
export const blockSchema = z.object({
  id: z.uuid(),
  type: z.enum(BLOCK_TYPES),
  title: z.string().max(500),
  description: z.string().max(5000),
  required: z.boolean(),
  config: z.object({
    min: z.number().int().min(0).max(10).optional(),
    max: z.number().int().min(0).max(10).optional(),
    minLabel: z.string().max(100).optional(),
    maxLabel: z.string().max(100).optional(),
    // prototype: an external URL, a Tread study or its own screens.
    ...prototypeFields,
    projectId: z.uuid().optional(),
    variants: z.array(variantSchema).max(VARIANT_IDS.length).optional(),
    // Answer options of multiple_choice and ranking; columns of matrix.
    options: z.array(optionSchema).max(MAX_OPTIONS).optional(),
    rows: z.array(optionSchema).max(MAX_OPTIONS).optional(),
    multiple: z.boolean().optional(),
    randomize: z.boolean().optional(),
    maxChoices: z.number().int().min(1).max(MAX_OPTIONS).optional(),
    inputType: z.enum(INPUT_TYPES).optional(),
    placeholder: z.string().max(200).optional(),
    image: z.string().regex(IMAGE_NAME).optional(),
    imageAlt: z.string().max(500).optional(),
    zones: z.array(zoneSchema).max(MAX_ZONES).optional(),
    seconds: z.number().int().min(1).max(60).optional(),
    question: z.string().max(500).optional(),
    nodes: z.array(nodeSchema).max(MAX_NODES).optional(),
    cards: z.array(optionSchema).max(MAX_CARDS).optional(),
    categories: z.array(optionSchema).max(MAX_CATEGORIES).optional(),
    sort: z.enum(SORT_TYPES).optional(),
  }).strict(),
  rules: z.array(ruleSchema).max(MAX_RULES).optional(),
}).strict();
export type Block = z.infer<typeof blockSchema>;

export const blocksSchema = z.array(blockSchema).max(MAX_BLOCKS)
  .refine((blocks) => new Set(blocks.map((b) => b.id)).size === blocks.length, 'duplicate_block_id');

export const isFixed = (type: BlockType) => type === 'welcome' || type === 'thank_you';
/** Blocks that a participant answers; welcome and thank_you are only screens. */
export const answerableBlocks = <T extends { type: BlockType }>(blocks: T[]) => blocks.filter((b) => !isFixed(b.type));

export const newOption = (label = ''): Option => ({ id: globalThis.crypto.randomUUID(), label });
export const newNode = (parent?: string): TreeNode => ({ id: globalThis.crypto.randomUUID(), label: '', ...(parent ? { parent } : {}) });

function defaultConfig(type: BlockType): Block['config'] {
  if (type === 'opinion_scale') return { min: 1, max: 5 };
  if (type === 'simple_input') return { inputType: 'text' };
  if (type === 'multiple_choice' || type === 'ranking') return { options: [newOption(), newOption()] };
  if (type === 'matrix') return { rows: [newOption()], options: [newOption(), newOption(), newOption()] };
  if (type === 'first_click') return { zones: [] };
  if (type === 'five_second') return { seconds: 5, question: '¿Qué recuerdas de la imagen?' };
  if (type === 'tree_test') return { nodes: [newNode(), newNode()] };
  if (type === 'variant_comparison') return { variants: VARIANT_IDS.map((id) => ({ id })) };
  if (type === 'card_sort') return { sort: 'closed', randomize: true, cards: [newOption(), newOption(), newOption()], categories: [newOption(), newOption()] };
  return {};
}

export function newBlock(type: BlockType, title = '', id: string = globalThis.crypto.randomUUID()): Block {
  return { id, type, title, description: '', required: true, config: defaultConfig(type) };
}

export const TEMPLATES = {
  blank: { name: 'En blanco', blocks: [] },
  survey: {
    name: 'Encuesta breve',
    blocks: [['open_question', '¿Qué mejorarías?'], ['opinion_scale', '¿Qué tan fácil fue?']],
  },
  usability: {
    name: 'Test de usabilidad básico',
    blocks: [['context', 'Explora el prototipo'], ['prototype', 'Completa la tarea'], ['open_question', 'Cuéntanos tu experiencia']],
  },
} as const satisfies Record<string, { name: string; blocks: readonly (readonly [BlockType, string])[] }>;
export type TemplateId = keyof typeof TEMPLATES;

export function templateBlocks(template: TemplateId): Block[] {
  return [
    newBlock('welcome', 'Bienvenida'),
    ...TEMPLATES[template].blocks.map(([type, title]) => newBlock(type, title)),
    newBlock('thank_you', 'Gracias'),
  ];
}

/** The prototype address rule shared with projects (lib/prototype-url.ts). */
export function isHttpUrl(value: string) {
  return prototypeUrl(value) !== null;
}

export const isTask = (type: BlockType) => type === 'prototype' || type === 'variant_comparison';

/** The block as one participant runs it: an A/B block becomes the variant they were given. */
export function variantBlock(block: Block, variant: VariantId | undefined): Block {
  if (block.type !== 'variant_comparison') return block;
  const { id: _id, ...config } = block.config.variants?.find((item) => item.id === variant) ?? { id: variant };
  return { ...block, config };
}

/** Every uploaded image a block shows. */
export function blockImages({ config }: Block): string[] {
  const screens = [config, ...(config.variants ?? [])].flatMap((source: Prototype) => source.screens ?? []);
  return [...(config.image ? [config.image] : []), ...screens.map((screen) => screen.image)];
}

/** What is missing in one prototype source, external or made of screens. */
function sourceProblems(source: Prototype & { projectId?: string }): string[] {
  if (source.screens) return prototypeProblems(source);
  if (source.projectId || isHttpUrl(source.url ?? '')) return [];
  return ['Ingresa la URL del prototipo (http o https) o sube sus pantallas.'];
}

export type BlockError = { blockId: string | null; message: string };

export function validateBlocks(blocks: Block[]): BlockError[] {
  const errors: BlockError[] = [];
  const count = (type: BlockType) => blocks.filter((b) => b.type === type).length;
  if (blocks[0]?.type !== 'welcome' || blocks.at(-1)?.type !== 'thank_you' || count('welcome') !== 1 || count('thank_you') !== 1) {
    errors.push({ blockId: null, message: 'El estudio necesita una bienvenida al inicio y un agradecimiento al final.' });
  }
  for (const block of blocks) {
    const error = (message: string) => errors.push({ blockId: block.id, message });
    if (!block.title.trim()) error('Agrega un título para este bloque.');
    if (block.type === 'opinion_scale') {
      const { min, max } = block.config;
      if (min === undefined || max === undefined || min >= max) error('Define una escala entera entre 0 y 10, con mínimo menor que máximo.');
    }
    if (block.type === 'prototype') sourceProblems(block.config).forEach(error);
    if (block.type === 'variant_comparison') {
      for (const id of VARIANT_IDS) {
        const variant: Variant | undefined = block.config.variants?.find((item) => item.id === id);
        for (const problem of sourceProblems(variant ?? {})) error(`Variante ${id}: ${problem}`);
      }
    }
    const { options = [], rows = [], multiple, maxChoices } = block.config;
    const incomplete = (list: Option[], minimum: number) => list.length < minimum || list.some((item) => !item.label.trim());
    if (block.type === 'multiple_choice') {
      if (incomplete(options, 2)) error('Agrega al menos 2 opciones con texto.');
      if (options.filter((option) => option.other).length > 1) error('Solo puede haber una opción Otro.');
      if (multiple && maxChoices !== undefined && maxChoices > options.length) error('El máximo no puede superar el número de opciones.');
    }
    if (block.type === 'ranking' && (incomplete(options, 2) || options.some((option) => option.other))) {
      error('Agrega al menos 2 opciones con texto.');
    }
    if (block.type === 'matrix') {
      if (incomplete(rows, 1)) error('Agrega al menos una fila, todas con texto.');
      if (incomplete(options, 2) || options.some((option) => option.other)) error('Agrega al menos 2 columnas con texto.');
    }
    const { image, zones = [], question, nodes = [], cards = [], categories = [], sort } = block.config;
    if ((block.type === 'first_click' || block.type === 'five_second') && !image) error('Sube una imagen.');
    if (block.type === 'first_click') {
      if (!zones.length) error('Marca al menos una zona correcta sobre la imagen.');
      // A tolerance, because x + w of a zone drawn to the edge is not exactly 1 in binary.
      if (zones.some((zone) => zone.w <= 0 || zone.h <= 0 || zone.x + zone.w > 1.0001 || zone.y + zone.h > 1.0001)) {
        error('Las zonas deben tener tamaño y quedar dentro de la imagen.');
      }
    }
    if (block.type === 'five_second' && !question?.trim()) error('Escribe la pregunta que aparece después de la imagen.');
    if (block.type === 'tree_test') {
      if (incomplete(nodes, 2)) error('El árbol necesita al menos 2 opciones, todas con texto.');
      if (!nodes.some((node) => node.correct)) error('Marca al menos una respuesta correcta en el árbol.');
      if (!isTree(nodes)) error('El árbol tiene opciones sin una rama válida.');
    }
    if (block.type === 'card_sort') {
      if (incomplete(cards, 2)) error('Agrega al menos 2 tarjetas con texto.');
      const needed = sort === 'open' ? 0 : sort === 'hybrid' ? 1 : 2;
      if (needed && incomplete(categories, needed)) error(`Agrega al menos ${needed === 1 ? '1 categoría' : '2 categorías'} con texto.`);
      if (needed && new Set(categories.map((item) => item.label.trim().toLocaleLowerCase('es'))).size !== categories.length) {
        error('No repitas nombres de categorías.');
      }
    }
    (isFixed(block.type) ? [] : block.rules ?? []).forEach((rule, index) => {
      const problem = ruleProblem(blocks, block, rule);
      if (problem) error(`Regla ${index + 1}: ${problem}.`);
    });
  }
  return errors;
}

/** Every node has a known parent and reaches a root: no orphans, no loops, no repeated ids. */
function isTree(nodes: TreeNode[]) {
  const parents = new Map(nodes.map((node) => [node.id, node.parent]));
  return parents.size === nodes.length && nodes.every((node) => {
    let parent = node.parent;
    for (let depth = 0; parent !== undefined; depth += 1) {
      if (depth > nodes.length || !parents.has(parent)) return false;
      parent = parents.get(parent);
    }
    return true;
  });
}

export type AnswerStatus = 'completed' | 'skipped';
/** A pile of cards: one of the study's categories (`id`) or one the participant named. */
export type CardGroup = { id?: string; name?: string; cards: string[] };
export type AnswerValue = {
  text?: string; value?: number; confirmed?: boolean;
  choices?: string[]; other?: string; answer?: boolean; accepted?: boolean;
  order?: string[]; rows?: Record<string, string>;
  // first_click: position as a fraction of the image and milliseconds since it appeared.
  x?: number; y?: number; ms?: number;
  seen?: boolean;
  node?: string; path?: string[];
  groups?: CardGroup[];
  // prototype with screens and A/B: what was clicked, and whether the person gave up.
  clicks?: TaskClick[];
  gaveUp?: boolean;
  /** Set by the server from its own assignment. */
  variant?: VariantId;
};

const NUMBER = /^-?\d{1,15}([.,]\d{1,10})?$/;
const unique = (list: unknown[]) => new Set(list).size === list.length;

/** Returns the value to store, or null when the answer is not acceptable for this block. */
export function checkAnswer(block: Block, status: AnswerStatus, value: unknown): { value: AnswerValue | null } | null {
  if (isFixed(block.type)) return null;
  if (status === 'skipped') return block.required ? null : { value: null };
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const empty = block.required ? null : { value: null };
  const { options = [], rows = [], multiple, maxChoices, inputType } = block.config;
  const optionIds = new Set(options.map((option) => option.id));
  switch (block.type) {
    case 'context':
      return { value: null };
    case 'open_question': {
      const text = input.text ?? '';
      if (typeof text !== 'string' || text.length > MAX_ANSWER_TEXT || text.includes('\u0000')) return null;
      if (block.required && !text.trim()) return null;
      return { value: { text } };
    }
    case 'opinion_scale': {
      const answer = input.value;
      if (answer === undefined || answer === null) return empty;
      if (typeof answer !== 'number' || !Number.isInteger(answer) || answer < block.config.min! || answer > block.config.max!) return null;
      return { value: { value: answer } };
    }
    case 'multiple_choice': {
      const choices = input.choices ?? [];
      if (!Array.isArray(choices) || !unique(choices) || !choices.every((id) => optionIds.has(id))) return null;
      if (choices.length > (multiple ? maxChoices ?? options.length : 1)) return null;
      if (!choices.length) return block.required ? null : { value: { choices: [] } };
      if (!options.some((option) => option.other && choices.includes(option.id))) return { value: { choices } };
      const other = typeof input.other === 'string' ? input.other.trim() : '';
      if (!other || other.length > MAX_SHORT_TEXT || other.includes('\u0000')) return null;
      return { value: { choices, other } };
    }
    case 'yes_no':
      if (input.answer === undefined || input.answer === null) return empty;
      return typeof input.answer === 'boolean' ? { value: { answer: input.answer } } : null;
    case 'legal':
      if (input.accepted === true) return { value: { accepted: true } };
      return block.required ? null : { value: { accepted: false } };
    case 'simple_input': {
      const raw = input.text ?? '';
      if (typeof raw !== 'string' || raw.length > MAX_SHORT_TEXT || raw.includes('\u0000')) return null;
      const text = raw.trim();
      if (!text) return block.required ? null : { value: { text: '' } };
      if (inputType === 'email') return z.email().safeParse(text).success ? { value: { text } } : null;
      if (inputType === 'number') return NUMBER.test(text) ? { value: { text: text.replace(',', '.') } } : null;
      return { value: { text } };
    }
    case 'ranking': {
      const order = input.order;
      if (order === undefined || order === null) return empty;
      if (!Array.isArray(order) || order.length !== options.length || !unique(order) || !order.every((id) => optionIds.has(id))) return null;
      return { value: { order } };
    }
    case 'matrix': {
      const picked = input.rows ?? {};
      if (typeof picked !== 'object' || picked === null || Array.isArray(picked)) return null;
      const entries = Object.entries(picked);
      const rowIds = new Set(rows.map((row) => row.id));
      if (!entries.every(([row, column]) => rowIds.has(row) && optionIds.has(column as string))) return null;
      if (block.required && entries.length !== rows.length) return null;
      return { value: { rows: Object.fromEntries(entries) as Record<string, string> } };
    }
    case 'first_click': {
      const { x, y, ms } = input;
      if (x === undefined || x === null) return empty;
      const inside = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1;
      if (!inside(x) || !inside(y) || typeof ms !== 'number' || !Number.isInteger(ms) || ms < 0 || ms > 86_400_000) return null;
      return { value: { x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000, ms } };
    }
    case 'five_second': {
      // Without having seen the image there is nothing to answer about.
      if (input.seen !== true) return empty;
      const text = input.text ?? '';
      if (typeof text !== 'string' || text.length > MAX_ANSWER_TEXT || text.includes('\u0000')) return null;
      if (block.required && !text.trim()) return null;
      return { value: { seen: true, text } };
    }
    case 'tree_test': {
      const { node, path } = input;
      if (node === undefined || node === null) return empty;
      if (!Array.isArray(path) || !path.length || path.length > MAX_PATH || path.at(-1) !== node) return null;
      const parents = new Map((block.config.nodes ?? []).map((item) => [item.id, item.parent]));
      // Each step opens a child, goes back to the parent or moves between top-level options.
      const walkable = path.every((id, index) => {
        if (!parents.has(id)) return false;
        const previous = path[index - 1] as string;
        if (index === 0) return parents.get(id) === undefined;
        return parents.get(id) === previous || parents.get(previous) === id
          || (parents.get(id) === undefined && parents.get(previous) === undefined);
      });
      return walkable ? { value: { node: node as string, path: path as string[] } } : null;
    }
    case 'card_sort': {
      const groups = checkGroups(block, input.groups ?? []);
      if (!groups) return null;
      const placed = groups.reduce((total, group) => total + group.cards.length, 0);
      if (!placed) return empty;
      if (block.required && placed !== (block.config.cards ?? []).length) return null;
      return { value: { groups } };
    }
    default: {
      // prototype, and variant_comparison already turned into the assigned variant.
      if (!block.config.screens) {
        if (input.confirmed !== true) return empty;
        return { value: { confirmed: true } };
      }
      const clicks = clicksSchema.safeParse(input.clicks ?? []);
      if (!clicks.success || !replay(block.config, clicks.data)) return null;
      return { value: { clicks: clicks.data, ...(input.gaveUp === true ? { gaveUp: true } : {}) } };
    }
  }
}

/** The groups without the empty ones, or null when any of them is not acceptable. */
function checkGroups(block: Block, input: unknown): CardGroup[] | null {
  const { cards = [], categories = [], sort = 'closed' } = block.config;
  if (!Array.isArray(input) || input.length > MAX_GROUPS) return null;
  const left = new Set(cards.map((card) => card.id));
  const ids = new Set(sort === 'open' ? [] : categories.map((category) => category.id));
  const names = new Set((sort === 'open' ? [] : categories).map((category) => category.label.trim().toLocaleLowerCase('es')));
  const result: CardGroup[] = [];
  for (const group of input) {
    if (!group || typeof group !== 'object' || !Array.isArray(group.cards)) return null;
    // Each card at most once: it is removed from the set as it is used.
    if (!group.cards.every((card: unknown) => left.delete(card as string))) return null;
    if (!group.cards.length) continue;
    if (group.id !== undefined) {
      if (group.name !== undefined || !ids.delete(group.id)) return null;
      result.push({ id: group.id, cards: group.cards });
    } else {
      const name = typeof group.name === 'string' ? group.name.trim() : '';
      const key = name.toLocaleLowerCase('es');
      if (sort === 'closed' || !name || name.length > MAX_GROUP_NAME || name.includes('\u0000') || names.has(key)) return null;
      names.add(key);
      result.push({ name, cards: group.cards });
    }
  }
  return result;
}

/** The published snapshot: no internal references. Rules stay, the server needs them. */
export function publicBlocks(blocks: Block[]): Block[] {
  return blocks.map(({ config: { projectId: _projectId, ...config }, ...block }) => ({ ...block, config }));
}

/** What a participant receives. Rules never leave the server: they would reveal who gets screened out. */
export function participantStudy({ title, blocks }: PublicStudy): PublicStudy {
  return {
    title,
    // Nor do the correct answers.
    // Nor the goal of a task, nor the other variant: each one is handed out by the server.
    blocks: blocks.map(({ rules: _rules, config: { zones: _zones, nodes, variants: _variants, ...config }, ...block }) => ({
      ...block,
      config: participantPrototype({ ...config, ...(nodes ? { nodes: nodes.map(({ correct: _correct, ...node }) => node) } : {}) }),
    })),
    ...(blocks.some((block) => block.rules?.length) ? { branching: true } : {}),
  };
}

export type PublicStudy = { title: string; blocks: Block[]; branching?: boolean; look?: Look };
export type StudyStatus = 'draft' | 'live' | 'stopped';
