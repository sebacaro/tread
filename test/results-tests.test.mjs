import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';

const dialect = new PgDialect();
test('task results opt into tests within the selected version', async () => {
  const p = loadTs('../lib/study-protocol.ts');
  const protocol = {version: 1, tasks: [{id:'one', title:'One', instructions:'Try', criterion:'Review', completionActor:'participant', evaluation:'manual'}]};
  const complete = p.createStudyProgress(protocol, 'done');
  complete.status = 'completed';
  complete.tasks[0].status = 'completed';
  complete.tasks[0].score = 2;
  const abandoned = p.createStudyProgress(protocol, 'abandoned');
  abandoned.status = 'abandoned';
  const other = p.createStudyProgress({...protocol, version:2}, 'other');
  for (const includeTests of [false, true]) {
    const batches = [[{protocol}], [
      {study:complete,isTest:false,totalTimeMs:1000},
      {study:complete,isTest:true,totalTimeMs:3000},
      {study:abandoned,isTest:true,totalTimeMs:0},
      {study:other,isTest:true,totalTimeMs:9000},
    ]];
    const service = loadTs('../lib/study-service.ts', {
      '@/lib/db': {db:{select:()=>({from:()=>({where:async()=>batches.shift()})})}},
      '@/db/schema': {projects:{id:'id'},sessions:{projectId:'projectId'}},
      '@/lib/study-protocol':p,
    });
    const m = await service.getStudyMetrics('project', 1, includeTests);
    assert.equal(m.totalSessions, includeTests ? 3 : 1);
    assert.equal(m.testSessions, 2);
    assert.equal(m.avgTaskTimeMs, includeTests ? 2000 : 1000);
    assert.equal(m.completionRate, includeTests ? 2/3 : 1);
    assert.equal(m.abandonmentRate, includeTests ? 1/3 : 0);
    assert.equal(m.tasks[0].achieved, includeTests ? 2 : 1);
    assert.equal(m.protocolVersion, 1);
  }
});

test('legacy query applies opt-in to every KPI and preserves historical scope', async () => {
  for (const includeTests of [false, true]) {
    const queries = [];
    const metrics = loadTs('../lib/metrics.ts', {
      '@/lib/db': {db:{execute:async q=>{queries.push(dialect.sqlToQuery(q));return {rows:[]};}}},
      '@/lib/study-service': {reconcileStudyInactivity:async()=>{},getStudyMetrics:async()=>null},
    });
    await metrics.getProjectMetrics('project', 0, includeTests);
    const query = queries[1];
    assert.match(query.sql, /study_progress is null/);
    assert.equal(query.params.filter(p=>typeof p==='boolean').length, 6);
    assert.ok(query.params.filter(p=>typeof p==='boolean').every(p=>p===includeTests));
  }
});

test('metrics API enforces roles, exact opt-in and version forwarding', async () => {
  for (const role of ['viewer','editor','owner']) {
    for (const value of ['', '0', '1', 'true']) {
      let args;
      const api = loadTs('../app/api/projects/[id]/metrics/route.ts', {
        '@/auth': {auth:async()=>({user:{id:'user',role}})},
        '@/lib/metrics': {getProjectMetrics:async(...a)=>{args=a;return {}; }},
      });
      const response = await api.GET(new Request(`http://localhost/api/projects/project/metrics?protocolVersion=2&pruebas=${value}`), {params:Promise.resolve({id:'project'})});
      assert.equal(response.status,200);
      assert.deepEqual(JSON.parse(JSON.stringify(args)),['project',2,role!=='viewer' && value==='1',{reconcile:true,seeded:false}]);
    }
  }
  let called = false;
  const api = loadTs('../app/api/projects/[id]/metrics/route.ts', {
    '@/auth': {auth:async()=>null},
    '@/lib/metrics': {getProjectMetrics:async()=>{called=true;}},
  });
  assert.equal((await api.GET(new Request('http://localhost?pruebas=1'),{params:Promise.resolve({id:'project'})})).status,401);
  assert.equal(called,false);
});

