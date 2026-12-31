import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';
import { png } from '../mcp-server/test/image-fixtures.mjs';

const sessions = loadTs('../lib/sessions.ts', { '@/lib/db': {}, '@/db/schema': {} });
const id = '11111111-1111-4111-8111-111111111111';
const paths = [
  '../app/api/projects/[id]/sessions/[sid]/replay/route.ts',
  '../app/api/projects/[id]/sessions/[sid]/replay/chunks/[seq]/route.ts',
];

test('project GET requires an admin and validates ids before reading the project', async () => {
  for (const [user, projectId, status] of [[null, id, 401], [{ id: 'admin' }, 'invalid', 404]]) {
    const api = loadTs('../app/api/projects/[id]/route.ts', {
      '@/auth': { auth: async () => ({ user }) }, '@/lib/sessions': sessions,
      '@/lib/projects': { getProjectById: () => { throw new Error('project lookup must not run'); } },
      '@/lib/snippet': loadTs('../lib/snippet.ts'),
    });
    assert.equal(typeof api.GET, 'function');
    assert.equal((await api.GET(new Request('https://dashboard.example'), { params: Promise.resolve({ id: projectId }) })).status, status);
  }
});

test('project GET returns recording config, tracking snippet and share URL, or 404', async () => {
  const project = { id, slug: 'study', ingestToken: 'token', studyType: 'task', replayEnabled: true };
  for (const found of [project, null]) {
    const api = loadTs('../app/api/projects/[id]/route.ts', {
      '@/auth': { auth: async () => ({ user: { id: 'admin', role: 'editor' } }) }, '@/lib/sessions': sessions,
      '@/lib/projects': { getProjectById: async (projectId) => { assert.equal(projectId, id); return found; } },
      '@/lib/snippet': loadTs('../lib/snippet.ts'),
    });
    assert.equal(typeof api.GET, 'function');
    const response = await api.GET(new Request('https://dashboard.example'), { params: Promise.resolve({ id }) });
    assert.equal(response.status, found ? 200 : 404);
    const result = await response.json();
    if (found) {
      assert.deepEqual(result.project, project);
      assert.equal(result.url, 'http://localhost:3000/share/study?pt=token');
      assert.match(result.snippet, /src="http:\/\/localhost:3000\/tracker.js\?v=8"/);
      assert.ok(result.snippet.includes(`data-project-id="${id}" data-token="token"`));
    } else assert.deepEqual(result, { error: 'not found' });
  }
});

test('all admin replay methods require authentication before querying storage', async () => {
  for (const path of paths) {
    const api = loadTs(path, { '@/auth': { auth: async () => null }, '@/lib/sessions': sessions, '@/lib/project-detail': { isSeededTrackerSession: async () => true }, '@/lib/replay': new Proxy({}, { get() { throw new Error('storage reached'); } }) });
    assert.equal(typeof api.GET, 'function');
    assert.equal((await api.GET(new Request('https://dashboard.example'), { params: Promise.resolve({ id, sid: id, seq: '0' }) })).status, 401);
    if (api.DELETE) assert.equal((await api.DELETE(new Request('https://dashboard.example'), { params: Promise.resolve({ id, sid: id }) })).status, 401);
  }
});

test('replay ingest rejects malformed sequence and oversized bodies before storage', async () => {
  let reached = false;
  const replay = loadTs('../lib/replay.ts', { '@/lib/db': { db: {} }, '@/db/schema': {} });
  const api = loadTs('../app/api/replay/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => ({ id, status: 'active', replayEnabled: true }) },
    '@/lib/sessions': sessions, '@/lib/ratelimit': { replayProjectRatelimit: { limit: async () => ({ success: true }) }, replayRatelimit: { limit: async () => ({ success: true }) } },
    '@/lib/replay': { ...replay, acceptReplayChunk: async () => { reached = true; } },
  });
  for (const seq of ['-1', '1.5', 'abc', '2147483648', '']) {
    const response = await api.POST(new Request(`https://dashboard.example/api/replay?sessionId=${id}&seq=${seq}`, {
      method: 'POST', headers: { 'x-project-token': 'token', 'Content-Type': 'application/octet-stream' }, body: 'x',
    }));
    assert.equal(response.status, 400);
  }
  const tooLarge = await api.POST(new Request(`https://dashboard.example/api/replay?sessionId=${id}&seq=0`, {
    method: 'POST', headers: { 'x-project-token': 'token', 'Content-Type': 'application/octet-stream', 'Content-Length': '4500001' }, body: 'x',
  }));
  assert.equal(tooLarge.status, 413);
  assert.equal(reached, false);
});

