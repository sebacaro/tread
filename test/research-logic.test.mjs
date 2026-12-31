import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const results = loadTs('../lib/research/results.ts', { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic }, globals);

function make(type, config = {}, extra = {}) {
  const block = blocks.newBlock(type, type);
  return { ...block, ...extra, config: { ...block.config, ...config } };
}
const options = (...labels) => labels.map((label) => ({ id: crypto.randomUUID(), label }));
const done = (value) => ({ status: 'completed', value });
const check = (block, value) => {
  const result = blocks.checkAnswer(block, 'completed', value);
  return result && plain(result.value);
};

test('multiple choice accepts only its options, within the limit, with text for Otro', () => {
  const [a, b, c] = options('A', 'B', 'C');
  const other = { ...options('Otro')[0], other: true };
  const single = make('multiple_choice', { options: [a, b, other] });
  assert.deepEqual(check(single, { choices: [a.id] }), { choices: [a.id] });
  for (const value of [{}, { choices: [] }, { choices: [a.id, b.id] }, { choices: [c.id] }, { choices: 'x' }, { choices: [other.id] }, { choices: [other.id], other: '  ' }]) {
    assert.equal(check(single, value), null, JSON.stringify(value));
  }
  assert.deepEqual(check(single, { choices: [other.id], other: ' algo ' }), { choices: [other.id], other: 'algo' });
  // Text typed for Otro is dropped when Otro is not chosen.
  assert.deepEqual(check(single, { choices: [a.id], other: 'x' }), { choices: [a.id] });
  const multi = make('multiple_choice', { options: [a, b, c], multiple: true, maxChoices: 2 });
  assert.deepEqual(check(multi, { choices: [a.id, c.id] }), { choices: [a.id, c.id] });
  assert.equal(check(multi, { choices: [a.id, b.id, c.id] }), null);
  assert.equal(check(multi, { choices: [a.id, a.id] }), null);
  assert.deepEqual(check({ ...multi, required: false }, {}), { choices: [] });
});

test('yes/no, short input, legal, ranking and matrix reject what does not fit', () => {
  const yes = make('yes_no');
  assert.deepEqual(check(yes, { answer: false }), { answer: false });
  assert.equal(check(yes, { answer: 'no' }), null);
  assert.equal(check(yes, {}), null);

  const email = make('simple_input', { inputType: 'email' });
  assert.deepEqual(check(email, { text: ' a@example.test ' }), { text: 'a@example.test' });
  for (const text of ['a@', 'sin arroba', '', 'a\u0000@example.test']) assert.equal(check(email, { text }), null, text);
  const number = make('simple_input', { inputType: 'number' });
  assert.deepEqual(check(number, { text: '3,5' }), { text: '3.5' });
  for (const text of ['tres', '1e9', 'Infinity', '1.000,5']) assert.equal(check(number, { text }), null, text);
  assert.equal(check(make('simple_input'), { text: 'a'.repeat(501) }), null);
  assert.deepEqual(check({ ...email, required: false }, { text: '' }), { text: '' });

  const legal = make('legal');
  assert.deepEqual(check(legal, { accepted: true }), { accepted: true });
  assert.equal(check(legal, { accepted: false }), null);
  assert.deepEqual(check({ ...legal, required: false }, {}), { accepted: false });

  const ranking = make('ranking', { options: options('A', 'B') });
  const [a, b] = ranking.config.options.map((o) => o.id);
  assert.deepEqual(check(ranking, { order: [b, a] }), { order: [b, a] });
  for (const order of [[a], [a, a], [a, crypto.randomUUID()], 'ab']) assert.equal(check(ranking, { order }), null);

  const matrix = make('matrix', { rows: options('F1', 'F2'), options: options('Sí', 'No') });
  const [r1, r2] = matrix.config.rows.map((o) => o.id);
  const [c1] = matrix.config.options.map((o) => o.id);
  assert.deepEqual(check(matrix, { rows: { [r1]: c1, [r2]: c1 } }), { rows: { [r1]: c1, [r2]: c1 } });
  for (const rows of [{ [r1]: c1 }, { [r1]: c1, [r2]: r1 }, { [r1]: c1, [c1]: c1 }, [c1]]) assert.equal(check(matrix, { rows }), null);
  assert.deepEqual(check({ ...matrix, required: false }, { rows: { [r1]: c1 } }), { rows: { [r1]: c1 } });
});

