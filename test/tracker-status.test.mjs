import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { loadTs } from './load-ts.mjs';
import { chromePath, renderInChrome } from './browser.mjs';

for (const state of ['deleted', 'stopped', 'draft', 'active']) {
  test(`availability hides private data for ${state}`, async () => {
    const keys = [];
    const api = loadTs('../app/api/ingest/route.ts', {
      '@/lib/projects': { getProjectByToken: async () => state === 'deleted' ? null : { id: 'p', status: state, name: 'PRIVATE' } },
      '@/lib/sessions': {}, '@/lib/mousemove': {}, '@/lib/screen-catalog': {}, '@/lib/db': {}, '@/db/schema': {},
      '@/lib/ratelimit': { ingestRatelimit: { limit: async key => { keys.push(key); return { success: true }; } } },
    });
    const request = id => new Request(`https://example.com/api/ingest?projectId=${id}`, { headers: { 'x-project-token': 'fixture', 'x-forwarded-for': '127.0.0.1' } });
    const response = await api.GET(request('p'));
    assert.deepEqual(await response.json(), { status: state === 'active' ? 'active' : 'unavailable' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await (await api.GET(request('other'))).json(), { status: 'unavailable' });
    assert.equal(keys[0], state === 'deleted' ? undefined : 'p:status:127.0.0.1');
  });
  test(`browser consent gate: ${state}`, { skip: !chromePath }, async t => {
    const fixture = `<main id="phone">Prototype</main><script>
      window.requests=[];
      window.fetch=async(url,options)=>{ requests.push({url,method:options.method});
        if(options.method==='GET')return Response.json({status:'${state === 'active' ? 'active' : 'unavailable'}'});
        return new Response(null,{status:202}); };
      </script><script src="/tracker.js" data-project-id="p" data-token="fixture"></script>`;
    const page = await renderInChrome({ routes: {
      '/': { type: 'text/html', body: fixture },
      '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8') },
    } });
    t.after(page.close);
    await page.waitFor('requests.length > 0');
    assert.equal(await page.evaluate("!!document.getElementById('pt-overlay')"), state === 'active');
    assert.equal(await page.evaluate("requests.filter(r=>r.method==='GET').length"), 1);
    if (state !== 'active') {
      assert.equal(await page.evaluate('requests.length'), 1);
      assert.equal(await page.evaluate("sessionStorage.getItem('pt-session:p')"), null);
    }
  });
}

test('status rate limit uses the verified project before consuming its budget', async () => {
  const order = [];
  const api = loadTs('../app/api/ingest/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => { order.push('verify'); return { id: 'p' }; } },
    '@/lib/sessions': {}, '@/lib/mousemove': {}, '@/lib/screen-catalog': {}, '@/lib/db': {}, '@/db/schema': {},
    '@/lib/ratelimit': { ingestRatelimit: { limit: async () => { order.push('limit'); return { success: false }; } } },
  });
  const response = await api.GET(new Request('https://example.com/api/ingest?projectId=p', { headers: { 'x-project-token': 'valid' } }));
  assert.equal(response.status, 429);
  assert.deepEqual(await response.json(), { status: 'unavailable' });
  assert.deepEqual(order, ['verify', 'limit']);
});

test('remote closure removes consent and stops future sends', { skip: !chromePath }, async t => {
  const page = await renderInChrome({ routes: {
    '/': { type: 'text/html', body: `<main id="phone">Prototype</main><script>
      window.available=true;window.requests=[];window.poll=null;
      window.setInterval=callback=>{window.poll=callback;return 1;};
      window.fetch=async(url,options)=>{requests.push(url);return options.method==='GET'?Response.json({status:available?'active':'unavailable'}):new Response(null,{status:202});};
      </script><script src="/tracker.js" data-project-id="p" data-token="fixture"></script>` },
    '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8') },
  } });
  t.after(page.close);
  await page.waitFor("!!document.getElementById('pt-overlay')");
  await page.evaluate('available=false;poll()');
  await page.waitFor("!document.getElementById('pt-overlay')");
  await page.evaluate("document.getElementById('phone').click();window.dispatchEvent(new Event('pagehide'))");
  assert.equal(await page.evaluate('requests.length'), 3);
});
