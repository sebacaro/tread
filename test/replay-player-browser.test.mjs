import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { chromePath, renderInChrome } from './browser.mjs';

// A screen that is hidden at first and enters with a fade from opacity 0 when it becomes active.
function recording() {
  let id = 0;
  const node = (type, rest) => ({ type, id: ++id, ...rest });
  const element = (tagName, attributes, childNodes = []) => node(2, { tagName, attributes, childNodes });
  const text = (textContent, isStyle) => node(3, { textContent, isStyle });
  const css = `
    @keyframes fade-up { from { opacity: 0; transform: translateY(14px) } to { opacity: 1; transform: none } }
    .view { display: none }
    .view.is-on { display: block }
    .view.is-on > * { animation: fade-up 420ms ease 40ms both }
    .view.is-on::after { content: 'x'; animation: fade-up 420ms ease both }
  `;
  const title = element('h2', { id: 'title' }, [text('Todos los accesos')]);
  const grid = element('div', { id: 'grid', class: 'access-grid' }, [text('Northwind Pay')]);
  const view = element('section', { id: 'view', class: 'view' }, [title, grid]);
  const html = element('html', {}, [element('head', {}, [element('style', {}, [text(css, true)])]), element('body', {}, [view])]);
  const document = node(0, { childNodes: [html] });
  const start = 1_700_000_000_000;
  return [
    { type: 4, timestamp: start, data: { href: 'https://proto.example.test/', width: 390, height: 844 } },
    // Real recordings take the first snapshot a few milliseconds after the first event.
    { type: 2, timestamp: start + 5, data: { node: document, initialOffset: { top: 0, left: 0 } } },
    { type: 3, timestamp: start + 1000, data: { source: 0, texts: [], removes: [], adds: [], attributes: [{ id: view.id, attributes: { class: 'view is-on' } }] } },
    ...[2, 7, 9].map((type, index) => ({ type: 3, timestamp: start + 2000 + index * 1000,
      data: { source: 2, type, id: grid.id, x: 120, y: 150 } })),
    { type: 5, timestamp: start + 8000, data: { tag: 'task-end', payload: {} } },
  ];
}

const inFrame = (selector, pseudo) => `(() => {
  const frame = document.querySelector('iframe');
  const element = frame?.contentDocument.querySelector('${selector}');
  return element ? Number(frame.contentWindow.getComputedStyle(element, ${JSON.stringify(pseudo ?? null)}).opacity) : null;
})()`;

const seek = (ms) => `(() => {
  const slider = document.querySelector('input[type=range]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '${ms}');
  slider.dispatchEvent(new Event('input', { bubbles: true }));
})()`;

const button = (label) => `[...document.querySelectorAll('button')].find((b) => b.textContent === '${label}')`;
const frames = 'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))';

test('replay shows entry-animated content when seeking or paused', { skip: !chromePath && 'Chrome not found (set CHROME_PATH)' }, async (t) => {
  const page = await renderInChrome({
    component: 'components/replay-player.tsx',
    exportName: 'ReplayPlayer',
    props: { projectId: 'p', editor: false, manifest: { sessionId: 's', chunks: [{ seq: 0 }], markers: [], taskStartedAt: null } },
    routes: { '/api/projects/p/sessions/s/replay/chunks/0': { type: 'application/octet-stream', body: gzipSync(JSON.stringify(recording())) } },
  });
  t.after(page.close);
  await page.waitFor(`${button('Reproducir')}?.disabled === false`);

  await t.test('seeking while paused', async () => {
    await page.evaluate(seek(4000));
    await page.evaluate(frames);
    assert.equal(await page.evaluate(inFrame('#grid')), 1);
    assert.equal(await page.evaluate(inFrame('#title')), 1);
    assert.equal(await page.evaluate(inFrame('#view', '::after')), 1);
  });

  await t.test('seeking back to the very start rebuilds the first screen', async () => {
    const classes = `document.querySelector('iframe').contentDocument.querySelector('#view').className.replace(/ :hover/g, '')`;
    await page.evaluate(seek(4000));
    await page.evaluate(frames);
    assert.equal(await page.evaluate(classes), 'view is-on');
    await page.evaluate(seek(0));
    await page.evaluate(frames);
    assert.equal(await page.evaluate(classes), 'view');
  });

  await t.test('entry animations still run during playback, and pausing keeps the content visible', async () => {
    await page.evaluate(seek(900));
    await page.evaluate(`${button('Reproducir')}.click()`);
    await page.waitFor(`(() => { const o = ${inFrame('#grid')}; return o > 0 && o < 1; })()`, 3000);
    await page.evaluate(`${button('Pausar')}.click()`);
    await page.evaluate(frames);
    assert.equal(await page.evaluate(inFrame('#grid')), 1);
  });

  for (const speed of [1, 2]) {
    await t.test(`each click and touch gets a wall-clock ring at ${speed}x with inactivity skipping`, async () => {
      await page.evaluate(`(() => { const select = document.querySelector('select'); select.value = '${speed}'; select.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      for (const offset of [1900, 2900, 3900]) {
        await page.evaluate(seek(offset));
        assert.equal(await page.evaluate(`document.querySelectorAll('[data-replay-tap]').length`), 0);
        await page.evaluate(`${button('Reproducir')}.click()`);
        await page.waitFor(`document.querySelector('[data-replay-tap]')`);
        const ring = await page.evaluate(`(() => { const tap = document.querySelector('[data-replay-tap]'); return {left:tap.style.left,top:tap.style.top,duration:tap.getAnimations()[0].effect.getTiming().duration}; })()`);
        assert.deepEqual(ring, { left: '120px', top: '150px', duration: 700 });
        assert.equal(await page.evaluate(`document.querySelector('input[type=checkbox]').checked`), true);
        await page.evaluate(`${button('Pausar')}.click()`);
        assert.equal(await page.evaluate(`document.querySelectorAll('[data-replay-tap]').length`), 0);
      }
    });
  }
  await t.test('reduced motion fades without expansion and expires in wall-clock time', async () => {
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await page.evaluate(seek(1900));
    await page.evaluate(`document.querySelector('iframe').parentElement.parentElement.parentElement.style.width = '195px'`);
    await page.evaluate(frames);
    await page.evaluate(`${button('Reproducir')}.click()`);
    await page.waitFor(`document.querySelector('[data-replay-tap]')`);
    assert.deepEqual(await page.evaluate(`document.querySelector('[data-replay-tap]').getAnimations()[0].effect.getKeyframes().map(f => f.transform)`),
      ['translate(-50%, -50%) scale(1)', 'translate(-50%, -50%) scale(1)']);
    assert.equal(await page.evaluate(`(() => { const tap = document.querySelector('[data-replay-tap]').getBoundingClientRect(); const frame = document.querySelector('iframe').getBoundingClientRect(); return Math.round(tap.left + tap.width / 2 - frame.left); })()`), 60);
    await page.waitFor(`!document.querySelector('[data-replay-tap]')`);
    await page.evaluate(`${button('Pausar')}.click()`);
  });
});
