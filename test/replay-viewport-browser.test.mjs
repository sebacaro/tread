import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { compile } from '@tailwindcss/node';
import { chromePath, renderInChrome } from './browser.mjs';

const frames = 'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))';
const candidates = ['components/session-heatmap.tsx', 'components/heatmap-replay-background.tsx', 'components/replay-player.tsx'].flatMap(file => readFileSync(file, 'utf8').split(/[\s"'`{}]+/));
const styles = (await compile(readFileSync('app/globals.css', 'utf8'), { base: process.cwd(), onDependency() {} })).build(candidates) + readFileSync('node_modules/rrweb/dist/style.css', 'utf8');
const manifest = { sessionId: 's', chunks: [{ seq: 0 }], markers: [], taskStartedAt: null };
const seek = ms => `(()=>{const s=document.querySelector('input[type=range]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(s,'${ms}');s.dispatchEvent(new Event('input',{bubbles:true}));})()`;

for (const [device, width, initialHeight, resizedHeight] of [['mobile', 390, 844, 667], ['desktop', 1440, 1000, 720]]) {
  test(`${device}: recorded dynamic viewport stays aligned through scale and viewport changes`, { skip: !chromePath }, async t => {
    const source = await renderInChrome({ routes: {
      '/': { type: 'text/html', body: readFileSync(new URL('./fixtures/replay-viewport.html', import.meta.url)) },
      '/record.js': { type: 'text/javascript', body: readFileSync('node_modules/@rrweb/record/dist/record.umd.cjs') },
    } });
    t.after(source.close);
    await source.send('Emulation.setDeviceMetricsOverride', { width, height: initialHeight, deviceScaleFactor: 1, mobile: false });
    await source.send('Page.reload', {});
    await source.waitFor('window.events?.some(e=>e.type===2)');
    await source.evaluate('new Promise(resolve=>setTimeout(resolve,250))');
    await source.send('Emulation.setDeviceMetricsOverride', { width, height: resizedHeight, deviceScaleFactor: 1, mobile: false });
    await source.waitFor(`events.some(e=>e.type===3&&e.data.source===4&&e.data.height===${resizedHeight})`);
    await source.evaluate('rrwebRecord.record.addCustomEvent("end",{});stopRecording()');
    const events = await source.evaluate('events');
    const resize = events.find(e=>e.type===3&&e.data.source===4&&e.data.height===resizedHeight);
    const start = events[0].timestamp;
    const resizeTime = resize.timestamp;
    for (const event of events) if (event.timestamp >= resizeTime) event.timestamp += start + 2000 - resizeTime;
    events.push({ type: 5, timestamp: start + 5000, data: { tag: 'end', payload: {} } });
    const page = await renderInChrome({ component: 'components/replay-player.tsx', exportName: 'ReplayPlayer',
      props: { projectId: 'p', editor: false, manifest }, routes: {
        '/api/projects/p/sessions/s/replay/chunks/0': { type: 'application/octet-stream', body: gzipSync(JSON.stringify(events)) },
      } });
    t.after(page.close);
    await page.waitFor('document.querySelector("iframe")?.contentDocument.querySelector("#phone")');
    await page.evaluate(`(()=>{const s=document.createElement('style');s.textContent='[aria-label="Reproducción de la sesión"]{width:585px;padding:8px;background:#eee}.replayer-wrapper{position:relative}';document.head.append(s)})()`);
    await page.evaluate(`(()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(styles)};document.head.append(s);})()`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 1500, deviceScaleFactor: 1, mobile: false });
    for (const panelWidth of [585, 300]) {
      await page.evaluate(`document.querySelector('[aria-label="Reproducción de la sesión"]').style.width='${panelWidth}px'`);
      for (const [, ms, height] of [['initial', 10, initialHeight], ['resized', resize.timestamp-start+150, resizedHeight], ['back', 10, initialHeight]]) {
        await page.evaluate(seek(ms)); await page.evaluate(frames);
        const sizes = await page.evaluate(`(()=>{const f=document.querySelector('iframe');const w=f.contentWindow;const phone=f.contentDocument.querySelector('#phone');const nav=f.contentDocument.querySelector('nav');return {frameTop:f.getBoundingClientRect().top,rootTop:f.parentElement.parentElement.getBoundingClientRect().top,visor:f.closest('[aria-label="Reproducción de la sesión"]').clientHeight,iframe:[f.clientWidth,f.clientHeight],inner:[w.innerWidth,w.innerHeight],phone:phone.getBoundingClientRect().height,nav:nav.getBoundingClientRect().bottom,wrapper:f.parentElement.getBoundingClientRect().height,root:f.parentElement.parentElement.getBoundingClientRect().height}})()`);
        assert.ok(Math.abs(sizes.frameTop - sizes.rootTop) < 1, JSON.stringify(sizes));
        assert.ok(sizes.visor < sizes.root + 20, JSON.stringify(sizes));
        assert.equal(sizes.iframe[0],width,JSON.stringify(sizes));
        assert.equal(sizes.iframe[1],height,JSON.stringify(sizes));
        assert.equal(sizes.phone,height,JSON.stringify(sizes));
        assert.equal(sizes.nav,height,JSON.stringify(sizes));
        assert.ok(Math.abs(sizes.wrapper-sizes.root)<1,JSON.stringify(sizes));
      }
    }

    if (device === 'mobile') for (const viewportHeight of [initialHeight, resizedHeight]) {
      const full = await renderInChrome({ component: 'components/session-heatmap.tsx', exportName: 'SessionHeatmap',
        props: { projectId: 'p', screenshotUrl: null, points: Array.from({ length: 20 }, () => ({ screen: 'home', x: .5, y: (viewportHeight - 32) / viewportHeight, frameW: 390, frameH: viewportHeight, anchor: 'bottom', hitType: 'hit' })) }, routes: {
          '/api/projects/p/heatmap-background': { type: 'application/json', body: JSON.stringify({ candidates: [{ sessionId: 's', timestamp: viewportHeight === initialHeight ? start + 10 : resize.timestamp + 150 }] }) },
          '/api/projects/p/sessions/s/replay': { type: 'application/json', body: JSON.stringify({ chunks: [{ seq: 0, firstTs: new Date(start).toISOString(), hasFullSnapshot: true }] }) },
          '/api/projects/p/sessions/s/replay/chunks/0': { type: 'application/octet-stream', body: gzipSync(JSON.stringify(events)) },
        } });
      t.after(full.close);
      await full.waitFor(`document.querySelector('[data-replay-surface]')?.style.height && !document.body.textContent.includes('Cargando fondo')`);
      await full.evaluate(`(()=>{const s=document.createElement('style');s.textContent=${JSON.stringify(styles)};document.head.append(s);})()`);
      for (const panel of [585, 300]) {
        await full.evaluate(`document.getElementById('app').style.width='${panel}px'`);
        await full.evaluate(frames);
        const aspect = await full.evaluate(`(()=>{const host=document.querySelector('[data-replay-surface]');const surface=host.parentElement;const box=surface.parentElement;const canvas=document.querySelector('canvas');const f=host.querySelector('iframe');const r=canvas.getBoundingClientRect();return {width:host.clientWidth,height:host.clientHeight,boxHeight:box.clientHeight,overflow:getComputedStyle(host).overflow,maxHeight:getComputedStyle(box).maxHeight,scrollHeight:box.scrollHeight,navBottom:f.contentDocument.querySelector('nav').getBoundingClientRect().bottom,alpha:canvas.getContext('2d').getImageData(Math.round(canvas.width*.5),Math.round(canvas.height*${viewportHeight - 32}/${viewportHeight}),1,1).data[3],canvasHeight:r.height}})()`);
        assert.ok(Math.abs(aspect.height / aspect.width - viewportHeight / 390) < .01, JSON.stringify(aspect));
        assert.ok(aspect.boxHeight >= aspect.height, JSON.stringify(aspect));
        assert.ok(aspect.scrollHeight <= aspect.boxHeight + 1, JSON.stringify(aspect));
        assert.equal(aspect.maxHeight, 'none', JSON.stringify(aspect));
        assert.equal(aspect.overflow, 'hidden', JSON.stringify(aspect));
        assert.equal(aspect.navBottom, viewportHeight, JSON.stringify(aspect));
        assert.ok(Math.abs(aspect.canvasHeight - aspect.height) < 1, JSON.stringify(aspect));
        assert.ok(aspect.alpha > 0, JSON.stringify(aspect));
      }
    }
    const heatmap = await renderInChrome({ component: 'components/heatmap-replay-background.tsx', exportName: 'HeatmapReplayBackground',
      props: { projectId: 'p', screen: 'home' }, routes: {
        '/api/projects/p/heatmap-background': { type: 'application/json', body: JSON.stringify({ candidates: [{ sessionId: 's', timestamp: resize.timestamp+150 }] }) },
        '/api/projects/p/sessions/s/replay': { type: 'application/json', body: JSON.stringify({ chunks: [{ seq: 0, firstTs: new Date(start).toISOString(), hasFullSnapshot: true }] }) },
        '/api/projects/p/sessions/s/replay/chunks/0': { type: 'application/octet-stream', body: gzipSync(JSON.stringify(events)) },
      } });
    t.after(heatmap.close);
    await heatmap.waitFor(`document.querySelector('[data-replay-surface]')?.style.height && !document.body.textContent.includes('Cargando fondo')`);
    const sizes = await heatmap.evaluate(`(()=>{const f=document.querySelector('iframe');const host=document.querySelector('[data-replay-surface]');return {height:f.clientHeight,phone:f.contentDocument.querySelector('#phone').clientHeight,ratio:host.clientHeight/host.clientWidth}})()`);
    assert.equal(sizes.height,resizedHeight);
    assert.equal(sizes.phone,resizedHeight);
    assert.ok(Math.abs(sizes.ratio-resizedHeight/width)<.01,JSON.stringify(sizes));
  });
}
