import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

test('off preserves admission, observe only diagnoses, required denies replay with a basic 201', async () => {
  for (const mode of ['off','observe','required']) {
    let validations=0,limits=0,admission;
    const row={id:'11111111-1111-4111-8111-111111111111',sessionCredentialDigest:null};
    const api=loadTs('../app/api/sessions/route.ts',{
      'next/server':{NextResponse:{json:(...a)=>Response.json(...a)}},
      '@/lib/public-project':{getPublicProject:async()=>({project:{id:row.id,status:'active',replayEnabled:true},ip:'ip'})},
      '@/lib/replay-invitations':{credentialDigest:()=>null,validateInvitation:async()=>{validations++;return {id:null,reason:'invitation_invalid'};}},
      '@/lib/sessions':{isSessionId:()=>true,upsertSession:async input=>{assert.equal(input.sessionCredentialDigest,undefined);return row;}},
      '@/lib/study-service':{reconcileStudyInactivity:async()=>{}},'@/lib/study-protocol':{},
      '@/lib/ratelimit':{sessionsRatelimit:{limit:async()=>({success:true})},replayAdmissionRatelimit:{limit:async()=>{limits++;return {success:true};}},replayAdmissionProjectRatelimit:{limit:async()=>({success:true})}},
      '@/lib/replay':{isReplaySampled:()=>true,getReplayUsage:async()=>({}),resolveReplayDecision:()=>({enabled:mode!=='required'}),admitReplay:async(_p,_s,_r,invite)=>{admission=invite;return row;}},
    },{process:{env:{REPLAY_INVITATION_MODE:mode,INVITATION_SIGNING_KEY:'a'.repeat(32)}}});
    const response=await api.POST(new Request('https://app.test/api/sessions',{method:'POST',body:JSON.stringify({sessionId:row.id,consent:true,replayConsent:true,pageLoadAt:0,invitation:'bad'})}));
    assert.equal(response.status,201);
    const result=await response.json(); assert.equal(result.replay.enabled,mode!=='required');
    assert.ok(!Object.hasOwn(result.session,'sessionCredentialDigest'));
    assert.equal(validations,mode==='off'?0:1); assert.equal(limits,mode==='required'?0:1);
    if(mode==='off') assert.equal(admission,undefined);
    else {assert.equal(admission.reason,'invitation_invalid');assert.equal(admission.observe,mode==='observe');}
  }
});

test('session possession only exempts legacy rows and compares credential digests',async()=>{
  let digest=null, exists=true;
  const api=loadTs('../lib/replay-invitations.ts',{
    '@/db/schema':loadTs('../db/schema.ts'),
    '@/lib/db':{db:{select:()=>({from:()=>({where:async()=>exists?[{digest}]:[]})})}},
  });
  const request=credential=>new Request('https://app.test',{headers:credential?{'x-session-credential':credential}:{}});
  assert.equal(await api.sessionPossession(request(),'project','session'),true);
  exists=false; assert.equal(await api.sessionPossession(request(),'project','session'),false); exists=true;
  const secret='a'.repeat(64); digest=api.credentialDigest(secret);
  assert.equal(await api.sessionPossession(request(),'project','session'),false);
  assert.equal(await api.sessionPossession(request('b'.repeat(64)),'project','session'),false);
  assert.equal(await api.sessionPossession(request(secret),'project','session'),true);
});

test('missing current key diagnoses in observe and denies in required even with a previous key',async()=>{
  for(const mode of ['observe','required']){
    let diagnosis;
    const row={id:'11111111-1111-4111-8111-111111111111'};
    const allow={limit:async()=>({success:true})};
    const api=loadTs('../app/api/sessions/route.ts',{
      'next/server':{NextResponse:{json:(...a)=>Response.json(...a)}},
      '@/lib/public-project':{getPublicProject:async()=>({project:{id:row.id,status:'active',replayEnabled:true},ip:'ip'})},
      '@/lib/replay-invitations':{credentialDigest:()=>null,validateInvitation:()=>assert.fail('must diagnose missing current key before verification')},
      '@/lib/sessions':{isSessionId:()=>true,upsertSession:async()=>row},
      '@/lib/study-service':{reconcileStudyInactivity:async()=>{}},'@/lib/study-protocol':{},
      '@/lib/ratelimit':{sessionsRatelimit:allow,replayAdmissionRatelimit:allow,replayAdmissionProjectRatelimit:allow},
      '@/lib/replay':{isReplaySampled:()=>true,getReplayUsage:async()=>({}),resolveReplayDecision:(_p,s)=>({enabled:!!s.replayConsentedAt}),admitReplay:async(_p,_s,_r,invite)=>{diagnosis=invite;return {...row,replayConsentedAt:invite.observe?new Date():null};}},
    },{process:{env:{REPLAY_INVITATION_MODE:mode,INVITATION_SIGNING_KEY_VERSION:'2',INVITATION_SIGNING_PREVIOUS_KEYS:JSON.stringify({1:'a'.repeat(32)})}}});
    const response=await api.POST(new Request('https://app.test/api/sessions',{method:'POST',body:JSON.stringify({sessionId:row.id,consent:true,replayConsent:true,pageLoadAt:0,invitation:'previous-version'})}));
    assert.equal(response.status,201);assert.equal(diagnosis.reason,'key_missing');
    assert.equal((await response.json()).replay.enabled,mode==='observe');
  }
});
