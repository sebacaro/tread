import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

test('replay page waits for a request before authentication and database reads', async () => {
  const calls = [];
  let releaseConnection;
  const connection = new Promise((resolve) => { releaseConnection = resolve; });
  const page = loadTs('../app/(dashboard)/projects/[id]/sessions/[sid]/page.tsx', {
    'next/server': { connection: () => connection },
    '@/auth': { auth: async () => { calls.push('auth'); return { user: { id: 'admin' } }; } },
    '@/lib/sessions': { isSessionId: () => true },
    '@/lib/project-detail': { getProjectDetail: async () => { calls.push('project'); return { id: 'project', name: 'Study' }; } },
    '@/lib/study-service': { getSessionStudy: async () => null },
    '@/components/study-results': { StudyResults: () => null },
    '@/lib/replay': { getReplayManifest: async () => { calls.push('manifest'); return { sessionId: 'session', chunks: [], markers: [] }; } },
    '@/components/replay-player': { ReplayPlayer: () => null },
  });
  const rendering = page.default({ params: Promise.resolve({ id: 'project', sid: 'session' }) });
  await Promise.resolve();
  assert.deepEqual(calls, [], 'auth and DB reads must not run while the request is pending');
  releaseConnection();
  await rendering;
  assert.deepEqual(calls, ['auth', 'project', 'manifest']);
  assert.equal(page.instant, false);
});
