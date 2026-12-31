import { ddlMigrationFiles } from './migration-files.mjs';
// Explicit disposable local database only; no application credentials.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { loadTs } from './load-ts.mjs';
import { securityTestDatabase } from './local-pg.mjs';

test('atomic admission protects ongoing reservations, quotas and legacy recordings', async () => {
  const url = new URL(securityTestDatabase());
  const pool = new pg.Pool({ connectionString: url.href, max: 12 });
  const query = (text, params) => pool.query(text, params);
  try {
    const dir = new URL('../db/migrations/', import.meta.url);
    for (const file of ddlMigrationFiles(dir).filter(f => !f.startsWith('0023_'))) await query(readFileSync(new URL(file, dir), 'utf8'));
    const project = randomUUID(), other = randomUUID(), legacy = randomUUID();
    for (const id of [project, other]) await query(`insert into app.projects (id,name,slug,status,replay_enabled) values ($1::uuid,$1::text,$1::text,'active',true)`, [id]);
    await query(`insert into analytics.sessions (id,project_id,replay_consented_at,replay_expires_at) values ($1,$2,now(),now()+interval '1 day')`, [legacy, project]);
    const migration = readFileSync(new URL('0023_replay_admission.sql', dir), 'utf8');
    await query(migration);
    const ids = Array.from({ length: 12 }, () => randomUUID());
    for (const id of ids) await query('insert into analytics.sessions (id,project_id,consented_at) values ($1,$2,now())', [id, project]);
    await query(migration);
    await Promise.all(ids.map(id => query('select analytics.admit_replay($1,$2,null)', [project, id])));
    const rows = (await query('select * from analytics.sessions where project_id=$1 and id<>$2', [project, legacy])).rows;
    const admitted = rows.filter(s => s.replay_consented_at);
    assert.ok(admitted.length > 1 && admitted.length < ids.length);
    const reserved = admitted.reduce((sum, s) => sum + Number(s.replay_capacity_bytes), 0);
    assert.ok(reserved <= 50 * 1048576 * 0.75);
    assert.equal(Math.max(...admitted.map(s => Number(s.replay_capacity_bytes))), 50 * 1048576 / 4);
    assert.ok(rows.filter(s => !s.replay_consented_at).every(s => s.replay_rejection === 'project_capacity_reserved'));
    const first = admitted[0];
    await query('select analytics.admit_replay($1,$2,$3)', [project, first.id, 'admission_rate_limited']);
    assert.equal((await query('select replay_capacity_bytes from analytics.sessions where id=$1', [first.id])).rows[0].replay_capacity_bytes, first.replay_capacity_bytes);
    const chunk = (session, projectId, seq, bytes = 1) => query(`insert into analytics.replay_chunks
      (session_id,project_id,seq,first_ts,last_ts,event_count,raw_bytes,stored_bytes,payload,sha256)
      values ($1,$2,$3,now(),now(),1,1,$4,$5,$6)`, [session, projectId, seq, bytes, Buffer.alloc(bytes), Buffer.alloc(32)]);
    await assert.rejects(chunk(first.id, project, 0, Number(first.replay_capacity_bytes) + 1), /session storage quota/);
    await query('update analytics.sessions set replay_bytes=replay_capacity_bytes-1 where id=$1', [first.id]);
    const attempts = await Promise.allSettled([chunk(first.id, project, 0), chunk(first.id, project, 1)]);
    assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
    assert.match(attempts.find(r => r.status === 'rejected').reason.message, /session storage quota/);
    const previousDeployment = randomUUID();
    await query(`insert into analytics.sessions (id,project_id,replay_consented_at,replay_expires_at)
      values ($1,$2,now(),now()+interval '1 day')`, [previousDeployment, project]);
    assert.equal((await query('select replay_admission_enforced from analytics.sessions where id=$1', [previousDeployment])).rows[0].replay_admission_enforced, false);
    await chunk(previousDeployment, project, 0); // The previous deployment works after migration, before deploy and after rollback.
    await chunk(legacy, project, 0); // Existing recordings can use the protected headroom.
    await assert.rejects(chunk(ids[0], other, 0), /no recording consent/);
    const blocked = rows.find(s => !s.replay_consented_at);
    await query(`update analytics.sessions set replay_consented_at=now(),replay_expires_at=now()+interval '1 day' where id=$1`, [blocked.id]);
    await assert.rejects(chunk(blocked.id, project, 0), /no recording consent/);
    const remaining = Number((await query('select sum(greatest(0,replay_capacity_bytes-replay_bytes)) as bytes from analytics.sessions where project_id=$1', [project])).rows[0].bytes);
    await query('update app.projects set replay_bytes_used=52428800-$2 where id=$1', [project, remaining]);
    await assert.rejects(chunk(legacy, project, 2, 200), /project storage quota/);
    await query(`update analytics.sessions set replay_reservation_expires_at=now()-interval '1 second' where project_id=$1 and replay_capacity_bytes is not null`, [project]);
    await query('update app.projects set replay_bytes_used=0 where id=$1', [project]);
    const fresh = randomUUID();
    await query('insert into analytics.sessions (id,project_id) values ($1,$2)', [fresh, project]);
    await query('select analytics.admit_replay($1,$2,null)', [project, fresh]);
    assert.equal(Number((await query('select replay_capacity_bytes from analytics.sessions where id=$1', [fresh])).rows[0].replay_capacity_bytes), 13107200);
    await assert.rejects(chunk(first.id, project, 3), /no recording consent/);
    // Fill another project's reservations, then close via every application path.
    const service = loadTs('../lib/sessions.ts', { '@/lib/db': { db: drizzle(pool) }, '@/db/schema': loadTs('../db/schema.ts') });
    const finished = Array.from({ length: 5 }, () => randomUUID());
    for (const id of finished) {
      await query('insert into analytics.sessions (id,project_id) values ($1,$2)', [id, other]);
      await query('select analytics.admit_replay($1,$2,null)', [other, id]);
    }
    const next = randomUUID();
    await query('insert into analytics.sessions (id,project_id) values ($1,$2)', [next, other]);
    await query('select analytics.admit_replay($1,$2,null)', [other, next]);
    assert.equal((await query('select replay_rejection from analytics.sessions where id=$1', [next])).rows[0].replay_rejection, 'project_capacity_reserved');
    await service.finishSession(finished[0], other, 100);
    await service.insertEvents(other, finished[1], [{ type: 'abandon', t: 100 }]);
    for (const [id, status] of [[finished[2], 'completed'], [finished[3], 'abandoned']]) {
      await query(`update analytics.sessions set study_progress=jsonb_build_object('status',$2::text) where id=$1`, [id, status]);
    }
    for (const id of finished.slice(0, 4)) {
      assert.equal((await query('select replay_reservation_expires_at from analytics.sessions where id=$1', [id])).rows[0].replay_reservation_expires_at, null);
      await chunk(id, other, 0); // Final flush may arrive after the finish/abandon event.
      assert.equal((await query('select replay_reservation_expires_at from analytics.sessions where id=$1', [id])).rows[0].replay_reservation_expires_at, null, 'late flush cannot reopen a reservation');
    }
    await query('select analytics.admit_replay($1,$2,null)', [other, next]);
    assert.equal((await query('select replay_rejection from analytics.sessions where id=$1', [next])).rows[0].replay_rejection, null);
    await query(`update app.projects set replay_bytes_used=52428800-(select sum(greatest(0,replay_capacity_bytes-replay_bytes)) from analytics.sessions
      where project_id=$1 and replay_reservation_expires_at > now()) where id=$1`, [other]);
    await assert.rejects(chunk(finished[0], other, 1), /project storage quota/, 'closed sessions cannot spend the remaining live reservations');
    // A legacy 200 MiB allowance cannot invalidate a reservation made against 50 MiB.
    const mixedProject = randomUUID(), mixedLegacy = randomUUID(), mixedNew = randomUUID();
    await query(`insert into app.projects (id,name,slug,status,replay_enabled,replay_storage_cap_mb,replay_bytes_used)
      values ($1::uuid,$1::text,$1::text,'active',true,200,35000000)`, [mixedProject]);
    await query(`insert into analytics.sessions (id,project_id,replay_budget_enforced,replay_consented_at,replay_expires_at)
      values ($1,$2,false,now(),now()+interval '1 day')`, [mixedLegacy, mixedProject]);
    await query('insert into analytics.sessions (id,project_id) values ($1,$2)', [mixedNew, mixedProject]);
    await query('select analytics.admit_replay($1,$2,null)', [mixedProject, mixedNew]);
    const allocation = Number((await query('select replay_capacity_bytes from analytics.sessions where id=$1', [mixedNew])).rows[0].replay_capacity_bytes);
    assert.equal(allocation, 4321600);
    await query(migration); // Reapplication preserves the live allocation and its protection.
    let acceptedLegacy = 0;
    for (let seq = 0; seq < 18; seq++) {
      try { await chunk(mixedLegacy, mixedProject, seq, 1000000); acceptedLegacy++; }
      catch (error) { assert.match(error.message, /project storage quota/); }
    }
    assert.equal(acceptedLegacy, 13);
    assert.ok(Number((await query('select replay_bytes_used from app.projects where id=$1', [mixedProject])).rows[0].replay_bytes_used) + allocation <= 50 * 1048576);
    await chunk(mixedNew, mixedProject, 0, 1000000);
    await chunk(mixedNew, mixedProject, 1, allocation - 1000000); // The entire promised allocation is usable.
    await query('update analytics.sessions set finished_at=now() where id=$1', [mixedLegacy]);
    await chunk(mixedLegacy, mixedProject, 18, 1000000); // No pending reservation: late legacy flush can exceed 50 MiB again.
    assert.ok(Number((await query('select replay_bytes_used from app.projects where id=$1', [mixedProject])).rows[0].replay_bytes_used) > 50 * 1048576);
    const blocker = await pool.connect();
    try {
      await blocker.query('begin; lock analytics.sessions in access share mode');
      await assert.rejects(query(migration), e => e.code === '55P03');
    } finally { await blocker.query('rollback'); blocker.release(); }
  } finally {
    await query('drop schema if exists analytics cascade; drop schema if exists app cascade');
    await pool.end();
  }
});
