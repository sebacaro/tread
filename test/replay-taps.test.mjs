import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './load-ts.mjs';

const { replayTapPosition, REPLAY_TAP_DURATION } = loadTs('../lib/replay-taps.ts');
test('click and touch coordinates stay in recorded viewport space, including zero and scrolled targets', () => {
  for (const type of [2, 7, 9]) {
    const position = replayTapPosition({ source: 2, type, x: 0, y: 123 });
    assert.equal(position.x, 0);
    assert.equal(position.y, 123);
  }
  for (const data of [{ source: 1, type: 2, x: 1, y: 2 }, { source: 2, type: 5, x: 1, y: 2 },
    { source: 2, type: 2, x: NaN, y: 2 }, { source: 2, type: 2, x: 1 }]) {
    assert.equal(replayTapPosition(data), null);
  }
});
test('tap lifetime stays readable independently of replay speed', () => {
  assert.equal(REPLAY_TAP_DURATION, 700);
});
