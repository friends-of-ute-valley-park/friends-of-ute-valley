import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { TerrainSampler, WorldPoint2D } from './types';

export type CameraMode = 'tour' | 'free';

export interface TourLandmarkStop {
  id: string;
  label: string;
  t: number;
  target: THREE.Vector3;
}

export interface CameraSnapshot {
  mode: CameraMode;
  pos: [number, number, number];
  target: [number, number, number];
  azimuthDeg: number;
  polarDeg: number;
  distance: number;
  zoom: number;
  progress: number;
}

export interface ZoomLimits {
  canZoomIn: boolean;
  canZoomOut: boolean;
}

export interface TourRig {
  readonly stops: TourLandmarkStop[];
  getMode(): CameraMode;
  setMode(mode: CameraMode): CameraMode;
  toggleMode(): CameraMode;
  isPlaying(): boolean;
  setPlaying(playing: boolean): void;
  togglePlaying(): boolean;
  getProgress(): number;
  setProgress(t: number, immediate?: boolean): void;
  jumpToStop(stopId: string): void;
  adjustZoom(delta: number): void;
  getZoom(): number;
  getZoomLimits(): ZoomLimits;
  resetNorth(): void;
  getAzimuthDeg(): number;
  setFreeView(tx: number, tz: number, dx: number, dy: number, dz: number): void;
  /** Switch to Free Roam and fly to a close view of a ground point, keeping the current compass heading. */
  flyToPoint(x: number, z: number): void;
  /** While following, keep the view centered on this ground point as it moves. */
  setFollowTarget(x: number, z: number): void;
  clearFollowTarget(): void;
  isFollowing(): boolean;
  getSnapshot(): CameraSnapshot;
  update(dt: number, allowAutoAdvance: boolean): void;
  dispose(): void;
}

const TOUR_MIN_ZOOM = 0.18;
const TOUR_MAX_ZOOM = 1.55;

function resampleClosedPolygon(poly: WorldPoint2D[], count: number): WorldPoint2D[] {
  if (poly.length < 3) return poly;
  const pts = [...poly];
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1) {
    pts.push(first);
  }

  const cumLen: number[] = [0];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    cumLen.push(total);
  }
  if (total < 10) return poly;

  const out: WorldPoint2D[] = [];
  for (let i = 0; i < count; i++) {
    const targetDist = (i / count) * total;
    let seg = 0;
    while (seg < cumLen.length - 2 && cumLen[seg + 1] < targetDist) seg++;
    const segLen = Math.max(1e-5, cumLen[seg + 1] - cumLen[seg]);
    const f = (targetDist - cumLen[seg]) / segLen;
    out.push([pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * f, pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * f]);
  }
  return out;
}

function smoothClosedLoop(pts: WorldPoint2D[], iterations: number): WorldPoint2D[] {
  let curr = pts;
  for (let it = 0; it < iterations; it++) {
    const next: WorldPoint2D[] = [];
    const n = curr.length;
    for (let i = 0; i < n; i++) {
      const prev = curr[(i - 1 + n) % n];
      const cur = curr[i];
      const nxt = curr[(i + 1) % n];
      next.push([prev[0] * 0.25 + cur[0] * 0.5 + nxt[0] * 0.25, prev[1] * 0.25 + cur[1] * 0.5 + nxt[1] * 0.25]);
    }
    curr = next;
  }
  return curr;
}

function smoothClosedVec3(pts: THREE.Vector3[], iterations: number): THREE.Vector3[] {
  let curr: THREE.Vector3[] = [];
  for (const p of pts) curr.push(p.clone());
  for (let it = 0; it < iterations; it++) {
    const n = curr.length;
    const next: THREE.Vector3[] = [];
    for (let i = 0; i < n; i++) {
      const prev = curr[(i - 1 + n) % n];
      const cur = curr[i];
      const nxt = curr[(i + 1) % n];
      next.push(new THREE.Vector3(prev.x * 0.25 + cur.x * 0.5 + nxt.x * 0.25, prev.y * 0.25 + cur.y * 0.5 + nxt.y * 0.25, prev.z * 0.25 + cur.z * 0.5 + nxt.z * 0.25));
    }
    curr = next;
  }
  return curr;
}

function signedArea(pts: WorldPoint2D[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  }
  return a * 0.5;
}

