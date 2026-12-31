import assert from 'node:assert/strict';
import test from 'node:test';
import { chromePath, renderInChrome } from './browser.mjs';
const click = text => `(() => { Array.from(document.querySelectorAll('button')).find(b => b.textContent === ${JSON.stringify(text)}).click(); return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); })()`;
const setValue = (selector, value) => `(() => { const e = document.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set.call(e, ${JSON.stringify(value)}); e.dispatchEvent(new Event('input', { bubbles: true })); return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); })()`;

test('simple editor preserves legacy tasks, drafts, permissions errors and goal semantics', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: {} });
  t.after(page.close);
  await page.waitFor(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]').length === 2`);
  assert.equal(await page.evaluate(`document.body.textContent.includes('Identificador estable')`), false);
  assert.equal(await page.evaluate(`document.querySelector('details').open`), false);
  const ordered = await page.evaluate(`(() => {
    const nodes = [document.querySelector('ol'), document.querySelector('fieldset'), ...['Guardar tareas', 'Copiar prompt para Claude'].map(text => Array.from(document.querySelectorAll('button')).find(b => b.textContent === text)), document.querySelector('input[type=url]'), ...['Copiar enlace para participantes'].map(text => Array.from(document.querySelectorAll('button')).find(b => b.textContent === text))];
    return nodes.every((node, i) => !i || !!(nodes[i - 1].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
  })()`);
  assert.equal(ordered, true, 'guide, tasks, save, prompt, URL, screens and link follow the setup order');
  await page.evaluate(click('Copiar prompt para Claude'));
  await page.waitFor(`window.studyMock.copied.includes('Encontrar un pago')`);
  assert.equal(await page.evaluate(`window.studyMock.copied.includes('Criterio privado de prueba')`), false);
  await page.evaluate(setValue('fieldset input', 'Título editado'));
  await page.evaluate(`window.studyMock.screens.push('confirmacion')`);
  await page.evaluate(click('Actualizar pantallas'));
  await page.waitFor(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]').length === 3`);
  assert.equal(await page.evaluate(`document.querySelector('fieldset input').value`), 'Título editado');
  await page.evaluate(`window.studyMock.status = 401`);
  await page.evaluate(click('Guardar tareas'));
  await page.waitFor(`document.body.textContent.includes('Tu sesión venció')`);
  assert.equal(await page.evaluate(`document.querySelector('fieldset input').value`), 'Título editado');
  await page.evaluate(`window.studyMock.status = 200`);
  await page.evaluate(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]')[1].click()`);
  await page.evaluate(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]')[0].click()`);
  await page.evaluate(click('Guardar tareas'));
  await page.waitFor(`document.body.textContent.includes('Nueva versión guardada')`);
  const rows = await page.evaluate(`JSON.parse(window.studyMock.calls.filter(c => c.method === 'PUT').at(-1).body).tasks`);
  assert.equal(rows[0].id, 'legacy-task'); assert.equal(rows[0].evaluation, 'automatic'); assert.equal(rows[0].completionActor, 'participant'); assert.equal(rows[0].condition.value, 'detalle-pago');
  assert.deepEqual(rows[0].condition.values, ['detalle-pago', 'inicio']);
  assert.equal(rows[1].id, 'legacy-auto'); assert.equal(rows[1].condition.type, 'hotspot');
  await page.evaluate(`[...document.querySelectorAll('fieldset:first-of-type input[type=radio]')].find(r => r.closest('label').textContent.includes('Sin meta')).click()`);
  await page.evaluate(setValue('fieldset input', ''));
  const calls = await page.evaluate('window.studyMock.calls.length');
  await page.evaluate(click('Guardar tareas'));
  await page.waitFor(`!!document.querySelector('input[aria-invalid="true"]')`);
  assert.equal(await page.evaluate('window.studyMock.calls.length'), calls);
  await page.evaluate(setValue('fieldset input', 'Tarea manual'));
  await page.evaluate(click('Guardar tareas'));
  await page.waitFor(`window.studyMock.calls.filter(c => c.method === 'PUT').length === 3`);
  const manual = await page.evaluate(`JSON.parse(window.studyMock.calls.filter(c => c.method === 'PUT').at(-1).body).tasks[0]`);
  assert.equal(manual.evaluation, 'manual'); assert.equal(manual.condition, undefined);
  await page.evaluate(setValue('input[type=url]', 'javascript:alert(1)'));
  await page.evaluate(click('Guardar URL'));
  await page.waitFor(`document.body.textContent.includes('Escribe una URL completa')`);
  assert.equal(await page.evaluate(`window.studyMock.calls.some(c => c.method === 'PATCH')`), false);
  await page.evaluate(click('Copiar enlace para participantes'));
  await page.waitFor(`window.studyMock.copied.includes('/share/demo')`);
  assert.deepEqual(await page.evaluate('window.studyMock.clipboardCalls'), [{ pending: true }, { pending: true }]);
  await page.evaluate(`window.studyMock.screens = []`);
  await page.evaluate(click('Actualizar pantallas'));
  await page.waitFor(`document.body.textContent.includes('Abre tu prototipo una vez y vuelve')`);
});


