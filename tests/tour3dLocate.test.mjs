import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocateController, distanceOutsidePolygons, isWithinParkArea, parseFakeGps } from '../src/lib/tour3d/locate.ts';

// A 1 km square "park", in world meters.
const park = [
  [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000],
  ],
];

await test('points inside the park, or within the 150 m buffer, are supported', () => {
  assert.equal(distanceOutsidePolygons(500, 500, park), 0);
  assert.equal(Math.round(distanceOutsidePolygons(1100, 500, park)), 100);
  assert.equal(isWithinParkArea(1100, 500, park), true); // trailhead lot just outside
  assert.equal(isWithinParkArea(-149, 500, park), true);
  assert.equal(isWithinParkArea(1200, 1200, park), false); // ~283 m off the corner
  assert.equal(isWithinParkArea(5000, 5000, park), false);
});

function harness() {
  const events = { status: [], fixes: [], notices: [] };
  let emit = null;
  let fail = null;
  let watching = 0;
  const timers = [];
  const source = {
    watch(onPosition, onError) {
      watching++;
      emit = onPosition;
      fail = onError;
      return () => {
        watching--;
      };
    },
  };
  const controller = createLocateController({
    source,
    // Treat lat/lon as world x/z directly to keep the test readable.
    toWorld: (lat, lon) => [lat, lon],
    isSupportedArea: (x, z, extraM = 0) => isWithinParkArea(x, z, park, 150 + extraM),
    onStatus: (s) => events.status.push(s),
    onFix: (f) => events.fixes.push(f),
    onNotice: (n) => events.notices.push(n && n.kind),
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length;
    },
    clearTimer: (h) => {
      timers[h - 1] = null;
    },
  });
  const at = (lat, lon, accuracy) => emit({ latitude: lat, longitude: lon, accuracy, heading: null, speed: null });
  return {
    controller,
    events,
    at,
    fail: (code) => fail({ code }),
    fireTimeout: () => timers.forEach((fn) => fn && fn()),
    watching: () => watching,
  };
}

await test('a precise fix in the park starts tracking and shows the hiker', () => {
  const h = harness();
  h.controller.start();
  assert.deepEqual(h.events.status, ['locating']);
  h.at(500, 500, 12);
  assert.equal(h.controller.getStatus(), 'tracking');
  assert.equal(h.events.fixes.length, 1);
  assert.equal(h.events.fixes[0].accuracy, 12);
});

await test('a fix outside the supported area stops with the "not supported" notice', () => {
  const h = harness();
  h.controller.start();
  h.at(4000, 4000, 10);
  assert.equal(h.controller.getStatus(), 'idle');
  assert.equal(h.events.fixes.length, 0);
  assert.equal(h.events.notices.at(-1), 'outside');
  assert.equal(h.watching(), 0);
});

await test('fixes coarser than 150 m are ignored; 50–150 m fixes are shown', () => {
  const h = harness();
  h.controller.start();
  h.at(500, 500, 400);
  assert.equal(h.controller.getStatus(), 'locating');
  h.at(500, 500, 120);
  assert.equal(h.controller.getStatus(), 'tracking');
  assert.equal(h.events.fixes.at(-1).accuracy, 120);
  // A coarse reading while tracking keeps the last good position.
  h.at(900, 900, 800);
  assert.equal(h.events.fixes.length, 1);
});

await test('only coarse fixes until the timeout gives the "too weak" notice', () => {
  const h = harness();
  h.controller.start();
  h.at(500, 500, 900);
  h.fireTimeout();
  assert.equal(h.controller.getStatus(), 'idle');
  assert.equal(h.events.notices.at(-1), 'imprecise');
});

await test('a coarse fix whose whole error circle misses the park says "not supported" right away', () => {
  const h = harness();
  h.controller.start();
  h.at(20000, 20000, 3000); // IP geolocation from across town
  assert.equal(h.controller.getStatus(), 'idle');
  assert.equal(h.events.notices.at(-1), 'outside');
});

await test('a coarse fix that might be in the park keeps waiting', () => {
  const h = harness();
  h.controller.start();
  h.at(1500, 500, 600); // 500 m outside, but ±600 m overlaps the park
  assert.equal(h.controller.getStatus(), 'locating');
});

await test('the first-fix timeout is paused while the tab is hidden', () => {
  const h = harness();
  h.controller.start();
  h.controller.suspend();
  h.fireTimeout(); // the original timer was cleared, so nothing fires
  assert.equal(h.controller.getStatus(), 'locating');
  h.controller.resume();
  assert.equal(h.watching(), 1);
  h.at(500, 500, 10);
  assert.equal(h.controller.getStatus(), 'tracking');
});

await test('permission denied stops with a sticky notice', () => {
  const h = harness();
  h.controller.start();
  h.fail(1);
  assert.equal(h.controller.getStatus(), 'idle');
  assert.equal(h.events.notices.at(-1), 'denied');
  assert.equal(h.watching(), 0);
});

await test('signal loss while tracking keeps tracking', () => {
  const h = harness();
  h.controller.start();
  h.at(500, 500, 10);
  h.fail(2);
  assert.equal(h.controller.getStatus(), 'tracking');
});

await test('suspend and resume re-attach the watch when the tab comes back', () => {
  const h = harness();
  h.controller.start();
  h.at(500, 500, 10);
  h.controller.suspend();
  assert.equal(h.watching(), 0);
  assert.equal(h.controller.getStatus(), 'tracking');
  h.controller.resume();
  assert.equal(h.watching(), 1);
  h.at(510, 505, 10);
  assert.equal(h.events.fixes.length, 2);
});

await test('resume does nothing when Find Me is off', () => {
  const h = harness();
  h.controller.resume();
  assert.equal(h.watching(), 0);
});

await test('no location source shows the unsupported notice', () => {
  const notices = [];
  const c = createLocateController({
    source: null,
    toWorld: (a, b) => [a, b],
    isSupportedArea: () => true,
    onStatus: () => {},
    onFix: () => {},
    onNotice: (n) => notices.push(n && n.kind),
  });
  c.start();
  assert.equal(c.getStatus(), 'idle');
  assert.deepEqual(notices, ['unsupported']);
});

await test('fakeGps parsing', () => {
  assert.equal(parseFakeGps(null), null);
  assert.equal(parseFakeGps('nonsense'), null);
  assert.ok(parseFakeGps('38.92,-104.85'));
  assert.ok(parseFakeGps('denied'));
});
