import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';
import * as React from 'react';

const allow = { limit: async () => ({ success: true, reset: Date.now()+60000 }) };

test('campaign mutations require an editor and same-origin POST, and copy reuses the issuer', async () => {
  let calls=0;
  const stubs = {
    'next/server': {NextResponse:{json:(...args)=>Response.json(...args)}},
    '@/auth': {auth:async()=>({user:{id:'admin',role:'editor'}})},
    '@/lib/projects': {getProjectById:async()=>({id:'project'})},
    '@/lib/snippet': {buildSnippet:()=>({url:'https://app.test/share/demo?pt=public'})},
    '@/lib/invitation-token': {invitationMode:()=> 'observe',invitationKeyVersion:()=> '1',signInvitation:async()=> 'signed'},
    '@/lib/ratelimit': {invitationUserRatelimit:allow,invitationProjectRatelimit:allow},
    '@/lib/replay-invitations': {invitationDiagnostics:async()=>[],manageInvitation:async()=>{calls++;return {id:'campaign'};}},
  };
  const ctx={params:Promise.resolve({id:'project'})};
  const req=origin=>new Request('https://app.test/api/projects/project/participant-links',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({action:'copy'})});
  const route=loadTs('../app/api/projects/[id]/participant-links/route.ts',stubs);
  for (const origin of ['https://evil.test','null','']) assert.equal((await route.POST(req(origin),ctx)).status,403);
  assert.equal(calls,0);
  const result=await route.POST(req('https://app.test'),ctx);
  assert.equal(result.status,200); assert.match((await result.json()).url,/invite=signed/); assert.equal(calls,1);
  for(const role of [null,'viewer']) {
    const denied=loadTs('../app/api/projects/[id]/participant-links/route.ts',{...stubs,'@/auth':{auth:async()=>role?{user:{id:'admin',role}}:null}});
    assert.equal((await denied.POST(req('https://app.test'),ctx)).status,role?403:401);
  }
  assert.equal(calls,1);
});

test('the real panel POST contract copies the legacy link with default off and no signing key', async () => {
  let copied, sent;
  const route=loadTs('../app/api/projects/[id]/participant-links/route.ts',{
    'next/server':{NextResponse:{json:(...args)=>Response.json(...args)}},
    '@/auth':{auth:async()=>({user:{id:'admin',role:'editor'}})},
    '@/lib/projects':{getProjectById:async()=>({id:'project'})},
    '@/lib/snippet':{buildSnippet:()=>({url:'https://app.test/share/demo?pt=public'})},
    '@/lib/ratelimit':{invitationUserRatelimit:allow,invitationProjectRatelimit:allow},
    '@/lib/replay-invitations':{manageInvitation:()=>assert.fail('off must not create a campaign'),invitationDiagnostics:()=>assert.fail('off needs no campaign SQL')},
  }); // Real invitation-token module and empty environment, without a signature stub.
  const panel=loadTs('../components/study-setup.tsx',{
    react:{...React,useState:initial=>[initial,()=>{}]},
    '@/lib/study-prompt':{buildStudyPrompt:()=>''},
  },{Blob,navigator:{clipboard:{writeText:async value=>{copied=value;}}},fetch:async(url,options)=>{
    sent={url,...options};
    return route.POST(new Request('https://app.test'+url,{...options,headers:{...options.headers,Origin:'https://app.test'}}),{params:Promise.resolve({id:'project'})});
  }});
  const tree=panel.StudySetup({projectId:'project',tasks:[{id:'task'}],prototypeUrl:'https://prototype.test',observed:true});
  const buttons=node=>!node||typeof node!=='object'?[]:Array.isArray(node)?node.flatMap(buttons):[...(node.type==='button'?[node]:[]),...buttons(node.props?.children)];
  await buttons(tree).find(node=>node.props.children==='Copiar enlace para participantes').props.onClick();
  assert.equal(sent.method,'POST'); assert.deepEqual(JSON.parse(sent.body),{action:'copy'});
  assert.equal(copied,'https://app.test/share/demo?pt=public&ref=participante');
  const legacy=await route.GET(new Request('https://app.test/api/projects/project/participant-links?label=participante'),{params:Promise.resolve({id:'project'})});
  assert.equal((await legacy.json()).url,copied);
  for(const body of [{action:'invalid'},{action:'copy',extra:true},null,[]]){
    const invalid=await route.POST(new Request('https://app.test/api/projects/project/participant-links',{method:'POST',headers:{Origin:'https://app.test'},body:JSON.stringify(body)}),{params:Promise.resolve({id:'project'})});
    assert.equal(invalid.status,400);
  }
});