test('opening a manual goal keeps the specialist in charge when the title is saved', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: { manualGoal: true } });
  t.after(page.close);
  await page.waitFor(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]').length === 2`);
  await page.evaluate(setValue('fieldset input', 'Título retocado'));
  await page.evaluate(click('Guardar tareas'));
  await page.waitFor(`document.body.textContent.includes('Nueva versión guardada')`);
  const row = await page.evaluate(`JSON.parse(window.studyMock.calls.filter(c => c.method === 'PUT').at(-1).body).tasks[0]`);
  assert.equal(row.evaluation, 'manual');
  assert.equal(row.completionActor, 'moderator');
  assert.equal(row.title, 'Título retocado');
  assert.equal(row.condition.value, 'detalle-pago');
  assert.deepEqual(row.condition.values, ['detalle-pago', 'inicio']);
});

test('clipboard denial reveals selectable public content, while denied access reveals no content', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: {} });
  t.after(page.close);
  await page.waitFor(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]').length === 2`);
  await page.evaluate(`window.studyMock.clipboardDenied = true; window.copyUnhandled = []; window.addEventListener('unhandledrejection', event => window.copyUnhandled.push(event.reason?.message));`);
  await page.evaluate(click('Copiar prompt para Claude'));
  await page.waitFor(`!!document.querySelector('textarea[readonly]')`);
  const prompt = await page.evaluate(`document.querySelector('textarea[readonly]').value`);
  assert.ok(prompt.includes('Encontrar un pago'));
  assert.ok(prompt.includes('<script'));
  assert.ok(!prompt.includes('Criterio privado de prueba'));
  assert.equal(await page.evaluate(`document.body.textContent.includes('cópialo manualmente')`), true);
  await page.evaluate(`document.querySelector('textarea[readonly]').focus()`);
  assert.equal(await page.evaluate(`(() => { const e = document.querySelector('textarea[readonly]'); return e.selectionStart === 0 && e.selectionEnd === e.value.length; })()`), true);
  await page.evaluate(click('Copiar enlace para participantes'));
  await page.waitFor(`document.querySelector('textarea[readonly]')?.value.includes('/share/demo')`);
  for (const [status, message] of [[401, 'Tu sesión venció'], [403, 'No tienes permiso']]) {
    await page.evaluate(`window.studyMock.status = ${status}`);
    await page.evaluate(click('Copiar prompt para Claude'));
    await page.waitFor(`document.body.textContent.includes(${JSON.stringify(message)})`);
    assert.equal(await page.evaluate(`!!document.querySelector('textarea[readonly]')`), false);
  }
  assert.deepEqual(await page.evaluate('window.copyUnhandled'), []);
});

test('legacy clipboard API still copies, and missing API still offers manual copy', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: {} });
  t.after(page.close);
  await page.waitFor(`document.querySelectorAll('fieldset:first-of-type input[type=checkbox]').length === 2`);
  await page.evaluate(`delete navigator.clipboard.write`);
  await page.evaluate(click('Copiar prompt para Claude'));
  await page.waitFor(`window.studyMock.copied.includes('Encontrar un pago')`);
  await page.evaluate(`Object.defineProperty(navigator, 'clipboard', { value: undefined })`);
  await page.evaluate(click('Copiar enlace para participantes'));
  await page.waitFor(`document.querySelector('textarea[readonly]')?.value.includes('/share/demo')`);
});


