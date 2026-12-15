import * as THREE from 'three';
import { buildHikerFigure } from './living';
import { ACCURACY_OUTLINE_M, type LocateFix } from './locate';

const HIKER_SCALE = 3;
/** Approximate top of the scaled hiker's hat. */
const HIKER_TOP = 7.9 * HIKER_SCALE;
const PIN_GAP = 4;
const PIN_HEIGHT_PX = 46;
const BLUE = '#1a73e8';
const RING_SEGMENTS = 72;
const RING_FILL_RINGS = 6;
const GROUND_LIFT = 1.6;

export interface UserMarkerHandle {
  group: THREE.Group;
  /** Show the marker at a new fix (eases there if already visible). */
  setFix(fix: LocateFix): void;
  hide(): void;
  isVisible(): boolean;
  /** Current eased ground position, for camera follow. */
  getPosition(): THREE.Vector3;
  update(dt: number, elapsed: number, camera: THREE.PerspectiveCamera, viewportHeight: number): void;
}

function createPinTexture(): THREE.CanvasTexture {
  const w = 96;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable');
  const cx = w / 2;
  const r = 38;
  const cy = r + 6;
  const tipY = h - 4;

  ctx.shadowColor = 'rgba(10, 30, 70, 0.35)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 2;
  ctx.beginPath();
  const tangent = Math.asin(r / (tipY - cy));
  ctx.arc(cx, cy, r, Math.PI / 2 + tangent, Math.PI / 2 - tangent);
  ctx.lineTo(cx, tipY);
  ctx.closePath();
  ctx.fillStyle = BLUE;
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.lineWidth = 5;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.4, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createUserMarker(getHeight: (x: number, z: number) => number): UserMarkerHandle {
  const group = new THREE.Group();
  group.name = 'UserLocation';
  group.visible = false;

  const hiker = buildHikerFigure(3);
  hiker.root.scale.setScalar(HIKER_SCALE);
  group.add(hiker.root);

  const pinTexture = createPinTexture();
  const pin = new THREE.Sprite(new THREE.SpriteMaterial({ map: pinTexture, depthTest: false, depthWrite: false, transparent: true, sizeAttenuation: false }));
  pin.center.set(0.5, 0);
  pin.renderOrder = 40;
  // Its bounding sphere is in world units but it is drawn at a fixed pixel size, so culling misjudges it.
  pin.frustumCulled = false;
  group.add(pin);
  const pinAspect = 96 / 128;

  // Accuracy outline: a translucent blue fill with a solid edge, draped over the terrain.
  const fillPositions = new Float32Array((RING_FILL_RINGS * RING_SEGMENTS + 1) * 3);
  const fillIndices: number[] = [];
  for (let s = 0; s < RING_SEGMENTS; s++) {
    const n = (s + 1) % RING_SEGMENTS;
    fillIndices.push(0, 1 + n, 1 + s);
    for (let r = 1; r < RING_FILL_RINGS; r++) {
      const a = 1 + (r - 1) * RING_SEGMENTS + s;
      const b = 1 + (r - 1) * RING_SEGMENTS + n;
      const c = 1 + r * RING_SEGMENTS + s;
      const d = 1 + r * RING_SEGMENTS + n;
      fillIndices.push(a, b, d, a, d, c);
    }
  }
  const fillGeo = new THREE.BufferGeometry();
  fillGeo.setAttribute('position', new THREE.BufferAttribute(fillPositions, 3));
  fillGeo.setIndex(fillIndices);
  const fill = new THREE.Mesh(
    fillGeo,
    new THREE.MeshBasicMaterial({
      color: BLUE,
      transparent: true,
      opacity: 0.14,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
  );
  fill.renderOrder = 8;
  fill.frustumCulled = false;

  // Edge band: two vertices per segment (inner and outer edge).
  const edgePositions = new Float32Array(RING_SEGMENTS * 2 * 3);
  const edgeIndices: number[] = [];
  for (let s = 0; s < RING_SEGMENTS; s++) {
    const n = (s + 1) % RING_SEGMENTS;
    edgeIndices.push(2 * s, 2 * n, 2 * n + 1, 2 * s, 2 * n + 1, 2 * s + 1);
  }
  const edgeGeo = new THREE.BufferGeometry();
  edgeGeo.setAttribute('position', new THREE.BufferAttribute(edgePositions, 3));
  edgeGeo.setIndex(edgeIndices);
  const edge = new THREE.Mesh(
    edgeGeo,
    new THREE.MeshBasicMaterial({
      color: BLUE,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    }),
  );
  edge.renderOrder = 9;
  edge.frustumCulled = false;

  const ring = new THREE.Group();
  ring.add(fill, edge);
  ring.visible = false;
  // The ring is built in world coordinates, so it lives outside the moving group's transform.
  const root = new THREE.Group();
  root.add(group, ring);

  const shown = new THREE.Vector3();
  const before = new THREE.Vector3();
  const goal = new THREE.Vector3();
  let goalAccuracy = 0;
  let shownAccuracy = 0;
  let ringBuiltAt = { x: NaN, z: NaN, r: NaN };
  let heading = 0;
  let goalHeading = 0;
  let walkClock = 0;
  let visible = false;
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function rebuildRing(cx: number, cz: number, radius: number): void {
    fillPositions[0] = cx;
    fillPositions[1] = getHeight(cx, cz) + GROUND_LIFT;
    fillPositions[2] = cz;
    for (let r = 1; r <= RING_FILL_RINGS; r++) {
      const rr = (radius * r) / RING_FILL_RINGS;
      for (let s = 0; s < RING_SEGMENTS; s++) {
        const a = (s / RING_SEGMENTS) * Math.PI * 2;
        const x = cx + Math.cos(a) * rr;
        const z = cz + Math.sin(a) * rr;
        const i = 3 * (1 + (r - 1) * RING_SEGMENTS + s);
        fillPositions[i] = x;
        fillPositions[i + 1] = getHeight(x, z) + GROUND_LIFT;
        fillPositions[i + 2] = z;
      }
    }
    const band = THREE.MathUtils.clamp(radius * 0.035, 1.6, 4);
    for (let s = 0; s < RING_SEGMENTS; s++) {
      const a = (s / RING_SEGMENTS) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      for (let k = 0; k < 2; k++) {
        const rr = radius - band + k * band;
        const x = cx + ca * rr;
        const z = cz + sa * rr;
        const i = 3 * (2 * s + k);
        edgePositions[i] = x;
        edgePositions[i + 1] = getHeight(x, z) + GROUND_LIFT + 0.3;
        edgePositions[i + 2] = z;
      }
    }
    fillGeo.attributes.position.needsUpdate = true;
    edgeGeo.attributes.position.needsUpdate = true;
    ringBuiltAt = { x: cx, z: cz, r: radius };
  }

  return {
    group: root,
    setFix(fix: LocateFix) {
      goal.set(fix.x, getHeight(fix.x, fix.z), fix.z);
      goalAccuracy = fix.accuracy;
      if (fix.heading !== null && (fix.speed === null || fix.speed > 0.4)) {
        const h = THREE.MathUtils.degToRad(fix.heading);
        // World +X is east and -Z is north; the hiker model faces +Z at rotation 0.
        goalHeading = Math.atan2(Math.sin(h), -Math.cos(h));
      } else if (visible) {
        const dx = goal.x - shown.x;
        const dz = goal.z - shown.z;
        if (Math.hypot(dx, dz) > 3) goalHeading = Math.atan2(dx, dz);
      }
      if (!visible) {
        shown.copy(goal);
        shownAccuracy = goalAccuracy;
        heading = goalHeading;
        visible = true;
        group.visible = true;
      }
    },
    hide() {
      visible = false;
      group.visible = false;
      ring.visible = false;
    },
    isVisible: () => visible,
    getPosition: () => shown,
    update(dt, elapsed, camera, viewportHeight) {
      if (!visible) return;
      const damp = 1 - Math.exp(-2.6 * dt);
      before.copy(shown);
      shown.x += (goal.x - shown.x) * damp;
      shown.z += (goal.z - shown.z) * damp;
      shown.y = getHeight(shown.x, shown.z);
      shownAccuracy += (goalAccuracy - shownAccuracy) * damp;
      // Exponential easing never lands exactly, which would leave the ring stuck just above the 50 m cutoff.
      if (Math.abs(goalAccuracy - shownAccuracy) < 0.5) shownAccuracy = goalAccuracy;
      const dh = Math.atan2(Math.sin(goalHeading - heading), Math.cos(goalHeading - heading));
      heading += dh * (1 - Math.exp(-5 * dt));

      // Walk while easing toward a new fix; settle mid-stride to a neutral pose when stopped.
      const stepSpeed = Math.hypot(shown.x - before.x, shown.z - before.z) / Math.max(dt, 1e-3);
      if (stepSpeed > 0.35 || Math.abs(Math.sin(walkClock * 3.5)) > 0.06) walkClock += dt;
      hiker.animate(walkClock);

      group.position.copy(shown);
      group.position.y += 0.2 * HIKER_SCALE;
      hiker.root.rotation.y = heading;

      const bob = reduceMotion ? 0 : Math.sin(elapsed * 2.4) * 1.2;
      pin.position.set(0, HIKER_TOP + PIN_GAP + bob, 0);
      // Constant on-screen size: NDC height = scale * P[1][1], so solve for scale from pixels.
      const p11 = camera.projectionMatrix.elements[5];
      const scaleY = (2 * PIN_HEIGHT_PX) / (p11 * Math.max(1, viewportHeight));
      pin.scale.set(scaleY * pinAspect, scaleY, 1);

      const showRing = shownAccuracy > ACCURACY_OUTLINE_M || goalAccuracy > ACCURACY_OUTLINE_M;
      ring.visible = showRing;
      if (showRing) {
        const moved = Math.hypot(shown.x - ringBuiltAt.x, shown.z - ringBuiltAt.z);
        if (!(moved < 0.5) || !(Math.abs(shownAccuracy - ringBuiltAt.r) < 0.5)) {
          rebuildRing(shown.x, shown.z, shownAccuracy);
        }
      }
    },
  };
}
