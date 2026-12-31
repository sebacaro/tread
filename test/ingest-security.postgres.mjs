import { ddlMigrationFiles } from './migration-files.mjs';
// Explicit local integration: requires an empty, disposable database and never loads .env.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/node-postgres';
import { loadTs } from './load-ts.mjs';
import { securityTestDatabase } from './local-pg.mjs';

test('atomic session budgets, late diagnostics, ownership and retention on real PostgreSQL', async () => {
  const url = new URL(securityTestDatabase());
  const pool = new pg.Pool({ connectionString: url.href, max: 12 });
  const query = (sql, params) => pool.query(sql, params);
  const db = { execute: statement => { const { sql, params } = new PgDialect().sqlToQuery(statement); return query(sql, params); } };
  try {
    const dir = new URL('../db/migrations/', import.meta.url);
    for (const file of ddlMigrationFiles(dir)) await query(readFileSync(new URL(file, dir), 'utf8'));
    const migration = readFileSync(new URL('../db/migrations/0021_ingest_budget.sql', import.meta.url), 'utf8');
    await query(migration); // Repeat application must be safe.
    await assert.rejects(query(migration.replace("statement_timeout = '30s'", "statement_timeout = '50ms'") +
      '\ndo $$ begin perform pg_sleep(0.2); end; $$;'), error => error.code === '57014');
    const blocker = await pool.connect();
    try {
      await blocker.query('begin; lock analytics.sessions in access share mode');
      await assert.rejects(query(migration), error => error.code === '55P03');
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    const { reserveIngestBudget, MAX_SESSION_EVENTS, MAX_SESSION_INGEST_BYTES } = loadTs('../lib/ingest-budget.ts', { '@/lib/db': { db } });
    const project = '11111111-1111-4111-8111-111111111111';
    const other = 'abcdefab-2222-4222-8222-222222222222';
    await query(`insert into app.projects (id,name,slug,status) values ($1,'Test','test','active'),($2,'Other','other','stopped')`, [project, other]);
    const session = '33333333-3333-4333-8333-333333333333';
    await query('insert into analytics.sessions (id,project_id,consented_at) values ($1,$2,now())', [session, project]);
    assert.equal(await reserveIngestBudget(other, session, 1, 1, { count: 0, bytes: 0 }), false);
    assert.equal(await reserveIngestBudget(project, other, 1, 1, { count: 0, bytes: 0 }), false);
    await query('update analytics.sessions set ingest_events=$1-5 where id=$2', [MAX_SESSION_EVENTS, session]);
    const concurrent = await Promise.all(Array.from({ length: 12 }, () => reserveIngestBudget(project, session, 1, 100, { count: 0, bytes: 0 })));
    assert.equal(concurrent.filter(Boolean).length, 5);
    await query('update analytics.sessions set ingest_events=0,ingest_bytes=$1 where id=$2', [MAX_SESSION_INGEST_BYTES, session]);
    assert.equal(await reserveIngestBudget(project, session, 1, 1, { count: 0, bytes: 0 }), false);
    await query('update analytics.sessions set finished_at=now() where id=$1', [session]);
    assert.equal(await reserveIngestBudget(project, session, 1, 100, { count: 1, bytes: 100 }), true);
    assert.equal(await reserveIngestBudget(project, session, 200, 100, { count: 200, bytes: 100 }), false);
    assert.equal(await reserveIngestBudget(project, session, 1, 256 * 1024, { count: 1, bytes: 256 * 1024 }), false);
    // A final analytics flush may arrive out of order, after finish.
    await query('update analytics.sessions set ingest_bytes=0 where id=$1', [session]);
    assert.equal(await reserveIngestBudget(project, session, 1, 100, { count: 0, bytes: 0 }), true);
    const schema = loadTs('../db/schema.ts');
    const { upsertMousemoveGrid } = loadTs('../lib/mousemove.ts', {
      '@/lib/db': { db: drizzle(pool) }, '@/db/schema': schema,
    });
    const cell = { screen: 'overflow', gridX: 0, gridY: 0, count: 2147483647 };
    await upsertMousemoveGrid(project, session, [cell, cell]);
    await upsertMousemoveGrid(project, session, [cell]);
    assert.equal((await query("select count from analytics.mousemove_grid where screen='overflow'")).rows[0].count, 2147483647);
    const old = new Date(Date.now() - 400 * 86400000);
    const closed = '44444444-4444-4444-8444-444444444444';
    const open = '55555555-5555-4555-8555-555555555555';
    const recent = '66666666-6666-4666-8666-666666666666';
    for (const [id, p, finished] of [[session, project, old], [closed, other, old], [open, other, null], [recent, other, new Date()]]) {
      await query(`insert into analytics.sessions (id,project_id,finished_at) values ($1,$2,$3)
        on conflict(id) do update set finished_at=excluded.finished_at`, [id, p, finished]);
      await query(`insert into analytics.events (session_id,project_id,type,screen) values ($1,$2,'click','home')`, [id, p]);
      // Every other event type the tracker sends, which retention keeps.
      for (const type of ['start', 'mousemove', 'scroll', 'finish', 'abandon', 'replay_error']) {
        await query(`insert into analytics.events (session_id,project_id,type,screen) values ($1,$2,$3,'home')`, [id, p, type]);
      }
      await query(`insert into analytics.mousemove_grid (session_id,project_id,screen,grid_x,grid_y,count) values ($1,$2,'home',0,0,1)`, [id, p]);
    }
    const study = '77777777-7777-4777-8777-777777777777';
    await query(`insert into app.research_studies (id,title,status) values ($1,'Live','live')`, [study]);
    await query(`insert into app.research_study_versions (study_id,version,snapshot) values ($1,1,$2)`, [study, JSON.stringify({ blocks: [{ projectId: other.toUpperCase() }] })]);
    const env = { ANALYTICS_RETENTION_DAYS: '365' };
    const settings = [];
    const retentionDb = { execute: statement => statement, batch: async statements => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const results = [];
        for (const statement of statements) {
          const { sql, params } = new PgDialect().sqlToQuery(statement);
          results.push(await client.query(sql, params));
        }
        settings.push((await client.query("select current_setting('statement_timeout') as statement, current_setting('lock_timeout') as lock")).rows[0]);
        await client.query('commit');
        return results;
      } catch (error) {
        await client.query('rollback');
        throw error;
      } finally { client.release(); }
    } };
    const { purgeExpiredAnalytics } = loadTs('../lib/analytics-retention.ts', { '@/lib/db': { db: retentionDb } }, { process: { env } });
    assert.equal(Number((await purgeExpiredAnalytics()).events), 0, 'live research references preserve old data');
    await query(`update app.research_studies set status='stopped' where id=$1`, [study]);
    const preview = await purgeExpiredAnalytics();
    assert.equal(preview.dryRun, true);
    assert.equal(preview.events, 1);
    assert.equal(preview.cells, 1);
    assert.equal((await query("select count(*) from analytics.events where type='click'")).rows[0].count, '4');
    env.ANALYTICS_RETENTION_DRY_RUN = 'false';
    const deleted = await purgeExpiredAnalytics();
    assert.equal(Number(deleted.events), 1);
    assert.equal(Number(deleted.cells), 1);
    assert.equal(Number((await purgeExpiredAnalytics()).events), 0, 'purged sessions do not block the next batch');
    const remaining = await query("select session_id from analytics.events where type='click' order by session_id");
    assert.deepEqual(remaining.rows.map(row => row.session_id), [session, open, recent]);
    const kept = await query('select type from analytics.events where session_id=$1 order by type', [closed]);
    assert.deepEqual(kept.rows.map(row => row.type), ['abandon', 'finish', 'mousemove', 'replay_error', 'scroll', 'start'], 'only clicks are deleted');
    await query(`insert into analytics.events (session_id,project_id,type) select $1,$2,'click' from generate_series(1,6000)`, [closed, other]);
    await query(`insert into analytics.mousemove_grid (session_id,project_id,screen,grid_x,grid_y,count) select $1,$2,'batch-'||n,0,0,1 from generate_series(1,6000) n`, [closed, other]);
    const batch = await purgeExpiredAnalytics();
    assert.equal(batch.events + batch.cells, 5000, 'historical sessions cannot cause unbounded deletes');
    assert.equal((await query("select count(*) from analytics.events where session_id=$1 and type='click'", [closed])).rows[0].count, '3500');
    assert.equal((await query('select count(*) from analytics.mousemove_grid where session_id=$1', [closed])).rows[0].count, '3500');
    assert.ok(settings.every(setting => setting.statement === '2s' && setting.lock === '250ms'));
    assert.equal((await query("select count(*) from pg_indexes where indexname='events_session_retention_idx'")).rows[0].count, '1');
  } finally {
    await query('drop schema if exists analytics cascade; drop schema if exists app cascade');
    await pool.end();
  }
});
