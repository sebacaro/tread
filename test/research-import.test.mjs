import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const plain = (value) => JSON.parse(JSON.stringify(value));
const globals = { crypto: globalThis.crypto };
const logic = loadTs('../lib/research/logic.ts', {}, globals);
const blocks = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
const importer = loadTs('../lib/research/import-survey.ts', { '@/lib/research/blocks': blocks }, globals);

const TITLE = 'Encuesta de pedidos';
const CSV = `orden,tipo,titulo,descripcion,obligatoria,opciones,multiple,escala_min,escala_max,etiqueta_min,etiqueta_max,tipo_entrada,filas
1,context,Antes de empezar,Lee esto y continúa.,no,,,,,,,,
2,multiple_choice,¿Qué usas hoy?,Elige una.,si,App|Web|Otro,no,,,,,,
3,opinion_scale,¿Qué tan fácil fue?,,si,,,1,5,Muy difícil,Muy fácil,,
4,yes_no,¿Lo recomendarías?,,si,,,,,,,,
5,open_question,¿Qué mejorarías?,,no,,,,,,,,
6,simple_input,Tu correo,,no,,,,,,,email,
7,matrix,Evalúa cada paso,,si,Malo|Regular|Bueno,,,,,,,Entrar|Pagar
8,legal,Acepto participar,,si,,,,,,,,
`;

test('the example CSV becomes a draft survey with generated ids', () => {
  const draft = importer.importSurvey({ title: TITLE, text: CSV, filename: 'encuesta.csv' });
  assert.equal(draft.ok, true, draft.errors?.map((error) => error.message).join(' '));
  assert.equal(draft.title, TITLE);
  assert.deepEqual(plain(draft.blocks.map((block) => block.type)), [
    'welcome', 'context', 'multiple_choice', 'opinion_scale', 'yes_no', 'open_question', 'simple_input', 'matrix', 'legal', 'thank_you',
  ]);
  assert.equal(draft.blocks[0].title, 'Bienvenida');
  assert.equal(draft.blocks.at(-1).title, 'Gracias');
  assert.equal(new Set(draft.blocks.map((block) => block.id)).size, draft.blocks.length);
  const choice = draft.blocks.find((block) => block.type === 'multiple_choice');
  assert.deepEqual(plain(choice.config.options.map((option) => option.label)), ['App', 'Web', 'Otro']);
  assert.equal(choice.config.options.at(-1).other, true);
  assert.equal(choice.required, true);
  const scale = draft.blocks.find((block) => block.type === 'opinion_scale');
  assert.equal(scale.config.min, 1);
  assert.equal(scale.config.max, 5);
  assert.equal(scale.config.minLabel, 'Muy difícil');
  const matrix = draft.blocks.find((block) => block.type === 'matrix');
  assert.deepEqual(plain(matrix.config.rows.map((row) => row.label)), ['Entrar', 'Pagar']);
  assert.equal(blocks.blocksSchema.safeParse(draft.blocks).success, true);
  assert.equal(blocks.validateBlocks(draft.blocks).length, 0);
  assert.equal(draft.status, undefined);
});

test('JSON with the same columns builds the same survey blocks', () => {
  const json = JSON.stringify({
    title: TITLE,
    blocks: [
      { orden: 2, tipo: 'yes_no', titulo: '¿Lo recomendarías?', obligatoria: 'si' },
      { orden: 1, tipo: 'open_question', titulo: '¿Qué mejorarías?', obligatoria: 'no' },
    ],
  });
  const draft = importer.importSurvey({ title: '', text: json, filename: 'encuesta.json' });
  assert.equal(draft.ok, true);
  assert.equal(draft.title, TITLE);
  assert.deepEqual(plain(draft.blocks.map((block) => block.type)), ['welcome', 'open_question', 'yes_no', 'thank_you']);
  assert.equal(draft.blocks[1].required, false);
});

