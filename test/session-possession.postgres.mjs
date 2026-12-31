import { ddlMigrationFiles } from './migration-files.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { neon, neonConfig } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-http';
import { sql } from 'drizzle-orm';
import { startProxy } from '../scripts/local-neon-proxy.mjs';
import { loadTs } from './load-ts.mjs';
import { securityTestDatabase } from './local-pg.mjs';

test('phased migration and Neon transactions protect absent/recreated UUIDs and independent moderation', async () => {
  const url = new URL(securityTestDatabase());
  const pool=new pg.Pool({connectionString:url.href});
  const q=(text,params)=>pool.query(text,params);
  const httpUrl=new URL(url.href);httpUrl.username='local_test';
  const proxy=await startProxy(url.href,0,{accept:httpUrl.href}), previousEndpoint=neonConfig.fetchEndpoint;
  neonConfig.fetchEndpoint=proxy.url;
  try{
    const dir=new URL('../db/migrations/',import.meta.url);
    for(const f of ddlMigrationFiles(dir).filter(f=>!/^002[56]_/.test(f)))await q(readFileSync(new URL(f,dir),'utf8'));
    const previousProject=randomUUID(),previousSession=randomUUID();
    await q("insert into app.projects(id,name,slug)values($1::uuid,$1::text,$1::text)",[previousProject]);
    await q('insert into analytics.sessions(id,project_id)values($1,$2)',[previousSession,previousProject]);
    const before=(await q('select row_to_json(s) as row from analytics.sessions s where id=$1',[previousSession])).rows[0].row;
    for(let attempt=0;attempt<2;attempt++)await q(readFileSync(new URL('0025_replay_invitations/01_ddl.sql',dir),'utf8'));
    const after=(await q('select row_to_json(s) as row from analytics.sessions s where id=$1',[previousSession])).rows[0].row;
    for(const [key,value]of Object.entries(before))assert.deepEqual(after[key],value);
    assert.equal(after.session_credential_digest,null);
    assert.equal((await q("select convalidated from pg_constraint where conname='sessions_replay_invitation_fk'")).rows[0].convalidated,false);
    for(let attempt=0;attempt<2;attempt++){
      await q(readFileSync(new URL('0025_replay_invitations/02_validate.sql',dir),'utf8'));
      const index=readFileSync(new URL('0025_replay_invitations/03_index.sql',dir),'utf8').replace(/--[^\n]*/g,'');
      for(const statement of index.split(';').filter(s=>s.trim()))await q(statement);
    }
    assert.equal((await q("select convalidated from pg_constraint where conname='sessions_replay_invitation_fk'")).rows[0].convalidated,true);
    assert.equal((await q("select indisvalid from pg_index where indexrelid='analytics.sessions_replay_invitation_idx'::regclass")).rows[0].indisvalid,true);
    const project=randomUUID(),sid=randomUUID(),admin=randomUUID();
    const schema=loadTs('../db/schema.ts');
    const db=drizzle(neon(httpUrl.href),{schema});
    const stubs={'@/lib/db':{db},'@/db/schema':schema};
    const auth=loadTs('../lib/replay-invitations.ts',stubs);
    stubs['@/lib/replay-invitations']=auth;
    const service=loadTs('../lib/sessions.ts',stubs);
    await q("insert into app.projects(id,name,slug,status,replay_enabled)values($1::uuid,$1::text,$1::text,'active',true)",[project]);
    const request=new Request('https://app.test');
    assert.equal(await auth.sessionPossession(request,project,sid),false);
    const secret='a'.repeat(64),digest=auth.credentialDigest(secret);
    await service.upsertSession({sessionId:sid,projectId:project,pageLoadAt:Date.now(),sessionCredentialDigest:digest,presentedCredentialDigest:digest});
    await assert.rejects(service.finishSession(sid,project,1,{digest:null}),/session_credential_invalid/);
    assert.equal((await q('select finished_at from analytics.sessions where id=$1',[sid])).rows[0].finished_at,null);
    await q('delete from analytics.sessions where id=$1',[sid]);
    await q('insert into analytics.sessions(id,project_id)values($1,$2)',[sid,project]);
    assert.equal(await auth.sessionPossession(request,project,sid),true,'legacy row authorized before replacement');
    await q('delete from analytics.sessions where id=$1',[sid]);
    await service.upsertSession({sessionId:sid,projectId:project,pageLoadAt:Date.now(),sessionCredentialDigest:digest,presentedCredentialDigest:digest});
    await assert.rejects(service.finishSession(sid,project,1,{digest:null}),/session_credential_invalid/);
    await assert.rejects(service.insertEvents(project,sid,[{type:'finish',t:1}],{digest:null}),/session_credential_invalid/);
    assert.equal(Number((await q('select count(*) from analytics.events where session_id=$1',[sid])).rows[0].count),0);
    await service.finishSession(sid,project,1,{digest});
    assert.ok((await q('select finished_at from analytics.sessions where id=$1',[sid])).rows[0].finished_at);

    await q('delete from analytics.sessions where id=$1',[sid]);
    const replacementDigest=auth.credentialDigest('b'.repeat(64));
    await service.upsertSession({sessionId:sid,projectId:project,pageLoadAt:Date.now(),sessionCredentialDigest:replacementDigest,presentedCredentialDigest:replacementDigest});
    await assert.rejects(service.finishSession(sid,project,1,{digest}),/session_credential_invalid/);
    assert.equal((await q('select finished_at from analytics.sessions where id=$1',[sid])).rows[0].finished_at,null);

    const locked=auth.sessionMutation(project,sid,{digest:replacementDigest},db.execute(sql`select pg_sleep(1)`));
    let sleeping=false;
    for(let attempt=0;attempt<100&&!sleeping;attempt++){
      sleeping=(await q("select 1 from pg_stat_activity where datname='security_disposable' and wait_event='PgSleep'")).rowCount>0;
      if(!sleeping)await new Promise(resolve=>setTimeout(resolve,10));
    }
    assert.ok(sleeping,'guarded Neon batch reached its second statement');
    const deleting=await pool.connect();
    try{
      await deleting.query("begin;set local lock_timeout='100ms'");
      await assert.rejects(deleting.query('delete from analytics.sessions where id=$1',[sid]),error=>error.code==='55P03');
    }finally{await deleting.query('rollback');deleting.release();}
    await locked;

    // A genuine moderator link can open/recover and resume a protected session from another browser.
    const protocol=loadTs('../lib/study-protocol.ts');
    const config={version:1,tasks:[{id:'one',title:'Task',instructions:'Do it',evaluation:'manual',completionActor:'participant'}]};
    const progress=protocol.createStudyProgress(config,sid);progress.status='suspended';
    await q("insert into app.admins(id,email,password_hash,role)values($1,$2,'unused','owner')",[admin,admin+'@example.test']);
    await q('update app.projects set prototype_url=$2,task_protocol=$3 where id=$1',[project,'https://prototype.test/#screen',JSON.stringify(config)]);
    await q('update analytics.sessions set study_progress=$2,finished_at=null where id=$1',[sid,JSON.stringify(progress)]);
    const env={AUTH_SECRET:'moderator-test-only',REPLAY_INVITATION_MODE:'required'};
    const study=loadTs('../lib/study-service.ts',{...stubs,'@/lib/study-protocol':protocol,'@/lib/roles':loadTs('../lib/roles.ts')},{process:{env}});
    const link=await study.createModeratorLink(project,admin,{sessionId:sid});
    const token=new URLSearchParams(new URL(link.url).hash.slice(1)).get('pt_moderator');
    const projectRow=(await db.select().from(schema.projects)).find(p=>p.id===project);
    const allow={limit:async()=>({success:true})};
    const routeStubs={...stubs,'@/lib/study-service':study,'@/lib/study-protocol':protocol,
      'next/server':{NextResponse:{json:(...args)=>Response.json(...args)}},
      '@/lib/public-project':{getPublicProject:async()=>({project:projectRow,ip:'local'})},
      '@/lib/study-http':loadTs('../lib/study-http.ts',{'@/lib/study-protocol':protocol,'next/server':{NextResponse:{json:(...args)=>Response.json(...args)}}}),
      '@/lib/sessions':service,'@/lib/ratelimit':new Proxy({},{get:()=>allow}),
      '@/lib/replay':{getReplayUsage:async()=>({}),resolveReplayDecision:()=>({enabled:true})},
    };
    const open=loadTs('../app/api/sessions/route.ts',routeStubs,{process:{env}});
    for(let attempt=0;attempt<2;attempt++){
      const response=await open.POST(new Request('https://app.test/api/sessions',{method:'POST',body:JSON.stringify({sessionId:sid,consent:true,replayConsent:true,pageLoadAt:Date.now(),moderatorToken:token})}));
      assert.equal(response.status,201);assert.equal((await response.json()).replay.enabled,false);
    }
    const tasks=loadTs('../app/api/sessions/[id]/tasks/route.ts',routeStubs);
    const command=action=>tasks.POST(new Request('https://app.test/tasks',{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify({action,commandId:randomUUID(),revision:0})}),{params:Promise.resolve({id:sid})});
    assert.equal((await command('read')).status,200);
    const resumed=await command('resume');assert.equal(resumed.status,200);assert.equal((await resumed.json()).study.status,'active');
    const heartbeat=await tasks.POST(new Request('https://app.test/tasks',{method:'POST',headers:{'x-moderator-token':token},body:JSON.stringify({action:'heartbeat',commandId:randomUUID(),revision:1})}),{params:Promise.resolve({id:sid})});
    assert.equal(heartbeat.status,200,'moderator heartbeat is explicitly authorized');
    const send=async(action,headers,fields={})=>tasks.POST(new Request('https://app.test/tasks',{method:'POST',headers,body:JSON.stringify({action,commandId:randomUUID(),revision:1,...fields})}),{params:Promise.resolve({id:sid})});
    for(const header of [{Authorization:'Bearer '+token},{'x-moderator-token':token}]){
      assert.equal((await send('start',header)).status,403);
    }
    const started=await send('start',{'x-moderator-token':token,'x-session-credential':'b'.repeat(64)});
    assert.equal(started.status,200,'operations outside the allowlist additionally require participant possession');
    for(const header of [{Authorization:'Bearer '+token},{'x-moderator-token':token}]){
      for(const [action,fields]of [['start',{}],['continue',{}],['end',{result:'not_achieved'}],['observe',{condition:{type:'screen',value:'done'}}],['finish',{}],['assess',{taskId:'one',score:0}]]){
        assert.equal((await send(action,header,{revision:2,...fields})).status,403,action+' requires participant possession');
      }
      for(const scope of ['project','session']){
        const foreign=loadTs('../app/api/sessions/[id]/tasks/route.ts',{...routeStubs,'@/lib/public-project':{getPublicProject:async()=>({project:scope==='project'?{...projectRow,id:randomUUID()}:projectRow,ip:'local'})}});
        const rejected=await foreign.POST(new Request('https://app.test/tasks',{method:'POST',headers:header,body:JSON.stringify({action:'read',commandId:randomUUID(),revision:2})}),{params:Promise.resolve({id:scope==='session'?randomUUID():sid})});
        assert.equal(rejected.status,403,'moderator token is bound to '+scope);
      }
    }
    const persisted=(await q('select study_progress from analytics.sessions where id=$1',[sid])).rows[0].study_progress;
    assert.equal(persisted.tasks[0].status,'active');assert.equal(persisted.tasks[0].source,null);assert.equal(persisted.tasks[0].score,null);
    const receipts=(await q('select actor from analytics.study_commands where session_id=$1',[sid])).rows;
    assert.equal(receipts.length,2);assert.ok(receipts.every(r=>r.actor==='moderator:'+admin),'receipts preserve the verified moderator identity');
    const upload=loadTs('../app/api/replay/route.ts',routeStubs);
    const denied=await upload.POST(new Request('https://app.test/api/replay?sessionId='+sid+'&seq=0',{method:'POST',headers:{'x-moderator-token':token,'Content-Type':'application/octet-stream'},body:'not-a-chunk'}));
    assert.equal(denied.status,409,'moderator proof never authorizes uploads');
    assert.equal(await auth.sessionPossession(request,project,sid),false,'moderator token never replaces upload possession');
    assert.equal((await q('select session_credential_digest from analytics.sessions where id=$1',[sid])).rows[0].session_credential_digest,replacementDigest);
  }finally{
    neonConfig.fetchEndpoint=previousEndpoint;await proxy.close();
    await q('drop schema if exists analytics cascade;drop schema if exists app cascade');await pool.end();
  }
});
