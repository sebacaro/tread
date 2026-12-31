import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

function limiter(mode = 'timeout') {
  let now = 1000;
  const configurations = [];
  class Remote {
    constructor(config) {
      configurations.push(config);
      this.limit = async () => {
        if (mode === 'error') throw new Error('provider failed');
        return { success: mode !== 'deny', reset: now + 60000, reason: mode === 'timeout' ? 'timeout' : undefined };
      };
    }
  }
  const { Ratelimit } = loadTs('../lib/public-ratelimit.ts', { '@upstash/ratelimit': { Ratelimit: Remote } }, { Date: { now: () => now } });
  return { Ratelimit, configurations, advance: () => { now += 60000; } };
}

for (const mode of ['timeout', 'error', 'deny', 'allow']) test(`all configured limits handle ${mode}`, async () => {
  const { Ratelimit } = limiter(mode);
  Ratelimit.slidingWindow = () => ({});
  const limits = loadTs('../lib/ratelimit.ts', { '@/lib/public-ratelimit': { Ratelimit }, '@upstash/redis': { Redis: class {} } });
  assert.ok(Object.keys(limits).length >= 15);
  for (const [name, limit] of Object.entries(limits)) {
    assert.equal((await limit.limit('key')).success, mode === 'allow', name);
  }
});
