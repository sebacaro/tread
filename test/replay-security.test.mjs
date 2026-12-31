import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const replay = loadTs('../lib/replay.ts', { '@/lib/db': { db: {} }, '@/db/schema': {} });
test('replay session limits bound bytes, chunks and sequence numbers including exact capacity', () => {
  const session = { replayBytes: 0, replayChunkCount: 0 };
  assert.equal(replay.checkReplaySessionQuota(session, 20 * 1048576, 499), false);
  assert.equal(replay.checkReplaySessionQuota(session, 20 * 1048576 + 1, 0), true);
  for (const seq of [-1, 500, 2147483647, 0.5]) assert.equal(replay.checkReplaySessionQuota(session, 1, seq), true);
  assert.equal(replay.checkReplaySessionQuota({ ...session, replayChunkCount: 500 }, 1, 0), true);
  assert.equal(replay.checkReplaySessionQuota({ ...session, replayBytes: 20 * 1048576 }, 1, 0), true);
});

test('pre-rollout recordings continue above the new limits using their original project cap', () => {
  const legacy = { replayBytes: 30 * 1048576, replayChunkCount: 700, replayBudgetEnforced: false };
  assert.equal(replay.checkReplaySessionQuota(legacy, 1000, 701), false);
  assert.equal(replay.checkReplaySessionQuota({ ...legacy, replayBudgetEnforced: true }, 1, 701), true);
  const project = { replayBytesUsed: 60 * 1048576, replayStorageCapMb: 200 };
  const usage = { totalBytes: project.replayBytesUsed, capBytes: 200 * 1048576 };
  assert.equal(replay.checkReplayQuota(project, usage, 1, true), null);
  assert.equal(replay.checkReplayQuota(project, usage, 1), 'project');
  assert.equal(replay.resolveReplayDecision({ ...project, replayEnabled: true, replaySampleRate: '1' }, {
    ...legacy, id: '11111111-1111-4111-8111-111111111111', replayConsentedAt: new Date(),
    replayExpiresAt: new Date(Date.now() + 60000), replayDeletedAt: null,
  }, usage).enabled, true, 'reload preserves a live pre-rollout recording');
});

test('one project is capped at 50 MiB even if old configuration allowed the entire global quota', () => {
  const project = { replayBytesUsed: 50 * 1048576, replayStorageCapMb: 200 };
  assert.equal(replay.checkReplayQuota(project, { totalBytes: project.replayBytesUsed, capBytes: 200 * 1048576 }, 1), 'project');
  assert.equal(replay.checkReplayQuota({ ...project, replayBytesUsed: 0 }, { totalBytes: project.replayBytesUsed, capBytes: 200 * 1048576 }, 1), null);
});

test('project throttle rejects uploads before reading the body or calling replay storage', async () => {
  const api = loadTs('../app/api/replay/route.ts', {
    '@/lib/projects': { getProjectByToken: async () => ({ id: 'project', status: 'active', replayEnabled: true }) },
    '@/lib/ratelimit': { replayRatelimit: { limit: async () => ({ success: true }) }, replayProjectRatelimit: { limit: async () => ({ success: false }) } },
    '@/lib/sessions': { isSessionId: () => true },
    '@/lib/replay': { ...replay, acceptReplayChunk: () => assert.fail('must not store') },
  });
  const request = new Request('http://local/api/replay?sessionId=session&seq=0', { method: 'POST', headers: { 'x-project-token': 'public', 'Content-Type': 'application/octet-stream' }, body: 'gzip' });
  const response = await api.POST(request);
  assert.equal(response.status, 429);
  assert.equal(request.bodyUsed, false);
});

test('allocated replay capacity is fixed and missing admission fails closed', () => {
  const session = { replayBytes: 100, replayChunkCount: 1, replayBudgetEnforced: true, replayAdmissionEnforced: true, replayCapacityBytes: 200, replayReservationExpiresAt: new Date(Date.now() + 60000) };
  assert.equal(replay.checkReplaySessionQuota(session, 100, 1), false);
  assert.equal(replay.checkReplaySessionQuota(session, 101, 1), true);
  assert.equal(replay.checkReplaySessionQuota({ ...session, replayCapacityBytes: null }, 1, 1), true);
});

