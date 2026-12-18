import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { createTrailPicker } from '../src/lib/tour3d/trailPicker.ts';

const W = 1000;
const H = 800;

function makeCamera(pos, target) {
  const cam = new THREE.PerspectiveCamera(42, W / H, 8, 10000);
  cam.position.set(pos[0], pos[1], pos[2]);
  cam.lookAt(target[0], target[1], target[2]);
  cam.updateMatrixWorld();
  cam.updateProjectionMatrix();
  return cam;
}

function project(cam, x, y, z) {
  const v = new THREE.Vector3(x, y, z).project(cam);
  return {
    x: (v.x + 1) * 0.5 * W,
    y: (1 - v.y) * 0.5 * H,
  };
}

const line = (value, coords, halfWidthM) => ({
  value,
  halfWidthM,
  points: coords.map(([x, y, z]) => ({ x, y, z })),
});

await test('picks a trail under the cursor and returns null on empty terrain', () => {
  const cam = makeCamera([0, 600, 600], [0, 0, 0]);
  const picker = createTrailPicker([
    line('regional', [
      [-300, 2, 0],
      [300, 2, 0],
    ]),
  ]);

  const onTrail = project(cam, 80, 2, 0);
  assert.equal(picker.pick(onTrail.x, onTrail.y, W, H, cam, 12), 'regional');
  // Slightly beside a thin zoomed-out ribbon still matches within tolerance.
  assert.equal(picker.pick(onTrail.x, onTrail.y + 8, W, H, cam, 12), 'regional');
  // Desktop tolerance misses where touch tolerance still hits.
  assert.equal(picker.pick(onTrail.x, onTrail.y + 16, W, H, cam, 12), null);
  assert.equal(picker.pick(onTrail.x, onTrail.y + 16, W, H, cam, 20), 'regional');
  // Well away from any trail misses.
  assert.equal(picker.pick(onTrail.x, onTrail.y + 120, W, H, cam, 20), null);
});

await test('expands hit area to match wide rendered ribbon when zoomed in close', () => {
  const cam = makeCamera([0, 80, 0.01], [0, 0, 0]);
  const picker = createTrailPicker([
    line(
      'triple-treat',
      [
        [-200, 1, 0],
        [200, 1, 0],
      ],
      4.1,
    ),
  ]);

  // At ~79 m distance, 42 deg vertical FOV over 800 px gives ~1042 px focal length -> ~54 px half-width.
  const center = project(cam, 0, 1, 0);
  const edge = project(cam, 0, 1, 3.8);
  const offsetPx = Math.abs(edge.y - center.y);
  assert.ok(offsetPx > 25, `expected projected ribbon edge > 25px, got ${offsetPx}`);
  assert.equal(picker.pick(edge.x, edge.y, W, H, cam, 12), 'triple-treat');
  assert.equal(picker.pick(edge.x, center.y + offsetPx + 20, W, H, cam, 12), null);
});

await test('respects camera.setViewOffset frustum shift', () => {
  const cam = makeCamera([0, 400, 500], [0, 0, 0]);
  cam.setViewOffset(W, H, 0, 90, W, H);
  cam.updateProjectionMatrix();

  const picker = createTrailPicker([
    line('high-arches', [
      [-150, 2, 0],
      [150, 2, 0],
    ]),
  ]);

  const shifted = project(cam, 0, 2, 0);
  assert.equal(picker.pick(shifted.x, shifted.y, W, H, cam, 12), 'high-arches');
  // Unshifted screen center should no longer hit the trail.
  assert.equal(picker.pick(W / 2, H / 2, W, H, cam, 12), null);
});

await test('clips segments crossing behind the near plane without breaking hits', () => {
  const cam = makeCamera([0, 40, 100], [0, 0, -200]);
  const picker = createTrailPicker([
    line('passing', [
      [0, 2, 300],
      [0, 2, -400],
    ]),
  ]);

  const visiblePt = project(cam, 0, 2, -80);
  assert.equal(picker.pick(visiblePt.x, visiblePt.y, W, H, cam, 12), 'passing');

  // Trail wholly behind the camera never matches.
  const behindOnly = createTrailPicker([
    line('behind', [
      [-50, 2, 200],
      [50, 2, 200],
    ]),
  ]);
  assert.equal(behindOnly.pick(W / 2, H / 2, W, H, cam, 50), null);
});

await test('ignores a trail occluded behind a terrain ridge', () => {
  const cam = makeCamera([0, 60, 400], [0, 10, -200]);
  // A 120 m tall east-west ridge at z = 0..40 blocks the low trail at z = -200.
  const ridgeHeight = (_x, z) => (z >= 0 && z <= 40 ? 120 : 0);

  const picker = createTrailPicker(
    [
      line('hidden', [
        [-300, 2, -200],
        [300, 2, -200],
      ]),
    ],
    ridgeHeight,
  );

  const occludedScreen = project(cam, 0, 2, -200);
  assert.equal(picker.pick(occludedScreen.x, occludedScreen.y, W, H, cam, 20), null);

  // Without the ridge, the exact same point is pickable.
  const openPicker = createTrailPicker(
    [
      line('visible', [
        [-300, 2, -200],
        [300, 2, -200],
      ]),
    ],
    () => 0,
  );
  assert.equal(openPicker.pick(occludedScreen.x, occludedScreen.y, W, H, cam, 20), 'visible');
});

await test('prefers the closer foreground ribbon when overlapping in screen space', () => {
  const cam = makeCamera([0, 300, 400], [0, 0, 0]);
  // Put two parallel trails that project right on top of each other from the camera.
  // Ray from (0, 300, 400) to (0, 100, 100) passes through (0, 0, -50).
  const picker = createTrailPicker([
    line('far', [
      [-100, 0, -50],
      [100, 0, -50],
    ]),
    line('near', [
      [-100, 100, 100],
      [100, 100, 100],
    ]),
  ]);

  const pt = project(cam, 0, 100, 100);
  assert.equal(picker.pick(pt.x, pt.y, W, H, cam, 12), 'near');
});

await test('picks the nearer centerline among two close trails on the same ground plane', () => {
  const cam = makeCamera([0, 400, 0.01], [0, 0, 0]);
  const picker = createTrailPicker([
    line('north', [
      [-200, 2, -6],
      [200, 2, -6],
    ]),
    line('south', [
      [-200, 2, 6],
      [200, 2, 6],
    ]),
  ]);

  const nearNorth = project(cam, 0, 2, -4);
  const nearSouth = project(cam, 0, 2, 4);
  assert.equal(picker.pick(nearNorth.x, nearNorth.y, W, H, cam, 12), 'north');
  assert.equal(picker.pick(nearSouth.x, nearSouth.y, W, H, cam, 12), 'south');
});
