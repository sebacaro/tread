import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

test('survey completion persists across reopening, isolated by study and ignored for tests', () => {
  const storage = new Map();
  const document = { cookie: '' };
  const { participation } = loadTs('../lib/participation.ts', {}, {
    document, localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
  });
  assert.equal(participation('survey:a', false).completed(), false); // Abandonment writes nothing.
  participation('survey:a', false).complete();
  assert.equal(participation('survey:a', false).completed(), true);
  assert.equal(participation('survey:b', false).completed(), false);
  assert.equal(participation('survey:a', true).completed(), false);
  participation('survey:b', true).complete();
  assert.equal(storage.has('survey:b'), false);
  storage.clear();
  assert.equal(participation('survey:a', false).completed(), true); // Cookie backup.
});

test('blocked storage falls back to cookies and both blocked remain usable', () => {
  const document = { cookie: '' };
  const { participation } = loadTs('../lib/participation.ts', {}, {
    document, localStorage: { getItem() { throw Error(); }, setItem() { throw Error(); } },
  });
  participation('survey:a', false).complete();
  assert.equal(participation('survey:a', false).completed(), true);
  Object.defineProperty(document, 'cookie', { get() { throw Error(); }, set() { throw Error(); } });
  assert.doesNotThrow(() => participation('survey:b', false).complete());
  assert.equal(participation('survey:b', false).completed(), false);
});

test('Runner confirms finish before marking and reopens without any request', async () => {
  const storage = new Map();
  const document = { cookie: '' };
  const globals = {
    document,
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    sessionStorage: { getItem: () => JSON.stringify({ sessionId: 'session', token: 'token' }) },
  };
  const { participation } = loadTs('../lib/participation.ts', {}, globals);
  const phases = [];
  const effects = [];
  let requests = 0;
  const react = {
    useCallback: (fn) => fn, useRef: (value) => ({ current: value }),
    useState: (value) => [value, (next) => phases.push(next)],
    useEffect: (fn) => effects.push(fn),
  };
  const runner = loadTs('../components/research/runner.tsx', {
    react, '@/lib/participation': { participation },
    '@/lib/research/blocks': { answerableBlocks: () => [] },
    '@/lib/research/logic': {}, '@/lib/research/tasks': {},
    '@/lib/research/i18n': { translate: (_, text) => text },
    '@/lib/research/settings': {}, './block-view': {},
    './language': {}, './ui': {},
  }, {
    ...globals,
    fetch: async (url) => {
      requests++;
      if (url.endsWith('/finish')) {
        assert.equal(storage.size, 0);
        return { ok: true, json: async () => ({ outcome: 'completed' }) };
      }
      return { ok: true, json: async () => ({ study: { blocks: [] }, status: 'active', next: null }) };
    },
  });
  runner.Runner({ slug: 'a' });
  effects.forEach((fn) => fn());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(storage.get('research-completed:a'), '1');
  assert.ok(phases.includes('done'));
  effects.length = 0;
  runner.Runner({ slug: 'a' });
  effects.forEach((fn) => fn());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 2);
  assert.ok(phases.includes('already'));
});
