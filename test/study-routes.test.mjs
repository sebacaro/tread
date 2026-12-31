import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './load-ts.mjs';
const routes=['../app/api/projects/[id]/tasks/route.ts','../app/api/projects/[id]/moderator-link/route.ts','../app/api/projects/[id]/sessions/[sid]/tasks/route.ts','../app/api/projects/[id]/sessions/[sid]/tasks/[tid]/route.ts'];
const p=loadTs('../lib/study-protocol.ts');
const guards=loadTs('../lib/sessions.ts',{'@/lib/db':{},'@/db/schema':{}});
test('all task admin APIs require authentication before accessing study data',async()=>{
 for(const route of routes){
  const api=loadTs(route,{'@/auth':{auth:async()=>null},'@/lib/sessions':guards,'@/lib/study-protocol':p,'@/lib/study-service':{},'@/lib/study-http':{},'@/lib/projects':{},'@/lib/project-detail':{}});
  for(const method of ['GET','PUT','POST','PATCH'])if(api[method])assert.equal((await api[method](new Request('https://example.test'),{params:Promise.resolve({})})).status,401);
 }
});
test('public progress refuses moderator credentials from another project before executing commands',async()=>{
 let called=false;
 const api=loadTs('../app/api/sessions/[id]/tasks/route.ts',{'@/lib/projects':{getProjectByToken:async()=>({id:'project',status:'active'})},'@/lib/sessions':guards,'@/lib/study-protocol':p,'@/lib/ratelimit':{sessionsRatelimit:{limit:async()=>({success:true})}},'@/lib/study-http':{studyHttpError:e=>Response.json({error:e.message},{status:e.status})},'@/lib/study-service':{verifyModeratorToken:async()=>{throw new p.StudyError('invalid_moderator_token',403);},applySessionStudyCommand:async()=>{called=true;}}});
 const id='11111111-1111-4111-8111-111111111111';
 const response=await api.POST(new Request('https://example.test',{method:'POST',headers:{'x-project-token':'token',authorization:'Bearer foreign'},body:JSON.stringify({commandId:id,revision:0,action:'end',score:2})}),{params:Promise.resolve({id})});
 assert.equal(response.status,403);assert.equal(called,false);
});
test('session reload reconciles inactivity before recovering the frozen progress',async()=>{
 const order=[];
 const api=loadTs('../app/api/sessions/route.ts',{'@/lib/projects':{getProjectByToken:async()=>({id:'project',status:'active'})},'@/lib/sessions':{...guards,upsertSession:async()=>{order.push('recover');return {id:'session'};}},'@/lib/study-protocol':p,'@/lib/study-service':{reconcileStudyInactivity:async()=>order.push('timeout')},'@/lib/replay':{resolveReplayDecision:()=>({enabled:false}),getReplayUsage:async()=>({})},'@/lib/ratelimit':{sessionsRatelimit:{limit:async()=>({success:true})}}});
 const response=await api.POST(new Request('https://example.test',{method:'POST',headers:{'x-project-token':'token'},body:JSON.stringify({sessionId:'11111111-1111-4111-8111-111111111111',consent:true,pageLoadAt:Date.now()})}));
 assert.equal(response.status,201);assert.deepEqual(order,['timeout','recover']);
});
