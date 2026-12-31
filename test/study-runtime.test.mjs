import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {loadTs} from './load-ts.mjs';

function fixture(progress, send, finishRecording) {
  const elements=[];
  function el(tag='div') {const e={tagName:tag,showModal(){this.open=true;},close(){this.open=false;},focus(){this.focused=true;},querySelector(){return this.children.find(c=>c.attributes['data-pt-primary']!==undefined);},children:[],style:{},attributes:{},listeners:{},textContent:'',appendChild(c){c.parent=this;this.children.push(c);return c;},insertBefore(c){return this.appendChild(c);},setAttribute(k,v){this.attributes[k]=v;},addEventListener(k,v){this.listeners[k]=v;},replaceChildren(...c){this.children=c;},remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this);}};elements.push(e);return e;}
  const window={}; let seq=0,stops=0; const timers=[];
  runInNewContext(readFileSync(new URL('../public/study.js',import.meta.url),'utf8'),{window,Date,document:{createElement:el,getElementById:()=>null,body:el()},crypto:{randomUUID:()=>`00000000-0000-4000-8000-${String(++seq).padStart(12,'0')}`},setInterval:()=>1,clearInterval(){},setTimeout(fn,ms){const handle={fn,ms,cleared:false};timers.push(handle);return handle;},clearTimeout(handle){if(handle)handle.cleared=true;},console});
  const runtime=window.PrototypeStudy.create({progress,send,elapsed:()=>1000,finishRecording:async()=>{stops++;if(finishRecording) await finishRecording();},moderatorToken:'PRIVATE_CAPABILITY',onTaskStart(){}});
  return {runtime,elements,timers,get stops(){return stops;}};
}
const task={id:'t1',title:'Explora',instructions:'Recorre la app',criterion:'Tres escenarios',completionActor:'participant',evaluation:'manual'};
const initial=()=>({sessionId:'session',protocol:{version:1,tasks:[task]},status:'active',revision:0,currentTaskId:'t1',tasks:[{id:'t1',status:'pending',score:null}],interruptions:[]});

test('task completion waits for its server acknowledgement and does not stop replay',async()=>{
 const p=initial();let release;const commands=[];
 const f=fixture(p,async(body)=>{commands.push(body);return new Promise(resolve=>{release=()=>resolve({study:{...p,revision:1,tasks:[{id:'t1',status:'active',score:null}]}});});});
 const starting=f.runtime.startTask('t1');
 await Promise.resolve();
 assert.equal(f.runtime.getProgress().revision,0);
 release();await starting;
 assert.equal(f.runtime.getProgress().revision,1);
 assert.equal(commands[0].action,'start');
 assert.equal(f.stops,0);
});

test('study finish waits for final upload and task end never calls it',async()=>{
 const protocol=loadTs('../lib/study-protocol.ts');
 let p=protocol.createStudyProgress({version:1,tasks:[task]},'session');const commands=[];
 const f=fixture(p,async(body)=>{commands.push(body);p=protocol.applyStudyCommand(p,protocol.studyCommandSchema.parse(body),{kind:'participant'});return {study:p};});
 await f.runtime.startTask('t1');await f.runtime.endTask('not_achieved');
 assert.equal(f.stops,0);assert.equal(f.runtime.getProgress().tasks[0].score,0);
 await f.runtime.finishStudy();
 assert.equal(f.stops,1);assert.deepEqual(commands.map(c=>c.action),['start','end','finish']);
});

test('failed transition retries the identical command id without advancing, and private UI is capture-blocked',async()=>{
 const p=initial();const commands=[];let fail=true;
 const f=fixture(p,async(body)=>{commands.push(body);if(fail)throw new Error('offline');return {study:{...p,revision:1,tasks:[{id:'t1',status:'active',score:null}]}};});
 await assert.rejects(f.runtime.startTask('t1'),/offline/);
 assert.equal(f.runtime.getProgress().revision,0);
 fail=false;await f.runtime.retry();
 assert.equal(commands[0].commandId,commands[1].commandId);
 await f.runtime.toggleModerator();
 assert.ok(f.elements.some(e=>e.className==='pt-no-capture'&&e.attributes['data-pt-moderator']==='true'));
 assert.equal(JSON.stringify(f.elements.map(e=>({text:e.textContent,attributes:e.attributes}))).includes('PRIVATE_CAPABILITY'),false);
 f.runtime.destroy();
});

test('confirmed completion shows an accessible saving warning until replay settles', async () => {
  let release;
  const p = initial();
  const f = fixture(p, async () => ({study:{...p,status:'completed'}}), () => new Promise(resolve => {release=resolve;}));
  const finishing = f.runtime.finishStudy();
  await new Promise(resolve => setImmediate(resolve));
  const status = f.elements.find(e => e.textContent.includes('No cierres esta página'));
  assert.ok(status);
  assert.equal(status.attributes.role, 'status');
  assert.ok(status.textContent.includes('2 minutos'));
  release(); await finishing;
  assert.ok(f.elements.some(e => e.textContent.includes('Gracias por participar')));
});

