import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const schema = loadTs('../db/schema.ts');

function sessionsService() {
  const updates = [];
  const warnings = [];
  let inserted;
  const db = {
    insert: () => ({ values: async (values) => { inserted = values; } }),
    update: () => ({ set: (values) => {
      updates.push(values);
      const query = { where: () => query, returning: async () => [{ id: 'session' }], then: (resolve) => Promise.resolve().then(resolve) };
      return query;
    } }),
  };
  const service = loadTs('../lib/sessions.ts', { '@/lib/db': { db }, '@/db/schema': schema }, {
    console: { warn: (...args) => warnings.push(args) },
  });
  return { service, updates, warnings, get inserted() { return inserted; } };
}

test('startup failures persist with the start event and reach server diagnostics', async () => {
  const s = sessionsService();
  await s.service.insertEvents('project', 'session', [
    { type: 'start', t: 0, replayStatus: 'timeout' }, { type: 'finish', t: 844 },
  ]);
  assert.equal(s.inserted[0].meta.replayStatus, 'timeout');
  assert.equal(s.warnings.length, 1);
  assert.equal(s.updates[0].totalTimeMs, 844, 'recorder preparation must not inflate task duration');
});

test('elapsed task duration accepts zero and bounds untrusted lifecycle times', async () => {
  const s = sessionsService();
  for (const elapsed of [0, 844]) {
    await s.service.finishSession('session', 'project', elapsed);
    assert.equal(typeof s.updates.at(-1).totalTimeMs, 'number');
    assert.equal(s.updates.at(-1).totalTimeMs, elapsed);
  }
  for (const elapsed of [undefined, -1, NaN, Infinity, 2147483648, '100']) {
    await s.service.finishSession('session', 'project', elapsed);
    assert.equal(typeof s.updates.at(-1).totalTimeMs, 'object', 'invalid or legacy times fall back to server timing');
  }
});