test('a bad row is reported and nothing is treated as publishable', () => {
  const csv = `orden,tipo,titulo,descripcion,obligatoria,opciones,multiple,escala_min,escala_max,etiqueta_min,etiqueta_max,tipo_entrada,filas
1,prototype,Completa la tarea,,si,,,,,,,
2,multiple_choice,Elige,,si,Solo una,,,,,,,
`;
  const draft = importer.importSurvey({ title: TITLE, text: csv, filename: 'mala.csv' });
  assert.equal(draft.ok, false);
  assert.equal(draft.blocks, undefined);
  assert.match(draft.errors[0].message, /Fila 2/);
  assert.match(draft.errors[0].message, /prototype/);
  assert.match(draft.errors[1].message, /Fila 3/);
  assert.match(draft.errors[1].message, /2 opciones/);
});

test('quoted commas stay inside the title', () => {
  const csv = 'orden,tipo,titulo,descripcion,obligatoria,opciones,multiple,escala_min,escala_max,etiqueta_min,etiqueta_max,tipo_entrada,filas\n'
    + '1,open_question,"¿Qué mejorarías, y por qué?",,no,,,,,,,\n';
  const draft = importer.importSurvey({ title: TITLE, text: csv, filename: 'comas.csv' });
  assert.equal(draft.ok, true);
  assert.equal(draft.blocks[1].title, '¿Qué mejorarías, y por qué?');
});

test('a quoted line break stays inside the description', () => {
  const csv = 'orden,tipo,titulo,descripcion,obligatoria,opciones,multiple,escala_min,escala_max,etiqueta_min,etiqueta_max,tipo_entrada,filas\r\n'
    + '1,context,Antes de empezar,"Lee esto\r\ny continúa.",no,,,,,,,,\r\n'
    + '2,yes_no,¿Lo recomendarías?,,si,,,,,,,,\r\n';
  const draft = importer.importSurvey({ title: TITLE, text: csv, filename: 'saltos.csv' });
  assert.equal(draft.ok, true, draft.errors?.map((error) => error.message).join(' '));
  assert.deepEqual(plain(draft.blocks.map((block) => block.type)), ['welcome', 'context', 'yes_no', 'thank_you']);
  assert.equal(draft.blocks[1].description, 'Lee esto\r\ny continúa.');
  assert.equal(draft.blocks[2].title, '¿Lo recomendarías?');
});

test('an unclosed quote is reported on the row where it starts', () => {
  const csv = 'orden,tipo,titulo,descripcion,obligatoria,opciones,multiple,escala_min,escala_max,etiqueta_min,etiqueta_max,tipo_entrada,filas\n'
    + '1,context,Antes de empezar,"Lee esto\n'
    + '2,yes_no,¿Lo recomendarías?,,si,,,,,,,,\n';
  const draft = importer.importSurvey({ title: TITLE, text: csv, filename: 'comilla.csv' });
  assert.equal(draft.ok, false);
  assert.match(draft.errors[0].message, /Fila 2/);
  assert.match(draft.errors[0].message, /comilla/);
});

test('a JSON title is used when the form title is empty', () => {
  const json = JSON.stringify({
    title: 'Desde el archivo',
    blocks: [{ orden: 1, tipo: 'yes_no', titulo: '¿Lo recomendarías?', obligatoria: 'si' }],
  });
  const draft = importer.importSurvey({ title: '', text: json, filename: 'encuesta.json' });
  assert.equal(draft.ok, true, draft.errors?.map((error) => error.message).join(' '));
  assert.equal(draft.title, 'Desde el archivo');
});

const ID = '11111111-1111-4111-8111-111111111111';

class ResearchError extends Error {
  constructor(message, status, details) { super(message); this.status = status; this.details = details; }
}

function routeSetup(user = { id: ID, role: 'editor' }) {
  const calls = [];
  const service = {
    ResearchError,
    importStudy: async (...args) => { calls.push(['import', ...args]); return { id: ID, status: 'draft' }; },
    publishStudy: async () => { calls.push(['publish']); },
  };
  const http = loadTs('../lib/research/http.ts', {
    '@/auth': { auth: async () => user && { user } },
    '@/lib/ratelimit': { researchRatelimit: { limit: async () => ({ success: true }) }, researchApiRatelimit: { limit: async () => ({ success: true }) } },
    '@/lib/research/service': service,
    '@/lib/api-tokens': {},
  });
  const route = loadTs('../app/api/research/studies/import/route.ts', {
    '@/lib/research/http': http,
    '@/lib/research/service': service,
    '@/lib/research/import-survey': importer,
  }, { ...globals, File, FormData, Blob });
  return { route, calls };
}

