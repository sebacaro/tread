import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { loadTs } from './load-ts.mjs';
const schema = loadTs('../db/schema.ts');

for (const [file, method, args] of [
  ['project-detail', 'getClickPoints', ['project', 2]],
  ['mousemove', 'getAttentionGrid', ['project', 2]],
  ['heatmap-replay', 'getHeatmapReplayCandidates', ['project', 'home', 2]],
]) {
  test(`${method}: test inclusion is opt-in and preserves protocol/privacy filters`, async () => {
    let condition;
    const query = { from() { return this; }, innerJoin() { return this; }, where(value) { condition = value; return this; }, orderBy() { return this; }, groupBy() { return this; }, limit() { return this; }, then(resolve) { resolve([]); } };
    const service = loadTs(`../lib/${file}.ts`, { '@/lib/db': { db: { select: () => query, selectDistinctOn: () => query } }, '@/db/schema': schema });
    for (const includeTests of [undefined, false, true]) {
      await service[method](...args, includeTests);
      const compiled = new PgDialect().sqlToQuery(condition);
      assert.equal(compiled.sql.includes('is_test'), includeTests !== true);
      assert.ok(compiled.sql.includes('study_progress'));
      assert.ok(compiled.params.includes('2'));
      if (file === 'heatmap-replay') for (const column of ['replay_consented_at', 'replay_deleted_at', 'replay_expires_at', 'replay_chunk_count']) assert.ok(compiled.sql.includes(column));
    }
  });
}

for (const [route, module, method, suffix] of [
  ['attention', 'mousemove', 'getAttentionGrid', ''],
  ['heatmap-background', 'heatmap-replay', 'getHeatmapReplayCandidates', '&screen=home'],
]) {
  test(`${route}: viewers cannot enable tests; editors must opt in`, async () => {
    for (const role of ['viewer', 'editor', 'owner']) for (const flag of ['0', '1']) {
      let args;
      const handler = loadTs(`../app/api/projects/[id]/${route}/route.ts`, {
        '@/lib/access': { apiAccess: async () => ({ role }), projectOutOfScope: () => null }, '@/lib/sessions': { isSessionId: () => true },
        [`@/lib/${module}`]: { [method]: async (...values) => { args = values; return []; } },
      });
      const response = await handler.GET(new Request(`http://local?version=2&pruebas=${flag}${suffix}`), { params: Promise.resolve({ id: 'project' }) });
      assert.equal(response.status, 200);
      assert.equal(args.at(-2), role !== 'viewer' && flag === '1');
      // Only the demo guest is limited to the seeded sessions.
      assert.equal(JSON.stringify(args.at(-1)), JSON.stringify({ seeded: false }));
    }
  });
}

test('heatmap opt-in reaches result KPIs while screen metrics keep their scope', () => {
  const page = readFileSync(new URL('../app/(dashboard)/projects/[id]/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /getClickPoints\(project.id, heatmapVersion, includeTests, seeded\)/);
  assert.match(page, /getScreenMetrics\(project.id, heatmapVersion, seeded\)/);
  assert.match(page, /<KpiCards projectId={project.id} protocolVersion={protocolVersion} includeTests={includeTests} editor={editor} readOnly={access.guest} seeded={access.guest} searchParams={query} \/>/);
});

test('session filters retain the selected version, tests and other query values', async () => {
  const empty = () => null;
  const page = loadTs('../app/(dashboard)/projects/[id]/page.tsx', {
    'next/link': { default: ({ children, ...props }) => createElement('a', props, children) },
    'next/server': { connection: async () => {} },
    '@/lib/page-access': { requirePageRole: async () => ({ role: 'editor' }), requireProjectScope: () => {} },
    '@/lib/project-filters': loadTs('../lib/project-filters.ts', {}, { URLSearchParams }),
    '@/lib/project-detail': {
      getProjectDetail: async () => ({ id: 'project', name: 'Study', studyType: 'task', taskProtocol: { version: 9, tasks: [{ id: 'one' }] }, replayBytesUsed: 0, replayStorageCapMb: 100 }),
      getClickPoints: async () => [], getRecentSessions: async () => [], getProjectScreens: async () => [], getScreenMetrics: async () => [],
    },
    '@/lib/replay': { getReplayUsage: async () => ({ totalBytes: 0, capBytes: 100 }) },
    '@/lib/task-steps': { getTaskSteps: async () => [], computeFlow: async () => [] },
    '@/components/study-task-editor': { StudyTaskEditor: empty },
    '@/components/heatmap-test-toggle': { HeatmapTestToggle: empty },
    '@/components/replay-toggle': { ReplayToggle: empty },
    '@/components/session-heatmap': { SessionHeatmap: empty },
    '@/components/recent-sessions-table': { RecentSessionsTable: empty },
    '@/components/kpi-cards': { KpiCards: empty },
    '@/components/task-flow-panel': { TaskFlowPanel: empty },
  });
  for (const withReplay of [undefined, '1']) {
    const html = renderToStaticMarkup(await page.default({ params: Promise.resolve({ id: 'project' }), searchParams: Promise.resolve({ protocolVersion: '8', pruebas: '1', screen: ['a&b', 'home'], withReplay }) }));
    const href = label => new URL(html.match(new RegExp(`href="([^"]+)"[^>]*>${label}</a>`))[1].replaceAll('&amp;', '&'), 'http://localhost');
    for (const label of ['Todas', 'Con grabación']) {
      const url = href(label);
      assert.equal(url.pathname, '/projects/project');
      assert.equal(url.searchParams.get('protocolVersion'), '8');
      assert.equal(url.searchParams.get('pruebas'), '1');
      assert.deepEqual(url.searchParams.getAll('screen'), ['a&b', 'home']);
      assert.equal(url.searchParams.get('withReplay'), label === 'Todas' ? null : '1');
    }
  }
});

test('click points retain hit, stray and miss with the test-session opt-in', async () => {
  let condition;
  const rows = ['hit', 'stray', 'miss'].map(hitType => ({ x: '0.25', y: '0.5', hitType, screen: 'home', meta: {} }));
  const query = { from() { return this; }, innerJoin() { return this; }, where(value) { condition = value; return this; }, orderBy() { return this; }, limit: async () => rows };
  const detail = loadTs('../lib/project-detail.ts', { '@/lib/db': { db: { select: () => query } }, '@/db/schema': schema });
  for (const includeTests of [false, true]) {
    const points = await detail.getClickPoints('project', 2, includeTests);
    assert.deepEqual(Array.from(points, point => point.hitType), ['hit', 'stray', 'miss']);
    const compiled = new PgDialect().sqlToQuery(condition);
    assert.equal(compiled.sql.includes('is_test'), !includeTests);
    assert.doesNotMatch(compiled.sql, /hit_type"\s*=/);
  }
});
