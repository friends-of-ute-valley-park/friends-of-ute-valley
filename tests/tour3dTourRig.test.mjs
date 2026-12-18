import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import * as THREE from 'three';
import { decodePackedWorld } from '../src/lib/tour3d/binaryLoader.ts';
import { createTerrainSampler } from '../src/lib/tour3d/projection.ts';

function loadRig() {
  const buf = fs.readFileSync(new URL('../public/data/tour3d-world.bin', import.meta.url));
  const world = decodePackedWorld(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  const sampler = createTerrainSampler(world.elevation, world.landcover, world.osm);
  const ownerDocument = { addEventListener() {}, removeEventListener() {} };
  const fakeEl = {
    style: {},
    clientWidth: 1280,
    clientHeight: 800,
    ownerDocument,
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 800 }),
    setPointerCapture() {},
    hasPointerCapture: () => false,
    releasePointerCapture() {},
    getRootNode: () => ownerDocument,
  };
  globalThis.window ??= { addEventListener() {}, removeEventListener() {} };
  globalThis.document ??= ownerDocument;
  const camera = new THREE.PerspectiveCamera(42, 1280 / 800, 8, 48000);
  return { sampler, fakeEl, camera };
}

await test('tour rail loops smoothly around Tech Center without cusps or reversals', async () => {
  const { sampler, fakeEl, camera } = loadRig();
  const { createTourRig } = await import('../src/lib/tour3d/tourRig.ts');
  const rig = createTourRig(camera, fakeEl, sampler);

  const N = 500;
  const samples = [];
  for (let i = 0; i < N; i++) {
    rig.setProgress(i / N, true);
    samples.push(rig.getSnapshot());
  }

  let minCamDot = 1;
  let maxTargetStep = 0;
  let maxPitchStep = 0;
  let minTechLookDist = Infinity;
  for (let i = 0; i < N; i++) {
    const a = samples[(i + N - 1) % N];
    const b = samples[i];
    const c = samples[(i + 1) % N];
    const v1 = new THREE.Vector3(...b.pos).sub(new THREE.Vector3(...a.pos)).normalize();
    const v2 = new THREE.Vector3(...c.pos).sub(new THREE.Vector3(...b.pos)).normalize();
    minCamDot = Math.min(minCamDot, v1.dot(v2));
    maxTargetStep = Math.max(maxTargetStep, new THREE.Vector3(...b.target).distanceTo(new THREE.Vector3(...a.target)));
    maxPitchStep = Math.max(maxPitchStep, Math.abs(b.polarDeg - a.polarDeg));
    minTechLookDist = Math.min(minTechLookDist, Math.hypot(b.target[0] - 1808, b.target[2] - 906));
  }

  assert.ok(minCamDot > 0.9, `expected smooth camera tangent (dot > 0.9), got ${minCamDot.toFixed(4)}`);
  assert.ok(maxTargetStep < 35, `expected bounded look-target step (< 35m), got ${maxTargetStep.toFixed(1)}m`);
  assert.ok(maxPitchStep < 1, `expected bounded pitch step (< 1deg), got ${maxPitchStep.toFixed(2)}deg`);
  assert.ok(minTechLookDist < 80, `expected rail to sweep across Tech Center (< 80m), got ${minTechLookDist.toFixed(1)}m`);
  rig.dispose();
});

await test('scrubbing off a focused trailhead stop blends smoothly instead of snapping in one frame', async () => {
  const { sampler, fakeEl, camera } = loadRig();
  const { createTourRig } = await import('../src/lib/tour3d/tourRig.ts');
  const rig = createTourRig(camera, fakeEl, sampler);

  const tech = rig.stops.find((s) => s.id === 'techcenter');
  assert.ok(tech, 'expected techcenter stop');

  rig.jumpToStop('techcenter');
  for (let i = 0; i < 300; i++) rig.update(1 / 60, false);
  const atStop = rig.getSnapshot();

  rig.setProgress(tech.t + 0.0001, false);
  rig.update(1 / 60, false);
  const firstFrame = rig.getSnapshot();
  const firstStep = new THREE.Vector3(...firstFrame.pos).distanceTo(new THREE.Vector3(...atStop.pos));

  for (let i = 0; i < 120; i++) rig.update(1 / 60, false);
  const settled = rig.getSnapshot();
  rig.setProgress(tech.t + 0.0001, true);
  const onRail = rig.getSnapshot();
  const totalDist = new THREE.Vector3(...onRail.pos).distanceTo(new THREE.Vector3(...atStop.pos));
  const settledErr = new THREE.Vector3(...settled.pos).distanceTo(new THREE.Vector3(...onRail.pos));

  assert.ok(totalDist > 100, `expected stop frame distinct from rail, got ${totalDist.toFixed(1)}m`);
  assert.ok(firstStep < totalDist * 0.25, `expected gradual first frame step, got ${firstStep.toFixed(1)}m of ${totalDist.toFixed(1)}m`);
  assert.ok(settledErr < 1, `expected camera to settle onto rail, got ${settledErr.toFixed(1)}m error`);
  rig.dispose();
});
