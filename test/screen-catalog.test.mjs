import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { loadTs } from './load-ts.mjs';
import { chromePath, renderInChrome } from './browser.mjs';
import { compile } from '@tailwindcss/node';

const catalog = loadTs('../lib/screen-catalog.ts');
test('catalog bounds count, length and safe IDs, and refuses unrelated data', () => {
  const parse = screens => catalog.screenCatalogSchema.safeParse({ type: 'screen_catalog', screens }).success;
  assert.equal(parse(['inicio', 'pago-final', 'legacy_ID']), true);
  assert.equal(parse(Array(100).fill('a')), true);
  for (const ids of [Array(101).fill('a'), ['a'.repeat(81)], [''], ['<script>'], ['a b'], ['../x'], [null]]) assert.equal(parse(ids), false);
  assert.equal(catalog.screenCatalogSchema.safeParse({ type: 'screen_catalog', screens: [], sessionId: 'fake' }).success, false);
});
test('hotspots use the same bounds and strict schema as screens, while old trackers remain valid', () => {
  const parse = hotspots => catalog.screenCatalogSchema.safeParse({ type: 'screen_catalog', screens: [], hotspots }).success;
  for (const ids of [undefined, [], ['menu-item', 'legacy_ID'], Array(100).fill('a'), ['a'.repeat(80)]]) assert.equal(parse(ids), true);
  for (const ids of [null, Array(101).fill('a'), ['a'.repeat(81)], [''], ['<script>'], ['a b'], ['../x'], [null]]) assert.equal(parse(ids), false);
  assert.equal(catalog.screenCatalogSchema.safeParse({ type: 'screen_catalog', screens: [], hotspots: [], extra: true }).success, false);
});

for (const [incoming, stored, expected] of [
  [undefined, ['saved'], undefined], [[], ['saved'], undefined], [[], [], undefined],
  [['b', 'a', 'a'], ['a', 'b'], undefined], [['menu-item', 'menu-item'], [], ['menu-item']],
]) test(`hotspot ingestion preserves empty/equal catalogs and updates changed catalogs: ${JSON.stringify(incoming)}`, async () => {
  const writes = [];
  const api = loadTs('../app/api/ingest/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => ({ id: 'project', status: 'draft', screenCatalog: ['inicio'], hotspotCatalog: stored }),
      appendCatalogs: async (_id, changes) => writes.push(JSON.parse(JSON.stringify(changes))) },
    '@/lib/sessions': {}, '@/lib/mousemove': {},
    '@/lib/ratelimit': { ingestProjectRatelimit: { limit: async () => ({ success: true }) }, ingestRatelimit: { limit: async () => ({ success: true }) }, catalogRatelimit: { limit: async () => ({ success: true }) } },
    '@/lib/db': { db: {} },
  });
  const send = body => api.POST(new Request('http://local.test', { method: 'POST', headers: { 'x-project-token': 'fake' }, body: JSON.stringify(body) }));
  assert.equal((await send({ type: 'screen_catalog', screens: [], hotspots: incoming })).status, 202);
  assert.deepEqual(writes, expected ? [{ hotspotCatalog: expected }] : []);
  assert.equal((await send({ type: 'screen_catalog', screens: [], hotspots: ['<unsafe>'] })).status, 400);
  assert.equal((await send({ type: 'screen_catalog', screens: [], hotspots: [], sessionId: 'fake' })).status, 400);
});

test('catalog union preserves observed legacy screens and removes duplicates', () => {
  assert.deepEqual(Array.from(catalog.mergeScreens(['oculta', 'inicio'], ['inicio', '/legacy'])), ['/legacy', 'inicio', 'oculta']);
  assert.deepEqual(Array.from(catalog.mergeScreens([], ['inicio'])), ['inicio']);
});
test('suggestions require an unambiguous full name and never match partial words', () => {
  assert.equal(catalog.screenName('detalle-pago'), 'Detalle pago');
  assert.equal(catalog.suggestedScreen(['confirmacion', 'detalle-pago'], 'Revisa detalle pago', ''), 'detalle-pago');
  assert.equal(catalog.suggestedScreen(['confirmacion'], 'Ve a confirmación', ''), 'confirmacion');
  assert.equal(catalog.suggestedScreen(['pago'], 'Pagos pendientes', ''), null);
  assert.equal(catalog.suggestedScreen(['pago', 'inicio'], 'Inicio', 'Ve al pago'), null);
});

