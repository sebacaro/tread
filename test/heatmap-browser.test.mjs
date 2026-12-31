import assert from 'node:assert/strict';
import test from 'node:test';
import { chromePath, renderInChrome } from './browser.mjs';

// A 390x844 capture. The participant saw the same layout on a shorter screen (390x664, browser bars),
// so an element 129px from the top, or 40px above the bottom bar's edge, is at those same pixels.
const capture = '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"><rect width="390" height="844" fill="#eee"/></svg>';
const size = { frameW: 390, frameH: 664 };

async function painted(t, points) {
  const page = await renderInChrome({
    component: 'components/session-heatmap.tsx',
    exportName: 'SessionHeatmap',
    props: { screenshotUrl: '/capture.svg', points: points.map((point) => ({ hitType: 'hit', screen: null, ...point })) },
    routes: { '/capture.svg': { type: 'image/svg+xml', body: capture } },
  });
  t.after(page.close);
  await page.waitFor(`document.querySelector('canvas')?.width > 0`);
  // Vertical center of what was drawn in the column x=67, in capture pixels.
  const y = await page.waitFor(`(() => {
    const canvas = document.querySelector('canvas');
    const column = canvas.getContext('2d').getImageData(Math.round(canvas.width * 67 / 390), 0, 1, canvas.height).data;
    let sum = 0, weight = 0;
    for (let row = 0; row < canvas.height; row++) { sum += row * column[row * 4 + 3]; weight += column[row * 4 + 3]; }
    return weight && sum / weight * 844 / canvas.height;
  })()`);
  return { y, text: await page.evaluate('document.body.textContent') };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 3, `drawn at y=${actual.toFixed(1)}, expected ${expected}`);
const skip = !chromePath && 'Chrome not found (set CHROME_PATH)';

test('a click from a shorter screen lands on the tapped element', { skip }, async (t) => {
  near((await painted(t, [{ x: 67 / 390, y: 129 / 664, ...size }])).y, 129);
});

test('a click on the bottom bar stays on the bottom bar', { skip }, async (t) => {
  near((await painted(t, [{ x: 67 / 390, y: 624 / 664, ...size, anchor: 'bottom' }])).y, 804);
});

test('a click after scrolling lands on the content, not on the screen position', { skip }, async (t) => {
  near((await painted(t, [{ x: 67 / 390, y: 129 / 664, ...size, scrollTop: 200 }])).y, 329);
});

test('clicks below the capture are reported instead of silently lost', { skip }, async (t) => {
  const { text } = await painted(t, [
    { x: 67 / 390, y: 129 / 664, ...size },
    { x: 67 / 390, y: 400 / 664, ...size, scrollTop: 900 },
  ]);
  assert.match(text, /1 clic queda bajo el borde de la captura/);
});

test('clicks without a recorded size are drawn as before', { skip }, async (t) => {
  near((await painted(t, [{ x: 67 / 390, y: 0.5 }])).y, 422);
});

test('in Scroll mode the capture follows the screen picked there', { skip }, async (t) => {
  const svg = { type: 'image/svg+xml', body: capture };
  const page = await renderInChrome({
    component: 'components/session-heatmap.tsx',
    exportName: 'SessionHeatmap',
    props: { screenshotUrl: null, points: [], projectId: 'p', screenshots: [{ screen: 'anchor', url: '/anchor.svg' }, { screen: 'home', url: '/home.svg' }] },
    routes: {
      '/api/projects/p/heatmap-background': { type: 'application/json', body: '{"candidates":[]}' },
      '/anchor.svg': svg,
      '/home.svg': svg,
      '/api/projects/p/attention': { type: 'application/json', body: JSON.stringify({ cells: ['anchor', 'home', 'sin-captura'].map((screen) => ({ screen, gridX: 1, gridY: 1, count: 1 })) }) },
    },
  });
  t.after(page.close);
  const press = (label) => page.evaluate(`[...document.querySelectorAll('button')].find((b) => b.textContent === '${label}').click()`);
  const image = `(document.querySelector('img')?.getAttribute('src') ?? null)`;
  await page.waitFor(`!!document.querySelector('img')`);

  await press('anchor');
  await press('Movimiento');
  await page.waitFor(`!!document.querySelector('[aria-label="Pantalla del mapa de movimiento"]')`);
  await press('home');
  await page.waitFor(`${image} === '/home.svg'`, 2000);

  // Never another screen's capture: without one, say so and keep the screen picker.
  await press('sin-captura');
  await page.waitFor(`document.body.textContent.includes('No hay una grabación utilizable')`, 2000);
  assert.equal(await page.evaluate(image), null);
  // A missing capture is not a storage failure.
  assert.equal(await page.evaluate(`document.querySelector('[role=alert]')?.textContent ?? null`), null);

  await press('Clics');
  await page.waitFor(`${image} === '/anchor.svg'`, 2000);
});

const png = { type: 'image/svg+xml', body: capture };
const two = [{ screen: 'accesos', url: '/a.svg' }, { screen: 'home', url: '/h.svg' }];
const metric = (screen) => ({ screen, participants: 1, avgDurationMs: 1000, successRate: 0, elements: [{ key: 'k', label: 'Historial', kind: 'misclick', clicks: 1, clickShare: 1, avgDurationMs: 1000, participants: 1 }] });

async function render(t, props) {
  const page = await renderInChrome({ component: 'components/session-heatmap.tsx', exportName: 'SessionHeatmap', props, routes: { '/a.svg': png, '/h.svg': png } });
  t.after(page.close);
  await page.waitFor(`document.querySelector('img')?.complete`);
  return page;
}

