import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const demo = loadTs('../lib/demo.ts');
const roles = loadTs('../lib/roles.ts');

test('guest demo stays off unless an operator enables it, and a viewer cannot edit', () => {
  assert.equal(demo.demoMode({}), false);
  assert.equal(demo.demoMode({ DEMO_MODE: 'true' }), true);
  assert.equal(demo.demoMode({ NEXT_PUBLIC_DEMO_MODE: 'true' }), false);
  assert.equal(demo.demoMode({ DEMO_MODE: 'false', NEXT_PUBLIC_DEMO_MODE: 'true' }), false);
  assert.equal(demo.demoGuestEnabled({ DEMO_MODE: 'true' }), false);
  assert.equal(demo.demoGuestEnabled({ DEMO_MODE: 'true', NEXT_PUBLIC_DEMO_MODE: 'true' }), true);
  assert.equal(demo.isGuestEmail('Guest@Example.com'), true);
  assert.equal(demo.isGuestEmail('owner@example.com'), false);
  assert.equal(roles.canEdit('viewer'), false);
  assert.equal(roles.can('viewer', 'owner'), false);
});

