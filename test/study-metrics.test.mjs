import assert from 'node:assert/strict';
import test from 'node:test';
import {loadTs} from './load-ts.mjs';
test('task metrics separate unattempted and pending outcomes and exclude test sessions',async()=>{
 const p=loadTs('../lib/study-protocol.ts');
 const protocol={version:1,tasks:[{id:'one',title:'One',instructions:'Try',criterion:'Review',completionActor:'participant',evaluation:'manual'}]};
 const pending=p.createStudyProgress(protocol,'pending'),done=p.createStudyProgress(protocol,'done');
 done.tasks[0].status='completed';
 const rows=[[{protocol}],[{study:pending,isTest:false},{study:done,isTest:false},{study:done,isTest:true}]];
 const service=loadTs('../lib/study-service.ts',{'@/lib/db':{db:{select:()=>({from:()=>({where:async()=>rows.shift()})})}},'@/db/schema':{projects:{id:'id'},sessions:{projectId:'projectId'}},'@/lib/study-protocol':p});
 const metrics=await service.getStudyMetrics('project');
 assert.equal(metrics.totalSessions,2);assert.equal(metrics.testSessions,1);
 assert.equal(metrics.tasks[0].unattempted,1);assert.equal(metrics.tasks[0].pending,1);
 assert.equal(metrics.tasks[0].notAchieved,0);assert.equal(metrics.tasks[0].successRate,null);
 assert.equal(metrics.tasks[0].explored,0);
});
test('a timer close counts as exploration and stays out of the pending grades',async()=>{
 const p=loadTs('../lib/study-protocol.ts');
 const protocol={version:1,tasks:[{id:'one',title:'One',instructions:'Look',criterion:'',completionActor:'participant',evaluation:'manual',exploreSeconds:15}]};
 const explored=p.createStudyProgress(protocol,'explored');
 explored.tasks[0].status='completed';explored.tasks[0].endedBy='timer';
 const rows=[[{protocol}],[{study:explored,isTest:false}]];
 const service=loadTs('../lib/study-service.ts',{'@/lib/db':{db:{select:()=>({from:()=>({where:async()=>rows.shift()})})}},'@/db/schema':{projects:{id:'id'},sessions:{projectId:'projectId'}},'@/lib/study-protocol':p});
 const metrics=await service.getStudyMetrics('project');
 assert.equal(metrics.tasks[0].explored,1);
 assert.equal(metrics.tasks[0].pending,0);
 assert.equal(metrics.tasks[0].notAchieved,0);
});