test('catalog ingestion writes only project metadata without analytics, including abuse cases', async () => {
  let writes = 0, analytics = 0, allowed = true, authorized = true, status = 'draft';
  const api = loadTs('../app/api/ingest/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => authorized ? { id: 'project', status } : null,
      appendCatalogs: async (_id, changes) => { assert.deepEqual(Array.from(changes.screenCatalog), ['inicio']); writes++; } },
    '@/lib/sessions': { isSessionId: () => true, insertEvents: async () => analytics++ },
    '@/lib/mousemove': { upsertMousemoveGrid: async () => analytics++ },
    '@/lib/ratelimit': { ingestProjectRatelimit: { limit: async () => ({ success: true }) }, ingestRatelimit: { limit: async () => ({ success: true }) }, catalogRatelimit: { limit: async () => ({ success: allowed }) } },
    '@/lib/db': { db: {} },
  });
  const send = body => api.POST(new Request('https://local.test/api/ingest', { method: 'POST', headers: { 'x-project-token': 'fake' }, body: typeof body === 'string' ? body : JSON.stringify(body) }));
  assert.equal((await send({ type: 'screen_catalog', screens: ['inicio', 'inicio'] })).status, 202);
  assert.equal(writes, 1); assert.equal(analytics, 0);
  assert.equal((await send({ sessionId: 'fake', events: [{ type: 'start' }] })).status, 403);
  status = 'active';
  assert.equal((await send({ sessionId: 'fake', events: [{ type: 'screen_catalog', screens: ['inicio'] }] })).status, 400);
  assert.equal((await send({ type: 'screen_catalog', screens: ['<img>'] })).status, 400);
  assert.equal((await send('x'.repeat(256001))).status, 413);
  allowed = false;
  assert.equal((await send({ type: 'screen_catalog', screens: ['inicio'] })).status, 429);
  authorized = false;
  assert.equal((await send({ type: 'screen_catalog', screens: ['inicio'] })).status, 401);
  assert.equal(writes, 1); assert.equal(analytics, 0);
});

for (const [name, screens, stored] of [
  ['empty catalog preserves existing screens', [], ['inicio', 'pago-final']],
  ['empty catalog without saved screens skips the update', [], []],
  ['identical catalog skips the update', ['inicio', 'pago-final'], ['inicio', 'pago-final']],
  ['same screen IDs in a different order with duplicates skip the update', ['pago-final', 'inicio', 'inicio'], ['inicio', 'pago-final']],
]) test(name, async () => {
  const api = loadTs('../app/api/ingest/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => ({ id: 'project', status: 'active', screenCatalog: stored }),
      appendCatalogs: () => assert.fail('empty or unchanged catalog must not update the database') },
    '@/lib/sessions': { insertEvents: () => assert.fail('catalog must not write analytics') },
    '@/lib/mousemove': { upsertMousemoveGrid: () => assert.fail('catalog must not write analytics') },
    '@/lib/ratelimit': { ingestProjectRatelimit: { limit: async () => ({ success: true }) }, ingestRatelimit: { limit: async () => ({ success: true }) } },
    '@/lib/db': { db: {} },
  });
  const response = await api.POST(new Request('https://local.test/api/ingest', {
    method: 'POST', headers: { 'x-project-token': 'fake' }, body: JSON.stringify({ type: 'screen_catalog', screens }),
  }));
  assert.equal(response.status, 202);
});

