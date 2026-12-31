import { sessionMutation, type SessionAuthorization } from '@/lib/replay-invitations';
import { prototypeUrl } from '@/lib/prototype-url';
import { randomUUID } from 'node:crypto';
import { authSecret } from '@/lib/auth-secret';
import { sql, eq, and } from 'drizzle-orm';
import { SignJWT, jwtVerify } from 'jose';
import { db } from '@/lib/db';
import { admins, projects, sessions } from '@/db/schema';
import { seededTrackerSession } from '@/lib/demo-seed';
import { canEdit, normalizeRole } from '@/lib/roles';
import { applyStudyCommand, publicStudyProgress, StudyError, taskDefinitionsSchema, type Actor, type Protocol, type StudyCommand, type StudyProgress, type TaskDefinition } from '@/lib/study-protocol';

export { StudyError } from '@/lib/study-protocol';
export async function getProjectProtocol(projectId:string):Promise<Protocol|null>{
 const [project]=await db.select({protocol:projects.taskProtocol}).from(projects).where(eq(projects.id,projectId));return project?.protocol??null;
}
export async function setProjectProtocol(projectId:string,tasks:TaskDefinition[]):Promise<Protocol>{
 tasks=taskDefinitionsSchema.parse(tasks);
 const result=await db.execute<{task_protocol:Protocol}>(sql`update app.projects set task_protocol=jsonb_build_object('version',coalesce((task_protocol->>'version')::int,0)+1,'tasks',${JSON.stringify(tasks)}::jsonb) where id=${projectId}::uuid and study_type='task' returning task_protocol`);
 if(!result.rows[0])throw new StudyError('task_project_required',404);
 return result.rows[0].task_protocol;
}
export async function getSessionStudy(projectId:string,sessionId:string,auth?:SessionAuthorization):Promise<StudyProgress|null>{
 const [row]=await sessionMutation(projectId,sessionId,auth,db.select({study:sessions.studyProgress}).from(sessions).where(and(eq(sessions.id,sessionId),eq(sessions.projectId,projectId))));
 return row?.study??null;
}
export async function applySessionStudyCommand(projectId:string,sessionId:string,command:StudyCommand,actor:Actor,auth?:SessionAuthorization):Promise<StudyProgress>{
 const current=await getSessionStudy(projectId,sessionId,auth);
 if(!current)throw new StudyError('study_not_found',404);
 if(command.action==='read')return actor.kind==='moderator'?current:publicStudyProgress(current);
 if(command.action==='heartbeat'){
  await sessionMutation(projectId,sessionId,auth,db.execute(sql`update analytics.sessions set last_activity_at=now() where id=${sessionId}::uuid and project_id=${projectId}::uuid and study_progress->>'status'<>'completed'`));
  return actor.kind==='moderator'?current:publicStudyProgress(current);
 }
 const actorKey=actor.kind==='moderator'?'moderator:'+actor.id:'participant';
 const old=await sessionMutation(projectId,sessionId,auth,db.execute<{result:StudyProgress;actor:string}>(sql`select result,actor from analytics.study_commands where session_id=${sessionId}::uuid and command_id=${command.commandId}::uuid`));
 if(old.rows[0]){
  if(old.rows[0].actor!==actorKey)throw new StudyError('command_actor_conflict',403);
  return actor.kind==='moderator'?old.rows[0].result:publicStudyProgress(old.rows[0].result);
 }
 const next=applyStudyCommand(current,command,actor);
 if(next===current)return actor.kind==='moderator'?current:publicStudyProgress(current);
 // Row-lock + revision CAS + command receipt are one statement/transaction on neon-http.
 const result=await sessionMutation(projectId,sessionId,auth,db.execute<{study_progress:StudyProgress}>(sql`
 with locked as (select id,study_progress from analytics.sessions where id=${sessionId}::uuid and project_id=${projectId}::uuid for update),
 receipt as (insert into analytics.study_commands(session_id,command_id,actor,result)
 select s.id,${command.commandId}::uuid,${actorKey},${JSON.stringify(next)}::jsonb from analytics.sessions s join locked l on l.id=s.id
 where (l.study_progress->>'revision')::int=${command.revision}
 on conflict do nothing returning session_id),
 changed as (update analytics.sessions s set study_progress=${JSON.stringify(next)}::jsonb,last_activity_at=now(),
 finished_at=case when ${next.status}='completed' then coalesce(s.finished_at,now()) else null end,
 success=null,success_kind=null,
 total_time_ms=case when ${command.action}='finish' then coalesce(${command.t??null}::int,round(extract(epoch from (now()-coalesce(s.task_started_at,s.started_at)))*1000)::int) else s.total_time_ms end
 from receipt r where s.id=r.session_id returning s.study_progress)
 select study_progress from changed`));
 if(!result.rows[0]){
  const duplicate=await sessionMutation(projectId,sessionId,auth,db.execute<{result:StudyProgress;actor:string}>(sql`select result,actor from analytics.study_commands where session_id=${sessionId}::uuid and command_id=${command.commandId}::uuid`));
  if(duplicate.rows[0]?.actor===actorKey)return actor.kind==='moderator'?duplicate.rows[0].result:publicStudyProgress(duplicate.rows[0].result);
  throw new StudyError('revision_conflict');
 }
 return actor.kind==='moderator'?next:publicStudyProgress(next);
}
function moderatorSecret(){const value=authSecret();if(!value)throw new StudyError('moderation_unavailable',503);return new TextEncoder().encode(value);}
export async function verifyModeratorToken(token:string,projectId:string,sessionId:string):Promise<Actor>{
 try{
  const {payload}=await jwtVerify(token,moderatorSecret(),{audience:'tread-moderator',issuer:'tread',algorithms:['HS256']});
  if(payload.projectId!==projectId||payload.sessionId!==sessionId||typeof payload.sub!=='string')throw new Error();
  const [admin]=await db.select({id:admins.id,role:admins.role}).from(admins).where(and(eq(admins.id,payload.sub),eq(admins.isActive,true)));
  if(!admin||!canEdit(normalizeRole(admin.role)))throw new Error();return {kind:'moderator',id:admin.id};
 }catch{throw new StudyError('invalid_moderator_token',403);}
}
export async function createModeratorLink(projectId:string,adminId:string,input:{sessionId?:string;isTest?:boolean}={}){
 const [project]=await db.select().from(projects).where(eq(projects.id,projectId));
 if(!project?.prototypeUrl||!project.taskProtocol?.tasks.length)throw new StudyError('configured_prototype_required',400);
 const [admin]=await db.select({id:admins.id,role:admins.role}).from(admins).where(and(eq(admins.id,adminId),eq(admins.isActive,true)));
 if(!admin||!canEdit(normalizeRole(admin.role)))throw new StudyError('unauthorized',403);
 const sessionId=input.sessionId??randomUUID();
 if(input.sessionId&&!await getSessionStudy(projectId,sessionId))throw new StudyError('study_not_found',404);
 const expiresAt=new Date(Date.now()+8*3600000);
 const token=await new SignJWT({projectId,sessionId}).setProtectedHeader({alg:'HS256'}).setSubject(adminId).setIssuer('tread').setAudience('tread-moderator').setIssuedAt().setExpirationTime(Math.floor(expiresAt.getTime()/1000)).sign(moderatorSecret());
 const checked=prototypeUrl(project.prototypeUrl);
 if(!checked)throw new StudyError('invalid_prototype_url',400);
 const target=new URL(checked);
 const hash=target.hash.slice(1);target.hash=new URLSearchParams({pt_moderator:token,pt_session:sessionId,...(hash?{pt_hash:hash}:{})}).toString();
 if(input.isTest)target.searchParams.set('test','1');
 return {url:target.toString(),sessionId,expiresAt:expiresAt.toISOString()};
}
export async function getStudyMetrics(projectId:string,version?:number,includeTests=false,{seeded=false}:{seeded?:boolean}={}){
 const protocol=await getProjectProtocol(projectId);
 if(!protocol?.tasks.length&&version===undefined)return null;
 const rows=await db.select({study:sessions.studyProgress,isTest:sessions.isTest,totalTimeMs:sessions.totalTimeMs}).from(sessions).where(and(eq(sessions.projectId,projectId),seededTrackerSession(seeded,sessions.id)));
 const versions=[...new Set(rows.flatMap(row=>row.study?[row.study.protocol.version]:[0]))].sort((a,b)=>b-a);
 if(protocol&&!versions.includes(protocol.version))versions.unshift(protocol.version);
 const selected=version??protocol?.version??0;
 if(selected===0)return null;
 const relevant=rows.filter(row=>row.study?.protocol.version===selected);
 const included=relevant.filter(row=>includeTests||!row.isTest);
 const frozen=included[0]?.study?.protocol??relevant[0]?.study?.protocol??(protocol?.version===selected?protocol:null);
 const completed=included.filter(row=>row.study?.status==='completed');
 const tasks=(frozen?.tasks??[]).map(task=>{
  const attempts=included.flatMap(row=>row.study?.tasks.filter(t=>t.id===task.id)??[]);
  const evaluated=attempts.filter(t=>t.score!==null);
  const durations=attempts.filter(t=>t.startOffsetMs!==null&&t.endOffsetMs!==null).map(t=>t.endOffsetMs!-t.startOffsetMs!);
  return {id:task.id,title:task.title,attempted:attempts.filter(t=>t.status!=='pending').length,unattempted:attempts.filter(t=>t.status==='pending').length,completed:attempts.filter(t=>t.status==='completed').length,evaluated:evaluated.length,explored:attempts.filter(t=>t.endedBy==='timer').length,pending:attempts.filter(t=>t.status==='completed'&&t.score===null&&t.endedBy!=='timer').length,achieved:evaluated.filter(t=>t.score===2).length,partial:evaluated.filter(t=>t.score===1).length,notAchieved:evaluated.filter(t=>t.score===0).length,successRate:evaluated.length?evaluated.filter(t=>t.score===2).length/evaluated.length:null,avgDurationMs:durations.length?durations.reduce((a,b)=>a+b,0)/durations.length:null};
 });
 return {mode:'tasks' as const,totalSessions:included.length,testSessions:relevant.filter(row=>row.isTest).length,avgTaskTimeMs:completed.length?completed.reduce((n,r)=>n+(r.totalTimeMs??0),0)/completed.length:null,successRate:null,completionRate:included.length?completed.length/included.length:0,abandonmentRate:included.length?included.filter(r=>r.study?.status==='abandoned').length/included.length:0,protocolVersion:selected,protocolVersions:versions,tasks};
}
export async function reconcileStudyInactivity(projectId:string){
 await db.execute(sql`update analytics.sessions set study_progress=
 jsonb_set(jsonb_set(jsonb_set(jsonb_set(study_progress,
 '{revision}',to_jsonb((study_progress->>'revision')::int+1)),
 '{status}','"abandoned"'::jsonb),
 '{interruptions}',coalesce(study_progress->'interruptions','[]'::jsonb)||jsonb_build_array(jsonb_build_object('at',now(),'t',greatest(0,floor(extract(epoch from (coalesce(last_activity_at,started_at)-coalesce(task_started_at,started_at)))*1000)),'kind','timeout'))),
 '{tasks}',(select jsonb_agg(case when item->>'status'='active' then jsonb_set(item,'{status}','"interrupted"'::jsonb) else item end) from jsonb_array_elements(study_progress->'tasks') item))
 where project_id=${projectId}::uuid and study_progress is not null and study_progress->>'status' in ('active','suspended') and coalesce(last_activity_at,started_at)<now()-interval '30 minutes'`);
}