test('replay admission denial still creates an analytics session and preserves live recordings on reload', async () => {
  for (const live of [false, true]) {
    let admissions = 0;
    const id = '11111111-1111-4111-8111-111111111111';
    const session = { id, replayConsentedAt: live ? new Date() : null };
    const api = loadTs('../app/api/sessions/route.ts', {
      '@/lib/public-project': { getPublicProject: async () => ({ project: { id, status: 'active', replayEnabled: true }, ip: 'ip' }) },
      '@/lib/sessions': { isSessionId: () => true, upsertSession: async input => { assert.equal(input.replayConsent, false); return session; } },
      '@/lib/study-service': { reconcileStudyInactivity: async () => {} }, '@/lib/study-protocol': {},
      '@/lib/ratelimit': { sessionsRatelimit: { limit: async () => ({ success: true }) }, replayAdmissionRatelimit: { limit: async () => ({ success: false }) } },
      '@/lib/replay': { isReplaySampled: () => true, getReplayUsage: async () => ({}), resolveReplayDecision: () => ({ enabled: live }),
        admitReplay: async (_project, _session, reason) => { admissions++; assert.equal(reason, 'admission_rate_limited'); return { ...session, replayRejection: reason }; } },
    });
    const response = await api.POST(new Request('http://local/api/sessions', { method: 'POST', body: JSON.stringify({ sessionId: id, consent: true, replayConsent: true, pageLoadAt: 0 }) }));
    assert.equal(response.status, 201);
    assert.equal((await response.json()).replay.enabled, live);
    assert.equal(admissions, live ? 0 : 1);
  }
});

test('closed recordings accept late flushes without an active reservation and retain their byte limit', () => {
  const session = { replayBytes: 100, replayChunkCount: 1, replayBudgetEnforced: true,
    replayAdmissionEnforced: true, replayCapacityBytes: 200, replayReservationExpiresAt: null };
  assert.equal(replay.checkReplaySessionQuota(session, 1, 1), true);
  for (const closed of [{ finishedAt: new Date() }, { studyProgress: { status: 'completed' } }, { studyProgress: { status: 'abandoned' } }]) {
    assert.equal(replay.checkReplaySessionQuota({ ...session, ...closed }, 100, 1), false);
    assert.equal(replay.checkReplaySessionQuota({ ...session, ...closed }, 101, 1), true);
  }
});

test('half-rate sampling excludes visitors before replay admission rate limits and reservations', async () => {
  const project = { id: '11111111-1111-4111-8111-111111111111', status: 'active', replayEnabled: true, replaySampleRate: '0.5' };
  let ipLimits = 0, projectLimits = 0, reservations = 0;
  let current;
  const ids = Array.from({ length: 32 }, (_, n) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`);
  const excluded = ids.filter(id => !replay.isReplaySampled(project, id));
  const selected = ids.find(id => replay.isReplaySampled(project, id));
  assert.ok(excluded.length > 5 && selected);
  const api = loadTs('../app/api/sessions/route.ts', {
    '@/lib/public-project': { getPublicProject: async () => ({ project, ip: 'ip' }) },
    '@/lib/sessions': { isSessionId: () => true, upsertSession: async ({ sessionId }) => (current = { id: sessionId }) },
    '@/lib/study-service': { reconcileStudyInactivity: async () => {} }, '@/lib/study-protocol': {},
    '@/lib/ratelimit': { sessionsRatelimit: { limit: async () => ({ success: true }) },
      replayAdmissionRatelimit: { limit: async () => { ipLimits++; return { success: true }; } },
      replayAdmissionProjectRatelimit: { limit: async () => { projectLimits++; return { success: true }; } } },
    '@/lib/replay': { isReplaySampled: replay.isReplaySampled, getReplayUsage: async () => ({}),
      resolveReplayDecision: () => ({ enabled: Boolean(current.replayConsentedAt) }),
      admitReplay: async () => { reservations++; return (current = { ...current, replayConsentedAt: new Date() }); } },
  });
  const send = sessionId => api.POST(new Request('http://local/api/sessions', { method: 'POST', body: JSON.stringify({ sessionId, consent: true, replayConsent: true, pageLoadAt: 0 }) }));
  for (const id of excluded) {
    assert.equal(replay.isReplaySampled(project, id.toUpperCase()), false);
    const response = await send(id);
    assert.equal(response.status, 201);
    assert.equal((await response.json()).replay.enabled, false);
  }
  assert.deepEqual([ipLimits, projectLimits, reservations], [0, 0, 0]);
  assert.equal((await send(selected)).status, 201);
  assert.deepEqual([ipLimits, projectLimits, reservations], [1, 1, 1]);
});