function flow() {
  const start = make('welcome');
  const age = make('yes_no');
  const extra = make('open_question');
  const role = make('multiple_choice', { options: options('Diseño', 'Otra') });
  const score = make('opinion_scale', {}, { required: false });
  const end = make('thank_you');
  age.rules = [{ op: 'is', value: false, action: 'screen_out' }];
  extra.rules = [{ op: 'always', action: 'goto', target: score.id }];
  role.rules = [{ op: 'is', value: role.config.options[0].id, action: 'goto', target: end.id }];
  score.rules = [{ op: 'lte', value: 2, action: 'end' }];
  return { list: [start, age, extra, role, score, end], age, extra, role, score, end };
}
const walk = (list, entries) => {
  const result = logic.route(list, new Map(entries));
  return [result.next?.title ?? null, result.outcome];
};

test('the route follows go to, end and screen out, and skipped answers match nothing', () => {
  const { list, age, extra, role, score } = flow();
  assert.deepEqual(walk(list, []), ['yes_no', null]);
  assert.deepEqual(walk(list, [[age.id, done({ answer: false })]]), [null, 'screened_out']);
  const yes = [age.id, done({ answer: true })];
  // 'always' jumps over the multiple choice; an answer to it authorizes nothing.
  assert.deepEqual(walk(list, [yes, [extra.id, done({ text: 'x' })]]), ['opinion_scale', null]);
  assert.deepEqual(walk(list, [yes, [role.id, done({ choices: [role.config.options[0].id] })]]), ['open_question', null]);
  assert.deepEqual(walk(list, [yes, [extra.id, done({ text: 'x' })], [score.id, done({ value: 1 })]]), [null, 'completed']);
  assert.equal(logic.matches(score, score.rules[0], { status: 'skipped', value: null }), false);
  assert.equal(logic.matches(age, age.rules[0], done({})), false);
});

test('conditions of each question type', () => {
  const [a, b] = options('A', 'B');
  const hit = (block, rule, value) => logic.matches(block, { action: 'end', ...rule }, done(value));
  assert.equal(hit(make('multiple_choice', { options: [a, b] }), { op: 'is_not', value: a.id }, { choices: [b.id] }), true);
  assert.equal(hit(make('multiple_choice', { options: [a, b] }), { op: 'is_not', value: a.id }, { choices: [] }), false);
  assert.equal(hit(make('ranking', { options: [a, b] }), { op: 'first', value: b.id }, { order: [b.id, a.id] }), true);
  assert.equal(hit(make('matrix'), { op: 'is', row: a.id, value: b.id }, { rows: { [a.id]: b.id } }), true);
  assert.equal(hit(make('legal'), { op: 'is', value: false }, { accepted: false }), true);
  assert.equal(hit(make('simple_input', { inputType: 'number' }), { op: 'gte', value: 18 }, { text: '17' }), false);
  assert.equal(hit(make('simple_input'), { op: 'contains', value: 'ÑU' }, { text: 'un ñu' }), true);
});

test('publishing rejects incomplete options and rules that cannot run', () => {
  const messages = (list) => blocks.validateBlocks(list).map((error) => error.message);
  const { list, age, extra, role } = flow();
  role.config.options[1].label = 'Otra';
  assert.deepEqual(plain(messages(list)), []);
  assert.equal(blocks.blocksSchema.safeParse(list).success, true);
  assert.equal(messages([list[0], make('matrix'), make('multiple_choice'), make('ranking'), list.at(-1)]).length, 4);
  // Backwards, missing option, missing target and a condition of another type.
  extra.rules = [{ op: 'always', action: 'goto', target: age.id }];
  role.rules = [{ op: 'is', value: crypto.randomUUID(), action: 'end' }];
  age.rules = [{ op: 'gte', value: 1, action: 'goto' }];
  const found = messages(list);
  assert.equal(found.length, 3, found.join('|'));
  assert.match(found.join(), /después de este bloque/);
});

