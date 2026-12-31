import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const replay = loadTs('../lib/replay.ts', { '@/lib/db': { db: {} }, '@/db/schema': {} });
const project = { replayEnabled: true, replaySampleRate: '1', replayBytesUsed: 0, replayStorageCapMb: 200,
  replayMasking: { maskAllInputs: true, maskTextSelector: null, blockSelector: null } };
const usage = { totalBytes: 0, capBytes: 524288000 };
const session = { id: '11111111-1111-4111-8111-111111111111', replayConsentedAt: new Date(),
  replayDeletedAt: null, replayExpiresAt: new Date(Date.now() + 60000) };

test('replay requires persisted consent, enabled project, live retention and deterministic sampling', () => {
  assert.equal(typeof replay.resolveReplayDecision, 'function');
  assert.equal(replay.resolveReplayDecision(project, session, usage).enabled, true);
  for (const change of [{ replayConsentedAt: null }, { replayDeletedAt: new Date() }, { replayExpiresAt: new Date(0) }]) {
    assert.equal(replay.resolveReplayDecision(project, { ...session, ...change }, usage).enabled, false);
  }
  assert.equal(replay.resolveReplayDecision({ ...project, replayEnabled: false }, session, usage).enabled, false);
  assert.equal(replay.resolveReplayDecision({ ...project, replaySampleRate: '0' }, session, usage).enabled, false);
  const sampled = { ...project, replaySampleRate: '0.5' };
  assert.equal(replay.resolveReplayDecision(sampled, session, usage).enabled, replay.resolveReplayDecision(sampled, session, usage).enabled);
});

test('quota checks global first, allows exact capacity and rejects exhausted capacity for new sessions', () => {
  assert.equal(typeof replay.checkReplayQuota, 'function');
  assert.equal(replay.checkReplayQuota(project, usage, 50 * 1048576), null);
  assert.equal(replay.checkReplayQuota(project, usage, 50 * 1048576 + 1), 'project');
  assert.equal(replay.checkReplayQuota(project, { totalBytes: 524288000, capBytes: 524288000 }, 1), 'global');
  assert.equal(replay.resolveReplayDecision(project, session, { totalBytes: 524288000, capBytes: 524288000 }).enabled, false);
});

test('gzip decoding validates rrweb events and bounds inflated output to 8 MiB', async () => {
  assert.equal(typeof replay.decodeReplayEvents, 'function');
  const events = [{ type: 2, timestamp: 1700000000000, data: { node: {} } }];
  const decoded = await replay.decodeReplayEvents(gzipSync(JSON.stringify(events)));
  assert.equal(decoded.events[0].type, 2);
  assert.equal(decoded.rawBytes, Buffer.byteLength(JSON.stringify(events)));
  for (const payload of ['[]', '{}', '[{"type":2,"timestamp":"bad"}]', '[{"type":2,"timestamp":1e100,"data":{}}]']) {
    await assert.rejects(replay.decodeReplayEvents(gzipSync(payload)), { message: 'invalid_events' });
  }
  await assert.rejects(replay.decodeReplayEvents(Buffer.from('not gzip')), { message: 'invalid_events' });
  await assert.rejects(replay.decodeReplayEvents(gzipSync(' '.repeat(8 * 1048576 + 1))), { message: 'invalid_events' });
});

test('manifest uses existing event task offsets, excludes invalid markers and never exposes Blob paths', () => {
  assert.equal(typeof replay.buildManifest, 'function');
  const manifest = replay.buildManifest({ id: session.id, taskStartedAt: new Date(1700000000000) },
    [{ seq: 0, firstTs: new Date(1700000000010), lastTs: new Date(1700000000500), storedBytes: 100, hasFullSnapshot: true, blobPathname: 'private' }],
    [{ type: 'click', hitType: 'hit', screen: 'home', meta: { t: 50 } }, { type: 'abandon', hitType: null, screen: 'end', meta: { t: 100 } }, { type: 'click', meta: { t: 'bad' } }]);
  assert.equal(manifest.markers[0].t, 50);
  assert.equal(manifest.markers[1].type, 'abandon');
  assert.equal(manifest.markers.length, 2);
  assert.equal(manifest.chunks[0].blobPathname, undefined);
});

test('masking cannot disable input/password masking or remove configured selectors', () => {
  const { replayConfigSchema, canUpdateReplayMasking } = loadTs('../lib/projects.ts', {
    '@/lib/db': { db: {} }, '@/db/schema': {}, '@/lib/replay': {},
  });
  assert.ok(replayConfigSchema, 'replay config validator is exported');
  assert.equal(replayConfigSchema.safeParse({ replayMasking: { maskAllInputs: false } }).success, false);
  assert.equal(replayConfigSchema.safeParse({ replayMasking: { maskInputOptions: { password: false } } }).success, false);
  for (const patch of [{ replaySampleRate: 1.1 }, { replayStorageCapMb: 0 }, { replayRetentionDays: -1 }]) {
    assert.equal(replayConfigSchema.safeParse(patch).success, false);
  }
  const old = { maskAllInputs: true, maskTextSelector: '.secret', blockSelector: null };
  assert.equal(canUpdateReplayMasking(old, { maskTextSelector: null }), false);
  assert.equal(canUpdateReplayMasking(old, { blockSelector: '.account' }), true);
});