test('campaign rate limits apply per user and project before project SQL or signing for every action',async()=>{
  for(const action of ['copy','renew','revoke'])for(const blocked of ['user','project']){
    const keys=[];
    const limiter=scope=>({limit:async key=>{keys.push([scope,key]);return {success:scope!==blocked,reset:Date.now()+60000};}});
    const api=loadTs('../app/api/projects/[id]/participant-links/route.ts',{
      'next/server':{NextResponse:{json:(...args)=>Response.json(...args)}},
      '@/auth':{auth:async()=>({user:{id:'admin',role:'editor'}})},
      '@/lib/projects':{getProjectById:()=>assert.fail('must limit before SQL')},
      '@/lib/snippet':{},'@/lib/replay-invitations':{},
      '@/lib/invitation-token':{invitationMode:()=>'observe',signInvitation:()=>assert.fail('must limit before signing')},
      '@/lib/ratelimit':{invitationUserRatelimit:limiter('user'),invitationProjectRatelimit:limiter('project')},
    });
    const response=await api.POST(new Request('https://app.test/api/projects/project/participant-links',{method:'POST',headers:{Origin:'https://app.test'},body:JSON.stringify({action})}),{params:Promise.resolve({id:'project'})});
    assert.equal(response.status,429); assert.ok(Number(response.headers.get('Retry-After'))>0);
    assert.deepEqual(keys,blocked==='user'?[['user','admin']]:[['user','admin'],['project','project']]);
  }
});

test('limiter exceptions become server errors and fail-open timeouts reject before SQL/signing',async()=>{
  for(const action of ['copy','renew','revoke'])for(const blocked of ['user','project'])for(const failure of ['exception','timeout']){
    const outage=new Error('limiter unavailable'), keys=[];
    const limiter=scope=>({limit:async key=>{
      keys.push([scope,key]);
      if(scope===blocked&&failure==='exception')throw outage;
      return {success:true,reason:scope===blocked?'timeout':undefined,reset:Date.now()+60000};
    }});
    const api=loadTs('../app/api/projects/[id]/participant-links/route.ts',{
      'next/server':{NextResponse:{json:(...args)=>Response.json(...args)}},
      '@/auth':{auth:async()=>({user:{id:'admin',role:'editor'}})},
      '@/lib/projects':{getProjectById:()=>assert.fail('must reject before project SQL')},
      '@/lib/snippet':{},'@/lib/replay-invitations':{manageInvitation:()=>assert.fail('must not mutate campaigns')},
      '@/lib/invitation-token':{invitationMode:()=>'observe',signInvitation:()=>assert.fail('must not sign')},
      '@/lib/ratelimit':{invitationUserRatelimit:limiter('user'),invitationProjectRatelimit:limiter('project')},
    });
    const response=api.POST(new Request('https://app.test/api/projects/project/participant-links',{method:'POST',headers:{Origin:'https://app.test'},body:JSON.stringify({action})}),{params:Promise.resolve({id:'project'})});
    if(failure==='exception')await assert.rejects(response,error=>error===outage); // Next returns a server error for a rejected handler.
    else assert.equal((await response).status,429);
    assert.deepEqual(keys,blocked==='user'?[['user','admin']]:[['user','admin'],['project','project']]);
  }
});

test('a plain copy with invitations off needs no Redis, and local development without Redis skips the campaign limits',async()=>{
  const outage={limit:async()=>{throw new Error('Redis is not configured');}};
  const post=(api,action)=>api.POST(new Request('https://app.test/api/projects/project/participant-links',{method:'POST',headers:{Origin:'https://app.test'},body:JSON.stringify({action})}),{params:Promise.resolve({id:'project'})});
  const stubs={
    'next/server':{NextResponse:{json:(...args)=>Response.json(...args)}},
    '@/auth':{auth:async()=>({user:{id:'admin',role:'editor'}})},
    '@/lib/projects':{getProjectById:async()=>({id:'project'})},
    '@/lib/snippet':{buildSnippet:()=>({url:'https://app.test/share/demo?pt=public'})},
    '@/lib/replay-invitations':{manageInvitation:async()=>({id:crypto.randomUUID(),projectId:'project',keyVersion:'1',createdAt:new Date(),expiresAt:new Date(Date.now()+60000)}),invitationDiagnostics:async()=>[]},
    '@/lib/ratelimit':{invitationUserRatelimit:outage,invitationProjectRatelimit:outage},
  };
  // Production, invitations off (the default), Redis down: the copy still works, as GET does.
  for(const env of [{NODE_ENV:'production'},{NODE_ENV:'development'}]){
    const api=loadTs('../app/api/projects/[id]/participant-links/route.ts',stubs,{process:{env}});
    const copied=await post(api,'copy');
    assert.equal(copied.status,200);
    assert.deepEqual(await copied.json(),{url:'https://app.test/share/demo?pt=public&ref=participante',campaign:null,reasons:[]});
  }
  // Invitations on: production still needs the limits (a Redis error is a server error)...
  const on={REPLAY_INVITATION_MODE:'observe',INVITATION_SIGNING_KEY:'k'.repeat(32)};
  const production=loadTs('../app/api/projects/[id]/participant-links/route.ts',stubs,{process:{env:{...on,NODE_ENV:'production'}}});
  for(const action of ['copy','renew'])await assert.rejects(post(production,action),/Redis is not configured/);
  // ...while npm run dev without Redis skips them, as it does for every limit except MFA.
  const dev=loadTs('../app/api/projects/[id]/participant-links/route.ts',stubs,{process:{env:{...on,NODE_ENV:'development'}}});
  const renewed=await post(dev,'renew');
  assert.equal(renewed.status,200); assert.match((await renewed.json()).url,/&invite=/);
  const kv=loadTs('../app/api/projects/[id]/participant-links/route.ts',stubs,{process:{env:{...on,NODE_ENV:'development',KV_REST_API_URL:'https://kv.example.invalid'}}});
  await assert.rejects(post(kv,'renew'),/Redis is not configured/,'with Redis set, development uses it');
});