export function createTourRig(camera: THREE.PerspectiveCamera, domElement: HTMLElement, sampler: TerrainSampler): TourRig {
  const rawOutline = sampler.getParkOutline();
  const sampleCount = 48;
  let loop2D = smoothClosedLoop(resampleClosedPolygon(rawOutline, sampleCount), 5);

  if (signedArea(loop2D) > 0) {
    loop2D = [...loop2D].reverse();
  }

  let cx = 0;
  let cz = 0;
  for (const [x, z] of loop2D) {
    cx += x;
    cz += z;
  }
  cx /= loop2D.length;
  cz /= loop2D.length;

  let camPts: THREE.Vector3[] = [];
  let lookPts: THREE.Vector3[] = [];

  for (let i = 0; i < loop2D.length; i++) {
    const [px, pz] = loop2D[i];
    const [prevX, prevZ] = loop2D[(i - 1 + loop2D.length) % loop2D.length];
    const [nextX, nextZ] = loop2D[(i + 1) % loop2D.length];

    const dx = px - cx;
    const dz = pz - cz;
    const dist = Math.max(100, Math.hypot(dx, dz));
    const rx = dx / dist;
    const rz = dz / dist;

    const tx = nextX - prevX;
    const tz = nextZ - prevZ;
    const tLen = Math.max(1, Math.hypot(tx, tz));
    const nx = -tz / tLen;
    const nz = tx / tLen;

    const nDotR = nx * rx + nz * rz;
    const normalBlend = 0.15 + 0.35 * THREE.MathUtils.smoothstep(nDotR, -0.3, 0.5);
    let ux = rx * (1 - normalBlend) + nx * normalBlend;
    let uz = rz * (1 - normalBlend) + nz * normalBlend;
    const uLen = Math.max(1e-4, Math.hypot(ux, uz));
    ux /= uLen;
    uz /= uLen;

    // Extra breathing room around Tech Center peninsula (SE) and Vindicator/Centennial (NW)
    const techRoom = Math.max(0, Math.min(1, (px - 950) / 650)) * Math.max(0, Math.min(1, (pz - 80) / 650));
    const nwRoom = Math.max(0, Math.min(1, (-px - 520) / 720)) * Math.max(0, Math.min(1, (-pz - 520) / 700));
    const radialOffset = 620 + techRoom * 420 + nwRoom * 390;
    const heightOffset = 475 - techRoom * 90 + nwRoom * 140;

    const railX = px + ux * radialOffset;
    const railZ = pz + uz * radialOffset;
    const groundY = Math.max(sampler.getHeight(railX, railZ), sampler.getHeight(px, pz));
    const railY = groundY + heightOffset;
    camPts.push(new THREE.Vector3(railX, railY, railZ));

    // Keep look target closer to the outer trailhead edge so boundary trailheads stay cleanly above the bottom HUD!
    const edgeWeight = 0.66 + techRoom * 0.3 + nwRoom * 0.14;
    const lookX = px * edgeWeight + cx * (1 - edgeWeight);
    const lookZ = pz * edgeWeight + cz * (1 - edgeWeight);
    const lookY = sampler.getHeight(lookX, lookZ) + 24 + techRoom * 22;
    lookPts.push(new THREE.Vector3(lookX, lookY, lookZ));
  }

  camPts = smoothClosedVec3(camPts, 6);
  lookPts = smoothClosedVec3(lookPts, 10);

  // Restore full SE peninsula reach around Tech Center Trailhead (1808, 906) after Laplacian smoothing.
  // Anchor on the control point nearest the SE apex and translate neighbors with a Gaussian offset
  // (instead of lerping toward one point) so control-point spacing stays even with no cusp or hitch.
  const seCamGoal = new THREE.Vector3(2310, sampler.getHeight(2310, 1480) + 520, 1480);
  const seLookGoal = new THREE.Vector3(1750, sampler.getHeight(1750, 885) + 34, 885);
  let seApexIdx = 0;
  let seMinDist = Infinity;
  for (let i = 0; i < camPts.length; i++) {
    const d = Math.hypot(camPts[i].x - seCamGoal.x, camPts[i].z - seCamGoal.z);
    if (d < seMinDist) {
      seMinDist = d;
      seApexIdx = i;
    }
  }
  const seCamDelta = seCamGoal.clone().sub(camPts[seApexIdx]);
  const seLookDelta = seLookGoal.clone().sub(lookPts[seApexIdx]);
  const nPts = camPts.length;
  for (let i = 0; i < nPts; i++) {
    const rawDiff = Math.abs(i - seApexIdx);
    const circDist = Math.min(rawDiff, nPts - rawDiff);
    const w = Math.exp(-((circDist / 4.0) ** 2));
    camPts[i].addScaledVector(seCamDelta, w);
    lookPts[i].addScaledVector(seLookDelta, w);
  }

  const heroPos = new THREE.Vector2(920, -680);
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < camPts.length; i++) {
    const d = Math.hypot(camPts[i].x - heroPos.x, camPts[i].z - heroPos.y);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }

  const orderedCamPts = [...camPts.slice(bestIdx), ...camPts.slice(0, bestIdx)];
  const orderedLookPts = [...lookPts.slice(bestIdx), ...lookPts.slice(0, bestIdx)];

  const camCurve = new THREE.CatmullRomCurve3(orderedCamPts, true, 'centripetal', 0.5);
  const lookCurve = new THREE.CatmullRomCurve3(orderedLookPts, true, 'centripetal', 0.5);
  const camCurveLength = camCurve.getLength();

  const introCamPos = new THREE.Vector3(1020, sampler.getHeight(1020, -760) + 390, -760);
  const introLookPos = new THREE.Vector3(-460, sampler.getHeight(-460, 15) + 125, 15);

  function findClosestT(wx: number, wz: number): number {
    let bestT = 0;
    let minD = Infinity;
    const steps = 180;
    const tmp = new THREE.Vector3();
    for (let i = 0; i < steps; i++) {
      const t = i / steps;
      camCurve.getPointAt(t, tmp);
      const d = Math.hypot(tmp.x - wx, tmp.z - wz);
      if (d < minD) {
        minD = d;
        bestT = t;
      }
    }
    return bestT;
  }

  const landmarkDefs: Array<{
    id: string;
    label: string;
    focus: [number, number];
    outDir: [number, number];
  }> = [
    { id: 'vindicator', label: 'Vindicator', focus: [-815, -922], outDir: [-0.62, -0.78] },
    { id: 'pinon', label: 'Piñon Valley', focus: [-923, 590], outDir: [-0.82, 0.57] },
    { id: 'popes', label: 'Popes Valley', focus: [-170, 636], outDir: [-0.08, 0.99] },
    { id: 'techcenter', label: 'Tech Center', focus: [1808, 906], outDir: [0.68, 0.73] },
    { id: 'rockrimmon', label: 'South Rockrimmon', focus: [938, 211], outDir: [0.88, 0.47] },
  ];

  const stopMeta = new Map<string, { focus: THREE.Vector3; outDir: [number, number] }>();
  const stops: TourLandmarkStop[] = [];
  for (const def of landmarkDefs) {
    const [fx, fz] = def.focus;
    const [ox, oz] = def.outDir;
    const target = new THREE.Vector3(fx, sampler.getHeight(fx, fz) + 28, fz);
    stopMeta.set(def.id, { focus: target, outDir: def.outDir });
    stops.push({
      id: def.id,
      label: def.label,
      t: findClosestT(fx + ox * 580, fz + oz * 580),
      target,
    });
  }

  // Desktop OrbitControls (touch navigation is handled by our native Apple/Google Maps multi-touch controller below!)
  const orbit = new OrbitControls(camera, domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  orbit.enablePan = true;
  orbit.panSpeed = 1.35;
  orbit.rotateSpeed = 0.75;
  orbit.zoomSpeed = 1.0;
  orbit.screenSpacePanning = false;
  orbit.minDistance = 85;
  orbit.maxDistance = 3600;
  orbit.maxPolarAngle = Math.PI * 0.465;
  orbit.minPolarAngle = 0.14;
  orbit.mouseButtons = {
    LEFT: THREE.MOUSE.PAN,
    MIDDLE: THREE.MOUSE.DOLLY,
    RIGHT: THREE.MOUSE.ROTATE,
  };
  orbit.touches = {
    ONE: null,
    TWO: null,
  };
  orbit.enabled = false;

  const heldKeys = new Set<string>();
  const panForward = new THREE.Vector3();
  const panRight = new THREE.Vector3();
  const panDelta = new THREE.Vector3();
  const spherical = new THREE.Spherical();
  const orbitOffset = new THREE.Vector3();

  // Reusable raycaster for 1:1 ground-locked mobile touch panning
  const touchRay = new THREE.Raycaster();
  const touchNdc = new THREE.Vector2();
  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hitA = new THREE.Vector3();
  const hitB = new THREE.Vector3();

  function panGroundBy(rightMeters: number, forwardMeters: number): void {
    camera.getWorldDirection(panForward);
    panForward.y = 0;
    if (panForward.lengthSq() < 1e-6) panForward.set(0, 0, -1);
    panForward.normalize();
    panRight.crossVectors(panForward, camera.up).normalize();
    panDelta.set(0, 0, 0).addScaledVector(panRight, rightMeters).addScaledVector(panForward, forwardMeters);
    camera.position.add(panDelta);
    orbit.target.add(panDelta);
  }

  function intersectGroundAtScreen(clientX: number, clientY: number, planeY: number, out: THREE.Vector3): boolean {
    const rect = domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    touchNdc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    touchNdc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    touchRay.setFromCamera(touchNdc, camera);
    // Avoid shallow grazing intersections near the horizon that would send pan to infinity
    if (touchRay.ray.direction.y > -0.14) return false;
    groundPlane.constant = -planeY;
    return touchRay.ray.intersectPlane(groundPlane, out) !== null;
  }

  function clampFreeRoamBounds(): void {
    orbit.target.x = THREE.MathUtils.clamp(orbit.target.x, -2200, 2300);
    orbit.target.z = THREE.MathUtils.clamp(orbit.target.z, -2100, 1900);
    const targetGround = sampler.getHeight(orbit.target.x, orbit.target.z);
    orbit.target.y = THREE.MathUtils.clamp(orbit.target.y, targetGround - 10, targetGround + 260);
    const camGround = sampler.getHeight(camera.position.x, camera.position.z);
    if (camera.position.y < camGround + 22) {
      camera.position.y = camGround + 22;
    }
  }

  const isPortraitPhone = (): boolean => camera.aspect < 0.85;
  const defaultTourZoom = isPortraitPhone() ? 0.74 : 1.0;

  let mode: CameraMode = 'tour';
  let playing = true;
  let targetProgress = 0;
  let currentProgress = 0;
  let targetZoom = defaultTourZoom;
  let currentZoom = defaultTourZoom;
  let targetPitch = 0.0;
  let currentPitch = 0.0;
  let userScrubCooldown = 0;
  let activeStopFocusId: string | null = null;
  let lastStopFocusId: string | null = null;
  let stopFocusBlend = 0;
  let introHoldRemaining = 1.6;
  let introBlend = 1.0;
  let freeFlyGoal: { cam: THREE.Vector3; target: THREE.Vector3 } | null = null;
  let freeOrbitGoal: { azimuth: number; polar: number; radius: number } | null = null;
  let followTarget: THREE.Vector3 | null = null;

  /** The user moved the map themselves, which ends following. */
  function userPanned(): void {
    followTarget = null;
  }

  // Desktop mouse drag state (Tour Mode)
  let mouseDragging = false;
  let freePanPress: { x: number; y: number } | null = null;
  let lastMouseX = 0;
  let lastMouseY = 0;

  // Native multi-touch state (both Free Roam & Tour Mode!)
  let touchCount = 0;
  let prevT0X = 0;
  let prevT0Y = 0;
  let prevPinchDist = 0;
  let prevTwistAngle = 0;
  let prevMidX = 0;
  let prevMidY = 0;
  let cumTwistRad = 0;
  let twistUnlocked = false;
  let cumTiltPx = 0;
  let tiltUnlocked = false;
  let touchMovedPx = 0;

  // Smooth inertia velocity (world meters / sec) for 1-finger Free Roam flick panning
  let panVelX = 0;
  let panVelZ = 0;
  let lastTouchMoveTime = 0;

  const wrap01 = (v: number): number => ((v % 1) + 1) % 1;

  function shortestWrappedDelta(from: number, to: number): number {
    let diff = wrap01(to) - wrap01(from);
    if (diff > 0.5) diff -= 1;
    if (diff < -0.5) diff += 1;
    return diff;
  }

  function applyTouchDeltaPan(prevX: number, prevY: number, currX: number, currY: number, dtSec: number): void {
    userPanned();
    const planeY = orbit.target.y;
    let dxWorld = 0;
    let dzWorld = 0;

    if (intersectGroundAtScreen(prevX, prevY, planeY, hitA) && intersectGroundAtScreen(currX, currY, planeY, hitB)) {
      dxWorld = hitA.x - hitB.x;
      dzWorld = hitA.z - hitB.z;
      const stepLen = Math.hypot(dxWorld, dzWorld);
      const maxStep = Math.max(120, camera.position.distanceTo(orbit.target) * 0.45);
      if (stepLen > maxStep) {
        const s = maxStep / stepLen;
        dxWorld *= s;
        dzWorld *= s;
      }
      camera.position.x += dxWorld;
      camera.position.z += dzWorld;
      orbit.target.x += dxWorld;
      orbit.target.z += dzWorld;
    } else {
      // Fallback when looking very close to the horizon: smooth pixel-proportional horizontal pan
      const rect = domElement.getBoundingClientRect();
      const dist = camera.position.distanceTo(orbit.target);
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const worldPerPx = (2 * dist * Math.tan(fovRad * 0.5)) / Math.max(1, rect.height);
      const dpx = currX - prevX;
      const dpy = currY - prevY;
      camera.getWorldDirection(panForward);
      panForward.y = 0;
      if (panForward.lengthSq() < 1e-6) panForward.set(0, 0, -1);
      panForward.normalize();
      panRight.crossVectors(panForward, camera.up).normalize();
      dxWorld = -panRight.x * dpx * worldPerPx + panForward.x * dpy * worldPerPx;
      dzWorld = -panRight.z * dpx * worldPerPx + panForward.z * dpy * worldPerPx;
      camera.position.x += dxWorld;
      camera.position.z += dzWorld;
      orbit.target.x += dxWorld;
      orbit.target.z += dzWorld;
    }

    if (dtSec > 0.002 && dtSec < 0.12) {
      const instVX = dxWorld / dtSec;
      const instVZ = dzWorld / dtSec;
      panVelX = panVelX * 0.45 + instVX * 0.55;
      panVelZ = panVelZ * 0.45 + instVZ * 0.55;
    }
    clampFreeRoamBounds();
  }

  interface TouchPairMetrics {
    dist: number;
    angle: number;
    midX: number;
    midY: number;
  }

  function readTouchPair(touches: TouchList): TouchPairMetrics {
    const t0 = touches[0];
    const t1 = touches[1];
    const dx = t1.clientX - t0.clientX;
    const dy = t1.clientY - t0.clientY;
    return {
      dist: Math.max(12, Math.hypot(dx, dy)),
      angle: Math.atan2(dy, dx),
      midX: (t0.clientX + t1.clientX) * 0.5,
      midY: (t0.clientY + t1.clientY) * 0.5,
    };
  }

  const onTouchStart = (e: TouchEvent): void => {
    if (e.touches.length === 0) return;
    freeFlyGoal = null;
    freeOrbitGoal = null;
    panVelX = 0;
    panVelZ = 0;
    touchCount = e.touches.length;
    lastTouchMoveTime = performance.now();

    if (e.touches.length === 1) {
      prevT0X = e.touches[0].clientX;
      prevT0Y = e.touches[0].clientY;
      touchMovedPx = 0;
    } else if (e.touches.length >= 2) {
      e.preventDefault();
      const pair = readTouchPair(e.touches);
      prevPinchDist = pair.dist;
      prevTwistAngle = pair.angle;
      prevMidX = pair.midX;
      prevMidY = pair.midY;
      cumTwistRad = 0;
      twistUnlocked = false;
      cumTiltPx = 0;
      tiltUnlocked = false;
      activeStopFocusId = null;
      introHoldRemaining = 0;
    }
  };

  const onTouchMove = (e: TouchEvent): void => {
    if (e.touches.length === 0) return;
    e.preventDefault();
    const now = performance.now();
    const dtSec = Math.max(0.004, (now - lastTouchMoveTime) / 1000);
    lastTouchMoveTime = now;

    if (e.touches.length === 1 && touchCount === 1) {
      const cxTouch = e.touches[0].clientX;
      const cyTouch = e.touches[0].clientY;
      const dx = cxTouch - prevT0X;
      const dy = cyTouch - prevT0Y;
      touchMovedPx += Math.hypot(dx, dy);

      if (mode === 'free') {
        if (touchMovedPx >= 4) {
          applyTouchDeltaPan(prevT0X, prevT0Y, cxTouch, cyTouch, dtSec);
        }
      } else {
        if (touchMovedPx >= 4) {
          activeStopFocusId = null;
          introHoldRemaining = 0;
          targetProgress = wrap01(targetProgress - dx * 0.00075);
          targetPitch = Math.max(-0.22, Math.min(0.48, targetPitch + dy * 0.0024));
          userScrubCooldown = 2.6;
        }
      }
      prevT0X = cxTouch;
      prevT0Y = cyTouch;
      return;
    }

    if (e.touches.length >= 2) {
      const pair = readTouchPair(e.touches);
      if (touchCount < 2) {
        touchCount = e.touches.length;
        prevPinchDist = pair.dist;
        prevTwistAngle = pair.angle;
        prevMidX = pair.midX;
        prevMidY = pair.midY;
        return;
      }

      const pinchRatio = THREE.MathUtils.clamp(prevPinchDist / pair.dist, 0.72, 1.38);

      if (mode === 'tour') {
        // Native 2-finger pinch-to-zoom in Tour Mode!
        activeStopFocusId = null;
        introHoldRemaining = 0;
        targetZoom = THREE.MathUtils.clamp(targetZoom * pinchRatio, TOUR_MIN_ZOOM, TOUR_MAX_ZOOM);
        userScrubCooldown = 2.2;
      } else {
        // Native Apple/Google Maps 3D Free Roam:
        // 1. Pinch -> zoom smoothly
        // 2. Twist two fingers -> direct 1:1 yaw rotation!
        // 3. Drag both fingers vertically -> smooth pitch / tilt!
        const dAngle = Math.atan2(Math.sin(pair.angle - prevTwistAngle), Math.cos(pair.angle - prevTwistAngle));
        const dMidX = pair.midX - prevMidX;
        const dMidY = pair.midY - prevMidY;

        cumTwistRad += Math.abs(dAngle);
        if (cumTwistRad > 0.055) twistUnlocked = true;

        cumTiltPx += Math.abs(dMidY);
        if (cumTiltPx > 8) tiltUnlocked = true;

        orbitOffset.subVectors(camera.position, orbit.target);
        spherical.setFromVector3(orbitOffset);

        // Pinch zoom
        spherical.radius = THREE.MathUtils.clamp(spherical.radius * pinchRatio, orbit.minDistance, orbit.maxDistance);

        // Two-finger twist yaw rotation (direct 1:1 with natural finger twist direction!)
        if (twistUnlocked) {
          spherical.theta += dAngle * 1.1;
        }

        // Two-finger vertical tilt (slide up = lower horizon vista toward Pikes Peak; slide down = steeper top-down map)
        if (tiltUnlocked && Math.abs(dMidY) > Math.abs(dMidX) * 0.45) {
          spherical.phi = THREE.MathUtils.clamp(spherical.phi - dMidY * 0.0048, orbit.minPolarAngle, orbit.maxPolarAngle);
        }

        orbitOffset.setFromSpherical(spherical);
        camera.position.copy(orbit.target).add(orbitOffset);

        // Keep slight midpoint translation natural if user drags both fingers sideways while zooming
        // Skipped while following: pinch/tilt drift is incidental and must not end follow.
        if (!twistUnlocked && !followTarget && Math.abs(dMidX) > 1.5) {
          applyTouchDeltaPan(prevMidX, prevMidY, pair.midX, prevMidY, 0);
        }

        clampFreeRoamBounds();
        camera.lookAt(orbit.target);
      }

      prevPinchDist = pair.dist;
      prevTwistAngle = pair.angle;
      prevMidX = pair.midX;
      prevMidY = pair.midY;
    }
  };

  const onTouchEnd = (e: TouchEvent): void => {
    const remaining = e.touches.length;
    if (remaining === 0) {
      // Only keep inertia if the user actually flick-panned with 1 finger (not after a 2-finger gesture)
      if (touchCount !== 1 || performance.now() - lastTouchMoveTime > 90) {
        panVelX = 0;
        panVelZ = 0;
      }
      touchCount = 0;
    } else if (remaining === 1) {
      // Clean handoff from 2-finger gesture down to 1 finger (zero jump!)
      touchCount = 1;
      prevT0X = e.touches[0].clientX;
      prevT0Y = e.touches[0].clientY;
      touchMovedPx = 0;
      panVelX = 0;
      panVelZ = 0;
    } else {
      touchCount = remaining;
      const pair = readTouchPair(e.touches);
      prevPinchDist = pair.dist;
      prevTwistAngle = pair.angle;
      prevMidX = pair.midX;
      prevMidY = pair.midY;
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    if (mode === 'free') {
      // Left-drag pans (with a modifier it rotates); a plain click should not end following.
      freePanPress = e.button === 0 && !(e.shiftKey || e.ctrlKey || e.metaKey) ? { x: e.clientX, y: e.clientY } : null;
      freeFlyGoal = null;
      freeOrbitGoal = null;
      panVelX = 0;
      panVelZ = 0;
      return;
    }
    if (e.button !== 0) return;
    mouseDragging = true;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
    domElement.setPointerCapture(e.pointerId);
    domElement.style.cursor = 'grabbing';
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType !== 'touch' && mode === 'free' && freePanPress && (e.buttons & 1) !== 0) {
      if (Math.hypot(e.clientX - freePanPress.x, e.clientY - freePanPress.y) > 4) {
        freePanPress = null;
        userPanned();
      }
      return;
    }
    if (e.pointerType === 'touch' || mode === 'free' || !mouseDragging) return;
    const dx = e.clientX - lastMouseX;
    const dy = e.clientY - lastMouseY;
    if (Math.hypot(dx, dy) > 2) {
      activeStopFocusId = null;
      introHoldRemaining = 0;
    }
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;

    targetProgress = wrap01(targetProgress - dx * 0.00055);
    targetPitch = Math.max(-0.22, Math.min(0.48, targetPitch + dy * 0.0022));
    userScrubCooldown = 2.6;
  };

  const onPointerUp = (e: PointerEvent): void => {
    freePanPress = null;
    if (e.pointerType === 'touch' || !mouseDragging) return;
    mouseDragging = false;
    if (domElement.hasPointerCapture(e.pointerId)) {
      domElement.releasePointerCapture(e.pointerId);
    }
    domElement.style.cursor = 'grab';
  };

  const onWheel = (e: WheelEvent): void => {
    if (mode === 'free') {
      freeFlyGoal = null;
      freeOrbitGoal = null;
      panVelX = 0;
      panVelZ = 0;
      if (!e.ctrlKey && Math.abs(e.deltaX) > 1.5) {
        userPanned();
        e.preventDefault();
        e.stopImmediatePropagation();
        const dist = camera.position.distanceTo(orbit.target);
        const factor = Math.max(0.45, dist * 0.0014);
        panGroundBy(e.deltaX * factor, -e.deltaY * factor);
      }
      return;
    }
    e.preventDefault();
    const step = e.deltaY * 0.0009;
    targetZoom = Math.max(TOUR_MIN_ZOOM, Math.min(TOUR_MAX_ZOOM, targetZoom + step));
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    heldKeys.add(e.key.toLowerCase());
    if (mode === 'free') {
      if (e.key === '+' || e.key === '=') adjustZoom(-0.18);
      else if (e.key === '-' || e.key === '_') adjustZoom(0.18);
      return;
    }
    if (e.key === 'ArrowRight') {
      targetProgress = wrap01(targetProgress + 0.015);
      userScrubCooldown = 2.0;
    } else if (e.key === 'ArrowLeft') {
      targetProgress = wrap01(targetProgress - 0.015);
      userScrubCooldown = 2.0;
    } else if (e.key === 'ArrowUp') {
      targetPitch = Math.min(0.48, targetPitch + 0.06);
    } else if (e.key === 'ArrowDown') {
      targetPitch = Math.max(-0.22, targetPitch - 0.06);
    } else if (e.key === '+' || e.key === '=') {
      targetZoom = Math.max(TOUR_MIN_ZOOM, targetZoom - 0.12);
    } else if (e.key === '-' || e.key === '_') {
      targetZoom = Math.min(TOUR_MAX_ZOOM, targetZoom + 0.12);
    } else if (e.key === ' ') {
      e.preventDefault();
      playing = !playing;
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    heldKeys.delete(e.key.toLowerCase());
  };

  domElement.style.cursor = 'grab';
  domElement.addEventListener('touchstart', onTouchStart, { passive: false });
  domElement.addEventListener('touchmove', onTouchMove, { passive: false });
  domElement.addEventListener('touchend', onTouchEnd, { passive: true });
  domElement.addEventListener('touchcancel', onTouchEnd, { passive: true });
  domElement.addEventListener('pointerdown', onPointerDown, true);
  domElement.addEventListener('pointermove', onPointerMove);
  domElement.addEventListener('pointerup', onPointerUp);
  domElement.addEventListener('pointercancel', onPointerUp);
  domElement.addEventListener('wheel', onWheel, { passive: false, capture: true });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);

  const railPos = new THREE.Vector3();
  const lookPos = new THREE.Vector3();
  const offsetVec = new THREE.Vector3();
  const finalCamPos = new THREE.Vector3();
  const stopCamPos = new THREE.Vector3();
  const stopLookPos = new THREE.Vector3();
  const portraitIntroCam = new THREE.Vector3();

  function computeStopFrame(stopId: string, zoom: number, pitch: number, outCam: THREE.Vector3, outLook: THREE.Vector3): boolean {
    const meta = stopMeta.get(stopId);
    if (!meta) return false;
    const { focus, outDir } = meta;
    const [ox, oz] = outDir;
    const portrait = camera.aspect < 0.85;
    const dist = (portrait ? 620 : 580) * zoom;
    const height = ((portrait ? 350 : 320) + pitch * 360) * zoom;
    // On portrait mobile, aim slightly inward behind the trailhead + frustum viewOffset lifts the medallion & lot cleanly above .hud-bottom!
    const safeOffset = portrait ? -25 : 10;
    outLook.set(focus.x + ox * safeOffset, focus.y + 18, focus.z + oz * safeOffset);
    const cxPos = focus.x + ox * dist;
    const czPos = focus.z + oz * dist;
    outCam.set(cxPos, Math.max(sampler.getHeight(cxPos, czPos) + 75, focus.y + Math.max(120, height)), czPos);
    return true;
  }

  function computeRailFrame(t: number, zoom: number, pitch: number, outCam: THREE.Vector3, outLook: THREE.Vector3): void {
    const wt = wrap01(t);
    const u = camCurve.getUtoTmapping(wt, wt * camCurveLength);
    camCurve.getPoint(u, railPos);
    lookCurve.getPoint(u, outLook);

    // Keep mobile tour closer so trail badges, trailheads, and park details stay crisp and readable by default
    const portraitBoost = camera.aspect < 0.85 ? 1.04 : 1.0;
    offsetVec.subVectors(railPos, outLook);
    const rawHoriz = Math.hypot(offsetVec.x, offsetVec.z);
    const baseHoriz = Math.max(780, rawHoriz);
    const baseHeight = Math.max(185, Math.min(offsetVec.y, baseHoriz * 0.68));

    const zoomHoriz = baseHoriz * zoom * portraitBoost;
    const zoomHeight = baseHeight * (0.38 + 0.62 * zoom * portraitBoost) + pitch * 540 * zoom;
    const horizScale = zoomHoriz / Math.max(1, rawHoriz);

    const cxPos = outLook.x + offsetVec.x * horizScale;
    const czPos = outLook.z + offsetVec.z * horizScale;
    outCam.set(cxPos, Math.max(sampler.getHeight(cxPos, czPos) + 55, outLook.y + Math.max(70, zoomHeight)), czPos);
  }

  const portraitIntroOffset = new THREE.Vector3(240, 110, -140);
  const zoomLimitsOut: ZoomLimits = { canZoomIn: true, canZoomOut: true };

  function applyTourCameraTransform(): void {
    if (introBlend >= 0.999) {
      const portrait = camera.aspect < 0.85;
      if (portrait) {
        finalCamPos.copy(introCamPos).add(portraitIntroOffset);
      } else {
        finalCamPos.copy(introCamPos);
      }
      lookPos.copy(introLookPos);
      camera.position.copy(finalCamPos);
      camera.lookAt(lookPos);
      return;
    }
    computeRailFrame(currentProgress, currentZoom, currentPitch, finalCamPos, lookPos);
    const focusId = activeStopFocusId ?? lastStopFocusId;
    if (focusId && stopFocusBlend > 0.001) {
      if (computeStopFrame(focusId, currentZoom, currentPitch, stopCamPos, stopLookPos)) {
        finalCamPos.lerp(stopCamPos, stopFocusBlend);
        lookPos.lerp(stopLookPos, stopFocusBlend);
      }
    }
    if (introBlend > 0.001) {
      const portrait = camera.aspect < 0.85;
      if (portrait) {
        portraitIntroCam.copy(introCamPos).add(portraitIntroOffset);
        finalCamPos.lerp(portraitIntroCam, introBlend);
      } else {
        finalCamPos.lerp(introCamPos, introBlend);
      }
      lookPos.lerp(introLookPos, introBlend);
    }
    camera.position.copy(finalCamPos);
    camera.lookAt(lookPos);
  }

  function setMode(next: CameraMode): CameraMode {
    if (mode === next) return mode;
    mode = next;
    freeFlyGoal = null;
    followTarget = null;
    mouseDragging = false;
    panVelX = 0;
    panVelZ = 0;
    if (mode === 'free') {
      orbit.target.copy(lookPos);
      orbit.enabled = true;
      orbit.update();
    } else {
      orbit.enabled = false;
      const nearestT = findClosestT(camera.position.x, camera.position.z);
      targetProgress = nearestT;
      currentProgress = nearestT;
      userScrubCooldown = 1.0;
    }
    return mode;
  }

  function adjustZoom(delta: number): void {
    if (mode === 'free') {
      freeFlyGoal = null;
      freeOrbitGoal = null;
      const toCam = new THREE.Vector3().subVectors(camera.position, orbit.target);
      const scale = delta < 0 ? 0.8 : 1.25;
      const nextLen = THREE.MathUtils.clamp(toCam.length() * scale, orbit.minDistance, orbit.maxDistance);
      toCam.setLength(nextLen);
      camera.position.copy(orbit.target).add(toCam);
      orbit.update();
      return;
    }
    targetZoom = Math.max(TOUR_MIN_ZOOM, Math.min(TOUR_MAX_ZOOM, targetZoom + delta));
  }

  function getZoomLimits(): ZoomLimits {
    if (mode === 'free') {
      const dist = camera.position.distanceTo(orbit.target);
      zoomLimitsOut.canZoomIn = dist > orbit.minDistance + 4;
      zoomLimitsOut.canZoomOut = dist < orbit.maxDistance - 12;
      return zoomLimitsOut;
    }
    zoomLimitsOut.canZoomIn = targetZoom > TOUR_MIN_ZOOM + 0.005;
    zoomLimitsOut.canZoomOut = targetZoom < TOUR_MAX_ZOOM - 0.005;
    return zoomLimitsOut;
  }

  function getAzimuthDeg(): number {
    const tgt = mode === 'free' ? orbit.target : lookPos;
    orbitOffset.subVectors(camera.position, tgt);
    spherical.setFromVector3(orbitOffset);
    return THREE.MathUtils.radToDeg(spherical.theta);
  }

  function resetNorth(): void {
    if (mode !== 'free') return;
    freeFlyGoal = null;
    panVelX = 0;
    panVelZ = 0;
    orbitOffset.subVectors(camera.position, orbit.target);
    spherical.setFromVector3(orbitOffset);
    freeOrbitGoal = {
      azimuth: 0,
      polar: 0.92,
      radius: THREE.MathUtils.clamp(spherical.radius, 240, 2200),
    };
  }

  function getSnapshot(): CameraSnapshot {
    const tgt = mode === 'free' ? orbit.target : lookPos;
    orbitOffset.subVectors(camera.position, tgt);
    spherical.setFromVector3(orbitOffset);
    return {
      mode,
      pos: [Math.round(camera.position.x * 10) / 10, Math.round(camera.position.y * 10) / 10, Math.round(camera.position.z * 10) / 10],
      target: [Math.round(tgt.x * 10) / 10, Math.round(tgt.y * 10) / 10, Math.round(tgt.z * 10) / 10],
      azimuthDeg: Math.round(THREE.MathUtils.radToDeg(spherical.theta) * 10) / 10,
      polarDeg: Math.round(THREE.MathUtils.radToDeg(spherical.phi) * 10) / 10,
      distance: Math.round(spherical.radius * 10) / 10,
      zoom: Math.round(currentZoom * 100) / 100,
      progress: Math.round(wrap01(currentProgress) * 1000) / 1000,
    };
  }

  applyTourCameraTransform();

  return {
    stops,
    getMode: () => mode,
    setMode,
    toggleMode: () => setMode(mode === 'tour' ? 'free' : 'tour'),
    isPlaying: () => playing,
    setPlaying(next: boolean) {
      playing = next;
    },
    togglePlaying() {
      if (mode === 'free') {
        setMode('tour');
        playing = true;
        return playing;
      }
      playing = !playing;
      return playing;
    },
    getProgress: () => wrap01(currentProgress),
    setProgress(t: number, immediate = false) {
      if (mode === 'free') setMode('tour');
      activeStopFocusId = null;
      if (immediate) {
        stopFocusBlend = 0;
        lastStopFocusId = null;
      }
      introHoldRemaining = 0;
      introBlend = 0;
      targetProgress = wrap01(t);
      if (immediate) {
        currentProgress = targetProgress;
        applyTourCameraTransform();
      }
      userScrubCooldown = 2.0;
    },
    jumpToStop(stopId: string) {
      const found = stops.find((s) => s.id === stopId);
      if (!found) return;
      introHoldRemaining = 0;
      introBlend = 0;
      if (mode === 'free') {
        const goalCam = new THREE.Vector3();
        const goalLook = new THREE.Vector3();
        const freeZoom = isPortraitPhone() ? 0.74 : 0.92;
        if (!computeStopFrame(stopId, freeZoom, 0, goalCam, goalLook)) {
          computeRailFrame(found.t, freeZoom, 0, goalCam, goalLook);
        }
        followTarget = null;
        freeFlyGoal = { cam: goalCam, target: goalLook };
        return;
      }
      targetProgress = found.t;
      targetZoom = isPortraitPhone() ? 0.74 : 1.0;
      targetPitch = 0.0;
      activeStopFocusId = stopId;
      lastStopFocusId = stopId;
      userScrubCooldown = 4.5;
    },
    adjustZoom,
    getZoom: () => currentZoom,
    getZoomLimits,
    resetNorth,
    getAzimuthDeg,
    setFreeView(tx: number, tz: number, dx: number, dy: number, dz: number) {
      setMode('free');
      freeFlyGoal = null;
      freeOrbitGoal = null;
      const ty = sampler.getHeight(tx, tz);
      orbit.target.set(tx, ty, tz);
      camera.position.set(tx + dx, ty + dy, tz + dz);
      orbit.update();
    },
    flyToPoint(x: number, z: number) {
      introHoldRemaining = 0;
      introBlend = 0;
      setMode('free');
      freeOrbitGoal = null;
      panVelX = 0;
      panVelZ = 0;
      const target = new THREE.Vector3(x, sampler.getHeight(x, z) + 6, z);
      orbitOffset.subVectors(camera.position, orbit.target);
      spherical.setFromVector3(orbitOffset);
      spherical.radius = isPortraitPhone() ? 400 : 360;
      spherical.phi = 0.95;
      spherical.makeSafe();
      const cam = new THREE.Vector3().setFromSpherical(spherical).add(target);
      cam.y = Math.max(cam.y, sampler.getHeight(cam.x, cam.z) + 40);
      freeFlyGoal = { cam, target };
      followTarget = target.clone();
    },
    setFollowTarget(x: number, z: number) {
      if (mode !== 'free' || !followTarget) return;
      const y = sampler.getHeight(x, z) + 6;
      if (freeFlyGoal) {
        // Still flying in: shift the destination instead of fighting the flight.
        const dx = x - freeFlyGoal.target.x;
        const dy = y - freeFlyGoal.target.y;
        const dz = z - freeFlyGoal.target.z;
        freeFlyGoal.target.set(x, y, z);
        freeFlyGoal.cam.x += dx;
        freeFlyGoal.cam.y += dy;
        freeFlyGoal.cam.z += dz;
      }
      followTarget.set(x, y, z);
    },
    clearFollowTarget() {
      // Also cancel the fly-in to the user; a trailhead flight never has a follow target.
      if (followTarget) freeFlyGoal = null;
      followTarget = null;
    },
    isFollowing: () => followTarget !== null,
    getSnapshot,
    update(dt: number, allowAutoAdvance: boolean) {
      const clampedDt = Math.min(0.05, dt);

      if (mode === 'free') {
        let moveR = 0;
        let moveF = 0;
        if (heldKeys.has('a') || heldKeys.has('arrowleft')) moveR -= 1;
        if (heldKeys.has('d') || heldKeys.has('arrowright')) moveR += 1;
        if (heldKeys.has('w') || heldKeys.has('arrowup')) moveF += 1;
        if (heldKeys.has('s') || heldKeys.has('arrowdown')) moveF -= 1;
        if (moveR !== 0 || moveF !== 0) {
          userPanned();
          freeFlyGoal = null;
          freeOrbitGoal = null;
          panVelX = 0;
          panVelZ = 0;
          const speed = Math.max(240, camera.position.distanceTo(orbit.target) * 0.72) * clampedDt;
          panGroundBy(moveR * speed, moveF * speed);
        }

        // Smooth touch flick inertia when fingers are lifted
        if (touchCount === 0 && (Math.abs(panVelX) > 1.5 || Math.abs(panVelZ) > 1.5)) {
          camera.position.x += panVelX * clampedDt;
          camera.position.z += panVelZ * clampedDt;
          orbit.target.x += panVelX * clampedDt;
          orbit.target.z += panVelZ * clampedDt;
          const decay = Math.exp(-6.5 * clampedDt);
          panVelX *= decay;
          panVelZ *= decay;
        }

        if (followTarget && !freeFlyGoal) {
          // Slide the whole view with the followed point, leaving the user's zoom, tilt, and heading alone.
          const damp = 1 - Math.exp(-3.2 * clampedDt);
          const dx = (followTarget.x - orbit.target.x) * damp;
          const dy = (followTarget.y - orbit.target.y) * damp;
          const dz = (followTarget.z - orbit.target.z) * damp;
          orbit.target.x += dx;
          orbit.target.y += dy;
          orbit.target.z += dz;
          camera.position.x += dx;
          camera.position.y += dy;
          camera.position.z += dz;
        }

        if (freeFlyGoal) {
          const damp = 1 - Math.exp(-6.0 * clampedDt);
          camera.position.lerp(freeFlyGoal.cam, damp);
          orbit.target.lerp(freeFlyGoal.target, damp);
          if (camera.position.distanceTo(freeFlyGoal.cam) < 8 && orbit.target.distanceTo(freeFlyGoal.target) < 8) {
            freeFlyGoal = null;
          }
        }

        if (freeOrbitGoal) {
          const damp = 1 - Math.exp(-7.5 * clampedDt);
          orbitOffset.subVectors(camera.position, orbit.target);
          spherical.setFromVector3(orbitOffset);
          const dAz = Math.atan2(Math.sin(freeOrbitGoal.azimuth - spherical.theta), Math.cos(freeOrbitGoal.azimuth - spherical.theta));
          spherical.theta += dAz * damp;
          spherical.phi += (freeOrbitGoal.polar - spherical.phi) * damp;
          spherical.radius += (freeOrbitGoal.radius - spherical.radius) * damp;
          orbitOffset.setFromSpherical(spherical);
          camera.position.copy(orbit.target).add(orbitOffset);
          if (Math.abs(dAz) < 0.004 && Math.abs(freeOrbitGoal.polar - spherical.phi) < 0.004) {
            spherical.theta = freeOrbitGoal.azimuth;
            spherical.phi = freeOrbitGoal.polar;
            spherical.radius = freeOrbitGoal.radius;
            orbitOffset.setFromSpherical(spherical);
            camera.position.copy(orbit.target).add(orbitOffset);
            freeOrbitGoal = null;
          }
        }

        // Run OrbitControls damping only when desktop mouse is active (never fight active multi-touch or compass reset!)
        if (touchCount === 0 && !freeOrbitGoal) {
          orbit.update();
        }
        clampFreeRoamBounds();
        camera.lookAt(orbit.target);
        return;
      }

      if (userScrubCooldown > 0) {
        userScrubCooldown = Math.max(0, userScrubCooldown - clampedDt);
      }
      const userInteracting = mouseDragging || touchCount > 0;
      if (allowAutoAdvance) {
        if (introHoldRemaining > 0 && !userInteracting) {
          introHoldRemaining = Math.max(0, introHoldRemaining - clampedDt);
        } else {
          introBlend += (0 - introBlend) * (1 - Math.exp(-1.8 * clampedDt));
          if (introBlend < 0.002) introBlend = 0;
        }
      }
      if (playing && allowAutoAdvance && !userInteracting && userScrubCooldown <= 0 && introHoldRemaining <= 0) {
        targetProgress = wrap01(targetProgress + (clampedDt / 95) * (1 - introBlend * 0.75));
        activeStopFocusId = null;
      }

      const damp = 1 - Math.exp(-6.5 * clampedDt);
      currentProgress = wrap01(currentProgress + shortestWrappedDelta(currentProgress, targetProgress) * damp);
      currentZoom += (targetZoom - currentZoom) * damp;
      currentPitch += (targetPitch - currentPitch) * damp;
      const focusGoal = activeStopFocusId ? 1 : 0;
      stopFocusBlend += (focusGoal - stopFocusBlend) * damp;
      if (!activeStopFocusId && stopFocusBlend <= 0.001) {
        stopFocusBlend = 0;
        lastStopFocusId = null;
      }

      applyTourCameraTransform();
    },
    dispose() {
      orbit.dispose();
      domElement.removeEventListener('touchstart', onTouchStart);
      domElement.removeEventListener('touchmove', onTouchMove);
      domElement.removeEventListener('touchend', onTouchEnd);
      domElement.removeEventListener('touchcancel', onTouchEnd);
      domElement.removeEventListener('pointerdown', onPointerDown, true);
      domElement.removeEventListener('pointermove', onPointerMove);
      domElement.removeEventListener('pointerup', onPointerUp);
      domElement.removeEventListener('pointercancel', onPointerUp);
      domElement.removeEventListener('wheel', onWheel, { capture: true });
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    },
  };
}
