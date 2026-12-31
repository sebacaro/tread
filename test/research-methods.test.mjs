import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const results = loadTs('../lib/research/results.ts', { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic }, globals);

const IMAGE = '1700000000000-11111111-1111-4111-8111-111111111111.png';
const make = (type, config = {}, extra = {}) => {
  const block = blocks.newBlock(type, type);
  return { ...block, ...extra, config: { ...block.config, ...config } };
};
const options = (...labels) => labels.map((label) => blocks.newOption(label));
const check = (block, value) => {
  const result = blocks.checkAnswer(block, 'completed', value);
  return result && plain(result.value);
};
const zone = { id: crypto.randomUUID(), label: 'Comprar', x: 0.2, y: 0.2, w: 0.2, h: 0.2 };

// Ropa > (Zapatos*, Camisas), Ayuda
const [root, shoes, shirts, help] = [1, 2, 3, 4].map(() => crypto.randomUUID());
const nodes = [
  { id: root, label: 'Ropa' }, { id: shoes, label: 'Zapatos', parent: root, correct: true },
  { id: shirts, label: 'Camisas', parent: root }, { id: help, label: 'Ayuda' },
];

test('publishing needs an image, a zone, a question, a correct node and labelled cards', () => {
  const problems = (block) => plain(blocks.validateBlocks([make('welcome'), block, make('thank_you')])).map((error) => error.message).join(' ');
  assert.match(problems(make('first_click')), /imagen.*zona/);
  assert.match(problems(make('first_click', { image: IMAGE, zones: [{ ...zone, x: 0.9 }] })), /dentro de la imagen/);
  assert.equal(problems(make('first_click', { image: IMAGE, zones: [{ ...zone, x: 0.8, w: 0.2 }] })), '');
  assert.match(problems(make('five_second', { image: IMAGE, question: ' ' })), /pregunta/);
  assert.match(problems(make('tree_test', { nodes: nodes.map(({ correct: _, ...node }) => node) })), /correcta/);
  assert.match(problems(make('tree_test', { nodes: [{ id: root, label: 'a', parent: shoes }, { id: shoes, label: 'b', parent: root, correct: true }] })), /rama válida/);
  assert.equal(problems(make('tree_test', { nodes })), '');
  assert.match(problems(make('card_sort')), /tarjetas.*categorías/);
  assert.equal(problems(make('card_sort', { sort: 'open', cards: options('a', 'b') })), '');
  assert.equal(problems(make('card_sort', { sort: 'hybrid', cards: options('a', 'b'), categories: options('x') })), '');
  assert.match(problems(make('card_sort', { cards: options('a', 'b'), categories: options('x', 'X') })), /No repitas/);
  // The image name is the only thing that can be referenced.
  assert.equal(blocks.blockSchema.safeParse(make('first_click', { image: 'https://evil.example/x.png' })).success, false);
  assert.equal(blocks.blockSchema.safeParse(make('first_click', { image: '../secret.svg' })).success, false);
});

test('participants never receive zones or correct nodes', () => {
  const study = blocks.participantStudy({ title: 't', blocks: [make('first_click', { image: IMAGE, zones: [zone] }), make('tree_test', { nodes })] });
  assert.equal(study.blocks[0].config.zones, undefined);
  assert.equal(study.blocks[0].config.image, IMAGE);
  assert.equal(JSON.stringify(study).includes('correct'), false);
});

test('first click and five second answers', () => {
  const click = make('first_click');
  assert.deepEqual(check(click, { x: 0.123456, y: 1, ms: 10 }), { x: 0.1235, y: 1, ms: 10 });
  for (const value of [{}, { x: 1.2, y: 0, ms: 1 }, { x: 0, y: 0 }, { x: 0, y: 0, ms: -1 }, { x: '0', y: 0, ms: 1 }]) assert.equal(check(click, value), null);
  assert.equal(check({ ...click, required: false }, {}), null);
  const five = make('five_second');
  assert.equal(check(five, { text: 'a' }), null);
  assert.equal(check(five, { seen: true, text: ' ' }), null);
  assert.deepEqual(check(five, { seen: true, text: 'a' }), { seen: true, text: 'a' });
});

test('a tree path must be walkable and end on the answer', () => {
  const tree = make('tree_test', { nodes });
  assert.ok(check(tree, { node: shoes, path: [root, shoes] }));
  assert.ok(check(tree, { node: shoes, path: [help, root, shirts, root, shoes] }));
  for (const value of [
    { node: shoes, path: [shoes] }, { node: shoes, path: [root, shirts, shoes] }, { node: shirts, path: [root, shoes] },
    { node: shoes, path: [] }, { node: 'x', path: ['x'] },
  ]) assert.equal(check(tree, value), null, JSON.stringify(value));
});

