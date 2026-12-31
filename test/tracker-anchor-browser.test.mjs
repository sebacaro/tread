import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromePath, renderInChrome } from './browser.mjs';
import { loadTs } from './load-ts.mjs';

const { projectClick } = loadTs('../lib/heatmap-projection.ts');

// A 390x932 app shell with controls placed in different ways below the middle of the screen.
const page = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0 }
  #phone { position: relative; width: 390px; height: 932px; display: flex; flex-direction: column; overflow: hidden }
  button { display: block; margin: 0; padding: 0; border: 0; height: 60px; width: 100px }
  .scroll { height: 300px; overflow-y: auto }
  #from-top { position: absolute; top: 500px; left: 20px }
  .card { position: relative; height: 200px }
  #card-badge { position: absolute; bottom: 0; left: 0; height: 20px }
  .footer { margin-top: auto; height: 60px }
  .tabbar { position: absolute; left: 0; right: 0; bottom: 0; height: 80px }
  #raised { position: absolute; top: -18px; left: 140px }
  #floating { position: absolute; right: 14px; bottom: 208px; width: 60px }
  #low { position: absolute; left: 150px; bottom: 40px }
  #nth-host button:first-child { position: absolute; left: 260px; bottom: 40px }
  #picture { position: absolute; left: 250px; top: 100px; width: 60px; height: 60px }
  /* Ends exactly at the edge only because of this screen height. */
  #flush { position: absolute; left: 280px; top: 872px }
</style>
<main id="phone" data-screen="home">
  <div class="scroll"></div>
  <div class="card"><button id="card-badge">badge</button></div>
  <button id="from-top">from top</button>
  <button id="low">low</button>
  <nav class="tabbar"><button id="tab">tab</button><button id="raised">raised</button></nav>
  <button id="floating">floating</button>
  <footer class="footer"><button id="footer">footer</button></footer>
  <div id="nth-host"><button id="nth">nth</button></div>
  <img id="picture" aria-label="picture" src="/pixel.svg" onload="window.imageLoads = (window.imageLoads || 0) + 1">
  <button id="flush">flush</button>
</main>
<input type="checkbox" id="pt-consent"><button id="briefStart">Comenzar</button>
<script>
  window.sent = [];
  window.fetch = (url, options) => {
    if (options.method === 'GET') return Promise.resolve(Response.json({status:'active'}));
    window.sent.push({ url, body: JSON.parse(options.body) });
    return Promise.resolve({ ok: true, status: 201, json: async () => ({}) });
  };
</script>
<script src="/tracker.js" data-project-id="p" data-token="t" data-api-base="https://dashboard.example"></script>`;

// Firefox and older Safari have no computedStyleMap.
const withoutStyleMap = page.replace('<script>', '<script>delete Element.prototype.computedStyleMap;');

const lower = ['from-top', 'card-badge', 'tab', 'raised', 'floating', 'footer', 'low', 'nth', 'picture', 'flush'];
const labels = ['from top', 'badge', 'tab', 'raised', 'floating', 'footer', 'low', 'nth', 'picture', 'flush'];

async function anchors(t, html, bottom) {
  const browser = await renderInChrome({ routes: {
    '/': { type: 'text/html', body: html },
    '/pixel.svg': { type: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' },
    '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url)) },
  } });
  t.after(browser.close);
  await browser.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 932, deviceScaleFactor: 1, mobile: false });
  await browser.waitFor('window.PrototypeTracker && document.readyState === "complete"');
  await browser.evaluate(`(async () => {
    const click = (id) => {
      const rect = document.getElementById(id).getBoundingClientRect();
      document.getElementById(id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }));
    };
    document.getElementById('pt-consent').click();
    click('briefStart');
    window.changes = [];
    new MutationObserver((records) => window.changes.push(...records.map((record) => record.type)))
      .observe(document.getElementById('phone'), { subtree: true, childList: true, attributes: true, characterData: true });
    ${JSON.stringify(lower)}.forEach(click);
    window.PrototypeTracker.finish();
    await new Promise((resolve) => setTimeout(resolve, 100));
  })()`);
  await browser.waitFor('window.sent.some((request) => request.url.endsWith("/api/ingest") && request.body.events?.some(e => e.type === "click"))');
  const events = await browser.evaluate('window.sent.filter((r) => r.url.endsWith("/api/ingest")).flatMap((r) => (r.body.events ?? [])).filter((e) => e.type === "click")');
  assert.deepEqual(events.map((event) => [event.label, event.anchor ?? 'top']),
    labels.map((label) => [label, bottom.includes(label) ? 'bottom' : 'top']));
  // Measuring a click only reads: nothing in the participant's page changes or runs again.
  assert.deepEqual(await browser.evaluate('window.changes'), []);
  assert.equal(await browser.evaluate('window.imageLoads'), 1);
  return Object.fromEntries(events.map((event) => [event.label, { ...event, drawn: projectClick(event, 390, 844).y }]));
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1, `drawn at y=${actual}, expected ${expected}`);
const skip = !chromePath && 'Chrome not found (set CHROME_PATH)';

test('the tracker anchors to the bottom only what is fixed to the bottom', { skip }, async (t) => {
  const drawn = await anchors(t, page, ['tab', 'raised', 'floating', 'footer', 'low', 'nth']);
  near(drawn['from top'].drawn, 530);
  // 70px above the bottom edge on both screens, also when only a structural selector positions it.
  near(drawn.low.drawn, 774);
  near(drawn.nth.drawn, 774);
});

test('without computedStyleMap only a bottom bar changes how a click is drawn', { skip }, async (t) => {
  const bars = ['tab', 'raised', 'footer'];
  const drawn = await anchors(t, withoutStyleMap, bars);
  // Unknown anchoring: no layout is sent, so the click is drawn as the published version does (its fraction of the
  // height), and never past the capture.
  for (const label of labels.filter((label) => !bars.includes(label))) {
    const click = drawn[label];
    assert.deepEqual([click.frameW, click.frameH, click.scrollTop], [undefined, undefined, undefined], label);
    near(click.drawn, click.y * 844);
    assert.ok(click.drawn <= 844, label);
  }
  // The reported case: 6.6px away from the control, not 88px.
  near(drawn.low.drawn, 862 * 844 / 932);
  near(drawn.footer.drawn, 814);
});
