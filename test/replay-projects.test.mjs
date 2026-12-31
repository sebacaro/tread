import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';

const schema = loadTs('../db/schema.ts');
const dialect = new PgDialect();

test('new task projects record automatically only with configured replay storage', async () => {
  for (const [studyType, env, expected] of [
    ['task', {}, false], ['task', { DATABASE_URL: 'postgres://mock' }, true],
    ['task', { OBJECT_STORAGE_URL: 'http://localhost:8000', OBJECT_STORAGE_TOKEN: 'mock' }, true],
    ['first_click', { DATABASE_URL: 'postgres://mock' }, false],
  ]) {
    let values;
    const db = { insert: () => ({ values: (input) => { values = input; return { returning: async () => [input] }; } }) };
    const projects = loadTs('../lib/projects.ts', { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/replay': {} }, { process: { env } });
    await projects.createProject({ name: 'Mock study', studyType, createdBy: 'admin' });
    assert.equal(values.replayEnabled, expected);
  }
});

test('stop and resume preserve both recording preferences', async () => {
  for (const replayEnabled of [true, false]) {
    let row = { replayEnabled, status: 'active' };
    const db = { update: () => ({ set: (patch) => { row = { ...row, ...patch }; return { where: () => ({ returning: async () => [row] }) }; } }) };
    const projects = loadTs('../lib/projects.ts', { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/replay': {} });
    for (const status of ['stopped', 'active']) {
      assert.equal((await projects.updateProjectStatus('project', status)).replayEnabled, replayEnabled);
    }
  }
});

test('clearing sessions deletes only the withdrawn snapshot and subtracts the actual deleted count', async () => {
  const withdrawn = [];
  let deletion;
  let counter;
  const db = {
    select: () => ({ from: () => ({ where: async () => [{ id: 'old-1' }, { id: 'old-2' }] }) }),
    delete: () => ({ where: (where) => {
      deletion = dialect.sqlToQuery(where);
      const result = [{ id: 'old-1' }];
      return { then: (resolve) => Promise.resolve(result).then(resolve), returning: async () => result };
    } }),
    update: () => ({ set: (input) => { counter = input.participantCount; return { where: () => ({ returning: async () => [{}] }) }; } }),
  };
  const projects = loadTs('../lib/projects.ts', { '@/lib/db': { db }, '@/db/schema': schema,
    '@/lib/replay': { withdrawReplay: async (_project, id) => withdrawn.push(id) } });
  await projects.clearProjectSessions('project');
  assert.deepEqual(withdrawn, ['old-1', 'old-2']);
  assert.equal(deletion.params.includes('old-1'), true);
  assert.equal(deletion.params.includes('old-2'), true);
  assert.equal(typeof counter, 'object', 'counter must be decremented atomically, not reset');
  assert.equal(dialect.sqlToQuery(counter).params[0], 1, 'only rows actually deleted release participant count');
});

test('stale masking updates use compare-and-swap and return a conflict rather than overwrite privacy', async () => {
  const current = { replayMasking: { maskAllInputs: true, maskTextSelector: null, blockSelector: null } };
  let condition;
  const db = {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [current] }) }) }),
    update: () => ({ set: () => ({ where: (where) => { condition = dialect.sqlToQuery(where); return { returning: async () => [] }; } }) }),
  };
  const projects = loadTs('../lib/projects.ts', { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/replay': {} });
  await assert.rejects(projects.updateProjectReplay('project', { replayMasking: { blockSelector: '.account' } }), { message: 'replay_config_changed' });
  assert.match(condition.sql, /replay_masking/);
});

test('recent sessions include designer tests and optionally require a recording', async () => {
  let condition;
  const query = { from: () => query, where: (where) => { condition = dialect.sqlToQuery(where); return query; }, orderBy: () => query, limit: async () => [] };
  const detail = loadTs('../lib/project-detail.ts', { '@/lib/db': { db: { select: () => query } }, '@/db/schema': schema });
  await detail.getRecentSessions('project');
  assert.doesNotMatch(condition.sql, /is_test|replay_chunk_count/);
  assert.deepEqual(condition.params, ['project']);
  await detail.getRecentSessions('project', 50, true);
  assert.doesNotMatch(condition.sql, /is_test/);
  assert.match(condition.sql, /replay_chunk_count/);
  assert.equal(condition.params.includes(0), true);
});

test('heatmap points still exclude tests while recent sessions include them', async () => {
  let condition;
  const query = { from: () => query, innerJoin: () => query, where: value => { condition = dialect.sqlToQuery(value); return query; }, orderBy: () => query, limit: async () => [] };
  const detail = loadTs('../lib/project-detail.ts', { '@/lib/db': { db: { select: () => query } }, '@/db/schema': schema });
  await detail.getClickPoints('project', 1);
  assert.match(condition.sql, /is_test/);
  assert.ok(condition.params.includes(false));
});

test('legacy KPIs exclude tests from every participant metric', async () => {
  const queries = [];
  const metrics = loadTs('../lib/metrics.ts', {
    '@/lib/db': { db: { execute: async query => { queries.push(dialect.sqlToQuery(query)); return { rows: [] }; } } },
    '@/lib/study-service': { reconcileStudyInactivity: async () => {}, getStudyMetrics: async () => null },
  });
  await metrics.getProjectMetrics('project', 0);
  const sql = queries[1].sql;
  for (const column of ['total_sessions', 'avg_task_time_ms', 'success_rate', 'abandonment_rate']) {
    const expression = sql.split(' as ' + column)[0].split(/,\s*\n/).at(-1);
    assert.match(expression, /not is_test/);
  }
  assert.match(sql, /where is_test\) as test_sessions/);
});
