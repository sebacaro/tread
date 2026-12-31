import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { loadTs } from './load-ts.mjs';
import { chromePath, renderInChrome } from './browser.mjs';

const protocol = loadTs('../lib/study-protocol.ts');
const tasks = [{ id: 'menu-item', title: 'Menu item', instructions: 'Presiona el ítem', evaluation: 'automatic', completionActor: 'participant', condition: { type: 'hotspot', value: 'menu-item' } }];

test('real tracker completes a zone only on its click, without changing screens', { skip: !chromePath }, async t => {
  const progress = protocol.createStudyProgress({ version: 1, tasks }, 'session');
  const fixture = `<!doctype html><div id="brief"><button id="briefStart">Comenzar</button></div>
    <main id="phone" data-screen="menu"><button data-hotspot="menu-item"><span id="item">Café</span></button><button data-hotspot="otro" id="other">Otro</button></main>
    <script>
      class StudyError extends Error {}
      const transition = ${protocol.applyStudyCommand.toString()};
      window.progress = ${JSON.stringify(progress)}; window.commands = []; window.ingested = [];
      document.addEventListener('click', e => window.lastClickExcluded = Boolean(e.target.closest('.pt-no-capture')));
      window.fetch = async (url, options) => {
        if (options.method === 'GET') return Response.json({status:'active'});
        if (url.endsWith('/api/sessions')) return Response.json({session: {id: 'session'}, study: progress, replay: {enabled: false}});
        if (url.endsWith('/tasks')) {
          const command = JSON.parse(options.body); commands.push(command);
          progress = transition(progress, command, {kind: 'participant'});
          return Response.json({study: progress});
        }
        if (url.endsWith('/api/ingest')) ingested.push(JSON.parse(options.body));
        return new Response(null, {status: 202});
      };
    </script><script src="/tracker.js" data-project-id="fake" data-token="fake" data-study-protocol="1"></script>`;
  const page = await renderInChrome({ routes: {
    '/': { type: 'text/html', body: fixture },
    '/tracker.js': { type: 'text/javascript', body: readFileSync(new URL('../public/tracker.js', import.meta.url), 'utf8') },
    '/study.js': { type: 'text/javascript', body: readFileSync(new URL('../public/study.js', import.meta.url), 'utf8') },
  } });
  t.after(page.close);
  await page.waitFor("!!document.getElementById('pt-consent')");
  await page.evaluate("document.getElementById('pt-consent').checked = true; document.getElementById('pt-consent').dispatchEvent(new Event('change')); document.getElementById('briefStart').click()");
  await page.waitFor('!!window.PrototypeTracker.getStudyProgress()');
  await page.send('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await page.evaluate("document.getElementById('phone').inert"), true);
  assert.equal(await page.evaluate("getComputedStyle(document.querySelector('[data-pt-study-scrim]')).backgroundColor"), 'rgba(0, 0, 0, 0.5)');
  const point = await page.evaluate("(() => {const r=document.getElementById('phone').getBoundingClientRect();return {x:r.x+10,y:r.y+10};})()");
  assert.equal(await page.evaluate(`document.elementFromPoint(${point.x},${point.y}).hasAttribute('data-pt-study-scrim')`), true);
  await page.send('Input.dispatchMouseEvent', {type:'mousePressed',...point,button:'left',clickCount:1});
  await page.send('Input.dispatchMouseEvent', {type:'mouseReleased',...point,button:'left',clickCount:1});
  assert.equal(await page.evaluate('window.lastClickExcluded'), true);
  assert.equal(await page.evaluate("commands.filter(c => c.action === 'observe').length"), 0);
  await page.evaluate("window.PrototypeTracker.startTask('menu-item')");
  assert.equal(await page.evaluate("document.getElementById('phone').inert"), false);
  assert.equal(await page.evaluate("document.querySelector('[data-pt-study-scrim]').hidden"), true);
  await page.evaluate("document.getElementById('other').click()");
  assert.equal(await page.evaluate('progress.tasks[0].status'), 'active');
  assert.equal(await page.evaluate("commands.filter(c => c.action === 'observe').length"), 0);
  await page.evaluate("document.getElementById('item').click()");
  await page.waitFor("progress.tasks[0].status === 'completed'");
  assert.equal(await page.evaluate('progress.tasks[0].score'), 2);
  assert.equal(await page.evaluate("document.getElementById('phone').dataset.screen"), 'menu');
  assert.deepEqual(await page.evaluate("commands.find(c => c.action === 'observe').condition"), { type: 'hotspot', value: 'menu-item' });
  await page.waitFor("!!document.querySelector('[data-pt-study-completion][open]')");
  for (const viewport of [{width:390,height:844}, {width:1200,height:900}, {width:667,height:375}]) {
    await page.send('Emulation.setDeviceMetricsOverride', {...viewport,deviceScaleFactor:1,mobile:viewport.width<800});
    const modal = await page.evaluate(`(() => {
      const dialog=document.querySelector('[data-pt-study-completion]'), cta=dialog.querySelector('button');
      const r=dialog.getBoundingClientRect(), style=getComputedStyle(cta);
      return {title:dialog.getAttribute('aria-label'), focused:document.activeElement===cta,
        color:style.backgroundColor, outline:style.outlineStyle, outlineWidth:style.outlineWidth,
        panel:getComputedStyle(document.querySelector('[data-pt-study-controls]')).visibility,
        scrim:document.querySelector('[data-pt-study-scrim]').hidden,
        backdrop:getComputedStyle(dialog,'::backdrop').backgroundColor,
        fits:r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight};
    })()`);
    assert.deepEqual(modal, {title:'Actividad 1 de 1 completada', focused:true, color:'rgb(29, 78, 216)',
      outline:'solid',outlineWidth:'2px',panel:'hidden',scrim:false,backdrop:'rgba(0, 0, 0, 0)',fits:true});
  }
  await page.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await page.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  assert.equal(await page.evaluate("document.querySelector('[data-pt-study-completion]').open"), true);
  for (const modifiers of [0,8]) {
    await page.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9,modifiers});
    assert.equal(await page.evaluate("document.activeElement===document.querySelector('[data-pt-study-completion] button')"), true);
  }
  await page.evaluate("window.dispatchEvent(new Event('pagehide'))");
  await page.waitFor('ingested.some(batch => batch.events)');
  assert.equal(await page.evaluate("ingested.flatMap(batch => batch.events || []).filter(event => event.type === 'click').length"), 2);
});

