// Explicit integration check: creates its own QA project and test session, never edits participant studies.
// It runs only against the database host named in QA_DATABASE_HOST and deletes its project at the end.
import assert from 'node:assert/strict';
import { effectiveTarget, databaseScriptMessage, withoutOverrides } from './local-target.mjs';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { db } from '../lib/db';
import { admins, projects, sessions } from '../db/schema';
import { createProject, updateProjectStatus } from '../lib/projects';
import { upsertSession, finishSession } from '../lib/sessions';
import { createStudyProgress, publicStudyProgress, type StudyCommand, type TaskDefinition } from '../lib/study-protocol';
import { setProjectProtocol, getSessionStudy, applySessionStudyCommand, createModeratorLink, verifyModeratorToken, reconcileStudyInactivity, getStudyMetrics } from '../lib/study-service';

async function main() {
 const expectedHost=process.env.QA_DATABASE_HOST;
 if(!expectedHost)throw new Error('QA_DATABASE_HOST is required');
 // The host the driver really uses, with no query string able to point it elsewhere.
 assert.equal(effectiveTarget(withoutOverrides(process.env.DATABASE_URL ?? '', 'DATABASE_URL')).host, expectedHost, 'QA is restricted to QA_DATABASE_HOST');
 const [admin] = await db.select({id:admins.id}).from(admins).where(eq(admins.isActive,true)).limit(1);
 assert.ok(admin,'An active administrator is required');
 const project = await createProject({name:'[QA] Actividades 1.1.0 '+new Date().toISOString(),studyType:'task',createdBy:admin.id,prototypeUrl: process.env.QA_PROTOTYPE_URL || 'http://localhost:3000/test-prototype.html'});
 try {
  await updateProjectStatus(project.id,'active');
  const definitions:TaskDefinition[] = [1,2,3,4].map(n=>({id:'t'+n,title:'Task '+n,instructions:'QA activity '+n,criterion:'QA private criterion',completionActor:n===1?'moderator':'participant',evaluation:n===2?'automatic':'manual',...(n===2?{condition:{type:'screen' as const,value:'objective'}}:{})}));
  const protocol=await setProjectProtocol(project.id,definitions);
  const link=await createModeratorLink(project.id,admin.id,{isTest:true});
  const absent=await getSessionStudy(project.id,link.sessionId);assert.equal(absent,null,'link creation cannot create consent');
  const jwt=new URLSearchParams(new URL(link.url).hash.slice(1)).get('pt_moderator')!;
  const moderator=await verifyModeratorToken(jwt,project.id,link.sessionId);
  await assert.rejects(verifyModeratorToken(jwt,randomUUID(),link.sessionId));
  await upsertSession({sessionId:link.sessionId,projectId:project.id,pageLoadAt:Date.now(),isTest:true,studyProgress:createStudyProgress(protocol,link.sessionId)});
  let state=(await getSessionStudy(project.id,link.sessionId))!;
  const command=(action:StudyCommand['action'],extra:Partial<StudyCommand>={}):StudyCommand=>({commandId:randomUUID(),revision:state.revision,action,t:1000+state.revision*100,...extra});
  const start=command('start');
  const duplicate=await Promise.all([applySessionStudyCommand(project.id,link.sessionId,start,{kind:'participant'}),applySessionStudyCommand(project.id,link.sessionId,start,{kind:'participant'})]);
  assert.equal(duplicate[0].revision,duplicate[1].revision);state=duplicate[0];
  assert.equal(await finishSession(link.sessionId,project.id,500),null,'legacy finish cannot close a task session');
  await assert.rejects(applySessionStudyCommand(project.id,link.sessionId,command('end',{score:2}),{kind:'participant'}));
  state=await applySessionStudyCommand(project.id,link.sessionId,command('end',{score:1,note:'PRIVATE_QA_NOTE'}),moderator);
  const competing=await Promise.allSettled([applySessionStudyCommand(project.id,link.sessionId,command('start'),{kind:'participant'}),applySessionStudyCommand(project.id,link.sessionId,command('start'),{kind:'participant'})]);
  assert.equal(competing.filter(r=>r.status==='fulfilled').length,1);state=(await getSessionStudy(project.id,link.sessionId))!;
  await db.update(sessions).set({lastActivityAt:new Date(Date.now()-31*60000)}).where(eq(sessions.id,link.sessionId));
  await reconcileStudyInactivity(project.id);state=(await getSessionStudy(project.id,link.sessionId))!;assert.equal(state.status,'abandoned');assert.equal(state.tasks[1].status,'interrupted');
  state=await applySessionStudyCommand(project.id,link.sessionId,command('resume'),{kind:'participant'});
  state=await applySessionStudyCommand(project.id,link.sessionId,command('observe',{condition:{type:'screen',value:'objective'}}),{kind:'participant'});
  for(const result of ['done','not_achieved'] as const){state=await applySessionStudyCommand(project.id,link.sessionId,command('start'),{kind:'participant'});state=await applySessionStudyCommand(project.id,link.sessionId,command('end',{result}),{kind:'participant'});}
  state=(await getSessionStudy(project.id,link.sessionId))!;
  assert.deepEqual(state.tasks.map(t=>t.score),[1,2,null,0]);
  state=await applySessionStudyCommand(project.id,link.sessionId,command('finish',{t:10000}),{kind:'participant'});
  state=await applySessionStudyCommand(project.id,link.sessionId,command('assess',{taskId:'t3',score:2,note:'Reviewed'}),moderator);
  const [stored]=await db.select().from(sessions).where(eq(sessions.id,link.sessionId));
  assert.equal(stored.totalTimeMs,10000,'assessment cannot reset duration');assert.equal(stored.success,null);
  assert.equal(JSON.stringify(publicStudyProgress(state)).includes('PRIVATE_QA_NOTE'),false);
  await setProjectProtocol(project.id,definitions.map(t=>({...t,title:t.title+' updated'})));
  assert.equal((await getSessionStudy(project.id,link.sessionId))!.protocol.version,1);
  const metrics=await getStudyMetrics(project.id,1);assert.equal(metrics?.totalSessions,0);assert.equal(metrics?.testSessions,1);
  const receipts=await db.execute<{count:number}>(sql`select count(*)::int count from analytics.study_commands where session_id=${link.sessionId}::uuid`);
  console.log(JSON.stringify({projectId:project.id,sessionId:link.sessionId,atomicRetriesAndConflicts:true,privateModeration:true,legacyFinishGuard:true,resume:true,frozenProtocol:true,assessmentDurationPreserved:true,testSessionsExcluded:true,receipts:receipts.rows[0].count}));
 } finally {await db.delete(projects).where(eq(projects.id,project.id));}
}
main().catch((error) => {
  console.error(databaseScriptMessage(error, 'Protocol verification failed'));
  process.exitCode = 1;
});
