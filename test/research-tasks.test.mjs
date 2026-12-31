import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const stubs = { '@/lib/research/blocks': blocks, '@/lib/research/logic': logic };
const tasks = loadTs('../lib/research/tasks.ts', {}, globals);
const taskResults = loadTs('../lib/research/task-results.ts', stubs, globals);
const results = loadTs('../lib/research/results.ts', stubs, globals);

const image = (n) => `1700000000000-11111111-1111-4111-8111-11111111111${n}.png`;
const [home, cart, pay, help] = [1, 2, 3, 4].map(() => crypto.randomUUID());
const spot = (x, target) => ({ id: crypto.randomUUID(), x, y: 0, w: 0.2, h: 0.2, ...(target ? { target } : {}) });
// Home → Carrito | Ayuda; Carrito → Pago | Home; Ayuda → Carrito
const screens = [
  { id: home, name: 'Inicio', image: image(1), hotspots: [spot(0, cart), spot(0.5, help)] },
  { id: cart, name: 'Carrito', image: image(2), hotspots: [spot(0, pay), spot(0.5, home)] },
  { id: pay, name: 'Pago', image: image(3), hotspots: [] },
  { id: help, name: 'Ayuda', image: image(4), hotspots: [spot(0, cart)] },
];
const goal = { type: 'screen', screens: [pay] };
const proto = { screens, start: home, goal };
// Left zone of a screen is x 0.1, right zone x 0.6, anything else misses.
const tap = (s, x = 0.1, t = 1000) => ({ s, x, y: 0.1, t });

test('the path follows from the clicks and cannot be claimed', () => {
  const run = tasks.replay(proto, [tap(home, 0.9), tap(home), tap(cart)]);
  assert.deepEqual(plain(run.path), [home, cart, pay]);
  assert.deepEqual(plain(run.clicks.map((click) => click.hit)), [false, true, true]);
  // A click on a screen the person never reached.
  assert.equal(tasks.replay(proto, [tap(cart)]), null);
  assert.equal(tasks.replay({ screens, start: undefined }, []), null);
});

test('topmost zone wins and a zone without destination does nothing', () => {
  const screen = { id: home, name: 'x', image: image(1), hotspots: [spot(0, cart), spot(0, help), spot(0)] };
  assert.equal(tasks.hotspotAt(screen, 0.1, 0.1).target, help);
});

test('grading against a final screen or expected paths', () => {
  assert.equal(tasks.gradePath(goal, [home, cart, pay]), 'direct');
  assert.equal(tasks.gradePath(goal, [home, cart, home, cart, pay]), 'indirect');
  assert.equal(tasks.gradePath(goal, [home, cart]), 'unfinished');
  const path = { type: 'path', paths: [[home, cart, pay]] };
  assert.equal(tasks.gradePath(path, [home, cart, pay]), 'direct');
  assert.equal(tasks.gradePath(path, [home, help, cart, pay]), 'indirect');
  assert.equal(tasks.gradePath(path, [home, help]), 'unfinished');
  assert.equal(tasks.gradePath(undefined, [home]), null);
});

const make = (type, config) => ({ ...blocks.newBlock(type, type), config: { ...blocks.newBlock(type).config, ...config } });
const problems = (block) => plain(blocks.validateBlocks([make('welcome'), block, make('thank_you')])).map((error) => error.message).join(' ');

test('publishing checks screens, zones, start and goal', () => {
  assert.equal(problems(make('prototype', proto)), '');
  assert.match(problems(make('prototype', { screens: [] })), /al menos una pantalla/);
  assert.match(problems(make('prototype', { screens })), /pantalla inicial/);
  assert.match(problems(make('prototype', { ...proto, screens: [{ ...screens[0], hotspots: [spot(0)] }] })), /destino/);
  assert.match(problems(make('prototype', { ...proto, goal: { type: 'screen', screens: [home] } })), /inicial no puede/);
  const island = { id: crypto.randomUUID(), name: 'Isla', image: image(5), hotspots: [] };
  assert.match(problems(make('prototype', { ...proto, screens: [...screens, island], goal: { type: 'screen', screens: [island.id] } })), /No se puede llegar/);
  assert.match(problems(make('prototype', { ...proto, goal: { type: 'path', paths: [[home, pay]] } })), /zonas clicables/);
  assert.match(problems(make('variant_comparison', {})), /Variante A.*Variante B/);
  assert.equal(problems(make('variant_comparison', { variants: [{ id: 'A', ...proto }, { id: 'B', url: 'https://proto.example.test' }] })), '');
  assert.equal(blocks.blockSchema.safeParse(make('prototype', { screens: [{ ...screens[0], image: '../x.svg' }] })).success, false);
});