test('study service persists hotspot observations through its shared evaluator', async () => {
  let progress = protocol.createStudyProgress({ version: 1, tasks }, 'session');
  progress = protocol.applyStudyCommand(progress, { action: 'start', commandId: 'start', revision: 0, taskId: 'menu-item', t: 0 }, { kind: 'participant' });
  let writes = 0;
  const db = {
    select: () => ({ from: () => ({ where: async () => [{ study: progress }] }) }),
    execute: async query => {
      const { PgDialect } = await import('drizzle-orm/pg-core');
      const compiled = new PgDialect().sqlToQuery(query);
      if (!compiled.sql.includes('with locked')) return { rows: [] };
      writes++;
      const saved = compiled.params.find(value => typeof value === 'string' && value.startsWith('{"sessionId"'));
      assert.equal(JSON.parse(saved).tasks[0].score, 2);
      return { rows: [{ study_progress: JSON.parse(saved) }] };
    },
  };
  const service = loadTs('../lib/study-service.ts', {
    '@/lib/db': { db }, '@/db/schema': loadTs('../db/schema.ts'), '@/lib/study-protocol': protocol,
  });
  const command = condition => ({ action: 'observe', commandId: 'observation', revision: progress.revision, condition, t: 1 });
  for (const condition of [{ type: 'screen', value: 'menu' }, { type: 'hotspot', value: 'otro' }]) {
    assert.equal((await service.applySessionStudyCommand('project', 'session', command(condition), { kind: 'participant' })).tasks[0].status, 'active');
  }
  assert.equal(writes, 0);
  const completed = await service.applySessionStudyCommand('project', 'session', command(tasks[0].condition), { kind: 'participant' });
  assert.equal(completed.tasks[0].score, 2);
  assert.equal(writes, 1);
});