test('an incomplete recording does not hide saved activities or ask the participant to keep waiting', async () => {
  const p = initial();
  const f = fixture(p, async () => ({study:{...p,status:'completed'}}), async () => {
    f.runtime.setRecordingStatus('error');
  });
  await f.runtime.finishStudy();
  assert.ok(f.elements.some(e => e.textContent.includes('no se pudo guardar toda la grabación') && e.textContent.includes('Ya puedes cerrar')));
});

test('a saved recording is no longer announced as recording on the finish screen', async () => {
  const p = initial();
  const f = fixture(p, async () => ({study:{...p,status:'completed'}}));
  f.runtime.setRecordingStatus('recording');
  await f.runtime.finishStudy();
  const root = f.elements.find(e => e.attributes['data-pt-study-controls'] !== undefined);
  const texts = [];
  function visit(e) { texts.push(e.textContent); e.children.forEach(visit); }
  visit(root);
  assert.ok(texts.includes('Grabación detenida'));
  assert.ok(!texts.includes('Grabando'));
});

const automatic = () => {
  const p = initial();
  p.protocol.tasks = [{...task, evaluation:'automatic', condition:{type:'hotspot',value:'goal'}}];
  p.tasks[0].status = 'active';
  return p;
};
const dialogs = f => f.elements.filter(e => e.tagName === 'dialog');

test('automatic achievement opens exactly one capture-blocked modal only after acknowledgement', async () => {
  const p = automatic(); let release;
  const f = fixture(p, () => new Promise(resolve => { release = resolve; }));
  const saving = f.runtime.observe(p.protocol.tasks[0].condition);
  assert.equal(dialogs(f).length, 0);
  release({study:{...p,currentTaskId:null,tasks:[{id:'t1',status:'completed'}]}});
  await saving;
  const [dialog] = dialogs(f);
  assert.equal(dialog.open, true);
  assert.equal(dialog.attributes['aria-label'], 'Actividad 1 de 1 completada');
  assert.equal(dialog.querySelector('[data-pt-primary]').style.background, '#1d4ed8');
  assert.equal(f.elements.find(e => e.attributes['data-pt-study-controls'] !== undefined).style.visibility, 'hidden');
  assert.equal(dialog.attributes.role, 'dialog');
  assert.equal(dialog.attributes['aria-modal'], 'true');
  assert.equal(dialog.className, 'pt-no-capture');
  assert.equal(dialog.querySelector('[data-pt-primary]').focused, true);
  let prevented = false;
  dialog.listeners.cancel({preventDefault(){prevented=true;}});
  assert.equal(prevented, true);
  dialog.querySelector('[data-pt-primary]').focused = false;
  dialog.listeners.keydown({key:'Tab',preventDefault(){}});
  assert.equal(dialog.querySelector('[data-pt-primary]').focused, true);
  await f.runtime.observe(p.protocol.tasks[0].condition);
  assert.equal(dialogs(f).length, 1);
  assert.equal(f.stops, 0);
  f.runtime.destroy();
  assert.equal(dialog.open, false);
});

test('completion numbers the acknowledged task rather than the next current task', async () => {
  const p = automatic();
  const def = p.protocol.tasks[0];
  p.protocol.tasks = [1,2,3].map(n => ({...def,id:'t'+n}));
  p.currentTaskId = 't2';
  p.tasks = [{id:'t1',status:'completed'},{id:'t2',status:'active'},{id:'t3',status:'pending'}];
  const f = fixture(p, async () => ({study:{...p,currentTaskId:'t3',tasks:p.tasks.map(t => t.id==='t2' ? {...t,status:'completed'} : t)}}));
  await f.runtime.observe(def.condition);
  assert.equal(dialogs(f)[0].attributes['aria-label'], 'Actividad 2 de 3 completada');
});

test('failed or unfulfilled observations never open a modal; retry can confirm achievement', async () => {
  const p = automatic(); let fail = true;
  const f = fixture(p, async () => { if(fail) throw new Error('offline'); return {study:{...p,currentTaskId:null,tasks:[{id:'t1',status:'completed'}]}}; });
  await assert.rejects(f.runtime.observe(p.protocol.tasks[0].condition), /offline/);
  assert.equal(dialogs(f).length, 0);
  fail = false; await f.runtime.retry();
  assert.equal(dialogs(f).length, 1);
  const unchanged = fixture(automatic(), async () => ({study:automatic()}));
  await unchanged.runtime.observe(p.protocol.tasks[0].condition);
  assert.equal(dialogs(unchanged).length, 0);
});

test('Continue on last achievement uses finish and waits for recording; reload retains finish action', async () => {
  const protocol = loadTs('../lib/study-protocol.ts');
  let p = automatic(); const commands = []; let release;
  const f = fixture(p, async body => {
    commands.push(body.action);
    p = protocol.applyStudyCommand(p, protocol.studyCommandSchema.parse(body), {kind:'participant'});
    return {study:p};
  }, () => new Promise(resolve => {release=resolve;}));
  await f.runtime.observe(p.protocol.tasks[0].condition);
  const reloaded = fixture(p, async () => ({study:p}));
  assert.equal(dialogs(reloaded).length, 0);
  assert.ok(reloaded.elements.some(e => e.textContent === 'Terminar estudio'));
  dialogs(f)[0].querySelector('[data-pt-primary]').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands, ['observe','finish']);
  assert.equal(f.stops, 1);
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(dialogs(f)[0].open, false);
  assert.ok(f.elements.some(e => e.textContent.includes('Gracias por participar')));
});

