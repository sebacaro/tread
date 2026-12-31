import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { chromePath, renderInChrome } from './browser.mjs';

test('heatmap preserves recorded scroll viewport and aligns clicks; replay remains explorable', { skip: !chromePath }, async t => {
  const source = await renderInChrome({ routes: {
    '/': { type: 'text/html', body: readFileSync(new URL('./fixtures/replay-internal-scroll.html', import.meta.url)) },
    '/record.js': { type: 'text/javascript', body: readFileSync('node_modules/@rrweb/record/dist/record.umd.cjs') },
  } });
  t.after(source.close);
  await source.waitFor('events?.some(e=>e.type===2)');
  await source.evaluate("document.querySelector('#content').scrollTop=300");
  await source.waitFor('events.some(e=>e.type===3&&e.data.source===3)');
  const before = await source.evaluate(`(()=>{const p=document.querySelector('#phone'), c=document.querySelector('#content'), b=document.querySelector('#target').getBoundingClientRect();return {phone:p.clientHeight, content:c.clientHeight, scrollHeight:c.scrollHeight, overflow:getComputedStyle(c).overflowY,x:(b.x+b.width/2)/390,y:(b.y+b.height/2)/677}})()`);
  assert.deepEqual([before.phone, before.content, before.scrollHeight, before.overflow], [677,557,1600,'auto']);
  const events = await source.evaluate('rrwebRecord.record.addCustomEvent("end",{});stopRecording();events');
  const timestamp = events.at(-1).timestamp;
  events.push({ type:5, timestamp:timestamp+5000, data:{ tag:'end',payload:{} } });
  const routes = {
    '/api/projects/p/heatmap-background': { type:'application/json',body:JSON.stringify({ candidates:[{sessionId:'s',timestamp,scrollTop:300}] }) },
    '/api/projects/p/sessions/s/replay': { type:'application/json',body:JSON.stringify({chunks:[{seq:0,firstTs:new Date(events[0].timestamp).toISOString(),hasFullSnapshot:true}]}) },
    '/api/projects/p/sessions/s/replay/chunks/0': { type:'application/octet-stream',body:gzipSync(JSON.stringify(events)) },
  };
  const points = Array.from({length:20},()=>({screen:'menu',x:before.x,y:before.y,frameW:390,frameH:677,scrollTop:300,hitType:'hit'}));
  points.push({screen:'menu',x:.5,y:.5,hitType:'hit'});
  const page = await renderInChrome({component:'components/session-heatmap.tsx',exportName:'SessionHeatmap',props:{projectId:'p',screenshotUrl:null,points},routes});
  t.after(page.close);
  await page.waitFor(`document.querySelector('[data-replay-surface]')?.style.height && !document.body.textContent.includes('Cargando fondo')`);
  const after = await page.evaluate(`(()=>{const h=document.querySelector('[data-replay-surface]'),f=document.querySelector('iframe'),d=f.contentDocument,p=d.querySelector('#phone'),c=d.querySelector('#content'),b=d.querySelector('#target').getBoundingClientRect(),canvas=document.querySelector('canvas');return {phone:p.clientHeight,content:c.clientHeight,scroll:c.scrollTop,height:h.clientHeight,width:h.clientWidth,iframe:f.clientHeight,alpha:canvas.getContext('2d').getImageData(Math.round((b.x+b.width/2)/390*canvas.width),Math.round((b.y+b.height/2)/p.clientHeight*canvas.height),1,1).data[3]}})()`);
  assert.equal(after.content,557);
  assert.equal(after.phone,677);
  assert.equal(after.scroll,300);
  assert.ok(after.iframe >= after.phone);
  assert.ok(Math.abs(after.height/after.width-677/390)<.01);
  assert.ok(after.alpha>0,JSON.stringify(after));
  assert.equal(await page.evaluate(`document.querySelector('[data-replay-surface]').dataset.scrollTop`), '300');
  const replay = await renderInChrome({component:'components/replay-player.tsx',exportName:'ReplayPlayer',props:{projectId:'p',editor:false,manifest:{sessionId:'s',chunks:[{seq:0}],markers:[]}},routes});
  t.after(replay.close);
  await replay.waitFor(`document.querySelector('iframe')?.contentDocument.querySelector('#content')`);
  const exploration = await replay.evaluate(`(()=>{const f=document.querySelector('iframe'),c=f.contentDocument.querySelector('#content');c.scrollTop=1000;return {pointer:f.style.pointerEvents,sandbox:f.getAttribute('sandbox'),scroll:c.scrollTop,phone:f.contentDocument.querySelector('#phone').clientHeight}})()`);
  assert.deepEqual(exploration,{pointer:'auto',sandbox:'allow-same-origin',scroll:1000,phone:677});
  for (const rendered of [page, replay]) {
    assert.deepEqual(await rendered.evaluate(`(()=>{const d=document.querySelector('iframe').contentDocument;return [...d.querySelectorAll('.pt-no-capture')].map(e=>({height:e.getBoundingClientRect().height,display:d.defaultView.getComputedStyle(e).display,text:e.textContent}))})()`), [{height:0,display:'none',text:''},{height:0,display:'none',text:''}]);
    assert.equal(await rendered.evaluate(`document.querySelector('iframe').contentDocument.querySelector('.rr-block').getBoundingClientRect().height`),20);
    assert.equal(await rendered.evaluate(`document.querySelector('iframe').contentDocument.elementFromPoint(20,600)?.closest('#phone')?.id`),'phone');
  }

});