test('empty goals use manual selection, saved missing goals survive, and steps reflect actions', { skip: !chromePath }, async t => {
  for (const savedGoal of [false, true]) {
    const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: { emptyGoal: true, savedGoal } });
    t.after(page.close);
    await page.waitFor(`document.querySelectorAll('input[type=checkbox]').length >= 2`);
    await page.evaluate(`window.studyMock.screens = ['', '   ']`);
    await page.evaluate(click('Actualizar pantallas'));
    await page.waitFor(`document.querySelectorAll('input[type=checkbox]').length === ${savedGoal ? 1 : 0} && document.querySelectorAll('input[type=radio]').length === 1`);
    assert.equal(await page.evaluate(`Array.from(document.querySelectorAll('input[type=radio], input[type=checkbox]')).every(r => r.closest('label').textContent.trim())`), true);
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(savedGoal ? 'input[type=checkbox]:checked' : 'input[type=radio]:checked')}).closest('label').textContent.includes(${JSON.stringify(savedGoal ? 'meta-guardada' : 'Sin meta')})`), true);
    await page.evaluate(click('Guardar tareas'));
    await page.waitFor(`window.studyMock.calls.some(c => c.method === 'PUT')`);
    const task = await page.evaluate(`JSON.parse(window.studyMock.calls.find(c => c.method === 'PUT').body).tasks[0]`);
    assert.equal(task.evaluation, savedGoal ? 'automatic' : 'manual');
    assert.equal(task.condition?.value, savedGoal ? 'meta-guardada' : undefined);
  }
  const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: { noTasks: true } });
  t.after(page.close);
  await page.waitFor(`document.body.textContent.includes('Detecté')`);
  const states = () => page.evaluate(`Array.from(document.querySelectorAll('ol > li > span')).map(e => e.textContent)`);
  assert.deepEqual(await states(), ['Pendiente', 'Pendiente', 'Listo', 'Pendiente']);
  assert.equal(await page.evaluate(`document.querySelector('#prompt-help').textContent`), 'Guarda las tareas primero');
  assert.equal(await page.evaluate(`Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Actualizar pantallas').closest('li') === document.querySelectorAll('ol > li')[2]`), true);
  await page.evaluate(click('Agregar tarea'));
  assert.equal(await page.evaluate("document.querySelector('select option[value=automatic]').disabled"), true);
  assert.equal(await page.evaluate("Array.from(document.querySelectorAll('select')).find(s => s.closest('label').textContent.startsWith('Evaluación')).value"), 'manual');
  await page.evaluate(setValue('fieldset input', 'Mi tarea'));
  await page.evaluate(setValue('fieldset textarea', 'Haz esto'));
  await page.evaluate(click('Guardar tareas'));
  await page.waitFor(`document.body.textContent.includes('Nueva versión guardada')`);
  assert.deepEqual(await states(), ['Listo', 'Pendiente', 'Listo', 'Pendiente']);
  await page.evaluate(click('Copiar prompt para Claude'));
  await page.waitFor(`window.studyMock.copied.includes('Mi tarea')`);
  assert.deepEqual(await states(), ['Listo', 'Listo', 'Listo', 'Pendiente']);
  await page.evaluate(click('Copiar enlace para participantes'));
  await page.waitFor(`window.studyMock.copied.includes('/share/demo')`);
  assert.deepEqual(await states(), ['Listo', 'Listo', 'Listo', 'Listo']);
  await page.evaluate(`window.studyMock.screens = []`);
  await page.evaluate(click('Actualizar pantallas'));
  await page.waitFor(`document.body.textContent.includes('Aún no hay pantallas. Abre tu prototipo y vuelve')`);
  assert.deepEqual(await states(), ['Listo', 'Listo', 'Pendiente', 'Listo']);
});

test('invalid saved goals display and save as manual, while a screen enables automatic evaluation', { skip: !chromePath }, async t => {
  for (const invalidGoal of ['absent', 'missing-value', 'empty', 'blank']) {
    const page = await renderInChrome({ component: 'test/fixtures/study-simple.jsx', exportName: 'StudySimpleFixture', props: { invalidGoal } });
    t.after(page.close);
    await page.waitFor("document.querySelectorAll('input[type=checkbox]').length === 2 && document.querySelectorAll('input[type=radio]').length === 1");
    const evaluation = "Array.from(document.querySelectorAll('select')).find(s => s.closest('label').textContent.startsWith('Evaluación'))";
    assert.equal(await page.evaluate(`(${evaluation}).value`), 'manual');
    assert.equal(await page.evaluate(`(${evaluation}).querySelector('[value=automatic]').disabled`), true);
    assert.equal(await page.evaluate("document.body.textContent.includes('Elige una meta para evaluar automáticamente')"), true);
    await page.evaluate(click('Guardar tareas'));
    await page.waitFor("window.studyMock.calls.some(c => c.method === 'PUT')");
    const task = await page.evaluate("JSON.parse(window.studyMock.calls.find(c => c.method === 'PUT').body).tasks[0]");
    assert.equal(task.evaluation, 'manual');
    assert.equal(task.condition, undefined);
    await page.evaluate("document.querySelector('input[type=checkbox]').click()");
    await page.waitFor(`(${evaluation}).value === 'automatic'`);
    assert.equal(await page.evaluate(`(${evaluation}).querySelector('[value=automatic]').disabled`), false);
  }
});