test('results show explicit inclusion, editor control and preserve opt-in across versions', async () => {
  const {renderToStaticMarkup} = await import('react-dom/server');
  const {createElement} = await import('react');
  for (const includeTests of [false,true]) {
    for (const [editor, readOnly] of [[false,false],[true,false],[false,true]]) {
      let args;
      const cards = loadTs('../components/kpi-cards.tsx', {
        'next/link': {default:({children,...props})=>createElement('a',props,children)},
        '@/components/heatmap-test-toggle': {HeatmapTestToggle:()=>createElement('input',{type:'checkbox',role:'switch'})},
        '@/lib/project-filters': loadTs('../lib/project-filters.ts', {}, { URLSearchParams }),
        '@/lib/metrics': {getProjectMetrics:async(...a)=>{args=a;return {totalSessions:2,testSessions:1,avgTaskTimeMs:1000,abandonmentRate:0,mode:'tasks',protocolVersion:1,protocolVersions:[1,2],tasks:[]};}},
      });
      const html = renderToStaticMarkup(await cards.KpiCards({projectId:'project',protocolVersion:1,includeTests,editor,readOnly,searchParams:{protocolVersion:'1',pruebas:includeTests?'1':undefined,withReplay:'1'}}));
      // A read-only caller (the demo guest) must not close stale sessions while reading.
      assert.deepEqual(JSON.parse(JSON.stringify(args)),['project',1,includeTests,{reconcile:!readOnly,seeded:false}]);
      assert.equal(html.includes('role="switch"'),editor);
      assert.equal(html.includes('role="status"'),includeTests);
      assert.ok(html.includes(includeTests?'Incluye 1':'No incluye 1'));
      assert.ok(html.includes(includeTests?'protocolVersion=2&amp;pruebas=1':'protocolVersion=2'));
      assert.ok(html.includes(includeTests?'protocolVersion=2&amp;pruebas=1&amp;withReplay=1':'protocolVersion=2&amp;withReplay=1'));
    }
  }
});

test('shared toggle retains version, other filters and hash when switching', () => {
  let replaced;
  const {HeatmapTestToggle} = loadTs('../components/heatmap-test-toggle.tsx', {
    'next/navigation': {useRouter:()=>({replace:(...args)=>{replaced=args;}})},
  }, {window:{location:{href:'http://localhost/projects/project?protocolVersion=2&withReplay=1#results'}}});
  const tree = HeatmapTestToggle({enabled:false,descriptionId:'results-tests-description'});
  const input = tree.props.children[0].props.children[0];
  input.props.onChange({target:{checked:true}});
  assert.equal(replaced[0],'/projects/project?protocolVersion=2&withReplay=1&pruebas=1#results');
  input.props.onChange({target:{checked:false}});
  assert.equal(replaced[0],'/projects/project?protocolVersion=2&withReplay=1#results');
  assert.equal(input.props['aria-describedby'],'results-tests-description');
});

test('current and historical results links change only the version', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { StudyTaskEditor } = loadTs('../components/study-task-editor.tsx', {
    react: { useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => {}, useCallback: callback => callback },
    '@/lib/study-protocol': loadTs('../lib/study-protocol.ts'),
    '@/lib/project-filters': loadTs('../lib/project-filters.ts', {}, { URLSearchParams }),
    './moderator-link': { ModeratorLink: () => null },
    './study-setup': { StudySetup: () => null },
  });
  const html = renderToStaticMarkup(StudyTaskEditor({ projectId: 'project', protocol: null, searchParams: { protocolVersion: '8', pruebas: '1', withReplay: '1' } }));
  assert.match(html, /href="\/projects\/project\?pruebas=1&amp;withReplay=1">Resultados actuales/);
  assert.match(html, /href="\/projects\/project\?protocolVersion=0&amp;pruebas=1&amp;withReplay=1">Histórico sin actividades/);
});
