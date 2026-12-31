import assert from 'node:assert/strict';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromePath, renderInChrome } from './browser.mjs';

function recording() {
  let id = 0;
  const node = (type, rest) => ({ type, id: ++id, ...rest });
  const text = textContent => node(3, { textContent });
  const el = (tagName, attributes, childNodes = []) => node(2, { tagName, attributes, childNodes });
  const phone = el('main', { id: 'phone', 'data-screen': 'home', style: 'position:absolute;left:100px;top:60px;width:390px;height:844px;background:#eff6ff;font:20px sans-serif;color:#172554' }, [
    el('h1', { style: 'margin:30px 20px' }, [text('Pantalla automática')]),
    el('button', { id: 'target', onclick: 'window.parent.pwned=true', style: 'position:absolute;left:20px;top:180px;width:100px;height:60px;background:#2563eb;color:white;border:0' }, [text('Continuar')]),
    el('div', { class: 'rr-block', style: 'position:absolute;top:300px;left:20px;width:150px;height:30px;background:#ddd' }),
    el('script', {}, [text('window.parent.pwned=true')]),
  ]);
  const doc = node(0, { childNodes: [el('html', {}, [el('head', {}), el('body', { style: 'margin:0' }, [phone])])] });
  return [
    { type: 4, timestamp: 1000, data: { href: 'https://prototype.invalid', width: 1024, height: 1000 } },
    { type: 2, timestamp: 1005, data: { node: doc, initialOffset: { top: 0, left: 0 } } },
    { type: 3, timestamp: 1100, data: { source: 0, texts: [], adds: [], removes: [], attributes: [{ id: phone.id, attributes: { 'data-screen': 'detail' } }] } },
    { type: 5, timestamp: 2000, data: { tag: 'end', payload: {} } },
  ];
}
const routes = {
  '/api/projects/p/heatmap-background': { type: 'application/json', body: JSON.stringify({ candidates: [{ sessionId: 's', timestamp: 1500, scrollTop: 100 }] }) },
  '/api/projects/p/sessions/s/replay': { type: 'application/json', body: JSON.stringify({ chunks: [{ seq: 0, firstTs: new Date(1000).toISOString(), hasFullSnapshot: true }] }) },
  '/api/projects/p/sessions/s/replay/chunks/0': { type: 'application/octet-stream', body: gzipSync(JSON.stringify(recording())) },
};