test('the participant snapshot carries no rules, only that the study branches', () => {
  const { list } = flow();
  const study = blocks.participantStudy({ title: 't', blocks: list });
  assert.equal(study.branching, true);
  assert.equal(JSON.stringify(study).includes('screen_out'), false);
  assert.equal(blocks.participantStudy({ title: 't', blocks: blocks.templateBlocks('survey') }).branching, undefined);
});

test('results derive the outcome, mark blocks left out and keep labels of the version seen', () => {
  const { list, age, extra, role, score } = flow();
  role.rules = [];
  const at = new Date(Date.UTC(2026, 0, 1));
  const session = (id) => ({ id, version: 1, status: 'completed', isTest: false, userAgent: null, viewportW: 390, viewportH: 800, consentedAt: at, startedAt: at, finishedAt: at });
  const response = (sessionId, block, value) => ({ sessionId, blockId: block.id, status: 'completed', value, durationMs: 1, createdAt: at });
  const newer = list.map((block) => block.id === role.id ? { ...role, config: { ...role.config, options: [role.config.options[0]] } } : block);
  const data = {
    versions: [{ version: 1, snapshot: { title: 't', blocks: list } }, { version: 2, snapshot: { title: 't', blocks: newer } }],
    sessions: [session('a'), session('b')],
    responses: [
      response('a', age, { answer: false }),
      response('b', age, { answer: true }), response('b', extra, { text: 'hola' }), response('b', score, { value: 4 }),
    ],
  };
  const summary = results.summarize(data, false);
  assert.deepEqual([summary.started, summary.completed, summary.screenedOut, summary.completionRate], [2, 1, 1, 0.5]);
  assert.deepEqual(plain(summary.blocks[0].counts), [{ label: 'Sí', count: 1 }, { label: 'No', count: 1 }]);
  // The removed option survives the newer version.
  assert.deepEqual(plain(summary.blocks.find((b) => b.block.id === role.id).counts.map((c) => c.label)), ['Diseño', 'Otra']);
  const csv = results.exportCsv(data, false);
  assert.match(csv, /"descartada"/);
  assert.match(csv, /"No mostrada"/);
  assert.deepEqual(plain(results.exportRaw({ id: 's', title: 't' }, data, false).sessions.map((s) => s.outcome)), ['screened_out', 'completed']);
});

test('answer text, ranking and matrix aggregates use labels', () => {
  const ranking = make('ranking', { options: options('A', 'B') });
  const matrix = make('matrix', { rows: options('Precio'), options: options('Bajo', 'Alto') });
  const [a, b] = ranking.config.options.map((o) => o.id);
  const row = matrix.config.rows[0].id;
  const column = matrix.config.options[1].id;
  const at = new Date(0);
  const data = {
    versions: [{ version: 1, snapshot: { title: 't', blocks: [make('welcome'), ranking, matrix, make('thank_you')] } }],
    sessions: [{ id: 'a', version: 1, status: 'in_progress', isTest: false, viewportW: null, startedAt: at, finishedAt: null }],
    responses: [
      { sessionId: 'a', blockId: ranking.id, status: 'completed', value: { order: [b, a] }, durationMs: null, createdAt: at },
      { sessionId: 'a', blockId: matrix.id, status: 'completed', value: { rows: { [row]: column } }, durationMs: null, createdAt: at },
    ],
  };
  const summary = results.summarize(data, false);
  assert.deepEqual(plain(summary.blocks[0].ranking.map((item) => [item.label, item.meanRank, item.first])), [['B', 1, 1], ['A', 2, 0]]);
  assert.deepEqual(plain(summary.blocks[1].matrix[0].cells.map((cell) => cell.count)), [0, 1]);
  assert.equal(results.answerText(ranking, data.responses[0]), '1. B; 2. A');
  assert.equal(results.answerText(matrix, data.responses[1]), 'Precio: Alto');
});
