import assert from 'node:assert/strict';
import test from 'node:test';
import { PgDialect } from 'drizzle-orm/pg-core';
import { loadTs } from './load-ts.mjs';
const schema = loadTs('../db/schema.ts');

test('background candidates enforce project, QA, version, consent and retention before selecting bounded recordings', async () => {
  let condition, limit;
  const query = { from() { return this; }, innerJoin() { return this; }, where(value) { condition = value; return this; }, orderBy() { return this; }, limit(value) { limit = value; return [{ sessionId: 's', taskStartedAt: new Date(1000), meta: { t: 25 } }, { sessionId: 'bad', taskStartedAt: null, meta: { t: -1 } }]; } };
  const service = loadTs('../lib/heatmap-replay.ts', { '@/lib/db': { db: { selectDistinctOn: () => query } }, '@/db/schema': schema });
  const candidates = await service.getHeatmapReplayCandidates('p', 'home', 2);
  assert.deepEqual(JSON.parse(JSON.stringify(candidates)), [{ sessionId: 's', timestamp: 1025, offsetMs: 25, scrollTop: 0 }]);
  assert.equal(limit, 3);
  const compiled = new PgDialect().sqlToQuery(condition);
  for (const column of ['is_test', 'replay_consented_at', 'replay_deleted_at', 'replay_expires_at', 'replay_chunk_count', 'study_progress', 'screen', 'project_id']) assert.ok(compiled.sql.includes(column), column);
  assert.ok(compiled.params.includes(false));
  assert.ok(compiled.params.includes('home'));
  assert.ok(compiled.params.includes('2'));
});

test('background endpoint rejects unauthenticated and malformed requests before querying recordings', async () => {
  let calls = 0;
  const create = access => loadTs('../app/api/projects/[id]/heatmap-background/route.ts', {
    '@/lib/access': { apiAccess: async () => access, projectOutOfScope: () => null }, '@/lib/sessions': { isSessionId: value => value === 'valid' },
    '@/lib/heatmap-replay': { getHeatmapReplayCandidates: async () => { calls++; return []; } },
  });
  const context = { params: Promise.resolve({ id: 'valid' }) };
  assert.equal((await create(new Response('', { status: 401 })).GET(new Request('http://local?screen=home'), context)).status, 401);
  assert.equal((await create({}).GET(new Request('http://local?screen=home&version=-1'), context)).status, 400);
  assert.equal(calls, 0);
  const response = await create({}).GET(new Request('http://local?screen=home'), context);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(calls, 1);
});
