import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';
const protocol = loadTs('../lib/study-protocol.ts');
const task = { id: 'legacy_id', title: 'Encontrar un pago', instructions: 'Busca el último pago', criterion: 'SECRETO', completionActor: 'participant', evaluation: 'manual' };
const id = '11111111-1111-4111-8111-111111111111';

test('optional criterion accepts new tasks and retains legacy definitions and IDs', () => {
  assert.deepEqual(protocol.taskDefinitionsSchema.parse([task]), [task]);
  for (const criterion of ['', undefined]) assert.equal(protocol.taskDefinitionSchema.parse({ ...task, criterion }).criterion, '');
  assert.equal(protocol.taskDefinitionSchema.safeParse({ ...task, title: '' }).success, false);
  assert.equal(protocol.taskDefinitionSchema.safeParse({ ...task, evaluation: 'automatic' }).success, false);
});

test('Claude prompt includes only public task text and the exact snippet with runtime contracts', () => {
  const { buildStudyPrompt } = loadTs('../lib/study-prompt.ts');
  const snippet = '<script src="/tracker.js" data-token="local-fake"></script>';
  const prompt = buildStudyPrompt([task], snippet);
  assert.ok(prompt.includes(snippet));
  assert.ok(prompt.includes(task.title) && prompt.includes(task.instructions));
  assert.ok(!prompt.includes(task.criterion) && !prompt.includes(task.id));
  for (const contract of ['id="phone"', 'data-screen', 'data-hotspot', 'tread:taskstart', 'window', '</body>', 'datos ficticios', 'no inventes', 'No cambies el diseño', 'antes de publicar']) assert.ok(prompt.includes(contract), contract);
  for (const text of ['tabla con una fila por tarea: título, tipo de meta (pantalla o zona) y valor', 'Si una tarea no se puede completar con las pantallas existentes', 'No inventes pantallas ni metas', 'lista de pantallas', 'No muestres consignas', 'instrucciones de tarea', 'textos de las tareas', 'modales de inicio', '«Entendido»', 'data-hotspot estable en kebab-case', 'botón, tarjeta o cupón', 'aunque no navegue', 'Si tocar el elemento no cambia de pantalla, la meta es zona', 'Si no puedes distinguir', 'descripción por pantalla']) assert.ok(prompt.includes(text), text);
  assert.ok(!prompt.includes(task.evaluation) && !prompt.includes(task.completionActor));
  const tracker = readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8');
  assert.match(tracker, /window.dispatchEvent\(new CustomEvent\('tread:taskstart'/);
  assert.match(tracker, /attributeFilter: \['data-screen'\]/);
  assert.match(readFileSync(new URL('../public/study.js', import.meta.url), 'utf8'), /getElementById\('phone'\)/);
});

test('screen suggestions are scoped to project events and do not filter test sessions or versions', async () => {
  let query;
  const schema = loadTs('../db/schema.ts');
  const db = { selectDistinct: () => ({ from: () => ({ where: condition => { query = new PgDialect().sqlToQuery(condition); return { orderBy: async () => [{ screen: 'inicio' }, { screen: 'pago' }, { screen: '' }] }; } }) }) };
  const { getObservedScreens } = loadTs('../lib/project-detail.ts', { '@/lib/db': { db }, '@/db/schema': schema });
  assert.deepEqual(Array.from(await getObservedScreens(id)), ['inicio', 'pago']);
  assert.deepEqual(query.params, [id]);
  assert.match(query.sql, /project_id/); assert.doesNotMatch(query.sql, /is_test|study_progress/);
});

test('screen endpoint requires editing permission before querying and returns observed screens', async () => {
  for (const role of [null, 'viewer', 'editor', 'owner']) {
    let queried = false;
    const api = loadTs('../app/api/projects/[id]/screens/route.ts', {
      '@/auth': { auth: async () => role ? { user: { id: 'admin', role } } : null },
      '@/lib/sessions': { isSessionId: () => true }, '@/lib/projects': { getProjectById: async () => ({ id, hotspotCatalog: ['menu-item'] }) },
      '@/lib/project-detail': { getAvailableScreens: async () => { queried = true; return ['inicio']; } },
    });
    const response = await api.GET(new Request('http://local.test'), { params: Promise.resolve({ id }) });
    assert.equal(response.status, role === null ? 401 : role === 'viewer' ? 403 : 200);
    assert.equal(queried, role === 'editor' || role === 'owner');
    if (response.ok) assert.deepEqual(await response.json(), { screens: ['inicio'], hotspots: ['menu-item'] });
  }
});

test('prototype API rejects unsafe protocols and saves only HTTP URLs', async () => {
  let saved;
  const api = loadTs('../app/api/projects/[id]/route.ts', {
    '@/auth': { auth: async () => ({ user: { id: 'admin', role: 'editor' } }) },
    '@/lib/sessions': { isSessionId: () => true },
    '@/lib/projects': { updateProjectPrototypeUrl: async (_id, url) => { saved = url; return { id }; } },
    '@/lib/snippet': {}, '@/lib/storage': {},
  });
  for (const [url, status] of [['javascript:alert(1)', 400], ['file:///tmp/test', 400], ['ftp://example.test', 400], ['invalida', 400], ['https://prototype.test', 200], ['http://localhost:3000', 200]]) {
    saved = undefined;
    const response = await api.PATCH(new Request('http://local.test', { method: 'PATCH', body: JSON.stringify({ prototypeUrl: url }) }), { params: Promise.resolve({ id }) });
    assert.equal(response.status, status); assert.equal(saved !== undefined, status === 200);
  }
});
