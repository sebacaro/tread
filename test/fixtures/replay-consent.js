(function () {
  'use strict';

  const asset = (path) => new URL(path, location.href).href;
  const tick = () => new Promise((resolve) => setTimeout(resolve, 30));
  function check(condition, message) { if (!condition) throw new Error(message); }
  async function until(condition) {
    const deadline = Date.now() + 5000;
    while (!condition() && Date.now() < deadline) await tick();
    check(condition(), 'Timed out waiting for the local replay fixture');
  }
  async function loadScript(doc, src) {
    await new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error('Cannot load local script: ' + src));
      doc.head.appendChild(script);
    });
  }
  function frame(html) {
    const iframe = document.createElement('iframe');
    iframe.width = '1890';
    iframe.height = '964';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument;
    doc.open();
    doc.write('<!doctype html><html><head><style>body{margin:0}.view{display:none}.view.is-on{display:block}.is-hidden{display:none}#phone{padding:24px;box-sizing:border-box;background:#dbeafe}</style></head><body>' + html + '</body></html>');
    doc.close();
    return iframe;
  }
  function nodes(node) { return [node, ...(node.childNodes || []).flatMap(nodes)]; }
  function mutations(events) { return events.filter((event) => event.type === 3 && event.data.source === 0); }
  async function reconstruct(events, inspect) {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const player = new window.rrweb.Replayer(events, { root, showWarning: false, mouseTail: false });
    try {
      // rrweb's synchronous seek excludes events exactly at the requested timestamp.
      player.pause(events.at(-1).timestamp - events[0].timestamp + 1);
      await tick();
      return inspect(player.iframe.contentDocument, player.getMirror());
    } finally {
      player.destroy();
      root.remove();
    }
  }

  async function blockCase(action) {
    const iframe = frame('<div id="brief" class="pt-no-capture" style="position:fixed;inset:0"><p>Private brief</p></div><main id="phone">Visible task</main>');
    try {
      const doc = iframe.contentDocument;
      await loadScript(doc, asset('../../public/vendor/rrweb-record.min.js'));
      const record = iframe.contentWindow.rrwebRecord.record || iframe.contentWindow.rrwebRecord;
      const events = [];
      const stop = record({ blockClass: 'pt-no-capture', emit: (event) => events.push(event) });
      try {
        await until(() => events.some((event) => event.type === 2));
        const brief = doc.getElementById('brief');
        const id = record.mirror.getId(brief);
        const serialized = nodes(events.find((event) => event.type === 2).data.node).find((node) => node.id === id);
        if (action === 'hide') brief.style.display = 'none';
        if (action === 'unblock') brief.classList.remove('pt-no-capture');
        if (action === 'remove') brief.remove();
        await tick();
        record.addCustomEvent('after-' + action, {});
        const attributes = mutations(events).flatMap((event) => event.data.attributes).filter((mutation) => mutation.id === id);
        const removes = mutations(events).flatMap((event) => event.data.removes).filter((mutation) => mutation.id === id);
        const replay = await reconstruct(events, (replayDoc, mirror) => ({
          placeholderPresent: Boolean(mirror.getNode(id)?.isConnected),
          placeholderHeight: mirror.getNode(id)?.getBoundingClientRect().height ?? 0,
          taskTop: replayDoc.getElementById('phone').getBoundingClientRect().top,
        }));
        return { action, attributes: attributes.length, removes: removes.length, serializedAttributes: serialized.attributes, serializedChildren: serialized.childNodes.length, ...replay };
      } finally { stop(); }
    } finally { iframe.remove(); }
  }

  window.runBlockClassRepro = async function () {
    const results = [];
    for (const action of ['hide', 'unblock', 'remove']) results.push(await blockCase(action));
    check(results[0].attributes === 0 && results[0].placeholderHeight === 964 && results[0].taskTop >= 964, 'A blocked hide should reproduce the viewport-sized ghost');
    check(results[1].attributes > 0 && results[1].placeholderPresent && results[1].serializedChildren === 0, 'Removing blockClass emits attributes but does not restore the missing subtree');
    check(results[2].removes === 1 && !results[2].placeholderPresent, 'Removing a blocked child of an unblocked body must remove the replay placeholder');
    document.getElementById('result').textContent = JSON.stringify(results, null, 2);
    return results;
  };

  async function consentCase(native, completion, scripts) {
    const iframe = frame((native ? '<div id="brief" class="view is-on" style="position:fixed;inset:0;background:white"><label>Alias<input id="briefId" value="PRIVATE_ALIAS_7391"></label><button id="briefStart" disabled>Comenzar</button></div>' : '') + '<main id="phone" class="view' + (native ? '' : ' is-on') + '" data-screen="home"><h1>Task content</h1><button data-hotspot="confirmar">Confirmar</button><button id="completeTaskButton">Terminar tarea</button><div id="success" class="is-hidden"><h2>Tarea completada</h2><button id="successClose">Listo</button></div></main>');
    const chunks = [];
    const ingested = [];
    try {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      let nativeStarts = 0;
      if (native) doc.getElementById('briefStart').addEventListener('click', () => {
        // Real prototype code can still depend on the native brief and its inputs.
        check(doc.getElementById('briefId').value === 'PRIVATE_ALIAS_7391', 'Tracker must preserve the native brief');
        doc.getElementById('brief').classList.remove('is-on');
        doc.getElementById('phone').classList.add('is-on');
        doc.getElementById('phone').dataset.screen = 'task';
        nativeStarts++;
      });
      win.fetch = async (url, init) => {
        if (init.method === 'GET') return win.Response.json({status:'active'});
        if (url.endsWith('/api/sessions')) return win.Response.json({ replay: { enabled: true, maxChunkBytes: 900000, flushIntervalMs: 60000, masking: {} } }, { status: 201 });
        if (url.includes('/api/replay?')) {
          const events = await new win.Response(init.body.stream().pipeThrough(new win.DecompressionStream('gzip'))).json();
          chunks.push({ seq: Number(new URL(url).searchParams.get('seq')), events });
          return new win.Response(null, { status: 202 });
        }
        if (url.endsWith('/api/ingest')) {
          ingested.push(...JSON.parse(init.body).events);
          return new win.Response(null, { status: 202 });
        }
        throw new Error('Only local simulated APIs are allowed: ' + url);
      };
      const trackerScript = doc.createElement('script');
      trackerScript.src = asset('../../public/tracker.js');
      trackerScript.dataset.projectId = 'replay-consent-fixture-' + crypto.randomUUID();
      trackerScript.dataset.token = 'local-fixture-token';
      trackerScript.dataset.apiBase = asset('../../public').replace(/\/$/, '');
      await new Promise((resolve, reject) => { trackerScript.onload = resolve; trackerScript.onerror = reject; doc.head.appendChild(trackerScript); });
      await until(() => doc.getElementById('pt-consent'));
      if (completion) {
        const script = doc.createElement('script');
        script.textContent = scripts[0] + '\n' + scripts[completion === 'screen' ? 1 : 2].replace('[pantalla de éxito]', 'done');
        doc.body.appendChild(script);
      }
      const alias = native ? doc.getElementById('briefId') : doc.querySelector('#pt-overlay input[type="text"]');
      if (!native) alias.value = 'PRIVATE_ALIAS_7391';
      doc.getElementById('pt-consent').checked = true;
      doc.getElementById('pt-consent').dispatchEvent(new win.Event('change'));
      doc.getElementById('pt-replay-consent').checked = true;
      (native ? doc.getElementById('briefStart') : doc.querySelector('#pt-overlay button')).click();
      await until(() => native ? nativeStarts === 1 : !doc.getElementById('pt-overlay'));
      doc.querySelector('[data-hotspot]').click();
      await tick();
      if (completion === 'screen') doc.getElementById('phone').dataset.screen = 'done';
      else if (completion === 'action') doc.getElementById('completeTaskButton').click();
      else win.PrototypeTracker.finish();
      await until(() => chunks.some((chunk) => chunk.events.some((event) => event.type === 5 && event.data.tag === 'task-end')));
      if (completion) {
        if (completion === 'screen') doc.getElementById('phone').dataset.screen = 'done';
        else doc.getElementById('completeTaskButton').click();
        await tick();
      }
      chunks.sort((a, b) => a.seq - b.seq);
      const events = chunks.flatMap((chunk) => chunk.events);
      const snapshot = events.find((event) => event.type === 2);
      const snapshotNodes = nodes(snapshot.data.node);
      const largePlaceholders = snapshotNodes.filter((node) => Number.parseFloat(node.attributes?.rr_height) >= 964);
      const consentNode = snapshotNodes.find((node) => node.attributes?.id === (native ? 'brief' : 'pt-overlay'));
      const aliasNode = snapshotNodes.find((node) => node.tagName === 'input' && node.attributes?.class === 'pt-no-capture');
      const replay = await reconstruct(events, (replayDoc) => ({
        taskTop: replayDoc.getElementById('phone').getBoundingClientRect().top,
        taskHeight: replayDoc.getElementById('phone').getBoundingClientRect().height,
        nativeBriefHidden: native ? Boolean(replayDoc.getElementById('brief') && replayDoc.defaultView.getComputedStyle(replayDoc.getElementById('brief')).display === 'none') : null,
        overlayPresent: Boolean(replayDoc.getElementById('pt-overlay')),
        completionVisible: replayDoc.defaultView.getComputedStyle(replayDoc.getElementById('success')).display !== 'none',
        finalScreen: replayDoc.getElementById('phone').dataset.screen,
      }));
      const result = {
        native, completion, chunks: chunks.length, largePlaceholders: largePlaceholders.length,
        finishes: ingested.filter((event) => event.type === 'finish').length,
        taskEnds: events.filter((event) => event.type === 5 && event.data.tag === 'task-end').length,
        aliasBlocked: Boolean(aliasNode), aliasLeaked: JSON.stringify(events).includes('PRIVATE_ALIAS_7391'),
        taskStart: events.some((event) => event.type === 5 && event.data.tag === 'task-start'),
        consentNodeId: consentNode?.id,
        consentAttributes: consentNode ? mutations(events).flatMap((event) => event.data.attributes).filter((mutation) => mutation.id === consentNode.id).length : 0,
        consentRemoves: consentNode ? mutations(events).flatMap((event) => event.data.removes).filter((mutation) => mutation.id === consentNode.id).length : 0,
        ...replay,
      };
      check(result.taskStart, 'Replay must include task-start');
      check(!result.aliasLeaked, 'Alias leaked into the real rrweb chunks');
      check(result.largePlaceholders === 0, 'Viewport-sized blocked consent placeholder in FullSnapshot: ' + JSON.stringify(result));
      check(result.aliasBlocked, 'Only the alias input must remain blocked');
      check(result.taskTop >= 0 && result.taskTop < 964 && result.taskHeight > 0, 'Task must be visible in the reconstructed viewport');
      check(native ? result.nativeBriefHidden && result.consentAttributes > 0 : !result.overlayPresent && result.consentRemoves === 1, 'Consent transition missing in the reconstructed DOM: ' + JSON.stringify(result));
      return result;
    } finally { iframe.remove(); }
  }

  window.runReplayConsentRegression = async function (modes = [true, false]) {
    const results = [];
    for (const native of modes) results.push(await consentCase(native));
    document.getElementById('result').textContent = JSON.stringify(results, null, 2);
    return results;
  };

  window.runReplayCompletionRegression = async function (scripts) {
    const results = [];
    for (const native of [true, false]) {
      for (const completion of ['screen', 'action']) results.push(await consentCase(native, completion, scripts));
    }
    return results;
  };

  window.runStudyLayoutRegression = async function () {
    const iframe = frame('<main class="fixture-page"><div id="phone"><h1>Prototype</h1><button>App navigation</button></div></main>');
    const doc = iframe.contentDocument, win = iframe.contentWindow;
    const style = doc.createElement('style');
    style.textContent = '.fixture-page{display:grid;place-items:center;padding:24px;box-sizing:border-box}#phone{width:375px;max-width:100%;height:812px;position:relative;box-sizing:border-box}@media(max-width:800px){.fixture-page{padding:0}}';
    doc.head.appendChild(style);
    let runtime;
    try {
      await loadScript(doc, asset('../../public/study.js'));
      const task = { id:'layout', title:'Exploration', instructions:'Explore the app', criterion:'PRIVATE_LAYOUT_CRITERION', completionActor:'moderator', evaluation:'manual' };
      const progress = {sessionId:'layout',protocol:{version:1,tasks:[task]},status:'active',revision:0,currentTaskId:task.id,tasks:[{id:task.id,status:'active',score:null}],interruptions:[]};
      runtime = win.PrototypeStudy.create({progress,moderatorToken:'fixture',elapsed:()=>0,send:async()=>({study:progress}),finishRecording:async()=>{}});
      await runtime.toggleModerator();
      const results = [];
      for (const width of [1280,900,390]) {
        iframe.width = String(width);
        await tick();
        const phone = doc.getElementById('phone').getBoundingClientRect();
        const controls = doc.querySelector('[aria-label="Actividades del estudio"]').getBoundingClientRect();
        const specialist = doc.querySelector('[data-pt-moderator]').getBoundingClientRect();
        const overlaps = rect => rect.left < phone.right && rect.right > phone.left && rect.top < phone.bottom && rect.bottom > phone.top;
        results.push({width,phoneWidth:phone.width,controlsOverlap:overlaps(controls),specialistOverlap:overlaps(specialist),horizontalOverflow:doc.documentElement.scrollWidth>width});
      }
      await runtime.toggleModerator();
      check(!doc.querySelector('[data-pt-moderator]'), 'Closed moderator controls must be removed');
      runtime.destroy();runtime=null;
      check(doc.getElementById('phone').parentNode.className==='fixture-page', 'Destroy must restore the prototype parent');
      return results;
    } finally { if(runtime)runtime.destroy();iframe.remove(); }
  };

  window.runMultitaskRegression = async function(transitionSource, publicSource) {
    const iframe=frame('<div id="brief"><input id="briefId" value="PRIVATE_ALIAS"><button id="briefStart" disabled>Comenzar</button></div><main id="phone" data-screen="home"><h1>Mixed task prototype</h1><button data-hotspot="target">Target</button></main>');
    const win=iframe.contentWindow,doc=iframe.contentDocument,chunks=[];
    try {
      win.eval('class StudyError extends Error {constructor(message,status=409){super(message);this.status=status;}};window.transition='+transitionSource+';window.publicProgress='+publicSource);
      const defs=[1,2,3,4].map(n=>({id:'t'+n,title:'Task '+n,instructions:'Activity '+n,criterion:'PRIVATE_CRITERION',completionActor:n<3?'moderator':'participant',evaluation:n===3?'automatic':'manual',...(n===3?{condition:{type:'screen',value:'objective'}}:{})}));
      const id=win.crypto.randomUUID(),project='mixed-browser-fixture';
      let progress={sessionId:id,protocol:{version:1,tasks:defs},status:'active',revision:0,currentTaskId:'t1',interruptions:[],tasks:defs.map(d=>({id:d.id,status:'pending',score:null,source:null,startedAt:null,endedAt:null,startOffsetMs:null,endOffsetMs:null}))};
      win.sessionStorage.setItem('pt-session:'+project,id);win.sessionStorage.setItem('pt-moderator:'+project+':'+id,'PRIVATE_CAPABILITY');
      win.fetch=async(url,init)=>{
        if (init.method === 'GET') return win.Response.json({status:'active'});
        if(url.endsWith('/api/sessions'))return win.Response.json({session:{id},study:win.publicProgress(progress),replay:{enabled:true,maxChunkBytes:900000,flushIntervalMs:30,masking:{}}},{status:201});
        if(url.endsWith('/tasks')){const command=JSON.parse(init.body);const privileged=init.headers.Authorization==='Bearer PRIVATE_CAPABILITY';progress=win.transition(progress,command,{kind:privileged?'moderator':'participant',id:privileged?'fixture-admin':undefined});return win.Response.json({study:privileged?progress:win.publicProgress(progress)});}
        if(url.includes('/api/replay?')){chunks.push(...await new win.Response(init.body.stream().pipeThrough(new win.DecompressionStream('gzip'))).json());return new win.Response(null,{status:202});}
        if(url.endsWith('/api/ingest'))return new win.Response(null,{status:202});
        throw new Error('Unexpected fixture request');
      };
      doc.getElementById('briefStart').addEventListener('click',()=>doc.getElementById('brief').remove());
      const script=doc.createElement('script');script.src=asset('../../public/tracker.js');Object.assign(script.dataset,{projectId:project,token:'fixture',studyProtocol:'1',apiBase:asset('../../public').replace(/\/$/,'')});
      await new Promise((resolve,reject)=>{script.onload=resolve;script.onerror=reject;doc.head.appendChild(script);});
      await until(()=>doc.getElementById('pt-consent'));
      doc.getElementById('pt-consent').checked=true;doc.getElementById('pt-consent').dispatchEvent(new win.Event('change'));doc.getElementById('pt-replay-consent').checked=true;doc.getElementById('briefStart').click();
      await until(()=>win.PrototypeTracker.getStudyProgress());
      for(let n=1;n<=4;n++){
        await win.PrototypeTracker.continueTask();await win.PrototypeTracker.startTask('t'+n);
        if(n<3){
          [...doc.querySelectorAll('button')].find(b=>b.textContent==='Especialista').click();await until(()=>doc.querySelector('[data-pt-moderator] select'));
          doc.querySelector('[data-pt-moderator] select').value=n===1?'1':'';doc.querySelector('[data-pt-moderator] textarea').value='PRIVATE_NOTE';
          [...doc.querySelectorAll('[data-pt-moderator] button')].find(b=>b.textContent.includes('Guardar')).click();await until(()=>progress.tasks[n-1].status==='completed');await tick();
        }else if(n===3){doc.getElementById('phone').dataset.screen='objective';await until(()=>progress.tasks[2].status==='completed');await tick();}
        else await win.PrototypeTracker.endTask('not_achieved');
        check(!chunks.some(e=>e.type===5&&e.data.tag==='task-end'),'Recorder stopped between activities');
      }
      await win.PrototypeTracker.finishStudy();await until(()=>chunks.some(e=>e.type===5&&e.data.tag==='task-end'));
      const rebuilt=await reconstruct(chunks,replayDoc=>({taskVisible:replayDoc.getElementById('phone').getBoundingClientRect().height>0}));
      return {scores:progress.tasks.map(t=>t.score),status:progress.status,taskEnds:chunks.filter(e=>e.type===5&&e.data.tag==='task-end').length,privateLeaked:/PRIVATE_(?:CAPABILITY|NOTE|CRITERION|ALIAS)/.test(JSON.stringify(chunks)),finalUploaded:chunks.at(-1).timestamp>=chunks[0].timestamp,...rebuilt};
    }finally{iframe.remove();}
  };
})();