test('card sort accepts each card once, in the kind of category the study allows', () => {
  const cards = options('a', 'b');
  const [x, y] = options('Ropa', 'Ayuda');
  const block = (sort) => make('card_sort', { sort, cards, categories: [x, y] });
  const [a, b] = cards.map((card) => card.id);
  assert.ok(check(block('closed'), { groups: [{ id: x.id, cards: [a, b] }, { id: y.id, cards: [] }] }));
  assert.equal(check(block('closed'), { groups: [{ id: x.id, cards: [a] }] }), null);
  assert.equal(check(block('closed'), { groups: [{ name: 'Mía', cards: [a, b] }] }), null);
  assert.equal(check(block('closed'), { groups: [{ id: x.id, cards: [a, b] }, { id: y.id, cards: [b] }] }), null);
  assert.equal(check(block('open'), { groups: [{ id: x.id, cards: [a, b] }] }), null);
  assert.equal(check(block('open'), { groups: [{ name: ' ', cards: [a, b] }] }), null);
  assert.equal(check(block('open'), { groups: [{ name: 'Mía', cards: [a] }, { name: 'mía', cards: [b] }] }), null);
  assert.equal(check(block('hybrid'), { groups: [{ name: 'ropa', cards: [a, b] }] }), null);
  assert.deepEqual(check(block('hybrid'), { groups: [{ id: x.id, cards: [a] }, { name: ' Mía ', cards: [b] }] }),
    { groups: [{ id: x.id, cards: [a] }, { name: 'Mía', cards: [b] }] });
  // Optional blocks may be partial, but not sent as if answered when nothing was sorted.
  assert.ok(check({ ...block('closed'), required: false }, { groups: [{ id: x.id, cards: [a] }] }));
  assert.equal(check({ ...block('closed'), required: false }, {}), null);
});

test('rules read clicks, tree success, card placement and the five second text', () => {
  const holds = (block, rule, value) => logic.matches(block, { action: 'end', ...rule }, { status: 'completed', value });
  const click = make('first_click', { zones: [zone] });
  assert.equal(holds(click, { op: 'is', value: true }, { x: 0.3, y: 0.3 }), true);
  assert.equal(holds(click, { op: 'is', value: false }, { x: 0.9, y: 0.9 }), true);
  assert.equal(holds(make('tree_test', { nodes }), { op: 'is', value: true }, { node: shoes }), true);
  const card = crypto.randomUUID();
  const category = crypto.randomUUID();
  assert.equal(holds(make('card_sort'), { op: 'is', row: card, value: category }, { groups: [{ id: category, cards: [card] }] }), true);
  assert.equal(holds(make('five_second'), { op: 'contains', value: 'logo' }, { seen: true, text: 'Vi el Logo' }), true);
  // A skipped answer matches nothing but 'always'.
  assert.equal(logic.matches(click, { op: 'is', value: false, action: 'end' }, { status: 'skipped', value: null }), false);
  assert.deepEqual(plain(logic.conditionOps(make('card_sort', { sort: 'open' }))), ['always']);
});

function data(block, ...values) {
  const snapshot = { title: 't', blocks: [make('welcome'), block, make('thank_you')] };
  const sessions = values.map((_, index) => ({
    id: `s${index}`, version: 1, status: 'completed', isTest: false, userAgent: null, viewportW: 390, viewportH: 800,
    consentedAt: new Date(0), startedAt: new Date(0), finishedAt: new Date(5000),
  }));
  return {
    versions: [{ version: 1, snapshot }], sessions,
    responses: values.map((value, index) => ({ sessionId: `s${index}`, blockId: block.id, status: 'completed', value, durationMs: 1000, createdAt: new Date(0) })),
  };
}

test('tree results separate direct and indirect success and keep the route', () => {
  const block = make('tree_test', { nodes });
  const study = data(block,
    { node: shoes, path: [root, shoes] },
    { node: shoes, path: [help, root, shoes] },
    { node: help, path: [help] });
  const [{ tree }] = results.summarize(study, false).blocks;
  assert.deepEqual([tree.direct, tree.indirect, tree.failDirect, tree.failIndirect, tree.firstRight], [1, 1, 1, 0, 1]);
  assert.equal(tree.selections[0].label, 'Ropa › Zapatos');
  const csv = results.exportCsv(study, false);
  assert.match(csv, /Éxito indirecto/);
  assert.match(csv, /Ayuda → Ropa → Zapatos/);
});

test('click results are graded per version and drawn on their own image', () => {
  const block = make('first_click', { image: IMAGE, zones: [zone] });
  const study = data(block, { x: 0.3, y: 0.3, ms: 1000 }, { x: 0.9, y: 0.9, ms: 3000 });
  const newer = { ...block, config: { image: IMAGE.replace('1700', '1800'), zones: [{ ...zone, x: 0.8, y: 0.8 }] } };
  study.versions.push({ version: 2, snapshot: { title: 't', blocks: [newer] } });
  const [{ clicks }] = results.summarize(study, false).blocks;
  assert.deepEqual([clicks.correct, clicks.attempts, clicks.medianMs], [1, 2, 2000]);
  assert.deepEqual(plain(clicks.maps.map((map) => [map.image.slice(0, 4), map.points.length])), [['1800', 0], ['1700', 2]]);
});

test('card similarity counts people who placed both cards, merging names by case', () => {
  const cards = options('a', 'b', 'c');
  const [a, b, c] = cards.map((card) => card.id);
  const block = make('card_sort', { sort: 'open', cards });
  const [{ cards: result }] = results.summarize(data(block,
    { groups: [{ name: 'Uno', cards: [a, b] }, { name: 'Dos', cards: [c] }] },
    { groups: [{ name: 'uno', cards: [a] }, { name: 'Otro', cards: [b] }] }), false).blocks;
  assert.deepEqual(plain(result.similarity[0][1]), { together: 1, evaluated: 2 });
  assert.deepEqual(plain(result.similarity[0][2]), { together: 0, evaluated: 1 });
  assert.deepEqual(plain(result.named[0]), { name: 'Uno', count: 2 });
});
