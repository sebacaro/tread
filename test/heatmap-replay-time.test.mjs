import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';
const { heatmapReplayTime } = loadTs('../lib/heatmap-replay-time.ts');
const base = Date.parse('2026-12-15T02:03:55.560Z');
const snapshot = { type: 2, timestamp: base + 119, data: { node: { id: 1, childNodes: [{ id: 2, attributes: { id: 'phone', 'data-screen': 'home-orders' } }] } } };
const mutation = (offset, screen) => ({ type: 3, timestamp: base + offset, data: { source: 0, adds: [], removes: [], texts: [], attributes: [{ id: 2, attributes: { 'data-screen': screen } }] } });
const events = [snapshot, mutation(53338, 'home-finanzas'), mutation(55138, 'cp-onboarding'), mutation(56677, 'cp-onboarding-act'), mutation(64440, 'home-finanzas-cuenta'), { type: 5, timestamp: base + 64830, data: { tag: 'end' } }];

test('Cuenta reached only by a mutation is usable despite earlier click offset (four-chunk timing)', () => {
  const target = base + 61291;
  assert.ok(target < events[4].timestamp); // The old seek reconstructs onboarding and rejects Cuenta.
  assert.equal(heatmapReplayTime(events, 'home-finanzas-cuenta', target), base + 64441);
});

test('uses the click state when available and excludes outgoing mutations', () => {
  assert.equal(heatmapReplayTime(events, 'home-orders', base + 11402), base + 11402);
  assert.equal(heatmapReplayTime(events, 'home-finanzas', base + 55138), base + 55138);
  assert.equal(heatmapReplayTime(events, 'home-finanzas', base + 53338), base + 53339);
});

test('does not invent missing screens or search outside the existing minute window', () => {
  assert.equal(heatmapReplayTime(events, 'missing', base + 61291), null);
  assert.equal(heatmapReplayTime(events, 'home-finanzas-cuenta', base), null);
});

test('selects the nearest visit when the screen is revisited', () => {
  const visits = [...events, mutation(66000, 'home-finanzas'), mutation(68000, 'home-finanzas-cuenta'), { type: 5, timestamp: base + 70000, data: {} }];
  assert.equal(heatmapReplayTime(visits, 'home-finanzas-cuenta', base + 69000), base + 69000);
  assert.equal(heatmapReplayTime(visits, 'home-finanzas-cuenta', base + 67001), base + 68001);
});

test('preserves the legacy body fallback for recordings without a phone frame', () => {
  const bodyOnly = [{ ...snapshot, data: { node: { id: 1, childNodes: [] } } }];
  assert.equal(heatmapReplayTime(bodyOnly, 'home', base + 1000), base + 1000);
  assert.equal(heatmapReplayTime([{ ...snapshot, data: { node: { id: 2, attributes: { id: 'phone' } } } }], 'home', base + 1000), base + 1000);
  assert.equal(heatmapReplayTime([], 'home', base), null);
});

test('a removed phone ends its screen interval and a replacement can establish another', () => {
  const removed = { type: 3, timestamp: base + 1000, data: { source: 0, adds: [], attributes: [], texts: [], removes: [{ id: 2, parentId: 1 }] } };
  const replacement = { type: 3, timestamp: base + 2000, data: { source: 0, removes: [], attributes: [], texts: [], adds: [{ node: { id: 3, attributes: { id: 'phone', 'data-screen': 'detail' } } }] } };
  const list = [snapshot, removed, replacement, { type: 5, timestamp: base + 3000, data: {} }];
  assert.equal(heatmapReplayTime(list, 'home-orders', base + 1500), base + 1000);
  assert.equal(heatmapReplayTime(list, 'detail', base + 1500), base + 2001);
});