test('real DOM tracker catalogs hidden screens exactly once before consent in test and normal loads', { skip: !chromePath }, async t => {
  for (const search of ['', '?test=1']) {
    const fixture = readFileSync(new URL('./fixtures/screen-catalog.html', import.meta.url), 'utf8').replace('SEARCH', search);
    const page = await renderInChrome({ routes: { '/': { type: 'text/html', body: fixture }, '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8') } } });
    t.after(page.close);
    await page.waitFor('window.catalogCalls?.length === 1');
    assert.deepEqual(await page.evaluate('window.catalogCalls[0]'), { type: 'screen_catalog', screens: ['inicio', 'detalle-pago', 'confirmacion'], hotspots: ['menu-item', 'abrir-detalle'] });
    assert.equal(await page.evaluate('window.sessionCalls'), 0);
    await page.evaluate(`document.dispatchEvent(new Event('DOMContentLoaded'))`);
    assert.equal(await page.evaluate('window.catalogCalls.length'), 1);
  }
});

test('editor polls new screens and requires an explicit goal choice, desktop and mobile', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: {} });
  t.after(page.close);
  await page.waitFor(`document.querySelectorAll('[role=radiogroup]').length === 2`);
  assert.match(await page.evaluate(`document.querySelector('a[target=_blank]').href`), /\?test=1$/);
  await page.evaluate(`window.studyMock.screens = []; [...document.querySelectorAll('button')].find(b => b.textContent === 'Actualizar pantallas').click()`);
  await page.waitFor(`document.body.textContent.includes('Detectaré las pantallas solo')`);
  await page.evaluate(`window.studyMock.screens = ['inicio', 'detalle-pago', 'confirmacion']; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(document.querySelector('fieldset input'), 'Revisa detalle pago'); document.querySelector('fieldset input').dispatchEvent(new Event('input', { bubbles: true }))`);
  await page.waitFor(`document.body.textContent.includes('Detecté 3 pantallas')`, 7000);
  assert.equal(await page.evaluate(`document.querySelector('fieldset input[type=radio]:checked').parentElement.textContent`), 'Sin meta: evaluación manual');
  assert.equal(await page.evaluate(`document.body.textContent.includes('Sugerida')`), true);
  await page.evaluate(`window.studyMock.hotspots = ['menu-item', 'abrir-detalle']; [...document.querySelectorAll('button')].find(b => b.textContent === 'Actualizar pantallas').click()`);
  await page.waitFor(`document.querySelector('fieldset').textContent.includes('Menu item')`);
  const tailwind = await compile('@import "tailwindcss";', { base: process.cwd(), onDependency() {} });
  const classes = await page.evaluate(`Array.from(new Set([...document.querySelectorAll('[class]')].flatMap(e => [...e.classList])))`);
  await page.evaluate(`document.head.appendChild(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(tailwind.build(classes))} }))`);
  mkdirSync('artifacts', { recursive: true });
  await page.evaluate(`document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'viewport', content: 'width=device-width, initial-scale=1' }))`);
  for (const [name, width] of [['desktop', 1280], ['mobile', 390]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width === 390 });
    await page.evaluate('new Promise(resolve => setTimeout(resolve, 200))');
    assert.equal(await page.evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evaluate(`document.querySelectorAll('[role=radiogroup]').forEach(group => { group.scrollTop = group.scrollHeight; })`);
    const shot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    writeFileSync(`artifacts/screen-catalog-${name}.png`, Buffer.from(shot.data, 'base64'));
  }
});

test('editor lists detected zones, saves automatic hotspot goals and preserves absent saved zones', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: {} });
  t.after(page.close);
  await page.waitFor("document.querySelectorAll('[role=radiogroup]').length === 2");
  await page.waitFor("[...document.querySelectorAll('button')].some(b => b.textContent === 'Actualizar pantallas')");
  await page.evaluate("window.studyMock.hotspots = ['menu-item']; [...document.querySelectorAll('button')].find(b => b.textContent === 'Actualizar pantallas').click()");
  await page.waitFor("document.querySelector('fieldset').textContent.includes('Menu item')");
  assert.equal(await page.evaluate("[...document.querySelectorAll('fieldset:nth-of-type(2) input[type=radio]')].find(r => r.checked).closest('label').textContent.includes('abrir-detalle')"), true);
  await page.evaluate("[...document.querySelectorAll('fieldset:first-of-type input[type=radio]')].find(r => r.closest('label').textContent.includes('menu-item')).click()");
  await page.evaluate("[...document.querySelectorAll('button')].find(b => b.textContent === 'Guardar tareas').click()");
  await page.waitFor("window.studyMock.calls.some(c => c.method === 'PUT')");
  const tasks = await page.evaluate("JSON.parse(window.studyMock.calls.find(c => c.method === 'PUT').body).tasks");
  assert.deepEqual(tasks[0].condition, { type: 'hotspot', value: 'menu-item' });
  assert.equal(tasks[0].evaluation, 'automatic');
  assert.equal(tasks[0].completionActor, 'participant');
  assert.deepEqual(tasks[1].condition, { type: 'hotspot', value: 'abrir-detalle' });
});

