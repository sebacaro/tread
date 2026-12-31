import { ddlMigrationFiles } from './migration-files.mjs';
// Run explicitly with a disposable local PostgreSQL database, without application credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { securityTestDatabase } from './local-pg.mjs';

test('replay database quotas serialize concurrent chunks and preserve other projects', async () => {
  const url = new URL(securityTestDatabase());
  const pool = new pg.Pool({ connectionString: url.href, max: 12 });
  const query = (sql, params) => pool.query(sql, params);
  try {
    const dir = new URL('../db/migrations/', import.meta.url);
    for (const file of ddlMigrationFiles(dir).filter(file => !/^002[23]_/.test(file))) await query(readFileSync(new URL(file, dir), 'utf8'));
    const p1 = '11111111-1111-4111-8111-111111111111';
    const p2 = '22222222-2222-4222-8222-222222222222';
    const s1 = '33333333-3333-4333-8333-333333333333';
    const s2 = '44444444-4444-4444-8444-444444444444';
    const s3 = '55555555-5555-4555-8555-555555555555';
    const legacy = '66666666-6666-4666-8666-666666666666';
    await query(`insert into app.projects (id,name,slug,status,replay_enabled,replay_bytes_used) values ($1,'One','one','active',true,62914560)`, [p1]);
    await query(`insert into analytics.sessions (id,project_id,replay_consented_at,replay_expires_at,replay_bytes,replay_chunk_count) values ($1,$2,now(),now()+interval '1 day',31457280,700)`, [legacy, p1]);
    const migration = readFileSync(new URL('0022_replay_session_budget.sql', dir), 'utf8');
    await query(migration);
    assert.equal((await query('select replay_storage_cap_mb from app.projects where id=$1', [p1])).rows[0].replay_storage_cap_mb, 200, 'rollout preserves original project allowance for live legacy recordings');
    await query(`insert into app.projects (id,name,slug,status,replay_enabled) values ($1,'Two','two','active',true)`, [p2]);
    assert.equal((await query('select replay_storage_cap_mb from app.projects where id=$1', [p2])).rows[0].replay_storage_cap_mb, 50);
    for (const [id, project] of [[s1, p1], [s2, p1], [s3, p2]]) await query(`insert into analytics.sessions (id,project_id,started_at,replay_consented_at,replay_expires_at) values ($1,$2,'2000-01-01',now(),now()+interval '1 day')`, [id, project]);
    await query(migration); // Repeating rollout must not exempt newly created sessions.
    await assert.rejects(query(migration.replace("statement_timeout = '30s'", "statement_timeout = '50ms'") +
      '\ndo $$ begin perform pg_sleep(0.2); end; $$;'), error => error.code === '57014', 'settings are active before subsequent DDL/DO commands start');
    assert.equal((await query('select replay_budget_enforced from analytics.sessions where id=$1', [legacy])).rows[0].replay_budget_enforced, false);
    assert.equal((await query('select replay_budget_enforced from analytics.sessions where id=$1', [s1])).rows[0].replay_budget_enforced, true, 'client-supplied start time cannot bypass new quotas');
    const blocker = await pool.connect();
    try {
      await blocker.query('begin; lock analytics.sessions in access share mode');
      await assert.rejects(query(migration), error => error.code === '55P03', 'migration stops at lock_timeout instead of waiting indefinitely');
    } finally {
      await blocker.query('rollback');
      blocker.release();
    }
    const chunk = (session, project, seq) => query(`insert into analytics.replay_chunks
      (session_id,project_id,seq,first_ts,last_ts,event_count,raw_bytes,stored_bytes,payload,sha256)
      values ($1,$2,$3,now(),now(),1,1,1,$4,$5)`, [session, project, seq, Buffer.from('x'), Buffer.alloc(32)]);
    await chunk(legacy, p1, 701);
    await assert.rejects(chunk(s1, p1, 0), /project storage quota/);
    // Final recorder flush occurs after finish and still belongs to the pre-rollout recording.
    await query('update analytics.sessions set finished_at=now() where id=$1', [legacy]);
    await chunk(legacy, p1, 702);
    await query('update app.projects set replay_bytes_used=0 where id=$1', [p1]);
    await assert.rejects(chunk(s1, p1, 500), /session storage quota/);
    await query('update analytics.sessions set replay_bytes=20971519 where id=$1', [s1]);
    let attempts = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => chunk(s1, p1, i)));
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
    assert.ok(attempts.filter(result => result.status === 'rejected').every(result => /session storage quota/.test(result.reason.message)));
    await query('delete from analytics.replay_chunks where session_id=$1', [s1]);
    assert.equal(Number((await query('select replay_bytes from analytics.sessions where id=$1', [s1])).rows[0].replay_bytes), 20971519);
    await query('update analytics.sessions set replay_bytes=0,replay_chunk_count=499 where id=$1', [s1]);
    attempts = await Promise.allSettled([chunk(s1, p1, 0), chunk(s1, p1, 1)]);
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
    await query('update app.projects set replay_bytes_used=52428799,replay_storage_cap_mb=200 where id=$1', [p1]);
    attempts = await Promise.allSettled([chunk(s2, p1, 2), chunk(s2, p1, 3)]);
    assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
    assert.ok(attempts.filter(result => result.status === 'rejected').every(result => /project storage quota/.test(result.reason.message)));
    await chunk(s3, p2, 0); // A single full project cannot consume the shared 200 MiB.
    await assert.rejects(chunk(s3, p1, 1), /no recording consent/);
    await query('update app.replay_usage set total_bytes=cap_bytes');
    await assert.rejects(chunk(s3, p2, 1), /global storage quota/);
  } finally {
    await query('drop schema if exists analytics cascade; drop schema if exists app cascade');
    await pool.end();
  }
});