test('automatic heatmap crops the recorded screen, applies mutations, aligns heat and never enables scripts', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'components/session-heatmap.tsx', exportName: 'SessionHeatmap',
    props: { projectId: 'p', screenshotUrl: null, points: Array.from({ length: 20 }, () => ({ screen: 'detail', x: 70 / 390, y: 210 / 844, frameW: 390, frameH: 844, scrollTop: 100, hitType: 'hit' })) }, routes });
  t.after(page.close);
  await page.waitFor(`!!document.head && !!document.querySelector('[data-replay-surface]')`);
  await page.evaluate(`(() => { const s=document.createElement('style');s.textContent='body{margin:20px;font:14px sans-serif}.relative{position:relative}.absolute{position:absolute}.inset-0{inset:0}.mx-auto{margin:auto}.max-w-\\\\[420px\\\\]{max-width:420px}canvas{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}[data-replay-surface]{max-width:420px;margin:auto}';document.head.append(s); })()`);
  await page.waitFor(`document.querySelector('[data-replay-surface]')?.style.height && !document.body.textContent.includes('Cargando fondo')`);
  await page.evaluate(`document.querySelector('[data-replay-surface]').parentElement.style.maxWidth='420px'`);
  await page.evaluate(`new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
  assert.equal(await page.evaluate(`document.querySelector('iframe').getAttribute('sandbox')`), 'allow-same-origin');
  assert.equal(await page.evaluate(`window.pwned === undefined`), true);
  assert.equal(await page.evaluate(`document.querySelector('iframe').contentDocument.querySelector('#phone').dataset.screen`), 'detail');
  const alignment = await page.evaluate(`(() => { const host=document.querySelector('[data-replay-surface]');const iframe=document.querySelector('iframe');const target=iframe.contentDocument.querySelector('#target').getBoundingClientRect();const phone=iframe.contentDocument.querySelector('#phone').getBoundingClientRect();const canvas=document.querySelector('canvas');const scale=host.clientWidth/phone.width;const x=(target.left-phone.left+target.width/2)*scale;const y=(target.top-phone.top+target.height/2)*scale;const r=canvas.width/canvas.getBoundingClientRect().width;return {leftDelta: host.getBoundingClientRect().left-canvas.getBoundingClientRect().left, width:host.clientWidth,height:host.clientHeight, alpha:canvas.getContext('2d').getImageData(Math.round(x*r),Math.round(y*r),1,1).data[3]};})()`);
  assert.ok(Math.abs(alignment.leftDelta) < 1, JSON.stringify(alignment));
  assert.ok(alignment.alpha > 0, JSON.stringify(alignment));
  assert.ok(Math.abs(alignment.height / alignment.width - 844 / 390) < .01);
  mkdirSync('artifacts', { recursive: true });
  const screenshot = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync('artifacts/heatmap-automatic-detail.png', Buffer.from(screenshot.data, 'base64'));
  await page.evaluate(`document.querySelector('[data-replay-surface]').parentElement.style.maxWidth='300px'`);
  await page.waitFor(`document.querySelector('canvas').width === 300 * devicePixelRatio`);
  assert.ok(await page.evaluate(`(() => { const c=document.querySelector('canvas');return c.getContext('2d').getImageData(Math.round(70/390*c.width),Math.round(210/390*c.width),1,1).data[3] > 0; })()`));
  const narrow = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
  writeFileSync('artifacts/heatmap-automatic-narrow.png', Buffer.from(narrow.data, 'base64'));
});

test('manual capture wins and missing recordings give a clear message', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ component: 'components/session-heatmap.tsx', exportName: 'SessionHeatmap',
    props: { projectId: 'p', screenshotUrl: null, screenshots: [{ screen: 'detail', url: '/manual.svg' }], points: [{ screen: 'detail', x: .2, y: .2, hitType: 'hit' }] },
    routes: { '/manual.svg': { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"/>' } } });
  t.after(page.close);
  await page.waitFor(`document.querySelector('img')?.complete`);
  assert.equal(await page.evaluate(`document.querySelector('iframe') === null`), true);
  const empty = await renderInChrome({ component: 'components/session-heatmap.tsx', exportName: 'SessionHeatmap', props: { projectId: 'p', screenshotUrl: null, points: [{ screen: 'home', x: .2, y: .2, hitType: 'hit' }] }, routes: {
    '/api/projects/p/heatmap-background': { type: 'application/json', body: '{"candidates":[]}' },
  } });
  t.after(empty.close);
  await empty.waitFor(`document.body.textContent.includes('No hay una grabación utilizable')`);
  assert.equal(await empty.evaluate(`document.querySelector('iframe') === null`), true);
  const screenshot = await empty.send('Page.captureScreenshot', { format: 'png' });
  mkdirSync('artifacts', { recursive: true });
  writeFileSync('artifacts/heatmap-no-recording.png', Buffer.from(screenshot.data, 'base64'));
});


test('screen recorded in the last of four chunks remains usable when click time precedes its mutation', { skip: !chromePath }, async t => {
  const base = Date.parse('2026-12-15T02:03:55.560Z');
  const source = recording();
  const chunks = [
    [{ ...source[0], timestamp: base + 119 }, { ...source[1], timestamp: base + 120 }],
    [{ type: 5, timestamp: base + 161, data: { tag: 'task-start', payload: { taskStartedAtLocal: base } } }],
    [{ type: 5, timestamp: base + 1388, data: { tag: 'intermediate', payload: {} } }],
    [{ ...source[2], timestamp: base + 64440 }, { ...source[3], timestamp: base + 64830 }],
  ];
  const fixtures = {
    '/api/projects/p/heatmap-background': { type: 'application/json', body: JSON.stringify({ candidates: [{ sessionId: 's', timestamp: base + 61291, offsetMs: 61291 }] }) },
    '/api/projects/p/sessions/s/replay': { type: 'application/json', body: JSON.stringify({ chunks: chunks.map((events, seq) => ({ seq, firstTs: new Date(events[0].timestamp).toISOString(), hasFullSnapshot: seq === 0 })) }) },
    ...Object.fromEntries(chunks.map((events, seq) => [`/api/projects/p/sessions/s/replay/chunks/${seq}`, { type: 'application/octet-stream', body: gzipSync(JSON.stringify(events)) }])),
  };
  const page = await renderInChrome({ component: 'components/heatmap-replay-background.tsx', exportName: 'HeatmapReplayBackground', props: { projectId: 'p', screen: 'detail', includeTests: true }, routes: fixtures });
  t.after(page.close);
  await page.waitFor(`!!document.querySelector('[data-replay-surface]') && !document.body.textContent.includes('Cargando fondo')`);
  assert.equal(await page.evaluate(`document.body.textContent.includes('No hay una grabación utilizable')`), false);
  assert.equal(await page.evaluate(`document.querySelector('iframe')?.contentDocument.querySelector('#phone')?.dataset.screen`), 'detail');
});
