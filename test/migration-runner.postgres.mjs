import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { loadTs } from './load-ts.mjs';
import { securityTestDatabase } from './local-pg.mjs';

test('migration runner records atomic phases, recovers interrupted concurrent builds and resumes safely',async()=>{
  const url = new URL(securityTestDatabase());
  const client=new pg.Client({connectionString:url.href});await client.connect();
  const {runMigrations}=loadTs('../scripts/migrate.ts',{}, {console:{log(){},error:console.error}});
  const dir=fileURLToPath(new URL('../db/migrations/',import.meta.url));
  const phases=['01_ddl','02_validate','03_index'].map(name=>'0025_replay_invitations/'+name+'.sql');
  const recorded=async()=> (await client.query("select filename from public._migrations where filename like '0025_replay_invitations/%' order by filename")).rows.map(r=>r.filename);
  const valid=async()=> (await client.query("select indisvalid from pg_index where indexrelid=to_regclass('analytics.sessions_replay_invitation_idx')")).rows[0]?.indisvalid;
  const clean=()=>client.query('drop schema if exists analytics cascade;drop schema if exists app cascade;drop table if exists public._migrations');
  const failRecord=phase=>({query:async(text,params)=>{
    if(text.startsWith('insert into public._migrations')&&params?.[0]===phase)throw new Error('interrupted before record');
    return client.query(text,params);
  }});
  try{
    await clean();
    await assert.rejects(runMigrations(failRecord(phases[0]),dir),/interrupted before record/);
    assert.deepEqual(await recorded(),[]);
    assert.equal((await client.query("select 1 from information_schema.columns where table_schema='analytics' and table_name='sessions' and column_name='replay_invitation_id'")).rowCount,0,'phase 1 DDL rolled back with its missing record');
    await client.query('insert into public._migrations(filename)values($1)',['0025_replay_invitations.sql']);
    await assert.rejects(runMigrations(failRecord(phases[1]),dir),/interrupted before record/);
    assert.deepEqual(await recorded(),[phases[0]],'a record under another name does not skip the phases');
    assert.equal((await client.query("select convalidated from pg_constraint where conname='sessions_replay_invitation_fk'")).rows[0].convalidated,false,'phase 2 validation rolled back with its record');

    const project=randomUUID(),sid=randomUUID();
    await client.query('insert into app.projects(id,name,slug)values($1::uuid,$1::text,$1::text)',[project]);
    await client.query('insert into analytics.sessions(id,project_id)values($1,$2)',[sid,project]);
    const writer=new pg.Client({connectionString:url.href});await writer.connect();
    try{
      await writer.query('begin');await writer.query('update analytics.sessions set participant=$2 where id=$1',[sid,'writer']);
      const interrupted={query:async(text,params)=>{
        if(/^create index concurrently/i.test(text))await client.query("set statement_timeout='100ms'");
        return client.query(text,params);
      }};
      await assert.rejects(runMigrations(interrupted,dir),error=>error.code==='57014');
      assert.equal(await valid(),false,'real cancellation leaves an invalid index');
      assert.deepEqual(await recorded(),phases.slice(0,2),'failed index is never recorded');
    }finally{await writer.query('rollback');await writer.end();await client.query('reset statement_timeout');}
    const repair=[];
    await runMigrations({query:(text,params)=>{repair.push(text);return client.query(text,params);}},dir);
    assert.ok(repair.some(text=>/^drop index concurrently/.test(text)));
    assert.equal(await valid(),true);assert.deepEqual(await recorded(),phases);

    await client.query('delete from public._migrations where filename=$1',[phases[2]]);
    await assert.rejects(runMigrations(failRecord(phases[2]),dir),/interrupted before record/);
    assert.equal(await valid(),true);assert.deepEqual(await recorded(),phases.slice(0,2));
    await runMigrations(client,dir);assert.deepEqual(await recorded(),phases);
    await client.query('drop index concurrently analytics.sessions_replay_invitation_idx');
    await runMigrations(client,dir);
    assert.equal(await valid(),true,'a stale applied record cannot hide a missing index');
    assert.deepEqual(await recorded(),phases);
    await runMigrations(client,dir);assert.deepEqual(await recorded(),phases,'completed rerun is idempotent');

    await clean();await runMigrations(client,dir);
    assert.deepEqual(await recorded(),phases);assert.equal(await valid(),true,'fresh complete execution discovers all phases');
  }finally{await clean();await client.end();}
});