test('Continue reveals next pending activity without starting it or closing recording', async () => {
  const p = automatic();
  p.protocol.tasks.push({...task,id:'t2'});
  p.tasks.push({id:'t2',status:'pending'});
  const f = fixture(p, async () => ({study:{...p,currentTaskId:'t2',tasks:[{id:'t1',status:'completed'},{id:'t2',status:'pending'}]}}));
  await f.runtime.observe(p.protocol.tasks[0].condition);
  assert.equal(dialogs(f)[0].attributes['aria-label'], 'Actividad 1 de 2 completada');
  dialogs(f)[0].querySelector('[data-pt-primary]').listeners.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.elements.find(e => e.attributes['data-pt-study-controls'] !== undefined).style.visibility, '');
  assert.equal(dialogs(f)[0].open, false);
  assert.equal(f.runtime.getProgress().tasks[1].status, 'pending');
  assert.equal(f.stops, 0);
});

test('scrim blocks pending, paused and completed tasks, disappears during activity and is removed on destroy', async () => {
  let p = initial();
  const f = fixture(p, async body => {
    p = {...p, status: body.action === 'finish' ? 'completed' : 'active', tasks:[{id:'t1',status:body.action === 'start' ? 'active' : 'suspended'}]};
    return {study:p};
  });
  const scrim = f.elements.find(e => e.attributes['data-pt-study-scrim'] !== undefined);
  assert.equal(scrim.className, 'pt-no-capture');
  assert.equal(scrim.attributes['aria-hidden'], 'true');
  assert.equal(scrim.hidden, false);
  assert.match(scrim.style.cssText, /pointer-events:auto/);
  await f.runtime.startTask('t1');
  assert.equal(scrim.hidden, true);
  await f.runtime.suspend();
  assert.equal(scrim.hidden, false);
  await f.runtime.finishStudy();
  assert.equal(scrim.hidden, false);
  f.runtime.destroy();
  assert.ok(!scrim.parent.children.includes(scrim));
});

test('an explore limit closes the task without a score or a visible countdown', async () => {
  const protocol = loadTs('../lib/study-protocol.ts');
  const timed = { ...task, exploreSeconds: 15 };
  let progress = protocol.createStudyProgress({ version: 1, tasks: [timed] }, 'session');
  const commands = [];
  const f = fixture(progress, async (body) => {
    commands.push(body);
    progress = protocol.applyStudyCommand(progress, protocol.studyCommandSchema.parse(body), { kind: 'participant' });
    return { study: progress };
  });
  await f.runtime.startTask('t1');
  const armed = f.timers.filter((timer) => !timer.cleared);
  assert.equal(armed.length, 1);
  assert.ok(armed[0].ms <= 15000 && armed[0].ms > 14000);
  const panel = f.elements.find((element) => element.attributes['data-pt-study-controls'] !== undefined);
  const words = [];
  (function walk(node) { if (typeof node.textContent === 'string') words.push(node.textContent); for (const child of node.children ?? []) walk(child); })(panel);
  assert.equal(words.some((word) => word.includes('15')), false);
  armed[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(commands.at(-1).result, 'explored');
  assert.equal(f.runtime.getProgress().tasks[0].endedBy, 'timer');
  assert.equal(f.runtime.getProgress().tasks[0].score, null);
  assert.equal(f.runtime.getProgress().tasks[0].status, 'completed');
});

test('a failed explore close keeps the pending command instead of firing a new id', async () => {
  const protocol = loadTs('../lib/study-protocol.ts');
  const timed = { ...task, exploreSeconds: 15 };
  let progress = protocol.createStudyProgress({ version: 1, tasks: [timed] }, 'session');
  progress = protocol.applyStudyCommand(progress, { commandId: '11111111-1111-4111-8111-111111111111', action: 'start', revision: 0, t: 0 }, { kind: 'participant' });
  progress.tasks[0].startedAt = new Date(Date.now() - 20000).toISOString();
  const commands = [];
  const f = fixture(progress, async (body) => {
    commands.push(body);
    if (body.result === 'explored') throw new Error('offline');
    return { study: progress };
  });
  const due = f.timers.filter((timer) => !timer.cleared && timer.ms === 0);
  assert.equal(due.length, 1);
  due[0].fn();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.timers.filter((timer) => timer !== due[0] && !timer.cleared).length, 0);
  assert.equal(commands.filter((body) => body.result === 'explored').length, 1);
  await assert.rejects(f.runtime.retry(), /offline/);
  const explored = commands.filter((body) => body.result === 'explored');
  assert.equal(explored.length, 2);
  assert.equal(explored[0].commandId, explored[1].commandId);
});