for (const height of [667, 844]) test(`heatmap crops offset study layout to recorded viewport ${height}`, { skip: !chromePath }, async t => {
  let html = readFileSync(new URL('./fixtures/replay-internal-scroll.html', import.meta.url), 'utf8')
    .replace('<section id="content">', '<section id="content" style="padding-bottom:400px"><div style="min-height:2000px">')
    .replace('</section>', '<div style="height:500px"></div></div></section>')
    .replaceAll('677px', `${height}px`)
    .replace('<div id="shell">', '<div class="pt-study-layout" style="padding-top:470px"><div id="shell">')
    .replace('</main></div>', '</main></div></div>');
  const source = await renderInChrome({ routes: {
    '/': { type: 'text/html', body: html },
    '/record.js': { type: 'text/javascript', body: readFileSync('node_modules/@rrweb/record/dist/record.umd.cjs') },
  } });
  t.after(source.close);
  await source.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: height+500, deviceScaleFactor: 1, mobile: false });
  await source.send('Page.reload', {});
  await source.waitFor('events?.some(e=>e.type===2)');
  const events = await source.evaluate('rrwebRecord.record.addCustomEvent("end",{});stopRecording();events');
  const timestamp = events.at(-1).timestamp;
  events.push({type:5,timestamp:timestamp+5000,data:{tag:'end',payload:{}}});
  const page = await renderInChrome({component:'components/heatmap-replay-background.tsx',exportName:'HeatmapReplayBackground',props:{projectId:'p',screen:'menu'},routes:{
    '/api/projects/p/heatmap-background':{type:'application/json',body:JSON.stringify({candidates:[{sessionId:'s',timestamp}]})},
    '/api/projects/p/sessions/s/replay':{type:'application/json',body:JSON.stringify({chunks:[{seq:0,firstTs:new Date(events[0].timestamp).toISOString(),hasFullSnapshot:true}]})},
    '/api/projects/p/sessions/s/replay/chunks/0':{type:'application/octet-stream',body:gzipSync(JSON.stringify(events))},
  }});
  t.after(page.close);
  await page.waitFor(`document.querySelector('[data-replay-surface]')?.style.height`);
  const result = await page.evaluate(`(()=>{const d=document.querySelector('iframe').contentDocument,p=d.querySelector('#phone').getBoundingClientRect(),b=d.querySelector('footer').getBoundingClientRect();return {height:p.height,bottom:p.bottom,nav:b.bottom}})()`);
  assert.equal(result.height, height);
  assert.equal(result.bottom,result.nav);
  await page.evaluate(`(()=>{const style=document.createElement('style');style.textContent=${JSON.stringify(readFileSync('node_modules/rrweb/dist/style.css','utf8'))};document.head.append(style)})()`);
  const crop = await page.evaluate(`(()=>{const h=document.querySelector('[data-replay-surface]'),f=h.querySelector('iframe'),p=f.contentDocument.querySelector('#phone').getBoundingClientRect(),r=h.getBoundingClientRect(),fr=f.getBoundingClientRect(),scale=fr.width/f.clientWidth;return {top:fr.top+p.top*scale-r.top,bottom:fr.top+p.bottom*scale-r.bottom,ratio:r.height/r.width,overflow:getComputedStyle(h).overflow,first:f.contentDocument.elementFromPoint(p.left+10,p.top+1)?.textContent,last:f.contentDocument.elementFromPoint(p.left+10,p.bottom-1)?.textContent}})()`);
  assert.ok(Math.abs(crop.top)<1, JSON.stringify(crop));
  assert.ok(Math.abs(crop.bottom)<1, JSON.stringify(crop));
  assert.ok(Math.abs(crop.ratio-height/390)<.01, JSON.stringify(crop));
  assert.equal(crop.overflow,'hidden');
  assert.equal(crop.first,'Menú');
  assert.equal(crop.last,'Inicio · Menú');
});