test('participants never receive the goal nor the variants', () => {
  const study = blocks.participantStudy({ title: 't', blocks: [make('prototype', proto), make('variant_comparison', { variants: [{ id: 'A', ...proto }, { id: 'B', ...proto }] })] });
  assert.equal(study.blocks[0].config.goal, undefined);
  assert.equal(study.blocks[0].config.hasGoal, true);
  assert.equal(study.blocks[0].config.screens.length, 4);
  assert.equal(study.blocks[1].config.variants, undefined);
  assert.equal(JSON.stringify(study).includes('"goal"'), false);
});

test('answers carry only clicks that fit, within the limit', () => {
  const block = make('prototype', proto);
  const check = (value) => blocks.checkAnswer(block, 'completed', value);
  assert.deepEqual(plain(check({ clicks: [tap(home)], gaveUp: true, variant: 'B' }).value), { clicks: [tap(home)], gaveUp: true });
  assert.deepEqual(plain(check({}).value), { clicks: [] });
  assert.equal(check({ clicks: [tap(pay)] }), null);
  assert.equal(check({ clicks: [{ ...tap(home), x: 2 }] }), null);
  assert.equal(check({ clicks: Array.from({ length: 501 }, () => tap(home, 0.9)) }), null);
  // An external prototype still only needs the confirmation.
  assert.equal(blocks.checkAnswer(make('prototype', { url: 'https://x.example' }), 'completed', {}), null);
});

test('outcomes, abandonment, screens and paths add up per variant; the export says the same', () => {
  const block = make('variant_comparison', { variants: [{ id: 'A', ...proto }, { id: 'B', ...proto }] });
  const at = new Date('2026-01-01T00:00:00Z');
  const session = (n) => ({ id: `s${n}`, version: 1, status: n <= 4 ? 'completed' : 'in_progress', isTest: false, userAgent: null, viewportW: 390, viewportH: 800, consentedAt: at, startedAt: at, finishedAt: n <= 4 ? at : null });
  const done = (n, variant, clicks, extra = {}) => ({ sessionId: `s${n}`, blockId: block.id, status: 'completed', value: { clicks, variant, ...extra }, durationMs: 4000, createdAt: at });
  const task = (n, variant, clicks, updatedAt = at) => ({ sessionId: `s${n}`, blockId: block.id, variant, clicks, createdAt: at, updatedAt });
  const data = {
    versions: [{ version: 1, snapshot: { title: 't', blocks: [block] } }],
    sessions: [1, 2, 3, 4, 5, 6].map(session),
    responses: [
      done(1, 'A', [tap(home), tap(cart)]),
      done(2, 'A', [tap(home), tap(cart, 0.6), tap(home), tap(cart)]),
      done(3, 'B', [tap(home, 0.9), tap(home, 0.6)]),
      done(4, 'B', [tap(home)], { gaveUp: true }),
    ],
    // 5 left long ago; 6 is still on it.
    tasks: [task(5, 'A', [tap(home, 0.6)]), task(6, 'B', [], new Date())],
  };
  const [result] = results.summarize(data, false).blocks;
  const [a, b] = result.tasks;
  assert.deepEqual(plain([a.attempts, a.outcomes.direct, a.outcomes.indirect, a.outcomes.abandoned]), [3, 1, 1, 1]);
  assert.equal(a.successRate, 2 / 3);
  assert.deepEqual(plain([b.attempts, b.open, b.outcomes.unfinished, b.outcomes.abandoned]), [2, 1, 1, 1]);
  assert.equal(b.missRate, 1 / 3);
  const screen = (group, name) => group.screens.find((item) => item.name === name);
  assert.equal(screen(a, 'Ayuda').abandonedHere, 1);
  assert.equal(screen(a, 'Pago').visitors, 2);
  assert.equal(screen(b, 'Carrito').abandonedHere, 1);
  assert.equal(screen(b, 'Inicio').clicks, 3);
  assert.equal(a.paths.length, 3);

  const csv = results.exportCsv(data, false);
  assert.match(csv, /\(variante\).*\(resultado\).*\(recorrido\).*\(clics\)/);
  assert.match(csv, /Variante A · Éxito indirecto · Inicio → Carrito → Inicio → Carrito → Pago/);
  assert.match(csv, /Variante A · Abandonó · Inicio → Ayuda/);
  const raw = results.exportRaw({ id: 'x', title: 't' }, data, false);
  assert.equal(raw.analysis[0].groups.length, 2);
  assert.equal(raw.sessions[4].tasks.length, 1);
  assert.match(results.answerText(block, data.responses[3]), /Variante B · Abandonó/);
  assert.equal(taskResults.taskAttempt('s', block, undefined, undefined), null);
});