test('DOM catalog enforces hotspot validation, deduplication and the 100 ID limit', { skip: !chromePath }, async t => {
  const invalid = ['', '<script>', '../x', 'a b', 'x'.repeat(81)];
  const valid = ['a'.repeat(80), ...Array.from({ length: 100 }, (_, i) => `zone-${i}`)];
  const elements = [...invalid, ...valid.flatMap(id => [id, id])].map(id => `<button hidden data-hotspot="${id.replaceAll('<', '&lt;')}"></button>`).join('');
  const fixture = readFileSync(new URL('./fixtures/screen-catalog.html', import.meta.url), 'utf8').replace(/<button[\s\S]*?<script>/, `${elements}<script>`).replace('SEARCH', '');
  const page = await renderInChrome({ routes: { '/': { type: 'text/html', body: fixture }, '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8') } } });
  t.after(page.close);
  await page.waitFor('window.catalogCalls?.length === 1');
  assert.deepEqual(await page.evaluate('window.catalogCalls[0].hotspots'), valid.slice(0, 100));
});

test('the public token adds to the catalogs but never replaces them, and leaves the demo as seeded', async () => {
  const demo = loadTs('../lib/demo.ts');
  const run = async (project, body) => {
    const writes = [];
    const api = loadTs('../app/api/ingest/route.ts', {
      '@/lib/projects': { getProjectByToken: async () => ({ status: 'active', ...project }),
        appendCatalogs: async (_id, changes, max) => { assert.equal(max, 100); writes.push(JSON.parse(JSON.stringify(changes))); } },
      '@/lib/sessions': {}, '@/lib/mousemove': {},
      '@/lib/ratelimit': { ingestProjectRatelimit: { limit: async () => ({ success: true }) }, ingestRatelimit: { limit: async () => ({ success: true }) }, catalogRatelimit: { limit: async () => ({ success: true }) } },
      '@/lib/db': { db: {} },
    }, { process: { env: { DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' } } });
    const response = await api.POST(new Request('https://local.test/api/ingest', { method: 'POST', headers: { 'x-project-token': 'fake' }, body: JSON.stringify({ type: 'screen_catalog', ...body }) }));
    assert.equal(response.status, 202);
    return writes;
  };
  const authored = { id: '99999999-9999-4999-8999-999999999999', screenCatalog: ['inicio', 'pago'], hotspotCatalog: ['pagar'] };
  // A catalog without the authored ids cannot drop them: only the new ones are sent to be added
  // (the Postgres test in screenshot-storage.test.mjs checks the merge itself, under concurrency).
  assert.deepEqual(await run(authored, { screens: ['otra'], hotspots: ['x'] }), [{ screenCatalog: ['otra'], hotspotCatalog: ['x'] }]);
  assert.deepEqual(await run(authored, { screens: ['pago'], hotspots: [] }), [], 'a subset changes nothing');
  // A full catalog takes no more ids from the token.
  const full = Array.from({ length: 100 }, (_, i) => `s${i}`);
  assert.deepEqual(await run({ ...authored, screenCatalog: full }, { screens: ['nueva'] }), []);
  // The seeded demo projects keep the seed's catalogs whatever a visitor sends.
  for (const id of [demo.DEMO_PROJECT_ID]) {
    assert.deepEqual(await run({ id, screenCatalog: ['home', 'menu', 'pago'] }, { screens: ['junk'], hotspots: ['junk'] }), []);
  }
});
