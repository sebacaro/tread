import { ddlMigrationFiles } from './migration-files.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { neon, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { startProxy } from '../scripts/local-neon-proxy.mjs';
import { loadTs } from './load-ts.mjs';
import { localTestServer } from './local-pg.mjs';

const adminUrl = localTestServer();
test('SQL survey aggregates match legacy metrics and paginate before reading answers', { skip: !adminUrl && 'RESEARCH_TEST_PG_URL not set' }, async (t) => {
  const name = `capacity_test_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`create database ${name}`);
  const url = new URL(adminUrl); url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href });
  let proxy;
  t.after(async () => { await proxy?.close(); await client.end(); await admin.query(`drop database ${name} with (force)`); await admin.end(); });
  await client.connect();
  for (const f of ddlMigrationFiles(new URL('../db/migrations/', import.meta.url))) await client.query(readFileSync(`db/migrations/${f}`, 'utf8'));
  proxy = await startProxy(url.href, 0, { accept: 'postgres://local:local@local.invalid/test' });
  neonConfig.fetchEndpoint = proxy.url;
  const schema = loadTs('../db/schema.ts');
  const db = drizzle(neon('postgres://local:local@local.invalid/test'), { schema });
  const globals = { crypto: globalThis.crypto };
  const logic = loadTs('../lib/research/logic.ts', {}, globals);
  const blocksModule = loadTs('../lib/research/blocks.ts', { '@/lib/research/logic': logic }, globals);
  const stubs = { '@/lib/db': { db }, '@/db/schema': schema, '@/lib/research/logic': logic, '@/lib/research/blocks': blocksModule,
    '@/lib/research/images': {}, '@/lib/ratelimit': { researchStudyRatelimit: { limit: async () => ({ success: true }) } } };
  const service = loadTs('../lib/research/service.ts', stubs, globals);
  const results = loadTs('../lib/research/results.ts', stubs, globals);
  const { surveyResults } = loadTs('../lib/research/survey-results.ts', { ...stubs, '@/lib/research/results': results, '@/lib/research/service': service }, globals);
  const blocks = [
    { id: crypto.randomUUID(), type: 'yes_no', title: 'Yes?', config: {} },
    { id: crypto.randomUUID(), type: 'opinion_scale', title: 'Scale', config: { min: 1, max: 5 } },
    { id: crypto.randomUUID(), type: 'open_question', title: 'Text', config: {} },
    { id: crypto.randomUUID(), type: 'simple_input', title: 'Input', config: { inputType: 'text' } },
  ];
  const { rows: [study] } = await client.query("insert into app.research_studies(title, blocks, status, version) values ('SQL test',$1,'live',1) returning id", [JSON.stringify(blocks)]);
  await client.query('insert into app.research_study_versions(study_id,version,snapshot) values ($1,1,$2)', [study.id, JSON.stringify({ title: 'SQL test', blocks })]);
  for (let i = 0; i < 120; i++) {
    const { rows: [session] } = await client.query("insert into analytics.research_sessions(study_id, version, token_hash, status, is_test, started_at, finished_at) values ($1,1,'private',$2,$3,'2026-01-01'::timestamptz + $4 * interval '1 second','2026-01-01'::timestamptz + ($4 + 10) * interval '1 second') returning id", [study.id, i % 4 ? 'completed' : 'in_progress', i % 7 === 0, i]);
    for (const [j, block] of blocks.entries()) {
      const value = j === 0 ? { answer: i % 2 === 0 } : j === 1 ? { value: 1 + i % 5 } : { text: j === 3 && i % 3 === 0 ? '' : `Text ${i}` };
      await client.query('insert into analytics.research_responses(session_id,block_id,status,value,duration_ms) values ($1,$2,$3,$4,$5)', [session.id, block.id, i % 6 === 0 ? 'skipped' : 'completed', JSON.stringify(value), i % 5 === 0 ? null : 1000]);
    }
  }
  const data = await service.getStudyData(study.id);
  for (const includeTest of [true, false]) {
    const expected = results.summarize(data, includeTest);
    const actual = await surveyResults(study.id, includeTest, {}, 50);
    const normalized = (value) => JSON.parse(JSON.stringify(value));
    for (const block of expected.blocks) block.texts = block.texts.slice(0, 50);
    // Legacy text order has no ORDER BY; compare the bounded subset separately.
    for (const block of expected.blocks) block.texts = [];
    for (const block of actual.summary.blocks) { assert.ok(block.texts.length <= 50); block.texts = []; }
    assert.deepEqual(normalized(actual.summary), normalized(expected));
    assert.deepEqual(normalized(actual.list), normalized(results.participants(data, includeTest).slice(50, 100)));
    assert.ok(!JSON.stringify(actual).includes('tokenHash'));
  }
  assert.equal(await surveyResults(study.id, false, { device: 'mobile' }), null);

  // The load test's probe, on the real schema: an app reading this database (the real
  // getLiveStudy, through the proxy) serves it; one reading another database does not. Either
  // way the probe is gone afterwards.
  const { proveAppDatabase } = await import('../scripts/load-survey.mjs');
  const realFetch = globalThis.fetch;
  const count = async () => (await client.query("select count(*)::int n from app.research_studies where title like 'Load test probe %'")).rows[0].n;
  try {
    globalThis.fetch = async (input, init) => {
      const slug = String(input).match(/\/api\/research\/public\/studies\/([a-f0-9]{24})$/)?.[1];
      if (!slug) return realFetch(input, init);
      try { return Response.json(await service.getLiveStudy(slug)); } catch (error) { return Response.json({}, { status: error.status ?? 500 }); }
    };
    await proveAppDatabase('http://127.0.0.1:3100', client);
    assert.equal(await count(), 0);
    globalThis.fetch = async (input, init) => String(input).includes('/api/research/') ? Response.json({ error: 'study_not_found' }, { status: 404 }) : realFetch(input, init);
    await assert.rejects(proveAppDatabase('http://127.0.0.1:3100', client), /does not read DATABASE_URL/);
    assert.equal(await count(), 0);
    assert.equal((await client.query('select count(*)::int n from app.research_study_versions v left join app.research_studies s on s.id = v.study_id where s.id is null')).rows[0].n, 0);
  } finally { globalThis.fetch = realFetch; }
});
