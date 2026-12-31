// Keeps its own test=1 recording for inspection; never deletes participant data.
import assert from 'node:assert/strict';
import { effectiveTarget, databaseScriptMessage, withoutOverrides } from './local-target.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { neon } from '@neondatabase/serverless';
import { eq } from 'drizzle-orm';
import { db } from '../lib/db';
import { admins, projects, replayChunks, sessions } from '../db/schema';
import { createProject } from '../lib/projects';
import { upsertSession } from '../lib/sessions';
import { acceptReplayChunk, decodeReplayEvents, getReplayManifest, getReplayUsage, readReplayChunk } from '../lib/replay';

async function main() {
  const expectedHost = process.env.QA_DATABASE_HOST;
  if (!expectedHost) throw new Error('QA_DATABASE_HOST is required');
  // The host the driver really uses, with no query string able to point it elsewhere.
  assert.equal(effectiveTarget(withoutOverrides(process.env.DATABASE_URL ?? '', 'DATABASE_URL')).host, expectedHost, 'QA is restricted to QA_DATABASE_HOST');
  const sql = neon(process.env.DATABASE_URL!);
  const initial = await getReplayUsage();
  const [admin] = await db.select({id:admins.id}).from(admins).where(eq(admins.isActive,true)).limit(1);
  assert.ok(admin, 'QA requires an active administrator');
  const project = await createProject({ name: '[QA] Postgres replay ' + new Date().toISOString(), studyType: 'task', createdBy: admin.id });
  const [active] = await db.update(projects).set({status:'active',replayEnabled:true}).where(eq(projects.id,project.id)).returning();
  try {
    const id = randomUUID();
    const started = Date.now();
    await upsertSession({sessionId:id,projectId:project.id,pageLoadAt:started,replayConsent:true,isTest:true});
    const events = [
      {type:4,timestamp:started,data:{href:'https://example.invalid/qa',width:390,height:844}},
      {type:2,timestamp:started+1,data:{node:{type:0,id:1,childNodes:[{type:2,tagName:'html',attributes:{},id:2,childNodes:[{type:2,tagName:'body',attributes:{},id:3,childNodes:[{type:3,textContent:'Tread replay QA',id:4}]}]}]},initialOffset:{left:0,top:0}}},
    ];
    const bytes = gzipSync(JSON.stringify(events));
    const results = await Promise.all([acceptReplayChunk(active,id,0,bytes),acceptReplayChunk(active,id.toUpperCase(),0,bytes)]);
    assert.equal(results.filter(result=>'duplicate' in result).length,1);
    const response = await readReplayChunk(project.id,id,0);
    assert.ok(response?.stream);
    const downloaded = Buffer.from(await new Response(response.stream).arrayBuffer());
    assert.deepEqual(downloaded,bytes);
    assert.deepEqual((await decodeReplayEvents(downloaded)).events,events);
    const manifest = await getReplayManifest(project.id,id);
    assert.equal(manifest?.chunks.length,1);
    assert.equal(manifest.chunks[0].hasFullSnapshot,true);
    assert.equal('payload' in manifest.chunks[0],false);
    assert.equal(await readReplayChunk(randomUUID(),id,0),null);
    const [stored] = await db.select().from(replayChunks).where(eq(replayChunks.sessionId,id));
    assert.equal(stored.blobPathname,null);
    assert.deepEqual(Buffer.from(stored.sha256),createHash('sha256').update(bytes).digest());
    assert.equal((await getReplayUsage()).totalBytes,initial.totalBytes+bytes.length);
    const unconsented = randomUUID();
    await upsertSession({sessionId:unconsented,projectId:project.id,pageLoadAt:started,isTest:true});
    await assert.rejects(acceptReplayChunk(active,unconsented,0,bytes),error=>(error as {status:number}).status===403);
    await assert.rejects(sql.transaction([
      sql.query('update app.replay_usage set cap_bytes=total_bytes where id=true'),
      sql.query(`insert into analytics.replay_chunks(session_id,project_id,seq,first_ts,last_ts,event_count,raw_bytes,stored_bytes,has_full_snapshot,payload,sha256)
        values($1,$2,1,now(),now(),2,$3,$4,true,$5,$6)`,[id,project.id,JSON.stringify(events).length,bytes.length,bytes,createHash('sha256').update(bytes).digest()]),
    ]),error=>(error as {code:string}).code==='23514');
    const usage = await getReplayUsage();
    assert.equal(usage.capBytes,initial.capBytes);
    assert.equal(usage.totalBytes,initial.totalBytes+bytes.length);
    const [session] = await db.select().from(sessions).where(eq(sessions.id,id));
    assert.equal(session.replayChunkCount,1);
    assert.equal(session.replayBytes,bytes.length);
    assert.ok(session.replayExpiresAt!.getTime()>=started+14*86400000);
    assert.ok(session.replayExpiresAt!.getTime()<=Date.now()+14*86400000);
    console.log(JSON.stringify({projectId:project.id,sessionId:id,atomicPayload:true,duplicateCount:1,consentEnforced:true,projectIsolation:true,quotaRollback:true,gzipRoundTrip:true,blobWrites:0}));
  } finally {
    await db.update(projects).set({status:'draft',replayEnabled:false}).where(eq(projects.id,project.id));
  }
}

main().catch((error) => {
  console.error(databaseScriptMessage(error, 'Replay verification failed'));
  process.exitCode = 1;
});