test('a phone capture fits whole, with no inner scroll hiding the bottom bar', { skip }, async (t) => {
  const page = await render(t, { screenshotUrl: '/a.svg', points: [] });
  // Tests run without Tailwind, so this reads the width limit that keeps the capture inside the 70vh box.
  await page.waitFor(`document.querySelector('img').parentElement.style.maxWidth.includes('vh')`, 3000);
});

test('it opens on a screen that has clicks, and never keeps the previous capture', { skip }, async (t) => {
  const page = await render(t, { screenshotUrl: null, screenshots: two, points: [{ x: 0.5, y: 0.5, hitType: 'stray', screen: 'home' }] });
  assert.equal(await page.evaluate(`document.querySelector('img').getAttribute('src')`), '/h.svg');
  await page.evaluate(`window.previous = document.querySelector('img'); [...document.querySelectorAll('button')].find((b) => b.textContent === 'accesos').click()`);
  await page.waitFor(`document.querySelector('img').getAttribute('src') === '/a.svg'`, 2000);
  assert.equal(await page.evaluate(`document.querySelector('img') === window.previous`), false);
});

test('results of an activity version show clicks, not hotspot success', { skip }, async (t) => {
  const props = { screenshotUrl: '/a.svg', screenshots: [two[1]], points: [], screenMetrics: [metric('home')] };
  const versioned = await (await render(t, { ...props, version: 3 })).evaluate('document.body.textContent');
  assert.match(versioned, /Historial/);
  assert.doesNotMatch(versioned, /Tasa de éxito|Clic fallido/);
  const legacy = await (await render(t, { ...props, version: 0 })).evaluate('document.body.textContent');
  assert.match(legacy, /Tasa de éxito/);
});

test('a screen with clicks but no capture still gets its tab, never another screen image', { skip }, async (t) => {
  const page = await render(t, { screenshotUrl: '/a.svg', screenshots: [two[0]], points: [{ x: 0.5, y: 0.5, hitType: 'stray', screen: 'full' }] });
  await page.waitFor(`document.body.textContent.includes('Sin captura de la pantalla full')`, 2000);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[aria-label="Pantalla del mapa de calor de clics"] button')].map((b) => b.textContent)`), ['accesos', 'full']);
  assert.match(await page.evaluate(`document.querySelector('img').getAttribute('src')`), /^data:image\/svg\+xml/);
});

test('with a single uploaded capture, clicks from several screens are not piled on it', { skip }, async (t) => {
  const click = (screen) => ({ x: 0.5, y: 0.5, hitType: 'stray', screen });
  const page = await render(t, { screenshotUrl: '/a.svg', points: [click('home'), click('settings')] });
  await page.waitFor(`document.body.textContent.includes('Sin captura de la pantalla home')`, 2000);
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('[aria-label="Pantalla del mapa de calor de clics"] button')].map((b) => b.textContent)`), ['home', 'settings']);
  assert.match(await page.evaluate(`document.querySelector('img').getAttribute('src')`), /^data:/);
});

test('a narrow tall phone capture also fits whole', { skip }, async (t) => {
  const tall = { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="812"/>' };
  const page = await renderInChrome({ component: 'components/session-heatmap.tsx', exportName: 'SessionHeatmap', props: { screenshotUrl: '/t.svg', points: [] }, routes: { '/t.svg': tall } });
  t.after(page.close);
  await page.waitFor(`document.querySelector('img')?.parentElement.style.maxWidth.includes('vh')`, 3000);
});

test('all click types keep their heat and get distinct markers and per-screen counts', { skip }, async (t) => {
  const points = ['hit', 'stray', 'miss'].map((hitType, index) => ({ x: (index + 1) / 4, y: 0.5, hitType, screen: 'home' }));
  const page = await render(t, { screenshotUrl: null, screenshots: two, points: [...points, { x: 0.5, y: 0.5, hitType: 'miss', screen: 'accesos' }] });
  await page.waitFor(`document.querySelector('canvas')?.width > 0`);
  await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'home').click()`);
  await page.waitFor(`document.querySelector('img').getAttribute('src') === '/h.svg'`);
  const legend = () => page.evaluate(`document.querySelector('[aria-label="Tipos de clic en la pantalla seleccionada"]').textContent`);
  assert.match(await legend(), /Hotspot \(hit\): 1/);
  assert.match(await legend(), /\(stray\): 1/);
  assert.match(await legend(), /\(miss\): 1/);
  // Inspect pixels at the top edge of each marker; density alone cannot produce these opaque colors.
  // The canvas repaints after the screen switch and the image load, so wait for that paint
  // before judging it: the same exact colors must appear, only later.
  const marked = `(() => {
    const c = document.querySelector('canvas'), ctx = c.getContext('2d'), scale = devicePixelRatio || 1;
    return [[3,105,161], [126,34,206], [190,18,60]].map((rgb, k) => {
      const x = c.width * (k + 1) / 4, y = c.height / 2;
      const data = ctx.getImageData(Math.round(x - 7*scale), Math.round(y - 7*scale), Math.round(14*scale), Math.round(14*scale)).data;
      for (let j = 0; j < data.length; j += 4) {
        if (data[j + 3] === 255 && rgb.every((v, n) => data[j + n] === v)) return true;
      }
      return false;
    });
  })()`;
  await page.waitFor(`${marked}.every(Boolean)`, 5000).catch(() => {});
  const painted = await page.evaluate(marked);
  for (const [i, ok] of painted.entries()) assert.ok(ok, `marker ${i} is painted`);
  await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.textContent === 'accesos').click()`);
  await page.waitFor(`document.querySelector('img').getAttribute('src') === '/a.svg'`);
  assert.match(await legend(), /\(hit\): 0/);
  assert.match(await legend(), /\(stray\): 0/);
  assert.match(await legend(), /\(miss\): 1/);
});
