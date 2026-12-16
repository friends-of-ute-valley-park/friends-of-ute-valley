import assert from 'node:assert/strict';
import test from 'node:test';
import { createTrailMatcher } from '../src/lib/tour3d/currentTrail.ts';

// Two parallel east-west trails 30 m apart, plus a second Rockrimmon segment that continues the first.
const line = (id, name, difficulty, coords) => ({ id, name, difficulty, points: coords.map(([x, z]) => ({ x, z })) });
const trails = [
  line('r1', 'Rockrimmon', 'easy', [
    [0, 0],
    [200, 0],
  ]),
  line('r2', 'Rockrimmon', 'easy', [
    [200, 0],
    [400, 0],
  ]),
  line('s', 'Sunnyside', 'intermediate', [
    [0, 30],
    [400, 30],
  ]),
];

await test('a precise fix on a trail names that trail', () => {
  const m = createTrailMatcher(trails);
  assert.equal(m.match(100, 3, 8)?.name, 'Rockrimmon');
  assert.equal(m.match(100, 28, 8)?.name, 'Sunnyside');
});

await test('a fix far from every trail is off trail', () => {
  const m = createTrailMatcher(trails);
  assert.equal(m.match(100, 200, 8), null);
});

await test('walking from one segment to the next keeps the same trail', () => {
  const m = createTrailMatcher(trails);
  for (let x = 150; x <= 260; x += 10) assert.equal(m.match(x, 2, 8)?.name, 'Rockrimmon');
});

await test('a fix midway between two trails keeps the current one instead of flickering', () => {
  const m = createTrailMatcher(trails);
  assert.equal(m.match(100, 2, 8)?.name, 'Rockrimmon');
  assert.equal(m.match(100, 16, 8)?.name, 'Rockrimmon');
  assert.equal(m.match(100, 14, 8)?.name, 'Rockrimmon');
  // Clearly onto the other trail now.
  assert.equal(m.match(100, 27, 8)?.name, 'Sunnyside');
});

await test('stepping just past the on-trail radius stays on the trail; walking well away goes off trail', () => {
  const m = createTrailMatcher(trails);
  assert.equal(m.match(100, -2, 8)?.name, 'Rockrimmon');
  assert.equal(m.match(100, -20, 8)?.name, 'Rockrimmon');
  assert.equal(m.match(100, -40, 8), null);
  // Once off, the plain radius applies again.
  assert.equal(m.match(100, -20, 8), null);
});

await test('reset forgets the current trail', () => {
  const m = createTrailMatcher(trails);
  m.match(100, 2, 8);
  m.reset();
  assert.equal(m.match(100, -20, 8), null);
});