test('import creates a draft and never publishes', async () => {
  const { route, calls } = routeSetup();
  const body = new FormData();
  body.set('title', TITLE);
  body.set('file', new File([CSV], 'encuesta.csv', { type: 'text/csv' }));
  const response = await route.POST(new Request('https://app.test/api/research/studies/import', { method: 'POST', body }));
  assert.equal(response.status, 201);
  assert.deepEqual(plain(await response.json()), { id: ID, status: 'draft' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'import');
  assert.equal(calls[0][1].title, TITLE);
  assert.equal(calls[0][1].blocks[0].type, 'welcome');
  assert.equal(calls[0][1].createdBy, ID);
});

test('import rejects a bad file without creating a study', async () => {
  const { route, calls } = routeSetup();
  const body = new FormData();
  body.set('title', TITLE);
  body.set('file', new File(['orden,tipo,titulo\n1,prototype,Tarea\n'], 'mala.csv', { type: 'text/csv' }));
  const response = await route.POST(new Request('https://app.test/api/research/studies/import', { method: 'POST', body }));
  assert.equal(response.status, 422);
  const payload = await response.json();
  assert.equal(payload.error, 'invalid_import');
  assert.match(payload.details[0].message, /Fila 2/);
  assert.equal(calls.length, 0);
});

test('only an editor can import a survey', async () => {
  const anonymous = routeSetup(null);
  const viewer = routeSetup({ id: ID, role: 'viewer' });
  const body = () => {
    const form = new FormData();
    form.set('title', TITLE);
    form.set('file', new File([CSV], 'encuesta.csv', { type: 'text/csv' }));
    return new Request('https://app.test/api/research/studies/import', { method: 'POST', body: form });
  };
  assert.equal((await anonymous.route.POST(body())).status, 401);
  assert.equal((await viewer.route.POST(body())).status, 403);
  assert.equal(anonymous.calls.length + viewer.calls.length, 0);
});

test('survey import is offered only on the Investigación studies page', () => {
  const root = new URL('../', import.meta.url);
  const files = (directory) => {
    const entries = [];
    const walk = (relative) => {
      for (const entry of readdirSync(new URL(`${relative}/`, root), { withFileTypes: true })) {
        const next = `${relative}/${entry.name}`;
        if (entry.isDirectory()) walk(next);
        else if (/\.(tsx|ts)$/.test(entry.name)) entries.push(next);
      }
    };
    walk(directory);
    return entries;
  };
  const mentions = [...files('app'), ...files('components')].filter((file) => {
    const source = readFileSync(new URL(file, root), 'utf8');
    return source.includes('ImportResearchStudy') || source.includes('/api/research/studies/import') || source.includes('plantilla-encuesta-investigacion');
  });
  assert.deepEqual(mentions.sort(), [
    'app/(dashboard)/research/page.tsx',
    'components/research/import-study.tsx',
  ]);
  for (const file of ['app/(dashboard)/page.tsx', 'app/(dashboard)/projects/[id]/page.tsx', 'components/new-study-modal.tsx']) {
    const source = readFileSync(new URL(file, root), 'utf8');
    assert.equal(source.includes('Importar encuesta'), false, file);
    assert.equal(source.includes('ImportResearchStudy'), false, file);
  }
});

test('the downloadable template imports as a draft', () => {
  const text = readFileSync(new URL('../public/plantilla-encuesta-investigacion.csv', import.meta.url), 'utf8');
  const draft = importer.importSurvey({ title: TITLE, text, filename: 'plantilla-encuesta-investigacion.csv' });
  assert.equal(draft.ok, true, draft.errors?.map((error) => error.message).join(' '));
  assert.equal(draft.blocks[0].type, 'welcome');
  assert.equal(draft.blocks.at(-1).type, 'thank_you');
});