test('cron is closed when CRON_SECRET is missing or Authorization is wrong', async () => {
  const api = loadTs('../app/api/cron/replay-retention/route.ts', { '@/lib/analytics-retention': { purgeExpiredAnalytics: () => { throw new Error('purge reached'); } }, '@/lib/replay': { purgeExpiredReplays: () => { throw new Error('purge reached'); } }, '@/lib/storage-retry': { retryStorageDeletions: () => { throw new Error('purge reached'); } }, '@/lib/rate-limit-store': { purgeExpiredRateLimits: () => { throw new Error('purge reached'); } } });
  assert.equal((await api.GET(new Request('https://dashboard.example/api/cron/replay-retention'))).status, 401);
  assert.equal((await api.GET(new Request('https://dashboard.example/api/cron/replay-retention', { headers: { Authorization: 'Bearer undefined' } }))).status, 401);
});

test('terminal replay errors preserve their status through the public API', async () => {
  const replay = loadTs('../lib/replay.ts', { '@/lib/db': { db:{} }, '@/db/schema': {} });
  for (const [message,status] of [['replay_storage_unavailable',507],['replay_index_unavailable',409],['chunk_pending',409]]) {
    const api = loadTs('../app/api/replay/route.ts', {
      '@/lib/projects': {getProjectByToken:async()=>({id,status:'active',replayEnabled:true})},
      '@/lib/sessions':sessions,'@/lib/ratelimit':{replayProjectRatelimit:{limit:async()=>({success:true})},replayRatelimit:{limit:async()=>({success:true})}},
      '@/lib/replay':{...replay,acceptReplayChunk:async()=>{throw new replay.ReplayError(message,status);}},
    });
    const response=await api.POST(new Request(`https://dashboard.example/api/replay?sessionId=${id}&seq=0`,{method:'POST',headers:{'x-project-token':'token','Content-Type':'application/octet-stream'},body:'x'}));
    assert.equal(response.status,status);assert.equal(response.headers.has('Retry-After'),false);
  }
});

test('suspended replay downloads return a clear 503 without exposing provider errors', async () => {
  const replay = loadTs('../lib/replay.ts', { '@/lib/db':{db:{}}, '@/db/schema':{} });
  const api=loadTs(paths[1],{'@/auth':{auth:async()=>({user:{id:'admin',role:'editor'}})},'@/lib/sessions':sessions,'@/lib/project-detail':{isSeededTrackerSession:async()=>true},'@/lib/replay':{...replay,readReplayChunk:async()=>{throw new replay.ReplayError('replay_storage_unavailable',503);}}});
  const response=await api.GET(new Request('https://dashboard.example'),{params:Promise.resolve({id,sid:id,seq:'0'})});
  assert.equal(response.status,503);assert.match((await response.json()).message,/almacenamiento.*temporalmente/i);
});

test('project creation and screenshot replacement degrade without database writes when Blob is suspended', async () => {
  for (const path of ['../app/api/projects/route.ts','../app/api/projects/[id]/screenshot/route.ts']) {
    let writes=0;
    const api=loadTs(path,{'@/auth':{auth:async()=>({user:{id:'admin',role:'editor'}})},'@vercel/blob':{put:async()=>{throw new Error('This store has been suspended. PRIVATE_PROVIDER_DETAILS');}},'@/lib/snippet':{},'@/lib/projects':{
      getProjectById:async()=>({id}),createProject:async()=>{writes++;},updateProjectScreenshot:async()=>{writes++;},upsertScreenScreenshot:async()=>{writes++;},
    }},{File,process:{env:{BLOB_READ_WRITE_TOKEN:'test-token'}}});
    const body=new FormData();body.set('name','Study');body.set('study_type','task');body.set('screenshot',new File([png],'screen.png',{type:'image/png'}));
    const response=await api.POST(new Request('https://dashboard.example/api/projects',{method:'POST',body}),{params:Promise.resolve({id})});
    assert.equal(response.status,503);const data=await response.json();assert.match(data.error,/capturas.*temporalmente/i);assert.equal(data.error.includes('PRIVATE_PROVIDER'),false);assert.equal(writes,0);
  }
});
