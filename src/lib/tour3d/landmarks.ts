import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeDropStateInto, createRng, DropPhase, pointInPolygon } from './projection';
import { alignSurfaces, drape, resolveUteArchPlacement, SurfaceBatch } from './trails';
import type { DropState, OsmFeaturesData, TerrainSampler, TrailheadInfo, WorldLayerHandle, WorldPoint2D as Point } from './types';

export const UTE_ARCH_POS = { x: -421.0, z: -203.7 } as const;

export interface ParkingSpot {
  x: number;
  z: number;
  angle: number;
  isBus?: boolean;
}

export interface LandmarksBuildOptions {
  deferHouses?: boolean;
  initialCamera?: THREE.PerspectiveCamera;
}

export interface LandmarksHandle extends WorldLayerHandle {
  group: THREE.Group;
  parkingSpots: ParkingSpot[];
  roadPaths: THREE.Vector3[][];
  avoidBoxes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>;
  groundShadows: Array<{ x: number; z: number; r: number }>;
  hydrateHouses(): boolean;
  flushAllHouses(): void;
}

function frame(x: number, z: number, angle: number): (u: number, v: number) => Point {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return (u: number, v: number): Point => [x + u * c - v * s, z + u * s + v * c];
}

function rectangle(at: (u: number, v: number) => Point, w: number, d: number): Point[] {
  return [at(-w / 2, -d / 2), at(w / 2, -d / 2), at(w / 2, d / 2), at(-w / 2, d / 2)];
}

interface Bounds2D {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

function bounds(points: Point[]): Bounds2D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minZ, maxZ };
}

function principalEdge(points: Point[]): number {
  let length = 0;
  let angle = 0;
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    const [a, b] = points[(i + 1) % points.length];
    const d = Math.hypot(a - x, b - z);
    if (d > length) {
      length = d;
      angle = Math.atan2(b - z, a - x);
    }
  }
  return angle;
}

function buildStreets(osm: OsmFeaturesData, sampler: TerrainSampler, surface: SurfaceBatch): THREE.Vector3[][] {
  const routes: Array<{ path: THREE.Vector3[]; score: number }> = [];
  for (let roadIdx = 0; roadIdx < osm.roads.length; roadIdx++) {
    const { kind, isLocal, points } = osm.roads[roadIdx];
    if (kind === 'path' || points.length < 2) continue;
    // Replace raw OSM roundabout ring at South Rockrimmon (1011, 187.2) with our crisp custom roundabout geometry
    if (points.length >= 8 && points.every(([px, pz]) => Math.hypot(px - 1011, pz - 187.2) < 24)) {
      continue;
    }
    const major = kind === 'motorway' || kind === 'trunk' || kind === 'primary' || kind === 'secondary';
    const isTertiary = kind === 'tertiary';
    const width = major ? 15 : isTertiary ? 11 : 8;
    const roadHex = major ? 0x736e81 : isTertiary ? 0x847e90 : 0x918999;
    // Stratified lifts by road class + per-road stagger prevent z-fighting at intersections and stop minor streets from poking across major dashes!
    const roadLift = major ? 0.94 + (roadIdx % 5) * 0.012 : isTertiary ? 0.78 + (roadIdx % 5) * 0.01 : 0.6 + (roadIdx % 7) * 0.01;
    // Locally ease Tech Center Dr east by ~6m beside Black & Blue Loop so road and trail keep clean ~10.8m separation
    const roadPts: Point[] = isTertiary
      ? points.map(([rx, rz]): Point => {
          if (rx >= 1805 && rx <= 1858 && rz >= 830 && rz <= 965) {
            const b1 = THREE.MathUtils.smoothstep(rz, 830, 850);
            const b2 = 1 - THREE.MathUtils.smoothstep(rz, 935, 965);
            return [rx + 6.0 * b1 * b2, rz];
          }
          return [rx, rz];
        })
      : points;
    const path = drape(roadPts, sampler, 20, roadLift);
    surface.strip(sampler, path, width, roadLift, roadHex);
    // Seal road-way endpoints & cul-de-sac spurs with subtle recessed end-caps so curved junctions never show triangular grass notches!
    if (path.length >= 2) {
      const capLift = roadLift - 0.012;
      const p0 = path[0];
      const p1 = path[path.length - 1];
      surface.cap(sampler, p0.x, p0.z, width * 0.5, capLift, roadHex, 8);
      surface.cap(sampler, p1.x, p1.z, width * 0.5, capLift, roadHex, 8);
    }
    let length = 0;
    let nextDash = 0;
    let distance = Infinity;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1];
      const b = path[i];
      const span = a.distanceTo(b);
      distance = Math.min(distance, Math.hypot(b.x, b.z));
      if (isLocal && span > 1e-4) {
        while (nextDash < length + span) {
          const start = Math.max(0, nextDash - length);
          const end = Math.min(span, nextDash + 7 - length);
          if (end > start) {
            surface.strip(sampler, [a.clone().lerp(b, start / span), a.clone().lerp(b, end / span)], 1, 1.24, 0xffebbe);
          }
          if (nextDash + 7 > length + span) break;
          nextDash += 18;
        }
      }
      length += span;
    }
    if ((major || isLocal || isTertiary) && length > 300) {
      routes.push({ path, score: length - distance * 0.65 + (isLocal ? 1500 : 0) });
    }
  }
  routes.sort((a, b) => b.score - a.score);
  const roadPaths: THREE.Vector3[][] = [];
  const limit = Math.min(12, routes.length);
  for (let i = 0; i < limit; i++) {
    roadPaths.push(routes[i].path);
  }
  return roadPaths;
}

export function buildLandmarks(
  osm: OsmFeaturesData,
  _trailheads: TrailheadInfo[],
  sampler: TerrainSampler,
  trailPaths: Array<{ points: THREE.Vector3[] }> = [],
  lowPower = false,
  options?: LandmarksBuildOptions,
): LandmarksHandle {
  const deferHouses = options?.deferHouses ?? false;
  const initialCamera = options?.initialCamera;
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const waterTimeUniform = { value: 0 };
  const group = new THREE.Group();
  const surface = new SurfaceBatch();
  const roadPaths = buildStreets(osm, sampler, surface);

  const avoidBoxes = [{ minX: -665, maxX: -157, minZ: -805, maxZ: -510 }];
  const parkingSpots: ParkingSpot[] = [];

  function pad(points: Point[], hex: number, lift: number): void {
    const color = new THREE.Color(hex);
    // Weld coincident vertices within each pad so alignSurfaces lifts shared edges uniformly (eliminating diagonal hairline cracks!)
    const welded = new Map<number, number>();
    function getWeldedIndex(x: number, z: number): number {
      const key = (Math.round(x * 50) + 524288) * 1048576 + (Math.round(z * 50) + 524288);
      const existing = welded.get(key);
      if (existing !== undefined) return existing;
      const idx = surface.positions.length / 3;
      surface.vertex(sampler, x, z, lift, color);
      welded.set(key, idx);
      return idx;
    }
    function triangle(a: Point, b: Point, c: Point): void {
      const corners: [Point, Point, Point] = [a, b, c];
      const l0 = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const l1 = Math.hypot(b[0] - c[0], b[1] - c[1]);
      const l2 = Math.hypot(c[0] - a[0], c[1] - a[1]);
      const longest = Math.max(l0, l1, l2);
      if (longest > 17) {
        const i = longest === l0 ? 0 : longest === l1 ? 1 : 2;
        const p = corners[i];
        const q = corners[(i + 1) % 3];
        const r = corners[(i + 2) % 3];
        const mid: Point = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        triangle(p, mid, r);
        triangle(mid, q, r);
        return;
      }
      const i0 = getWeldedIndex(a[0], a[1]);
      const i1 = getWeldedIndex(b[0], b[1]);
      const i2 = getWeldedIndex(c[0], c[1]);
      surface.indices.push(i0, i2, i1);
    }
    const contourPts: THREE.Vector2[] = [];
    for (const [x, z] of points) contourPts.push(new THREE.Vector2(x, z));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contourPts, [])) {
      triangle(points[a], points[b], points[c]);
    }
  }

  function paint(points: Point[], w = 0.85, lift = 2.3, color = 0xfff9ea): void {
    surface.strip(sampler, drape(points, sampler, 8, lift), w, lift, color);
  }

  function spot([x, z]: Point, angle: number, isBus = false, minDist = 6.2): void {
    for (const p of parkingSpots) {
      if (Math.hypot(p.x - x, p.z - z) < minDist) return;
    }
    parkingSpots.push({ x, z, angle, isBus });
  }

  // Skip raw OSM parking polygons so Tech Center doesn't render a stray asphalt pad in the I-25 median.

  const roadSegments: Array<[number, number, number, number]> = [];
  for (const { kind, points } of osm.roads) {
    if (kind === 'path' || points.length < 2) continue;
    for (let i = 1; i < points.length; i++) {
      roadSegments.push([points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]]);
    }
  }

  function nearestRoadPoint(px: number, pz: number, radius = 260, segments = roadSegments): Point | null {
    let bestDistSq = radius * radius;
    let best: Point | null = null;
    for (let i = 0; i < segments.length; i++) {
      const [ax, az, bx, bz] = segments[i];
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq)) : 0;
      const qx = ax + dx * t;
      const qz = az + dz * t;
      const dSq = (px - qx) ** 2 + (pz - qz) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = [qx, qz];
      }
    }
    return best;
  }

  const lotRng = createRng(4119);
  function lot(x: number, z: number, cols: number, rows: number, fallback: number, buses = false, occupancy = 0.55): void {
    const real = osm.parkingLots.find((l) => pointInPolygon(x, z, l.points));
    const angle = real ? principalEdge(real.points) : fallback;
    const at = frame(x, z, angle);
    const spacing = buses ? 18 : 8.6;
    const polygon = rectangle(at, cols * spacing + 3, rows * 11 + 3);
    pad(polygon, 0x555d68, 1.05);
    avoidBoxes.push(bounds(polygon));

    const roadPt = nearestRoadPoint(x, z);
    if (roadPt && Math.hypot(roadPt[0] - x, roadPt[1] - z) > 8) {
      surface.strip(sampler, drape([[x, z], roadPt], sampler, 8, 0.92), 8.4, 0.92, 0x555d68);
    }

    for (let j = 0; j < rows; j++) {
      const v = (j - (rows - 1) / 2) * 11;
      for (let i = 0; i <= cols; i++) {
        const u = (i - cols / 2) * spacing;
        paint([at(u, v - 3.3), at(u, v + 3.3)], 0.45, 1.38, 0xd9d8c7);
        if (i < cols && (buses || occupancy >= 0.98 || lotRng() < occupancy)) {
          spot(at(u + spacing / 2, v), -angle + (buses ? Math.PI / 2 : 0), buses);
        }
      }
    }
  }
  // 1. Vindicator Trailhead (exact z18 satellite lot, 22 standard + 1 accessible = 23 spaces, all vehicles cleanly inside asphalt)
  const vindLotPoly: Point[] = [
    [-843, -958],
    [-829, -970],
    [-798, -938],
    [-814, -922],
    [-847, -950],
  ];
  pad(vindLotPoly, 0x555d68, 1.05);
  avoidBoxes.push(bounds(vindLotPoly));
  surface.strip(
    sampler,
    drape(
      [
        [-818, -989],
        [-825, -983],
        [-835, -974],
        [-841, -965],
        [-840, -956],
        [-834, -951],
      ],
      sampler,
      5,
      0.86,
    ),
    9.0,
    0.86,
    0x555d68,
  );
  const vindFrame = frame(-822, -945, 0.785);
  const vindStallW = 3.18;
  for (const rowSign of [-1, 1]) {
    const v = rowSign * 6.0;
    const cols = rowSign < 0 ? 12 : 11;
    for (let i = 0; i <= cols; i++) {
      const u = (i - cols / 2) * vindStallW;
      const isAda = rowSign > 0 && i === 0;
      const lineHex = isAda || (rowSign > 0 && i === 1) ? 0x3b88d8 : 0xd9d8c7;
      paint([vindFrame(u, v - 2.6), vindFrame(u, v + 2.6)], 0.24, 1.38, lineHex);
      if (i < cols) {
        if (isAda) {
          const [ax, az] = vindFrame(u + vindStallW / 2, v);
          pad(rectangle(frame(ax, az, 0.785), vindStallW - 0.45, 4.4), 0x2b74c2, 1.3);
        }
        if (!isAda && i % 2 === 0) {
          spot(vindFrame(u + vindStallW / 2, v), -0.785 + (rowSign > 0 ? Math.PI : 0), false, 4.8);
        }
      }
    }
  }

  // 2. South Rockrimmon Trailhead + Ute Valley Trail roundabout (single welded concentric annuli + center fan: zero stacked-disk cracks!)
  const rbCx = 1011;
  const rbCz = 187.2;
  {
    const segs = 28;
    const colGrass = new THREE.Color(0x7e994e);
    const colStone = new THREE.Color(0xc79276);
    const colAsphalt = new THREE.Color(0x565e68);
    const pushRing = (r: number, lift: number, col: THREE.Color): number[] => {
      const ids: number[] = [];
      for (let i = 0; i < segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const idx = surface.positions.length / 3;
        surface.vertex(sampler, rbCx + Math.cos(a) * r, rbCz + Math.sin(a) * r, lift, col);
        ids.push(idx);
      }
      return ids;
    };
    const connectRing = (innerIds: number[], outerIds: number[]): void => {
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        surface.indices.push(innerIds[i], outerIds[i], innerIds[j], innerIds[j], outerIds[i], outerIds[j]);
      }
    };
    const centerIdx = surface.positions.length / 3;
    surface.vertex(sampler, rbCx, rbCz, 1.06, colGrass);
    const grassOuter = pushRing(8.4, 1.06, colGrass);
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs;
      surface.indices.push(centerIdx, grassOuter[j], grassOuter[i]);
    }
    const stoneInner = pushRing(8.4, 1.0, colStone);
    const stoneOuter = pushRing(11.6, 0.96, colStone);
    connectRing(stoneInner, stoneOuter);
    const asphaltInner = pushRing(11.6, 0.9, colAsphalt);
    const asphaltOuter = pushRing(18.0, 0.88, colAsphalt);
    connectRing(asphaltInner, asphaltOuter);
  }
  avoidBoxes.push({ minX: rbCx - 22, maxX: rbCx + 22, minZ: rbCz - 22, maxZ: rbCz + 22 });

  const srLotPoly: Point[] = [
    [902, 210],
    [906, 192],
    [921, 185],
    [938, 192],
    [954, 203],
    [968, 215],
    [972, 232],
    [955, 241],
    [930, 237],
    [908, 224],
  ];
  pad(srLotPoly, 0x555d68, 1.05);
  pad(
    [
      [906, 214],
      [911, 209],
      [917, 212],
      [912, 217],
    ],
    0xd0b892,
    1.28,
  );
  pad(
    [
      [952, 229],
      [959, 225],
      [967, 228],
      [960, 234],
    ],
    0xd0b892,
    1.28,
  );
  avoidBoxes.push(bounds(srLotPoly));

  surface.strip(
    sampler,
    drape(
      [
        [999, 197],
        [993, 211],
        [982, 222],
        [969, 222],
        [959, 218],
      ],
      sampler,
      5,
      0.84,
    ),
    9.0,
    0.84,
    0x555d68,
  );
  const srFrame = frame(939, 212, 0.5);
  const srStallW = 3.68;
  const srRows: Array<{ v: number; cols: number; uShift: number; adaCount: number; faceSign: number }> = [
    { v: -11.6, cols: 12, uShift: 1.5, adaCount: 2, faceSign: -1 },
    { v: -0.2, cols: 9, uShift: -1.5, adaCount: 0, faceSign: 1 },
    { v: 11.2, cols: 9, uShift: -1.5, adaCount: 0, faceSign: 1 },
  ];
  for (const row of srRows) {
    for (let i = 0; i <= row.cols; i++) {
      const u = (i - row.cols / 2) * srStallW + row.uShift;
      const isAda = i < row.adaCount;
      const borderAda = i <= row.adaCount && row.adaCount > 0;
      paint([srFrame(u, row.v - 2.65), srFrame(u, row.v + 2.65)], 0.24, 1.38, borderAda ? 0x3b88d8 : 0xd9d8c7);
      if (i < row.cols) {
        const cx = u + srStallW / 2;
        if (isAda) {
          const [ax, az] = srFrame(cx, row.v);
          pad(rectangle(frame(ax, az, 0.5), srStallW - 0.5, 4.6), 0x2b74c2, 1.3);
        }
        if (!isAda && i % 2 === 0 && lotRng() < 0.68) {
          spot(srFrame(cx, row.v), -0.5 + (row.faceSign > 0 ? Math.PI : 0), false, 6.2);
        }
      }
    }
  }

  // 3. Tech Center Trailhead — straight-in perpendicular dirt parking row tucked cleanly between
  // Black & Blue Loop trail and the park boundary (west of Tech Center Dr) + Rockrimmon Shopping lot
  const techPulloutLine: Point[] = [
    [1804.8, 916.8],
    [1807.5, 908.8],
    [1810.2, 900.8],
    [1812.8, 893.2],
  ];
  surface.strip(sampler, drape(techPulloutLine, sampler, 5, 0.76), 7.4, 0.76, 0xcab48b);
  surface.cap(sampler, 1804.8, 916.8, 3.7, 0.75, 0xcab48b, 8);
  surface.cap(sampler, 1812.8, 893.2, 3.7, 0.75, 0xcab48b, 8);
  avoidBoxes.push({ minX: 1796, maxX: 1820, minZ: 886, maxZ: 924 });
  // Point noses WNW perpendicular to Tech Center Dr (straight-in parking facing the park boundary)
  const techPerpAngle = Math.atan2(-0.946, -0.325);
  spot([1805.5, 913.8], techPerpAngle, false, 5.2);
  spot([1807.5, 908.1], techPerpAngle, false, 5.2);
  spot([1809.5, 902.4], techPerpAngle, false, 5.2);
  spot([1811.4, 896.6], techPerpAngle, false, 5.2);
  lot(334, -810, 8, 2, 0.14, false, 0.58);

  // 4. Popes Valley Trailhead connector
  avoidBoxes.push({ minX: -183, maxX: -158, minZ: 582, maxZ: 646 });
  const popesConnectorMain: Point[] = [
    [-169.87, 645.35],
    [-169, 634],
    [-166, 626],
    [-171, 614],
    [-173, 602],
    [-178, 583],
  ];
  const popesConnectorWest: Point[] = [
    [-173, 602],
    [-185, 591],
    [-195, 584],
  ];
  surface.strip(sampler, drape(popesConnectorMain, sampler, 5, 0.85), 7.6, 0.85, 0x7b5e3b);
  surface.strip(sampler, drape(popesConnectorMain, sampler, 5, 1.16), 5.2, 1.16, 0xe6d6ad);
  surface.strip(sampler, drape(popesConnectorWest, sampler, 5, 0.85), 6.8, 0.85, 0x7b5e3b);
  surface.strip(sampler, drape(popesConnectorWest, sampler, 5, 1.16), 4.6, 1.16, 0xe6d6ad);
  // Parallel-parked flush along Popes Valley Dr north curb (exact road segment tangents!)
  spot([-184.1, 650.2], 1.842, false, 5.5);
  spot([-152.0, 647.0], -1.564, false, 5.5);

  function sidewalk(pts: Point[], width = 3.2): void {
    surface.strip(sampler, drape(pts, sampler, 6, 1.22), width, 1.22, 0xe4dfd1);
  }
  function campusRoad(pts: Point[], width = 8.4, lift = 0.82, hex = 0x5c646e): void {
    surface.strip(sampler, drape(pts, sampler, 6, lift), width, lift, hex);
  }
  function connectToRoad(pt: Point, width = 8.8): void {
    const rp = nearestRoadPoint(pt[0], pt[1]);
    if (rp && Math.hypot(rp[0] - pt[0], rp[1] - pt[1]) > 2) {
      // Strictly below major arterials (0.94) so driveways never protrude across arterial asphalt!
      campusRoad([pt, rp], width, 0.82, 0x5c646e);
    }
  }

  // Eagleview Middle School campus grounds, loops, lots & sidewalks
  pad(
    [
      [-625, -776],
      [-510, -772],
      [-392, -772],
      [-255, -778],
      [-195, -774],
      [-186, -650],
      [-242, -578],
      [-320, -545],
      [-420, -605],
      [-525, -622],
      [-615, -670],
    ],
    0x729d49,
    0.58,
  );
  pad(
    [
      [-508, -756],
      [-398, -756],
      [-398, -732],
      [-508, -732],
    ],
    0x58606a,
    1.04,
  );
  connectToRoad([-504, -752], 9.5);
  connectToRoad([-404, -752], 9.5);
  for (let i = 0; i < 3; i++) spot([-476 + i * 20, -744], Math.PI / 2, true);

  pad(
    [
      [-464, -728],
      [-422, -728],
      [-422, -688],
      [-464, -688],
    ],
    0x555d68,
    1.06,
  );
  campusRoad(
    [
      [-444, -736],
      [-444, -720],
    ],
    8.0,
  );
  for (let r = 0; r < 4; r++) {
    const pz = -720 + r * 8.2;
    paint(
      [
        [-462, pz],
        [-456, pz],
      ],
      0.4,
      1.38,
      0xd9d8c7,
    );
    paint(
      [
        [-430, pz],
        [-424, pz],
      ],
      0.4,
      1.38,
      0xd9d8c7,
    );
    if (lotRng() < 0.55) spot([-458, pz + 4], Math.PI / 2);
    if (lotRng() < 0.65) spot([-428, pz + 4], -Math.PI / 2);
  }
  campusRoad(
    [
      [-326, -792],
      [-318, -764],
      [-304, -752],
      [-284, -750],
      [-266, -758],
      [-258, -792],
    ],
    8.6,
  );
  connectToRoad([-326, -790], 8.6);
  connectToRoad([-258, -790], 8.6);

  const evEastFrame = frame(-230, -736, 0.46);
  pad(rectangle(evEastFrame, 64, 28), 0x555d68, 1.06);
  campusRoad([evEastFrame(28, 0), [-198, -728]], 8.0);
  for (const rowSign of [-1, 1]) {
    const v = rowSign * 7.8;
    for (let i = 0; i <= 6; i++) {
      const u = (i - 3) * 8.4;
      paint([evEastFrame(u, v - 2.6), evEastFrame(u, v + 2.6)], 0.42, 1.38, 0xd9d8c7);
      if (i < 6 && lotRng() < 0.62) spot(evEastFrame(u + 4.2, v), -0.46 + (rowSign > 0 ? Math.PI : 0));
    }
  }
  campusRoad(
    [
      [-212, -792],
      [-200, -752],
      [-186, -714],
      [-188, -666],
      [-206, -640],
    ],
    7.8,
  );
  connectToRoad([-212, -790], 7.8);
  campusRoad(
    [
      [-404, -740],
      [-394, -708],
      [-368, -686],
      [-248, -636],
      [-206, -640],
    ],
    6.8,
  );

  sidewalk(
    [
      [-595, -772],
      [-512, -770],
      [-400, -770],
      [-262, -772],
      [-204, -772],
    ],
    3.0,
  );
  sidewalk(
    [
      [-508, -744],
      [-554, -722],
      [-582, -744],
      [-604, -758],
    ],
    2.8,
  );
  sidewalk(
    [
      [-540, -730],
      [-460, -722],
    ],
    2.8,
  );
  sidewalk(
    [
      [-400, -742],
      [-348, -724],
    ],
    3.2,
  );
  sidewalk(
    [
      [-296, -750],
      [-294, -720],
    ],
    4.2,
  );
  sidewalk([evEastFrame(-28, 17), evEastFrame(24, 17)], 3.0);
  sidewalk(
    [
      [-410, -666],
      [-379.5, -659.46],
    ],
    2.8,
  );
  sidewalk(
    [
      [-214, -642],
      [-250, -612],
    ],
    2.8,
  );

  // Sanborn Map Company & South White Campus grounds
  campusRoad(
    [
      [132, -472],
      [104, -412],
      [90, -346],
      [90, -242],
      [90, -124],
      [148, -124],
      [176, -144],
    ],
    8.2,
    0.72,
    0x717982,
  );
  connectToRoad([132, -472], 8.2);
  campusRoad(
    [
      [-98, -326],
      [-116, -264],
      [-138, -184],
      [-126, -134],
      [-52, -92],
      [22, -76],
      [70, -104],
      [90, -124],
    ],
    7.6,
    0.72,
    0x717982,
  );
  const hpMainLot: Point[] = [
    [-112, -338],
    [-16, -312],
    [88, -276],
    [88, -238],
    [-46, -252],
    [-112, -296],
  ];
  pad(hpMainLot, 0x676e76, 1.04);
  avoidBoxes.push(bounds(hpMainLot));
  const hpFrame = frame(-16, -284, 0.44);
  for (const islandU of [-50, -6, 38]) {
    const [ix, iz] = hpFrame(islandU, 0);
    pad(rectangle(frame(ix, iz, 0.44), 6.5, 34), 0xd2be9b, 1.22);
  }
  for (const bayU of [-28, 16, 50]) {
    for (const vLine of [-16, -8, 0, 8, 16]) {
      paint([hpFrame(bayU - 3.6, vLine), hpFrame(bayU + 3.6, vLine)], 0.4, 1.38, 0xd9d8c7);
    }
    for (const v of [-12, -4, 4, 12]) {
      // Align car +Z along local u-axis (parallel to the painted stall dividers!)
      if (lotRng() < 0.55) spot(hpFrame(bayU, v), -0.44 + (bayU < 0 ? Math.PI / 2 : -Math.PI / 2));
    }
  }
  const sanbornDoor = frame(4, -408, 0.51)(4, 57);
  sidewalk([sanbornDoor, [-8, -304]], 6.5);
  pad(rectangle(frame(-64, -372, 0.51), 22, 18), 0xe2dcd0, 1.08);
  pad(rectangle(frame(46, -472, 0.51), 58, 22), 0xdad4c6, 1.02);

  const seLotFrame = frame(124, -101, 0);
  pad(rectangle(seLotFrame, 46, 18), 0x555d68, 1.06);
  avoidBoxes.push(bounds(rectangle(seLotFrame, 50, 22)));
  campusRoad(
    [
      [124, -124],
      [124, -108],
    ],
    8.2,
    0.72,
    0x717982,
  );
  for (let i = 0; i <= 5; i++) {
    const u = (i - 2.5) * 8.4;
    paint([seLotFrame(u, -5.5), seLotFrame(u, 1.5)], 0.42, 1.38, 0xd9d8c7);
    if (i < 5 && lotRng() < 0.6) spot(seLotFrame(u + 4.2, -2), 0);
  }

  // Entegris campus grounds & loops
  const entFrame = frame(874, 9, -0.34);
  const entEastCenter = entFrame(82, 4);
  const entEastFrame = frame(entEastCenter[0], entEastCenter[1], -0.34);
  const entEastPadCenter = entFrame(84, 4);
  pad(rectangle(frame(entEastPadCenter[0], entEastPadCenter[1], -0.34), 38, 114), 0x5a626c, 1.06);
  pad(rectangle(entEastFrame, 5.5, 92), 0xd2be9b, 1.22);
  avoidBoxes.push(bounds(rectangle(entEastFrame, 38, 118)));
  for (const side of [-1, 1]) {
    const u = side * 11;
    for (let i = 0; i <= 7; i++) {
      const v = (i - 3.5) * 11.5;
      paint([entEastFrame(u - 2.6, v), entEastFrame(u + 2.6, v)], 0.42, 1.38, 0xd9d8c7);
      if (i < 7 && lotRng() < 0.56) spot(entEastFrame(u, v + 5.7), 0.34 + (side > 0 ? Math.PI / 2 : -Math.PI / 2));
    }
  }
  sidewalk([entFrame(60.5, -52), entFrame(60.5, 62)], 4.0);

  const entNorthCenter = entFrame(0, -95);
  const entNorthFrame = frame(entNorthCenter[0], entNorthCenter[1], -0.34);
  pad(rectangle(entNorthFrame, 96, 22), 0x5a626c, 1.06);
  avoidBoxes.push(bounds(rectangle(entNorthFrame, 100, 26)));
  for (let i = 0; i <= 8; i++) {
    const u = (i - 4) * 10;
    paint([entNorthFrame(u, -7), entNorthFrame(u, 0)], 0.42, 1.38, 0xd9d8c7);
    if (i < 8 && lotRng() < 0.44) spot(entNorthFrame(u + 5, -3.5), 0.34);
  }

  const entApron: Point[] = [entFrame(-54, -66), entFrame(-78, -46), entFrame(-78, 54), entFrame(-54, 68)];
  pad(entApron, 0xe5e0d4, 0.9);
  avoidBoxes.push(bounds(entApron));

  pad([entFrame(-46, 74), entFrame(56, 74), entFrame(56, 94), entFrame(-40, 94)], 0x6f9948, 0.58);
  sidewalk([entFrame(18, 72), entFrame(18, 96)], 4.2);

  const entLoopPts: Point[] = [[1006, 173], [1000, 128], entFrame(104, 62), entFrame(104, 0), entFrame(104, -68), entFrame(84, -104), entFrame(42, -112), entFrame(-42, -112), entFrame(-86, -86)];
  campusRoad(entLoopPts, 9.0);
  connectToRoad(entLoopPts[entLoopPts.length - 1], 9.0);
  campusRoad([entFrame(104, 62), entFrame(52, 98), entFrame(-44, 98), entFrame(-82, 74)], 7.6);
  connectToRoad(entFrame(-82, 74), 7.6);
  campusRoad([entFrame(104, 4), entFrame(92, 4)], 8.4);
  campusRoad([entFrame(0, -112), entFrame(0, -102)], 8.4);

  // Piñon Valley Park (z19 satellite-accurate neighborhood park beside Piñon Valley Trailhead)
  const pvLawnPoly: Point[] = [
    [-1168, 506],
    [-1158, 472],
    [-1142, 442],
    [-1118, 418],
    [-1093, 394],
    [-1081, 383],
    [-1062, 418],
    [-1034, 452],
    [-1010, 484],
    [-998, 526],
    [-997, 576],
    [-986, 602],
    [-954, 628],
    [-998, 664],
    [-1042, 622],
    [-1082, 584],
    [-1116, 552],
    [-1154, 522],
  ];
  pad(pvLawnPoly, 0x6b9e45, 0.54);
  avoidBoxes.push({ minX: -1158, maxX: -990, minZ: 416, maxZ: 636 });

  // Concrete storm drainage greenway along the east/NE flank of Piñon Valley Park
  const pvChannelPts: Point[] = [
    [-1079, 382],
    [-1056, 424],
    [-1032, 448],
    [-1010, 472],
    [-996, 500],
    [-992, 535],
    [-992, 576],
    [-982, 604],
    [-954, 628],
  ];
  // Keep channel cleanly above park lawn (0.54) and strictly beneath residential streets (0.60+) like real box culverts!
  surface.strip(sampler, drape(pvChannelPts, sampler, 6, 0.56), 10.5, 0.56, 0xd8d1c2);
  surface.strip(sampler, drape(pvChannelPts, sampler, 6, 0.585), 3.2, 0.585, 0xbdb6aa);

  // NW Baseball / Softball Diamond (home plate at -1122, 456; outfield opening SE)
  const pvInfieldPoly: Point[] = [
    [-1124, 452],
    [-1100, 451],
    [-1090, 462],
    [-1090, 478],
    [-1102, 488],
    [-1117, 487],
    [-1125, 474],
    [-1125, 458],
  ];
  pad(pvInfieldPoly, 0xd4b387, 0.86);
  paint(
    [
      [-1121, 456],
      [-1120, 486],
    ],
    0.45,
    1.12,
    0xfaf6ec,
  );
  paint(
    [
      [-1121, 456],
      [-1092, 456],
    ],
    0.45,
    1.12,
    0xfaf6ec,
  );
  const pvBases: Point[] = [
    [-1121, 456],
    [-1120, 474],
    [-1103, 474],
    [-1103, 456],
    [-1112, 465],
  ];
  for (const [bx, bz] of pvBases) {
    pad(rectangle(frame(bx, bz, 0), 1.4, 1.4), 0xffffff, 1.15);
  }

  // Sand Volleyball Court (-1019, 535)
  const pvVolleyFrame = frame(-1019, 535, 0.56);
  pad(rectangle(pvVolleyFrame, 18, 10), 0xdcc59b, 0.9);

  // Concrete Basketball Court (-1035, 565, long axis NNE-SSW)
  const pvBballFrame = frame(-1035, 565, 0.333);
  pad(rectangle(pvBballFrame, 16.5, 28), 0xdbd7cd, 0.92);
  const bballBorder: Point[] = [pvBballFrame(-7.2, -12.6), pvBballFrame(7.2, -12.6), pvBballFrame(7.2, 12.6), pvBballFrame(-7.2, 12.6), pvBballFrame(-7.2, -12.6)];
  paint(bballBorder, 0.36, 1.18, 0xffffff);
  paint([pvBballFrame(-7.2, 0), pvBballFrame(7.2, 0)], 0.36, 1.18, 0xffffff);
  const jumpCircle: Point[] = [];
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    jumpCircle.push(pvBballFrame(Math.cos(a) * 2.5, Math.sin(a) * 2.5));
  }
  paint(jumpCircle, 0.32, 1.18, 0xffffff);
  for (const endSign of [-1, 1]) {
    paint([pvBballFrame(-2.4, endSign * 12.6), pvBballFrame(-2.4, endSign * 7.8), pvBballFrame(2.4, endSign * 7.8), pvBballFrame(2.4, endSign * 12.6)], 0.32, 1.18, 0xffffff);
  }

  // Playground Woodchip Mulch Pad (-1011, 616)
  const pvPlayPoly: Point[] = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    const rx = 12.5 + 1.4 * Math.sin(a * 2);
    const rz = 9.5 + 1.0 * Math.cos(a * 3);
    pvPlayPoly.push([-1011 + Math.cos(a) * rx, 616 + Math.sin(a) * rz]);
  }
  pad(pvPlayPoly, 0xcba97a, 0.9);

  // Main Pavilion Concrete Plaza (-1013, 593) & Small West Shelter Pad (-1151, 490)
  const pvPavPoly: Point[] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    pvPavPoly.push([-1013 + Math.cos(a) * 6.4, 593 + Math.sin(a) * 6.4]);
  }
  pad(pvPavPoly, 0xdcd7cb, 0.98);
  pad(rectangle(frame(-1151, 490, -0.4), 6.2, 5.2), 0xdcd7cb, 0.96);

  // Iconic Concrete Perimeter Walking Loop & Satellite Connectors
  const pvLoopPts: Point[] = [
    [-1088, 426],
    [-1068, 430],
    [-1046, 446],
    [-1026, 474],
    [-1012, 508],
    [-1006, 544],
    [-1007, 566],
    [-1015, 582],
    [-1028, 590],
    [-1046, 588],
    [-1064, 578],
    [-1088, 568],
    [-1110, 550],
    [-1128, 526],
    [-1142, 498],
    [-1146, 476],
    [-1138, 452],
    [-1120, 434],
    [-1098, 426],
    [-1088, 426],
  ];
  sidewalk(pvLoopPts, 2.6);
  sidewalk(
    [
      [-1142, 498],
      [-1169.8, 507.58],
    ],
    2.5,
  );
  sidewalk(
    [
      [-1145, 488],
      [-1147.8, 491.0],
    ],
    2.2,
  );
  // North corner sidewalk aligned directly with North Douglas Canal trail (-1096.5, 389) across the street + real crosswalk!
  sidewalk(
    [
      [-1088, 426],
      [-1086, 403],
      [-1091.5, 394.0],
    ],
    2.8,
  );
  const northCwFrame = frame(-1092.3, 393.1, -Math.PI / 4);
  for (let i = -2; i <= 2; i++) {
    paint([northCwFrame(i * 1.45, -3.4), northCwFrame(i * 1.45, 3.4)], 0.65, 1.24, 0xfaf7ef);
  }
  sidewalk(
    [
      [-1015, 582],
      [-1015.5, 587.4],
    ],
    2.5,
  );
  sidewalk(
    [
      [-1007.8, 597.5],
      [-994, 612],
      [-967.85, 634.55],
    ],
    2.5,
  );
  sidewalk(
    [
      [-1038, 590],
      [-1032, 616],
      [-1012, 646],
    ],
    2.5,
  );
  // Crosswalk stripes across Piñon Valley Rd at south park entrance (-1014, 648)
  const cwFrame = frame(-1014, 648, -0.78);
  for (let i = -2; i <= 2; i++) {
    paint([cwFrame(i * 1.6, -3.2), cwFrame(i * 1.6, 3.2)], 0.72, 1.24, 0xfaf7ef);
  }

  const drops: Array<{ object: THREE.Group; y: number; start: number }> = [];
  function footprintMaxY(x: number, z: number, w: number, d: number, angle: number): number {
    const at = frame(x, z, angle);
    let maxY = sampler.getHeight(x, z);
    for (const su of [-0.5, 0, 0.5]) {
      for (const sv of [-0.5, 0, 0.5]) {
        const [px, pz] = at(su * w, sv * d);
        maxY = Math.max(maxY, sampler.getHeight(px, pz));
      }
    }
    return maxY;
  }

  function assembly(x: number, z: number, angle: number, start: number, overrideY?: number): THREE.Group {
    const object = new THREE.Group();
    const y = overrideY ?? sampler.getHeight(x, z);
    object.position.set(x, y, z);
    object.rotation.y = -angle;
    group.add(object);
    drops.push({ object, y, start });
    return object;
  }

  const cube = new THREE.BoxGeometry();
  type LandmarkMaterial = THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;
  const materials = new Map<number, LandmarkMaterial>();
  function getMat(color: number, roughness = 0.78): LandmarkMaterial {
    let m = materials.get(color);
    if (!m) {
      m = lowPower ? new THREE.MeshLambertMaterial({ color, flatShading: true }) : new THREE.MeshStandardMaterial({ color, flatShading: true, roughness });
      materials.set(color, m);
    }
    return m;
  }

  interface PendingBlock {
    color: number;
    w: number;
    h: number;
    d: number;
    x: number;
    y: number;
    z: number;
  }
  const pendingBlocks = new Map<THREE.Group, PendingBlock[]>();
  const mergedBlockMat: LandmarkMaterial = lowPower
    ? new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })
    : new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.78 });

  function block(parent: THREE.Group, color: number, w: number, h: number, d: number, x: number, y: number, z: number): void {
    let queue = pendingBlocks.get(parent);
    if (!queue) {
      queue = [];
      pendingBlocks.set(parent, queue);
    }
    queue.push({ color, w, h, d, x, y, z });
  }

  function flushPendingBlocks(): void {
    const colTmp = new THREE.Color();
    for (const [parent, queue] of pendingBlocks) {
      if (queue.length === 0) continue;
      const vertCount = queue.length * 24;
      const idxCount = queue.length * 36;
      const pos = new Float32Array(vertCount * 3);
      const norm = new Float32Array(vertCount * 3);
      const col = new Float32Array(vertCount * 3);
      const idx = vertCount <= 65535 ? new Uint16Array(idxCount) : new Uint32Array(idxCount);

      let vBase = 0;
      let iBase = 0;
      for (let b = 0; b < queue.length; b++) {
        const item = queue[b];
        const hx = item.w * 0.5;
        const hy = item.h * 0.5;
        const hz = item.d * 0.5;
        const x = item.x;
        const y = item.y;
        const z = item.z;
        colTmp.setHex(item.color);
        const r = colTmp.r;
        const g = colTmp.g;
        const bl = colTmp.b;

        const pushVert = (vx: number, vy: number, vz: number, nx: number, ny: number, nz: number): void => {
          const o = vBase * 3;
          pos[o] = vx;
          pos[o + 1] = vy;
          pos[o + 2] = vz;
          norm[o] = nx;
          norm[o + 1] = ny;
          norm[o + 2] = nz;
          col[o] = r;
          col[o + 1] = g;
          col[o + 2] = bl;
          vBase++;
        };
        const pushQuad = (base: number): void => {
          idx[iBase++] = base;
          idx[iBase++] = base + 2;
          idx[iBase++] = base + 1;
          idx[iBase++] = base + 2;
          idx[iBase++] = base + 3;
          idx[iBase++] = base + 1;
        };

        // +X
        let f = vBase;
        pushVert(x + hx, y + hy, z + hz, 1, 0, 0);
        pushVert(x + hx, y + hy, z - hz, 1, 0, 0);
        pushVert(x + hx, y - hy, z + hz, 1, 0, 0);
        pushVert(x + hx, y - hy, z - hz, 1, 0, 0);
        pushQuad(f);
        // -X
        f = vBase;
        pushVert(x - hx, y + hy, z - hz, -1, 0, 0);
        pushVert(x - hx, y + hy, z + hz, -1, 0, 0);
        pushVert(x - hx, y - hy, z - hz, -1, 0, 0);
        pushVert(x - hx, y - hy, z + hz, -1, 0, 0);
        pushQuad(f);
        // +Y
        f = vBase;
        pushVert(x - hx, y + hy, z - hz, 0, 1, 0);
        pushVert(x + hx, y + hy, z - hz, 0, 1, 0);
        pushVert(x - hx, y + hy, z + hz, 0, 1, 0);
        pushVert(x + hx, y + hy, z + hz, 0, 1, 0);
        pushQuad(f);
        // -Y
        f = vBase;
        pushVert(x - hx, y - hy, z + hz, 0, -1, 0);
        pushVert(x + hx, y - hy, z + hz, 0, -1, 0);
        pushVert(x - hx, y - hy, z - hz, 0, -1, 0);
        pushVert(x + hx, y - hy, z - hz, 0, -1, 0);
        pushQuad(f);
        // +Z
        f = vBase;
        pushVert(x - hx, y + hy, z + hz, 0, 0, 1);
        pushVert(x + hx, y + hy, z + hz, 0, 0, 1);
        pushVert(x - hx, y - hy, z + hz, 0, 0, 1);
        pushVert(x + hx, y - hy, z + hz, 0, 0, 1);
        pushQuad(f);
        // -Z
        f = vBase;
        pushVert(x + hx, y + hy, z - hz, 0, 0, -1);
        pushVert(x - hx, y + hy, z - hz, 0, 0, -1);
        pushVert(x + hx, y - hy, z - hz, 0, 0, -1);
        pushVert(x - hx, y - hy, z - hz, 0, 0, -1);
        pushQuad(f);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      const mesh = new THREE.Mesh(geo, mergedBlockMat);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
    }
    pendingBlocks.clear();
  }

  // Level Athletic Plateaus (Football Field / Track + Tennis Courts with sloped grassy embankments)
  const flatPositions: number[] = [];
  const flatColors: number[] = [];
  const flatIndices: number[] = [];
  function pushFlatV(x: number, y: number, z: number, col: THREE.Color): number {
    flatPositions.push(x, y, z);
    flatColors.push(col.r, col.g, col.b);
    return flatPositions.length / 3 - 1;
  }
  function flatPad(points: Point[], hex: number, y: number): void {
    const col = new THREE.Color(hex);
    const contourPts: THREE.Vector2[] = [];
    for (const [x, z] of points) contourPts.push(new THREE.Vector2(x, z));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(contourPts, [])) {
      const ia = pushFlatV(points[a][0], y, points[a][1], col);
      const ib = pushFlatV(points[b][0], y, points[b][1], col);
      const ic = pushFlatV(points[c][0], y, points[c][1], col);
      flatIndices.push(ia, ic, ib);
    }
  }
  function flatLine(points: Point[], width: number, y: number, hex = 0xfff9ea): void {
    const col = new THREE.Color(hex);
    const hw = width / 2;
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const [bx, bz] = points[i];
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 1e-4) continue;
      const nx = -(bz - az) / len;
      const nz = (bx - ax) / len;
      const i0 = pushFlatV(ax - nx * hw, y, az - nz * hw, col);
      const i1 = pushFlatV(ax + nx * hw, y, az + nz * hw, col);
      const i2 = pushFlatV(bx - nx * hw, y, bz - nz * hw, col);
      const i3 = pushFlatV(bx + nx * hw, y, bz + nz * hw, col);
      flatIndices.push(i0, i2, i1, i1, i2, i3);
    }
  }
  function bermSkirt(topRing: Point[], baseRing: Point[], topY: number, hex: number): void {
    const col = new THREE.Color(hex);
    const n = topRing.length;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [tx0, tz0] = topRing[i];
      const [tx1, tz1] = topRing[j];
      const [bx0, bz0] = baseRing[i];
      const [bx1, bz1] = baseRing[j];
      const by0 = Math.min(topY - 0.6, sampler.getHeight(bx0, bz0) - 1.8);
      const by1 = Math.min(topY - 0.6, sampler.getHeight(bx1, bz1) - 1.8);
      const t0 = pushFlatV(tx0, topY, tz0, col);
      const t1 = pushFlatV(tx1, topY, tz1, col);
      const b0 = pushFlatV(bx0, by0, bz0, col);
      const b1 = pushFlatV(bx1, by1, bz1, col);
      flatIndices.push(t0, b0, t1, t1, b0, b1);
    }
  }

  const fields = osm.sportsFields;
  const track = fields.find((f) => f.sport === 'running' && f.points.length > 10);
  const football = fields.find((f) => f.sport === 'american_football');
  const field = frame(-571.8, -681.6, 0.766);
  const makeOval = (straightHalf: number, radius: number, segs = 40): Point[] => {
    const pts: Point[] = [];
    for (let i = 0; i < segs; i++) {
      const t = (i / segs) * Math.PI * 2;
      pts.push(field(straightHalf * Math.sign(Math.cos(t)) + radius * Math.cos(t), radius * Math.sin(t)));
    }
    return pts;
  };
  const oval = makeOval(43, 36, 40);
  const fieldLevelY = footprintMaxY(-571.8, -681.6, 165, 84, 0.766) + 1.8;
  const trackRimTop = makeOval(48, 45, 36);
  const trackRimBase = makeOval(56, 63, 36);
  bermSkirt(trackRimTop, trackRimBase, fieldLevelY, 0x679141);
  flatPad(trackRimTop, 0x729d49, fieldLevelY);
  flatPad(track?.points ?? oval, 0xb95a42, fieldLevelY + 0.32);
  flatPad(football?.points ?? rectangle(field, 110, 49), 0x6fa848, fieldLevelY + 0.62);
  for (let i = -5; i <= 5; i++) flatLine([field(i * 9.144, -24), field(i * 9.144, 24)], 0.85, fieldLevelY + 0.88);
  for (const side of [-1, 1]) {
    flatLine([field(-54, side * 24), field(54, side * 24)], 0.85, fieldLevelY + 0.88);
    const [gx, gz] = field(side * 54, 0);
    const goal = assembly(gx, gz, 0.766, 0.51, fieldLevelY + 0.62);
    block(goal, 0xffca30, 0.8, 6, 0.8, 0, 3, 0);
    block(goal, 0xffca30, 0.8, 0.8, 8, 0, 6, 0);
    for (const end of [-1, 1]) {
      block(goal, 0xffca30, 0.7, 6, 0.7, 0, 9, end * 3.7);
      const [px, pz] = field(side * 45, end * 44);
      const pole = assembly(px, pz, 0.766, 0.53 + side * 0.025 + end * 0.015, fieldLevelY);
      block(pole, 0x85919b, 1.25, 29, 1.25, 0, 14, 0);
      block(pole, 0x505963, 9, 4, 1.6, 0, 29, 0);
      for (const u of [-3, 0, 3]) block(pole, 0xfff5cd, 2.4, 3, 0.7, u, 29, -end);
    }
  }
  const [sx, sz] = field(0, -41);
  const stands = assembly(sx, sz, 0.766, 0.46, fieldLevelY + 0.15);
  for (let i = 0; i < 5; i++) block(stands, i % 2 ? 0xb1bec8 : 0xd9dfe1, 51, 5 + i, 2.5, 0, i / 2, 5 - 2.5 * i);

  const tennisLevelY = footprintMaxY(-436.5, -662.9, 42, 40, 0) + 1.2;
  const tennisTopRing: Point[] = [
    [-457, -681],
    [-416, -681],
    [-416, -644],
    [-457, -644],
  ];
  const tennisBaseRing: Point[] = [
    [-465, -686],
    [-408, -686],
    [-408, -636],
    [-465, -636],
  ];
  bermSkirt(tennisTopRing, tennisBaseRing, tennisLevelY, 0x679141);
  flatPad(tennisTopRing, 0xd4cfc2, tennisLevelY);
  // Graded concrete walkway ramping smoothly from the Eagleview school sidewalk up onto the raised tennis deck
  {
    const rampCol = new THREE.Color(0xe4dfd1);
    const rLowY = sampler.getHeight(-406, -666) + 1.22;
    const rHighY = tennisLevelY + 0.08;
    const i0 = pushFlatV(-416.2, rHighY, -668.2, rampCol);
    const i1 = pushFlatV(-416.2, rHighY, -663.8, rampCol);
    const i2 = pushFlatV(-406.0, rLowY, -668.2, rampCol);
    const i3 = pushFlatV(-406.0, rLowY, -663.8, rampCol);
    flatIndices.push(i0, i2, i1, i1, i2, i3);
  }
  const courts = fields.filter((f) => f.sport === 'tennis');
  for (let i = 0; i < 2; i++) {
    const at = frame(-444.8 + i * 16.5, -662.9, 0);
    const court = courts[i]?.points ?? rectangle(at, 11, 24);
    flatPad(rectangle(at, 15, 29), 0xc36849, tennisLevelY + 0.25);
    flatPad(court, i ? 0x417cb5 : 0xa64434, tennisLevelY + 0.5);
    flatLine([...court, court[0]], 0.55, tennisLevelY + 0.76);
    flatLine([at(-5.5, 0), at(5.5, 0)], 0.7, tennisLevelY + 0.78);
    flatLine([at(0, -7), at(0, 7)], 0.45, tennisLevelY + 0.76);
    const net = assembly(-444.8 + i * 16.5, -662.9, 0, 0.5, tennisLevelY + 0.5);
    block(net, 0xeef1f3, 12.2, 1.35, 0.22, 0, 0.75, 0);
    block(net, 0x3b444d, 0.35, 1.6, 0.35, -6.1, 0.8, 0);
    block(net, 0x3b444d, 0.35, 1.6, 0.35, 6.1, 0.8, 0);
  }
  const flatGeo = new THREE.BufferGeometry();
  flatGeo.setAttribute('position', new THREE.Float32BufferAttribute(flatPositions, 3));
  flatGeo.setAttribute('color', new THREE.Float32BufferAttribute(flatColors, 3));
  flatGeo.setIndex(flatIndices);
  flatGeo.computeVertexNormals();
  const flatPavementMat = lowPower
    ? new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide, transparent: true })
    : new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide, transparent: true });
  const flatPavement = new THREE.Mesh(flatGeo, flatPavementMat);
  flatPavement.castShadow = false;
  flatPavement.receiveShadow = true;
  group.add(flatPavement);

  const diamond = frame(-318, -583, -0.36);
  pad(fields.find((f) => f.sport === 'baseball')?.points ?? rectangle(frame(-297, -572, 0), 57, 60), 0x81ac54, 1.3);
  const bases = [diamond(1, 1), diamond(21, 1), diamond(21, 21), diamond(1, 21)];
  pad(bases, 0xd99358, 1.8);
  paint([...bases, bases[0]], 0.8);
  pad([diamond(5, 5), diamond(17, 5), diamond(17, 17), diamond(5, 17)], 0x87ae53, 2.2);

  // Keep the real footprint and flat roof. Model the rolled edges, inset roof
  // and glass separately so the trim catches sunlight from every tour angle.
  const campusMat = lowPower ? new THREE.MeshLambertMaterial({ vertexColors: true }) : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.76 });
  const groundShadows: LandmarksHandle['groundShadows'] = [];
  const gardenTrees: Array<[number, number, number]> = [];
  function campus(parent: THREE.Group, w: number, d: number, h: number, wall: number, roof: number, garden?: 'sanborn' | 'south' | 'entegris'): void {
    const parts: THREE.BufferGeometry[] = [];
    const ivory = 0xffefd2;
    function rounded(color: number, width: number, height: number, depth: number, radius: number, y: number): void {
      parts.push(paintNonIndexed(new RoundedBoxGeometry(width, height, depth, lowPower ? 1 : 2, radius).translate(0, y, 0), color));
    }
    rounded(wall, w, h + 24, d, 3.2, (h - 24) / 2);
    rounded(ivory, w + 3, 3.6, d + 3, 1.7, h);
    rounded(roof, w - 3, 1.5, d - 3, 0.74, h + 1.25);
    const at = frame(parent.position.x, parent.position.z, -parent.rotation.y);
    // One coarse pass per campus, then check only nearby roads for each tree.
    const reach = Math.hypot(w, d) / 2 + 6 + 9;
    const { x: cx, z: cz } = parent.position;
    const nearby = garden
      ? roadSegments.filter(([ax, az, bx, bz]) => Math.min(ax, bx) <= cx + reach && Math.max(ax, bx) >= cx - reach && Math.min(az, bz) <= cz + reach && Math.max(az, bz) >= cz - reach)
      : [];
    for (const side of [-1, 1]) {
      for (const end of [false, true]) {
        const span = end ? d : w;
        const edge = (end ? w : d) / 2;
        const bays = Math.max(1, Math.floor((span - 6) / 11));
        const pitch = (span - 6) / bays;
        for (let i = 0; i < bays; i++) {
          const u = (i - (bays - 1) / 2) * pitch;
          function detail(color: number, width: number, height: number, depth: number, y: number, offset: number): void {
            const v = side * (edge + offset);
            block(parent, color, end ? depth : width, height, end ? width : depth, end ? v : u, y, end ? u : v);
          }
          const [sx, sz] = end ? at(side * edge, u) : at(u, side * edge);
          const grade = sampler.getHeight(sx, sz) - parent.position.y;
          for (let y = h - 4.8; y >= grade + 3; y -= 6.1) {
            detail(ivory, pitch * 0.79, 4.7, 1.1, y, 0);
            detail(0x41718a, pitch * 0.63, 3.3, 0.5, y, 0.56);
            detail(0x92d8e5, pitch * 0.63, 0.9, 0.54, y + 1.16, 0.56);
            detail(ivory, 0.55, 3.4, 0.65, y, 0.59);
          }
          groundShadows.push({ x: sx, z: sz, r: 9 });
          if (!garden) continue;
          // Leave the annex and cooling units clear on the south campus.
          if (garden === 'south' && (end ? side < 0 && Math.abs(u) < 32 : side > 0 && u > -58 && u < 46)) continue;
          if (Math.abs(u) < 16) continue;
          const v = side * (edge + 6);
          const [x, z] = end ? at(v, u) : at(u, v);
          if (nearestRoadPoint(x, z, 9, nearby)) continue;
          gardenTrees.push([x, z, 0.85 + 0.44 * Math.sin(i * 1.7 + side) ** 2]);
        }
      }
    }
    const shell = new THREE.Mesh(mergeGeometries(parts), campusMat);
    shell.castShadow = shell.receiveShadow = true;
    parent.add(shell);
  }

  function wing(x: number, z: number, w: number, d: number, h: number, roof: number, angle: number, start: number): THREE.Group {
    const baseY = footprintMaxY(x, z, w, d, angle);
    const building = assembly(x, z, angle, start, baseY);
    campus(building, w, d, h, 0xf6b484, roof);
    block(building, 0xb8bec2, 10, 2.2, 6, -w / 4, h + 2, 0);
    block(building, 0xa8afb5, 8, 2.0, 5, w / 5, h + 1.9, 2);
    return building;
  }

  // Eagleview Middle School buildings
  const evNwWing = wing(-335, -714, 74, 34, 13, 0x769caa, 0.42, 0.38);
  block(evNwWing, 0x445565, 16, 9, 4, 10, 4.5, -17);
  block(evNwWing, 0xbd5739, 24, 1.8, 10, 10, 9.2, -20);
  const evSeWing = wing(-258, -672, 96, 34, 14, 0x769caa, 0.42, 0.41);
  block(evSeWing, 0xe5e0d4, 24, 15 + 18, 16, 30, (15 - 18) / 2, -14);
  // Keep the annex cap above the main roof (y = 16) where they overlap.
  block(evSeWing, 0xeceff2, 26, 2, 18, 30, 16, -14);
  wing(-354, -634, 68, 38, 15, 0xda7552, 0.4, 0.43);
  wing(-316, -619, 24, 28, 12, 0xe8945f, 0.4, 0.45);
  // Elevated enclosed skybridge spanning cleanly ABOVE the campus road (with piers outside the roadway!)
  const skybridge = assembly(-312, -660, -1.16, 0.47, footprintMaxY(-312, -660, 46, 9, -1.16));
  block(skybridge, 0x4b5f72, 46, 5.2, 9, 0, 11.4, 0);
  block(skybridge, 0x3b444d, 48, 1.6, 10.2, 0, 14.5, 0);
  block(skybridge, 0xc9c3b6, 3.2, 11.5, 7.6, -16.5, 3.6, 0);
  block(skybridge, 0xc9c3b6, 3.2, 11.5, 7.6, 16.5, 3.6, 0);
  const shed = assembly(-476, -710, 0, 0.48);
  block(shed, 0x9b7e5e, 10, 6, 12, 0, 3, 0);
  block(shed, 0x6b4b34, 11.5, 1.4, 13.5, 0, 6.2, 0);
  const ringCenters: Point[] = [
    [-288, -614],
    [-278, -610],
    [-268, -606],
  ];
  for (const [rx, rz] of ringCenters) {
    const ringPts: Point[] = [];
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * Math.PI * 2;
      ringPts.push([rx + Math.cos(a) * 4.2, rz + Math.sin(a) * 4.2]);
    }
    pad(ringPts, 0xd4bb8a, 1.24);
  }

  // Vindicator Pond & natural reeds
  const pondCx = -764;
  const pondCz = -878;
  avoidBoxes.push({ minX: pondCx - 38, maxX: pondCx + 34, minZ: pondCz - 30, maxZ: pondCz + 30 });
  const pondMarshOuter: Point[] = [
    [-789, -899],
    [-766, -900],
    [-744, -893],
    [-737, -877],
    [-746, -859],
    [-769, -854],
    [-793, -860],
    [-801, -876],
    [-796, -891],
  ];
  const pondMarshInner: Point[] = [
    [-784, -894],
    [-764, -896],
    [-748, -889],
    [-743, -876],
    [-750, -863],
    [-769, -859],
    [-787, -865],
    [-793, -877],
    [-789, -888],
  ];
  const pondWater: Point[] = [
    [-758, -891],
    [-752, -886],
    [-748, -877],
    [-752, -868],
    [-762, -864],
    [-775, -865],
    [-783, -871],
    [-782, -879],
    [-773, -882],
    [-766, -888],
  ];
  pad(pondMarshOuter, 0x7a8545, 0.48);
  pad(pondMarshInner, 0x9b7e48, 0.78);
  const waterPts: THREE.Vector2[] = [];
  for (const [x, z] of pondWater) waterPts.push(new THREE.Vector2(x - pondCx, -(z - pondCz)));
  const waterGeo = new THREE.ShapeGeometry(new THREE.Shape(waterPts), 2);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x2f7d99,
    emissive: 0x102c38,
    emissiveIntensity: 0.25,
    roughness: 0.16,
    metalness: 0.28,
    transparent: true,
  });
  waterMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = waterTimeUniform;
    shader.uniforms.uSunDir = { value: new THREE.Vector3(0.55, 0.45, 0.45).normalize() };
    shader.uniforms.uSkyZenith = { value: new THREE.Color('#6eaee0') };
    shader.uniforms.uSkyHorizon = { value: new THREE.Color('#d8ecfa') };
    shader.uniforms.uDeepColor = { value: new THREE.Color('#237b9c') };
    shader.uniforms.uShallowColor = { value: new THREE.Color('#47b2c4') };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vPondPos;
varying vec3 vWaterWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vPondPos = position.xz;
vWaterWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
varying vec2 vPondPos;
varying vec3 vWaterWorldPos;`,
      )
      .replace(
        '#include <opaque_fragment>',
        `float t = uTime;
vec2 p = vPondPos;
float w1 = sin(dot(p, vec2(0.85, 0.52)) + t * 1.45);
float w2 = sin(dot(p, vec2(-0.62, 0.94)) - t * 1.15);
float w3 = sin(dot(p, vec2(0.28, -1.35)) + t * 1.85);
vec2 grad =
  cos(dot(p, vec2(0.85, 0.52)) + t * 1.45) * vec2(0.85, 0.52) * 0.036 +
  cos(dot(p, vec2(-0.62, 0.94)) - t * 1.15) * vec2(-0.62, 0.94) * 0.028 +
  cos(dot(p, vec2(0.28, -1.35)) + t * 1.85) * vec2(0.28, -1.35) * 0.018;
vec3 waterN = normalize(vec3(-grad.x, 1.0, -grad.y));
vec3 viewW = normalize(cameraPosition - vWaterWorldPos);
float ndv = clamp(dot(waterN, viewW), 0.0, 1.0);
float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 4.0);
vec3 reflDir = reflect(-viewW, waterN);
vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, smoothstep(0.0, 0.65, max(reflDir.y, 0.0)));
vec3 halfVec = normalize(uSunDir + viewW);
float spec = pow(max(dot(waterN, halfVec), 0.0), 96.0);
float shimmer = pow(max(dot(waterN, halfVec), 0.0), 18.0) * 0.14;
float edgeDist = length(p * vec2(1.0 / 17.5, 1.0 / 13.5));
float shallow = smoothstep(0.45, 1.02, edgeDist);
float rippleTone = (w1 + w2 + w3) * 0.025;
vec3 baseWater = mix(uDeepColor, uShallowColor, shallow) + vec3(0.02, 0.04, 0.05) * rippleTone;
vec3 waterCol = mix(outgoingLight * 0.45 + baseWater * 0.65, skyRefl, clamp(fresnel * 0.55, 0.06, 0.52));
waterCol += vec3(1.0, 0.95, 0.82) * (spec * 1.35 + shimmer);
outgoingLight = waterCol;
#include <opaque_fragment>`,
      );
  };
  waterMat.customProgramCacheKey = () => 'ute-pond-water';
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.name = 'vindicator-pond-water';
  waterMesh.position.set(pondCx, sampler.getHeight(pondCx, pondCz) + 1.08, pondCz);
  waterMesh.receiveShadow = true;
  group.add(waterMesh);

  const pondDecor = assembly(pondCx, pondCz, 0, 0.5);
  const reedClumps: Point[] = [
    [-786, -886],
    [-782, -891],
    [-774, -893],
    [-764, -894],
    [-752, -891],
    [-744, -882],
    [-745, -869],
    [-754, -861],
    [-768, -858],
    [-783, -862],
    [-790, -873],
    [-779, -884],
    [-769, -890],
    [-749, -864],
  ];
  const reedColors = [0x6e853c, 0x867c41, 0x5c7737, 0x9c8248];
  for (let i = 0; i < reedClumps.length; i++) {
    const [rx, rz] = reedClumps[i];
    const lx = rx - pondCx;
    const lz = rz - pondCz;
    const h = 1.6 + (i % 3) * 0.45;
    block(pondDecor, reedColors[i % reedColors.length], 0.42, h, 0.42, lx, h / 2 + 0.5, lz);
    block(pondDecor, reedColors[(i + 1) % reedColors.length], 0.38, h * 0.85, 0.38, lx + 0.85, h * 0.42 + 0.5, lz - 0.65);
    block(pondDecor, reedColors[(i + 2) % reedColors.length], 0.36, h * 0.72, 0.36, lx - 0.7, h * 0.36 + 0.5, lz + 0.55);
  }

  // Vindicator Meadow Y-Shaped Wooden Boardwalk
  pad(
    [
      [-845, -912],
      [-820, -910],
      [-802, -898],
      [-812, -874],
      [-836, -862],
      [-860, -870],
      [-864, -892],
    ],
    0x7e8a48,
    0.42,
  );
  surface.strip(
    sampler,
    drape(
      [
        [-765, -905],
        [-752, -903],
        [-739.55, -898.33],
      ],
      sampler,
      5,
      1.08,
    ),
    5.4,
    1.08,
    0xdcc9a0,
  );
  const plankColors = [0xc48e54, 0xb37c46, 0xce9a62, 0xa8713e];
  let plankIndex = 0;
  function addBoardwalkRun(pts: Point[], width = 7.8): void {
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1];
      const [bx, bz] = pts[i];
      const segLen = Math.hypot(bx - ax, bz - az);
      const segAngle = Math.atan2(bz - az, bx - ax);
      const steps = Math.max(2, Math.round(segLen / 2.4));
      const stepLen = segLen / steps;
      for (let s = 0; s < steps; s++) {
        const f = (s + 0.5) / steps;
        const px = ax + (bx - ax) * f;
        const pz = az + (bz - az) * f;
        const py = sampler.getHeight(px, pz);
        const plankGroup = assembly(px, pz, segAngle, 0.48 + (plankIndex % 6) * 0.01, py);
        block(plankGroup, plankColors[plankIndex % plankColors.length], stepLen * 0.82, 0.56, width, 0, 1.27, 0);
        for (const side of [-1, 1]) {
          block(plankGroup, 0x7b4c26, stepLen + 0.2, 0.76, 0.68, 0, 1.44, side * (width / 2 - 0.1));
          if (plankIndex % 3 === 0) {
            block(plankGroup, 0x5c381c, 0.8, 3.0, 0.8, 0, 0.65, side * (width / 2 + 0.05));
          }
        }
        plankIndex++;
      }
    }
  }
  addBoardwalkRun(
    [
      [-795, -914],
      [-793, -905],
    ],
    7.8,
  );
  addBoardwalkRun(
    [
      [-793, -905],
      [-802, -888],
      [-812, -871],
    ],
    7.8,
  );
  addBoardwalkRun(
    [
      [-793, -905],
      [-779, -906],
      [-765, -905],
    ],
    7.2,
  );
  const yJunc = assembly(-793, -905, 0.25, 0.49, sampler.getHeight(-793, -905));
  block(yJunc, 0xc28b52, 8.6, 0.62, 8.6, 0, 1.3, 0);

  // Ute Valley Stone Arch straddling over the nearest straight trail segment to 38°55'06.0"N 104°51'08.5"W.
  // Geometry and pale Laramie sandstone palette follow both the north-side reference photo and the 3D Polycam scan:
  //   -X = east/uphill (left in north view): pinched foot, rounded shoulder, massive flat-topped angular table boulder, and stepped rear crag/talus.
  //   +X = west/downhill (right in north view): drum pillar with mid-height weathering waist, overhanging brow, and two-step tapered turret.
  // Safe ground clearances (trail casing is ±4.1m; parallel South trail near edge is ~+14.4m):
  //   left pillar/outcrop x <= -4.8m, right pillar/brow x in [+4.8m, +13.6m].
  const { x: archX, z: archZ, angle: archAngle } = resolveUteArchPlacement(sampler, trailPaths);
  const archFrame = frame(archX, archZ, archAngle);
  avoidBoxes.push(bounds([archFrame(-22.5, -8.0), archFrame(14.5, -8.0), archFrame(14.5, 6.5), archFrame(-22.5, 6.5)]));

  const archBaseY = sampler.getHeight(archX, archZ);
  const archGroup = assembly(archX, archZ, archAngle, 0.44, archBaseY);
  const cosArch = Math.cos(archAngle);
  const sinArch = Math.sin(archAngle);
  const archGroundY = (lx: number, lz: number): number => {
    const wx = archX + lx * cosArch - lz * sinArch;
    const wz = archZ + lx * sinArch + lz * cosArch;
    return sampler.getHeight(wx, wz) - archBaseY;
  };
  const minArchGroundY = (lx: number, lz: number, rx: number, rz: number): number =>
    Math.min(archGroundY(lx, lz), archGroundY(lx - rx, lz), archGroundY(lx + rx, lz), archGroundY(lx, lz - rz), archGroundY(lx, lz + rz));

  const archMat: LandmarkMaterial = lowPower ? new THREE.MeshLambertMaterial({ vertexColors: true }) : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.0 });

  interface SandstoneOpts {
    seed: number;
    x: number;
    y: number;
    z: number;
    rx: number;
    ry: number;
    rz: number;
    topTaper?: number;
    botTaper?: number;
    /** 0 = flat-topped blocky cylinder, 1 = rounded pillowed sandstone dome/boulder. */
    roundTop?: number;
    roundBot?: number;
    /** Radial pinch factor (0..0.4) creating a horizontal weathering groove/neck. */
    waistPinch?: number;
    /** Normalized height vy in [-1, 1] of the pinch center. */
    waistY?: number;
    /** 0..1 factor flattening vertices above vy > 0.42 into a crisp polygonal table. */
    flatTop?: number;
    radialSegs?: number;
    heightSegs?: number;
    strata?: number;
    jag?: number;
    rotX?: number;
    rotY?: number;
    rotZ?: number;
    baseHex?: number;
    topHex?: number;
    seamHex?: number;
    stainHex?: number;
    lichenHex?: number;
  }

  const archParts: THREE.BufferGeometry[] = [];
  const archEuler = new THREE.Euler();
  const archMat4 = new THREE.Matrix4();
  const archColTmp = new THREE.Color();
  const archBaseCol = new THREE.Color();
  const archTopCol = new THREE.Color();
  const archSeamCol = new THREE.Color();
  const archStainCol = new THREE.Color();
  const archLichenCol = new THREE.Color();

  function addSandstone(opts: SandstoneOpts): void {
    const radialSegs = opts.radialSegs ?? 10;
    const heightSegs = opts.heightSegs ?? 5;
    const strata = opts.strata ?? 0.16;
    const jag = opts.jag ?? 0.12;
    const roundTop = opts.roundTop ?? 0.55;
    const roundBot = opts.roundBot ?? 0.35;
    const waistPinch = opts.waistPinch ?? 0;
    const waistY = opts.waistY ?? 0;
    const flatTop = opts.flatTop ?? 0;
    const blockRng = createRng(opts.seed);

    // Deterministic per-angle and per-strata tables so seam vertices (u=0 and u=1) stay stitched.
    const angleNoise: number[] = [];
    for (let a = 0; a < radialSegs; a++) angleNoise.push((blockRng() - 0.5) * 2);
    const ringScale: number[] = [];
    const ringShiftY: number[] = [];
    for (let r = 0; r <= heightSegs; r++) {
      const t = r / heightSegs;
      const isCap = r === 0 || r === heightSegs;
      const ledge = Math.sin(t * Math.PI * (heightSegs + 0.6) + opts.seed * 0.7);
      ringScale.push(isCap ? THREE.MathUtils.lerp(0.94, 1.0, flatTop) : 1 + ledge * strata + (blockRng() - 0.5) * strata * 0.75);
      ringShiftY.push(isCap ? 0 : (blockRng() - 0.5) * 0.06);
    }

    const rawGeo = new THREE.CylinderGeometry(opts.topTaper ?? 0.9, opts.botTaper ?? 1.0, 2, radialSegs, heightSegs, false);
    const posAttr = rawGeo.getAttribute('position');
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vy = posAttr.getY(i);
      const vz = posAttr.getZ(i);
      const radial = Math.hypot(vx, vz);
      const tY = THREE.MathUtils.clamp((vy + 1) * 0.5, 0, 1);
      const rIdx = Math.min(heightSegs, Math.round(tY * heightSegs));
      // Blend cylindrical profile with an ellipsoidal dome at top/bottom so boulders look weathered, not flat-cut.
      const ellip = Math.sqrt(Math.max(0.08, 1 - vy * vy));
      const roundAmt = vy >= 0 ? roundTop : roundBot;
      const profile = THREE.MathUtils.lerp(1, ellip, roundAmt * Math.abs(vy));
      let mult = ringScale[rIdx] * profile;
      if (waistPinch > 0) {
        mult *= 1 - waistPinch * Math.exp(-(((vy - waistY) * 3.1) ** 2));
      }
      let ny = vy + ringShiftY[rIdx];
      if (radial > 1e-4) {
        const theta = Math.atan2(vz, vx);
        const aIdx = ((Math.round((theta / (Math.PI * 2)) * radialSegs) % radialSegs) + radialSegs) % radialSegs;
        const cellJitter = Math.sin(aIdx * 12.7 + rIdx * 31.3 + opts.seed) * jag;
        mult += (angleNoise[aIdx] * 0.55 + cellJitter * 0.55) * jag * profile;
      } else {
        ny += vy > 0 ? 0.14 * roundTop * (1 - flatTop) : -0.06 * roundBot;
      }
      if (flatTop > 0 && vy > 0.42) {
        ny = THREE.MathUtils.lerp(ny, 0.72 + (ny - 0.42) * 0.16, flatTop);
      }
      posAttr.setXYZ(i, vx * mult * opts.rx, ny * opts.ry, vz * mult * opts.rz);
    }

    const geo = rawGeo.toNonIndexed();
    rawGeo.dispose();
    geo.computeVertexNormals();

    const gPos = geo.getAttribute('position');
    const gNorm = geo.getAttribute('normal');
    const colors = new Float32Array(gPos.count * 3);
    archBaseCol.setHex(opts.baseHex ?? 0xdccfb8);
    archTopCol.setHex(opts.topHex ?? 0xf4eee0);
    archSeamCol.setHex(opts.seamHex ?? 0x645d52);
    archStainCol.setHex(opts.stainHex ?? 0xc8a36c);
    archLichenCol.setHex(opts.lichenHex ?? 0x726e65);

    for (let i = 0; i < gPos.count; i += 3) {
      const cy = (gPos.getY(i) + gPos.getY(i + 1) + gPos.getY(i + 2)) / 3;
      const cx = (gPos.getX(i) + gPos.getX(i + 1) + gPos.getX(i + 2)) / 3;
      const cz = (gPos.getZ(i) + gPos.getZ(i + 1) + gPos.getZ(i + 2)) / 3;
      const ny = gNorm.getY(i);
      const hT = THREE.MathUtils.clamp((cy / Math.max(0.1, opts.ry) + 1) * 0.5, 0, 1);

      archColTmp.copy(archBaseCol).lerp(archTopCol, THREE.MathUtils.clamp(hT * 0.65 + Math.max(0, ny) * 0.38, 0, 1));
      // Horizontal sedimentary bedding seams & dark undercut shading.
      const band = Math.abs(Math.sin(cy * 1.45 + opts.seed * 0.5));
      if (band < 0.24 || ny < -0.22) {
        archColTmp.lerp(archSeamCol, ny < -0.22 ? 0.45 : 0.26);
      }
      // Warm ochre/rust iron-staining patches on vertical sandstone faces.
      const stain = Math.sin(cx * 0.85 + cz * 1.2 + cy * 0.65 + opts.seed);
      if (stain > 0.48 && ny < 0.6) {
        archColTmp.lerp(archStainCol, (stain - 0.48) * 0.65);
      }
      // Subtle dark-gray weathering and lichen streaks on angled sandstone faces.
      const lichen = Math.sin(cx * 1.15 - cz * 0.95 + cy * 0.4 + opts.seed * 1.3);
      if (lichen > 0.56 && ny > -0.15 && ny < 0.78) {
        archColTmp.lerp(archLichenCol, (lichen - 0.56) * 0.55);
      }
      const jitter = Math.sin(cx * 7.3 + cy * 13.1 + cz * 5.9 + opts.seed) * 0.025;
      const r = THREE.MathUtils.clamp(archColTmp.r + jitter, 0, 1);
      const g = THREE.MathUtils.clamp(archColTmp.g + jitter, 0, 1);
      const b = THREE.MathUtils.clamp(archColTmp.b + jitter, 0, 1);
      for (let v = 0; v < 3; v++) {
        const o = (i + v) * 3;
        colors[o] = r;
        colors[o + 1] = g;
        colors[o + 2] = b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.deleteAttribute('uv');
    const creased = toCreasedNormals(geo, Math.PI / 4);
    archEuler.set(opts.rotX ?? 0, opts.rotY ?? 0, opts.rotZ ?? 0);
    archMat4.makeRotationFromEuler(archEuler).setPosition(opts.x, opts.y, opts.z);
    creased.applyMatrix4(archMat4);
    archParts.push(creased);
  }

  function addGroundedSandstone(opts: Omit<SandstoneOpts, 'y' | 'ry'> & { topY: number; minHeight?: number; sink?: number }): void {
    const gMin = minArchGroundY(opts.x, opts.z, opts.rx * 1.15, opts.rz * 1.15);
    const botY = Math.min(opts.topY - (opts.minHeight ?? 4), gMin - (opts.sink ?? 6.0));
    addSandstone({
      roundBot: 0,
      ...opts,
      y: (opts.topY + botY) * 0.5,
      ry: (opts.topY - botY) * 0.5,
    });
  }

  // Zone 1 — Stout downhill / west pillar (+X), inner arch haunch, giant bulbous overhanging shoulder, & inner-top turret knob.
  addGroundedSandstone({
    seed: 100,
    x: 7.6,
    z: 0.1,
    topY: 1.0,
    rx: 3.45,
    rz: 3.2,
    topTaper: 0.94,
    botTaper: 1.15,
    roundTop: 0.25,
    radialSegs: 9,
    heightSegs: 4,
    strata: 0.16,
    baseHex: 0xc9bca3,
    seamHex: 0x5d564c,
  });
  addGroundedSandstone({
    seed: 101,
    x: 7.45,
    z: 0.05,
    topY: 5.3,
    rx: 3.35,
    rz: 3.15,
    topTaper: 0.96,
    botTaper: 1.04,
    roundTop: 0.15,
    waistPinch: 0.06,
    waistY: 0.1,
    radialSegs: 9,
    heightSegs: 4,
    strata: 0.06,
    jag: 0.15,
    baseHex: 0xd5c8b0,
    seamHex: 0x625a4e,
  });
  // Rounded inner arch haunch fillet curving the upper-right corner of the arch hole cleanly into the pillar.
  addSandstone({
    seed: 102,
    x: 4.35,
    y: 4.6,
    z: 0.05,
    rx: 2.2,
    ry: 1.65,
    rz: 2.6,
    topTaper: 0.94,
    botTaper: 0.85,
    roundTop: 0.55,
    roundBot: 0.65,
    radialSegs: 9,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.14,
    rotZ: -0.35,
    baseHex: 0xdad0ba,
    topHex: 0xeee7d8,
  });
  // Massive bulbous overhanging right boulder-shoulder (stays inside x <= 13.0, clear of parallel trail at +14.4).
  addSandstone({
    seed: 103,
    x: 8.2,
    y: 7.05,
    z: 0.0,
    rx: 4.5,
    ry: 2.95,
    rz: 3.45,
    topTaper: 0.88,
    botTaper: 0.96,
    roundTop: 0.72,
    roundBot: 0.45,
    radialSegs: 11,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.18,
    rotZ: -0.06,
    baseHex: 0xe3d8c3,
    topHex: 0xf5efe3,
    lichenHex: 0x5f5d56,
  });
  addSandstone({
    seed: 104,
    x: 10.6,
    y: 6.55,
    z: -0.25,
    rx: 2.3,
    ry: 1.95,
    rz: 2.6,
    topTaper: 0.86,
    botTaper: 0.94,
    roundTop: 0.65,
    roundBot: 0.45,
    radialSegs: 9,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.16,
    rotZ: -0.14,
    baseHex: 0xddd1ba,
    topHex: 0xf2eadb,
  });
  // Chunky rounded-blocky turret knob positioned on the inner-top corner of the right shoulder.
  addSandstone({
    seed: 105,
    x: 6.45,
    y: 10.65,
    z: -0.1,
    rx: 1.9,
    ry: 2.0,
    rz: 1.75,
    topTaper: 0.58,
    botTaper: 1.08,
    roundTop: 0.62,
    roundBot: 0.2,
    flatTop: 0.22,
    radialSegs: 8,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.18,
    rotZ: -0.08,
    baseHex: 0xe6dcc8,
    topHex: 0xf6f2e6,
  });

  // Zone 2 — Massive thick interlocking arch lintel & rounded vault ceiling.
  addSandstone({
    seed: 201,
    x: 1.9,
    y: 7.1,
    z: 0.05,
    rx: 3.9,
    ry: 2.55,
    rz: 3.0,
    topTaper: 0.92,
    botTaper: 0.96,
    roundTop: 0.52,
    roundBot: 0.36,
    flatTop: 0.38,
    radialSegs: 10,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.18,
    rotZ: 0.08,
    baseHex: 0xe1d6c0,
    topHex: 0xf4eee1,
    seamHex: 0x585249,
    lichenHex: 0x585751,
  });
  addSandstone({
    seed: 202,
    x: -0.7,
    y: 6.35,
    z: 0.05,
    rx: 3.1,
    ry: 2.05,
    rz: 2.65,
    topTaper: 0.9,
    botTaper: 0.96,
    roundTop: 0.58,
    roundBot: 0.38,
    radialSegs: 10,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.16,
    rotZ: 0.14,
    baseHex: 0xe4dac6,
    topHex: 0xf5f0e4,
  });
  addSandstone({
    seed: 203,
    x: -3.55,
    y: 5.5,
    z: 0.1,
    rx: 2.95,
    ry: 1.85,
    rz: 2.55,
    topTaper: 0.86,
    botTaper: 0.94,
    roundTop: 0.68,
    roundBot: 0.42,
    radialSegs: 9,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.16,
    rotZ: 0.22,
    baseHex: 0xdfd4be,
    topHex: 0xf3ede0,
  });

  // Zone 3 — Uphill / east pinched-base bulbous pedestal & big rounded pillowy dome boulder (ground footprint <= -4.75m).
  addGroundedSandstone({
    seed: 301,
    x: -7.0,
    z: 0.05,
    topY: 3.9,
    rx: 2.25,
    rz: 2.2,
    topTaper: 1.08,
    botTaper: 0.92,
    roundTop: 0.15,
    radialSegs: 9,
    heightSegs: 4,
    strata: 0.06,
    jag: 0.15,
    baseHex: 0xcfc2aa,
    seamHex: 0x5f574c,
  });
  addSandstone({
    seed: 311,
    x: -6.45,
    y: 4.0,
    z: 0.1,
    rx: 3.15,
    ry: 1.75,
    rz: 2.85,
    topTaper: 0.98,
    botTaper: 0.88,
    roundTop: 0.52,
    roundBot: 0.62,
    radialSegs: 10,
    heightSegs: 4,
    strata: 0.06,
    jag: 0.16,
    rotZ: -0.05,
    baseHex: 0xd8cbb4,
    topHex: 0xeee7d7,
    seamHex: 0x625a4e,
  });
  addSandstone({
    seed: 302,
    x: -8.25,
    y: 8.15,
    z: 0.25,
    rx: 3.85,
    ry: 2.65,
    rz: 3.2,
    topTaper: 0.9,
    botTaper: 0.92,
    roundTop: 0.88,
    roundBot: 0.55,
    radialSegs: 11,
    heightSegs: 4,
    strata: 0.05,
    jag: 0.18,
    rotY: 0.1,
    rotZ: -0.06,
    baseHex: 0xe3d8c4,
    topHex: 0xf6f0e4,
  });
  addGroundedSandstone({
    seed: 307,
    x: -9.6,
    z: 1.4,
    topY: 5.8,
    rx: 2.2,
    rz: 1.9,
    topTaper: 0.96,
    botTaper: 1.12,
    roundTop: 0.3,
    flatTop: 0.4,
    radialSegs: 7,
    heightSegs: 3,
    strata: 0.16,
    jag: 0.16,
    baseHex: 0xd0c3aa,
  });

  // Zone 4 — Signature uphill scan outcrop: flat-topped angular table boulder, rounded back shoulder, stepped rear crag, and apron talus.
  addGroundedSandstone({
    seed: 303,
    x: -12.3,
    z: -2.6,
    topY: 10.6,
    rx: 4.6,
    rz: 3.9,
    topTaper: 0.96,
    botTaper: 1.06,
    roundTop: 0.12,
    flatTop: 0.92,
    radialSegs: 7,
    heightSegs: 5,
    strata: 0.14,
    jag: 0.22,
    rotX: 0.06,
    rotY: 0.38,
    rotZ: -0.08,
    baseHex: 0xded2bc,
    topHex: 0xf3ede0,
    seamHex: 0x5f584e,
  });
  addGroundedSandstone({
    seed: 304,
    x: -12.4,
    z: 1.7,
    topY: 9.8,
    rx: 3.3,
    rz: 2.7,
    topTaper: 0.88,
    botTaper: 1.12,
    roundTop: 0.72,
    radialSegs: 9,
    heightSegs: 5,
    strata: 0.18,
    jag: 0.2,
    rotY: -0.25,
    rotZ: -0.05,
    baseHex: 0xe2d7c2,
    topHex: 0xf4eee1,
  });
  addGroundedSandstone({
    seed: 305,
    x: -17.8,
    z: -1.4,
    topY: 13.4,
    rx: 3.6,
    rz: 3.4,
    topTaper: 0.82,
    botTaper: 1.18,
    roundTop: 0.22,
    flatTop: 0.45,
    radialSegs: 7,
    heightSegs: 5,
    strata: 0.2,
    jag: 0.24,
    rotY: 0.22,
    rotZ: -0.1,
    baseHex: 0xdccfb8,
    topHex: 0xf2ebdc,
    seamHex: 0x5c554b,
  });
  addGroundedSandstone({
    seed: 306,
    x: -19.2,
    z: 1.8,
    topY: 12.6,
    rx: 2.9,
    rz: 2.6,
    topTaper: 0.86,
    botTaper: 1.2,
    roundTop: 0.28,
    flatTop: 0.55,
    radialSegs: 7,
    heightSegs: 4,
    strata: 0.18,
    jag: 0.2,
    rotY: -0.35,
    rotZ: -0.08,
    baseHex: 0xd7cab2,
    topHex: 0xeee6d6,
  });
  addGroundedSandstone({
    seed: 308,
    x: -16.2,
    z: -5.4,
    topY: 9.6,
    rx: 2.1,
    rz: 1.8,
    topTaper: 0.88,
    botTaper: 1.12,
    roundTop: 0.55,
    flatTop: 0.25,
    radialSegs: 7,
    heightSegs: 4,
    strata: 0.16,
    jag: 0.18,
    rotY: 0.5,
    baseHex: 0xd5c8b0,
    topHex: 0xeee6d5,
  });
  addGroundedSandstone({
    seed: 309,
    x: -13.2,
    z: -6.3,
    topY: 7.4,
    rx: 1.5,
    rz: 1.3,
    topTaper: 0.9,
    botTaper: 1.15,
    roundTop: 0.25,
    flatTop: 0.6,
    radialSegs: 6,
    heightSegs: 3,
    strata: 0.14,
    jag: 0.18,
    rotY: 0.2,
    baseHex: 0xd2c4ab,
  });
  addGroundedSandstone({
    seed: 310,
    x: -10.8,
    z: -5.2,
    topY: 6.3,
    rx: 1.4,
    rz: 1.2,
    topTaper: 0.92,
    botTaper: 1.15,
    roundTop: 0.3,
    flatTop: 0.5,
    radialSegs: 6,
    heightSegs: 3,
    strata: 0.14,
    jag: 0.18,
    rotY: -0.4,
    baseHex: 0xcfc1a8,
  });

  if (archParts.length > 0) {
    const mergedArch = mergeGeometries(archParts, false);
    const archMesh = new THREE.Mesh(mergedArch, archMat);
    archMesh.castShadow = true;
    archMesh.receiveShadow = true;
    archGroup.add(archMesh);
  }

  // Sanborn, South White Campus, Entegris & Rockrimmon Shopping Center
  avoidBoxes.push({ minX: -120, maxX: 112, minZ: -492, maxZ: -318 });
  const sanbornBaseY = footprintMaxY(4, -408, 146, 106, 0.51);
  const sanborn = assembly(4, -408, 0.51, 0.46, sanbornBaseY);
  campus(sanborn, 146, 106, 16, 0xf29479, 0x7183aa, 'sanborn');
  const fans = new THREE.InstancedMesh(new THREE.CylinderGeometry(3, 3, 0.45, 12), getMat(0x648092), 8);
  let fanIndex = 0;
  for (const px of [-36, 36]) {
    for (const pz of [-22, 22]) {
      block(sanborn, 0x58668b, 18, 0.6, 13, px, 18.2, pz);
      block(sanborn, 0xfff2de, 16, 3.4, 11, px, 19.9, pz);
      for (const offset of [-4, 4]) {
        fans.setMatrixAt(fanIndex++, new THREE.Matrix4().makeTranslation(px + offset, 21.65, pz));
      }
    }
  }
  sanborn.add(fans);
  // Recessed glass and a striped canopy facing the paved north forecourt.
  const forecourtY = sampler.getHeight(...frame(4, -408, 0.51)(0, -55)) - sanbornBaseY;
  block(sanborn, 0x39607a, 21, 12, 2, 0, forecourtY + 5, -54);
  for (let i = -2; i <= 2; i++) block(sanborn, 0xffefd2, 0.7, 10, 0.8, i * 5, forecourtY + 5, -55);
  for (let i = -4; i <= 4; i++) block(sanborn, i % 2 ? 0xffefd2 : 0xea6553, 3, 1.7, 8, i * 3, forecourtY + 10, -56);
  block(sanborn, 0x3c5266, 20, 12, 6, 4, 3.5, 54);
  block(sanborn, 0xc36542, 24, 1.6, 8, 4, 10.2, 56);

  avoidBoxes.push({ minX: -140, maxX: 90, minZ: -245, maxZ: -90 });
  const southHpBaseY = footprintMaxY(-26, -172, 138, 100, 0.51);
  const southHp = assembly(-26, -172, 0.51, 0.49, southHpBaseY);
  campus(southHp, 138, 74, 15, 0x7dc9bc, 0xe99368, 'south');
  block(southHp, 0xe0d9cb, 92, 32.5, 22, -6, -5.75, 44);
  block(southHp, 0xf5f6f8, 94, 2.0, 24, -6, 11.0, 44);
  for (const x of [-40, 0, 40]) {
    block(southHp, 0xffe6bf, 23, 1.6, 14, x, 17.4, -4);
    for (const offset of [-6, 0, 6]) block(southHp, 0x6ba9bb, 5, 1.1, 11, x + offset, 18.4, -4);
  }
  const southHpAt = frame(-26, -172, 0.51);
  for (const cz of [-22, 0, 22]) {
    const [cx, czWorld] = southHpAt(-82, cz);
    const chiller = assembly(cx, czWorld, 0.51, 0.5, footprintMaxY(cx, czWorld, 12, 14, 0.51));
    block(chiller, 0xb8bfc4, 12, 12, 14, 0, 0, 0);
    block(chiller, 0x8f99a1, 10.5, 1.8, 12.5, 0, 6.6, 0);
  }

  avoidBoxes.push({ minX: 765, maxX: 965, minZ: -95, maxZ: 105 });
  const entegrisBaseY = footprintMaxY(874, 9, 112, 146, -0.34);
  const entegris = assembly(874, 9, -0.34, 0.51, entegrisBaseY);
  campus(entegris, 112, 146, 19, 0xf2bd79, 0x8796ba, 'entegris');
  block(entegris, 0x343f49, 115.2, 3.2, 20.6, 0, 20.2, -64.1);
  block(entegris, 0xd95c48, 10.6, 3.4, 134.8, 52.3, 20.4, 7.2);
  block(entegris, 0xd95c48, 86.4, 3.4, 11.4, 14.2, 20.4, 69.1);
  for (const rx of [-26, -4, 18, 34]) {
    for (const rz of [-36, -10, 16, 42]) {
      block(entegris, 0xd8cdb7, 9, 3.2, 13, rx, 22.0, rz);
    }
  }

  avoidBoxes.push({ minX: 195, maxX: 380, minZ: -860, maxZ: -750 });
  const shoppingBaseY = footprintMaxY(255, -805, 88, 66, 0.14);
  const shopping = assembly(255, -805, 0.14, 0.52, shoppingBaseY);
  campus(shopping, 88, 66, 12, 0xe99278, 0x659d9a);
  block(shopping, 0xc4603d, 6, 2.0, 58, 46, 9.6, 0);

  // Piñon Valley Park 3D features: backstop, volleyball net, basketball hoops, red-roofed pavilions, playground, & satellite shade trees
  const pvBackstop = assembly(-1123.5, 454, -Math.PI / 4, 0.56);
  for (const bx of [-4.5, -2.2, 0, 2.2, 4.5]) {
    const bz = Math.abs(bx) * 0.25;
    block(pvBackstop, 0x5d6770, 0.35, 5.2, 0.35, bx, 2.6, bz);
  }
  block(pvBackstop, 0x79848e, 9.4, 0.3, 0.35, 0, 5.1, 0.4);
  block(pvBackstop, 0x8e99a3, 9.2, 0.25, 1.8, 0, 5.3, 1.1);

  const pvVolleyNet = assembly(-1019, 535, 0.56, 0.58);
  block(pvVolleyNet, 0x3d464f, 0.35, 3.4, 0.35, 0, 1.7, -4.6);
  block(pvVolleyNet, 0x3d464f, 0.35, 3.4, 0.35, 0, 1.7, 4.6);
  block(pvVolleyNet, 0xf2f0e8, 0.18, 1.1, 9.0, 0, 2.55, 0);

  for (const endSign of [-1, 1]) {
    const [hx, hz] = pvBballFrame(0, endSign * 13.0);
    const hoop = assembly(hx, hz, 0.333 + (endSign > 0 ? Math.PI : 0), 0.58);
    block(hoop, 0x3a434c, 0.42, 4.8, 0.42, 0, 2.4, -0.6);
    block(hoop, 0x3a434c, 0.32, 0.32, 1.2, 0, 4.6, 0.0);
    block(hoop, 0xf8fafc, 2.2, 1.45, 0.2, 0, 4.5, 0.65);
    block(hoop, 0xe8642c, 0.72, 0.16, 0.72, 0, 3.95, 1.1);
  }

  // Main Red-Roofed Hexagonal Picnic Pavilion (-1013, 593)
  const pvPavilion = assembly(-1013, 593, 0.2, 0.55);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    block(pvPavilion, 0x6b4c35, 0.48, 3.8, 0.48, Math.cos(a) * 4.4, 1.9, Math.sin(a) * 4.4);
  }
  const pavRoof = new THREE.Mesh(new THREE.ConeGeometry(6.6, 2.9, 6), getMat(0xc45e45, 0.72));
  pavRoof.position.set(0, 5.15, 0);
  pavRoof.castShadow = pavRoof.receiveShadow = true;
  pvPavilion.add(pavRoof);
  // Picnic tables inside pavilion
  for (const tz of [-1.5, 1.5]) {
    block(pvPavilion, 0x8f613d, 3.2, 0.25, 1.2, 0, 1.15, tz);
    block(pvPavilion, 0x6e4a2e, 2.6, 0.9, 0.3, 0, 0.55, tz);
  }

  // Small West Picnic Shelter (-1151, 490)
  const pvWestShelter = assembly(-1151, 490, -0.4, 0.56);
  for (const sx of [-2.1, 2.1]) {
    for (const sz of [-1.7, 1.7]) {
      block(pvWestShelter, 0x6b4c35, 0.38, 3.1, 0.38, sx, 1.55, sz);
    }
  }
  const westRoof = new THREE.Mesh(new THREE.ConeGeometry(3.8, 1.9, 4).rotateY(Math.PI / 4), getMat(0xc45e45, 0.72));
  westRoof.position.set(0, 3.95, 0);
  westRoof.castShadow = westRoof.receiveShadow = true;
  pvWestShelter.add(westRoof);

  // Playground Equipment (-1011, 616): colorful climbing structure + slide + A-frame swing set
  const pvPlay = assembly(-1014, 613, 0.4, 0.6);
  for (const px of [-2.4, 2.4]) {
    for (const pz of [-2.2, 2.2]) {
      block(pvPlay, 0x7c5534, 0.42, 4.6, 0.42, px, 2.3, pz);
    }
  }
  block(pvPlay, 0xd4a45a, 5.2, 0.35, 4.8, 0, 2.2, 0);
  const playCanopy = new THREE.Mesh(new THREE.ConeGeometry(4.2, 1.8, 4).rotateY(Math.PI / 4), getMat(0x2e7ec9, 0.65));
  playCanopy.position.set(0, 5.4, 0);
  playCanopy.castShadow = true;
  pvPlay.add(playCanopy);
  const slide = new THREE.Mesh(cube, getMat(0xd9483b, 0.55));
  slide.scale.set(1.2, 0.28, 4.6);
  slide.position.set(0, 1.2, 4.1);
  slide.rotation.x = 0.52;
  slide.castShadow = true;
  pvPlay.add(slide);

  const pvSwings = assembly(-1004, 621, -0.35, 0.61);
  block(pvSwings, 0x3b6e8c, 0.3, 4.2, 0.3, -3.2, 2.1, -0.9);
  block(pvSwings, 0x3b6e8c, 0.3, 4.2, 0.3, -3.2, 2.1, 0.9);
  block(pvSwings, 0x3b6e8c, 0.3, 4.2, 0.3, 3.2, 2.1, -0.9);
  block(pvSwings, 0x3b6e8c, 0.3, 4.2, 0.3, 3.2, 2.1, 0.9);
  block(pvSwings, 0xe8b631, 6.8, 0.32, 0.32, 0, 4.1, 0);
  for (const sx of [-1.2, 1.2]) {
    block(pvSwings, 0x2a2f36, 0.9, 0.16, 0.5, sx, 1.1, 0);
  }

  // Real satellite-matched broadleaf deciduous shade trees around Piñon Valley Park perimeter, courts, & playground (3 instanced meshes instead of 100 individual meshes)
  const pvShadeTrees: Array<[number, number, number]> = [
    [-1044, 542, 1.15],
    [-1053, 552, 1.0],
    [-1058, 566, 0.95],
    [-1032, 542, 0.92],
    [-1018, 552, 1.05],
    [-1018, 566, 0.98],
    [-1003, 556, 1.1],
    [-1002, 536, 0.9],
    [-1145, 518, 1.15],
    [-1134, 530, 1.05],
    [-1118, 544, 1.1],
    [-1100, 553, 1.0],
    [-1085, 574, 1.12],
    [-1062, 592, 1.05],
    [-1042, 612, 1.08],
    [-1028, 626, 1.0],
    [-1041, 598, 1.1],
    [-1025, 614, 0.95],
    [-995, 628, 1.05],
    [-986, 616, 0.95],
    [-1120, 429, 1.1],
    [-1070, 418, 1.05],
    [-1040, 450, 1.12],
    [-1010, 490, 1.0],
    [-1004, 514, 0.96],
  ];
  const shadeColors = [0xa9cf41, 0x79b84d, 0x60a45c, 0xf68aa4];

  function paintNonIndexed(raw: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = raw.index ? raw.toNonIndexed() : raw;
    g.deleteAttribute('uv');
    const c = new THREE.Color(hex);
    const colors = new Float32Array(g.attributes.position.count * 3);
    for (let k = 0; k < colors.length; k += 3) {
      colors[k] = c.r;
      colors[k + 1] = c.g;
      colors[k + 2] = c.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return g;
  }

  interface ShadeTreeItem {
    x: number;
    y: number;
    z: number;
    rotY: number;
    scale: number;
    start: number;
  }
  const shadeTreeGroups: ShadeTreeItem[][] = shadeColors.map(() => []);
  pvShadeTrees.push(...gardenTrees);
  for (let i = 0; i < pvShadeTrees.length; i++) {
    const [tx, tz, sc] = pvShadeTrees[i];
    groundShadows.push({ x: tx, z: tz, r: sc * 5 });
    shadeTreeGroups[i % shadeColors.length].push({
      x: tx,
      y: sampler.getHeight(tx, tz),
      z: tz,
      rotY: -(i * 1.1),
      scale: sc,
      start: 0.56 + (i % 7) * 0.02,
    });
  }

  const shadeMeshes: Array<{ mesh: THREE.InstancedMesh; items: ShadeTreeItem[] }> = [];
  for (let v = 0; v < shadeColors.length; v++) {
    const items = shadeTreeGroups[v];
    if (items.length === 0) continue;
    const parts: THREE.BufferGeometry[] = [];
    const trunkPart = new THREE.CylinderGeometry(0.45, 0.68, 5.2, 6);
    trunkPart.translate(0, 2.5, 0);
    parts.push(paintNonIndexed(trunkPart, 0x6c4c34));
    for (const [ox, oy, oz, rx, ry, rz] of [
      [0, 8.4, 0, 4.1, 4.2, 4.1],
      [1.8, 6, 2.5, 3, 3.1, 3],
      [-1.8, 6.5, -2.4, 3.1, 3.3, 3],
      [-2.1, 5.8, 1.2, 2.8, 2.5, 2.7],
      [2.0, 6.0, -1.1, 2.9, 2.6, 2.6],
    ]) {
      const puffPart = new THREE.SphereGeometry(1, lowPower ? 6 : 7, 4);
      puffPart.scale(rx, ry, rz);
      puffPart.translate(ox, oy, oz);
      parts.push(paintNonIndexed(puffPart, shadeColors[v]));
    }
    // Ground each crown with a little clump of flowering shrubs.
    for (const side of [-1, 1]) {
      parts.push(paintNonIndexed(new THREE.SphereGeometry(1, 6, 3).scale(2.5, 2.1, 2.2).translate(side * 2, 1.1, 0), 0x91bf38));
      for (let k = -1; k <= 1; k++) parts.push(paintNonIndexed(new THREE.SphereGeometry(0.84, 4, 2).translate(side * 2 + k, 2.85, 0.67 * k), [0xffafbc, 0xffe479, 0xb295ff, 0xfff6ed][v]));
    }
    const treeGeo = mergeGeometries(parts, false);
    const inst = new THREE.InstancedMesh(treeGeo, campusMat, items.length);
    inst.castShadow = inst.receiveShadow = true;
    inst.frustumCulled = false;
    group.add(inst);
    shadeMeshes.push({ mesh: inst, items });
  }

  flushPendingBlocks();

  const pavementMat = lowPower
    ? new THREE.MeshLambertMaterial({
        vertexColors: true,
        flatShading: true,
        side: THREE.DoubleSide,
        transparent: true,
        polygonOffset: true,
        polygonOffsetFactor: -0.5,
        polygonOffsetUnits: -0.5,
      })
    : new THREE.MeshStandardMaterial({
        vertexColors: true,
        flatShading: true,
        side: THREE.DoubleSide,
        transparent: true,
        polygonOffset: true,
        polygonOffsetFactor: -0.5,
        polygonOffsetUnits: -0.5,
      });
  const pavement = new THREE.Mesh(surface.geometry(true), pavementMat);
  pavement.receiveShadow = true;
  alignSurfaces([pavement], sampler, [surface.lifts]);
  group.add(pavement);

  // Real FEMA houses (deferred when deferHouses is enabled so visible-first boot stays snappy!)
  const hip = new THREE.BufferGeometry();
  hip.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5, -0.26, 1, 0, 0.26, 1, 0], 3));
  hip.setIndex([0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 3, 5, 4, 3, 4, 0, 0, 1, 2, 0, 2, 3]);
  hip.computeVertexNormals();

  interface HouseEntry {
    x: number;
    y: number;
    z: number;
    angle: number;
    w: number;
    h: number;
    d: number;
    start: number;
    drop: number;
    wallHex: number;
    roofHex: number;
  }

  let housesBuilt = false;
  let allHousesShown = false;
  let visibleHouseCount = 0;
  let houses: HouseEntry[] = [];
  let walls: THREE.InstancedMesh | null = null;
  let roofs: THREE.InstancedMesh | null = null;
  let houseStates: Uint8Array = new Uint8Array(0);
  const transform = new THREE.Object3D();
  const dropScratch: DropState = { visible: false, yOffset: 0, scale: 0.001, landed: false };
  let settled = false;
  let lastProgress = -1;

  function hydrateHouses(): boolean {
    if (housesBuilt) return true;
    housesBuilt = true;
    const rng = createRng(8845);
    const rawHouses: HouseEntry[] = [];

    for (const b of osm.buildings) {
      const w = (b.isApartments ? 14 : 10.5) + rng() * 2.0;
      const d = (b.isApartments ? 10 : 8.5) + rng() * 1.8;
      const h = (b.multiStory ? 7.2 : 5.2) + rng() * 1.6;
      rawHouses.push({
        x: b.cx,
        z: b.cz,
        angle: b.angle,
        w,
        h,
        d,
        y: sampler.getHeight(b.cx, b.cz),
        start: 0.42 + 0.25 * Math.min(1, Math.hypot(b.cx, b.cz) / 3000) + rng() * 0.03,
        drop: 110 + 80 * rng(),
        wallHex: 0,
        roofHex: 0,
      });
    }

    // Prevent neighboring dense townhomes/houses from intersecting walls or +1.5m roof eaves!
    if (rawHouses.length > 0) {
      let minHx = Infinity;
      let maxHx = -Infinity;
      let minHz = Infinity;
      let maxHz = -Infinity;
      for (let i = 0; i < rawHouses.length; i++) {
        const h = rawHouses[i];
        if (h.x < minHx) minHx = h.x;
        if (h.x > maxHx) maxHx = h.x;
        if (h.z < minHz) minHz = h.z;
        if (h.z > maxHz) maxHz = h.z;
      }
      const invCell = 1 / 24;
      const baseX = Math.floor(minHx * invCell);
      const baseZ = Math.floor(minHz * invCell);
      const gridW = Math.floor(maxHx * invCell) - baseX + 1;
      const gridH = Math.floor(maxHz * invCell) - baseZ + 1;
      const houseCells = Array.from<number[] | undefined>({ length: gridW * gridH });
      for (let i = 0; i < rawHouses.length; i++) {
        const h = rawHouses[i];
        const cx = Math.floor(h.x * invCell) - baseX;
        const cz = Math.floor(h.z * invCell) - baseZ;
        const idx = cz * gridW + cx;
        let bucket = houseCells[idx];
        if (!bucket) {
          bucket = [];
          houseCells[idx] = bucket;
        }
        bucket.push(i);
      }
      for (let i = 0; i < rawHouses.length; i++) {
        const a = rawHouses[i];
        const cx = Math.floor(a.x * invCell) - baseX;
        const cz = Math.floor(a.z * invCell) - baseZ;
        const x0 = cx - 1 < 0 ? 0 : cx - 1;
        const x1 = cx + 1 >= gridW ? gridW - 1 : cx + 1;
        const z0 = cz - 1 < 0 ? 0 : cz - 1;
        const z1 = cz + 1 >= gridH ? gridH - 1 : cz + 1;
        for (let gz = z0; gz <= z1; gz++) {
          const rowBase = gz * gridW;
          for (let gx = x0; gx <= x1; gx++) {
            const bucket = houseCells[rowBase + gx];
            if (!bucket) continue;
            for (let k = 0; k < bucket.length; k++) {
              const j = bucket[k];
              if (j <= i) continue;
              const b = rawHouses[j];
              const dx = b.x - a.x;
              const dz = b.z - a.z;
              const dist = Math.hypot(dx, dz);
              // Conservative bounding circle including 1.5m roof overhang (+0.9m eave gap)
              const rA = Math.hypot(a.w + 1.5, a.d + 1.5) * 0.46;
              const rB = Math.hypot(b.w + 1.5, b.d + 1.5) * 0.46;
              if (dist > 1 && dist < rA + rB + 0.9) {
                const shrink = Math.max(0.62, (dist - 0.9) / Math.max(1, rA + rB));
                a.w = Math.max(6.2, a.w * shrink);
                a.d = Math.max(5.5, a.d * shrink);
                b.w = Math.max(6.2, b.w * shrink);
                b.d = Math.max(5.5, b.d * shrink);
              }
            }
          }
        }
      }
    }

    const wallPalette = [0xffe6ac, 0xffb596, 0x96d6c5, 0xffda85];
    const roofPalette = [0x7484b2, 0x568c98, 0xd76551, 0xef9663, 0x8f82aa];
    for (let i = 0; i < rawHouses.length; i++) {
      rawHouses[i].wallHex = wallPalette[Math.floor(rng() * wallPalette.length)];
    }
    for (let i = 0; i < rawHouses.length; i++) {
      rawHouses[i].roofHex = roofPalette[Math.floor(rng() * roofPalette.length)];
    }

    if (deferHouses && initialCamera && rawHouses.length > 0) {
      initialCamera.updateMatrixWorld();
      const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(initialCamera.projectionMatrix, initialCamera.matrixWorldInverse));
      const sphere = new THREE.Sphere(new THREE.Vector3(), 22);
      const visible: HouseEntry[] = [];
      const offscreen: HouseEntry[] = [];
      for (let i = 0; i < rawHouses.length; i++) {
        const h = rawHouses[i];
        sphere.center.set(h.x, h.y + h.h * 0.5, h.z);
        if (frustum.intersectsSphere(sphere)) visible.push(h);
        else offscreen.push(h);
      }
      visibleHouseCount = visible.length;
      houses = visible.concat(offscreen);
      allHousesShown = visibleHouseCount >= houses.length;
    } else {
      houses = rawHouses;
      visibleHouseCount = houses.length;
      allHousesShown = true;
    }

    // One shared facade for the entire neighborhood. Only the front and rear
    // faces use the full texture; the other faces sample plain white siding.
    const wallsGeo = cube.clone();
    const { normal, uv } = wallsGeo.attributes;
    for (let i = 0; i < uv.count; i++) {
      if (normal.getZ(i) === 0) uv.setXY(i, 0.5, 0.25);
    }
    const pixels = new Uint8Array(64 * 64 * 4).fill(255);
    function paintPanel(x: number, y: number, width: number, height: number, color: number): void {
      for (let row = y; row < y + height; row++) {
        for (let col = x; col < x + width; col++) {
          const index = 4 * (row * 64 + col);
          pixels[index] = color >> 16;
          pixels[index + 1] = (color >> 8) & 255;
          pixels[index + 2] = color & 255;
        }
      }
    }
    paintPanel(7, 47, 13, 10, 0x39597b);
    paintPanel(44, 47, 13, 10, 0x39597b);
    paintPanel(27, 38, 10, 16, 0x8b482d);
    const map = new THREE.DataTexture(pixels, 64, 64);
    map.colorSpace = THREE.SRGBColorSpace;
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    const wallMat = lowPower ? new THREE.MeshLambertMaterial({ map }) : new THREE.MeshStandardMaterial({ map, roughness: 0.76 });
    const roofMat = lowPower ? new THREE.MeshLambertMaterial({ flatShading: true }) : new THREE.MeshStandardMaterial({ flatShading: true });
    const wallMesh = new THREE.InstancedMesh(wallsGeo, wallMat, houses.length);
    const roofMesh = new THREE.InstancedMesh(hip, roofMat, houses.length);
    wallMesh.castShadow = wallMesh.receiveShadow = true;
    roofMesh.castShadow = roofMesh.receiveShadow = true;
    wallMesh.frustumCulled = roofMesh.frustumCulled = false;
    wallMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    roofMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const col = new THREE.Color();
    for (let i = 0; i < houses.length; i++) {
      groundShadows.push({ x: houses[i].x, z: houses[i].z, r: houses[i].w * 0.72 });
      col.setHex(houses[i].wallHex);
      wallMesh.setColorAt(i, col);
      col.setHex(houses[i].roofHex);
      roofMesh.setColorAt(i, col);
    }
    const activeCount = allHousesShown ? houses.length : visibleHouseCount;
    wallMesh.count = roofMesh.count = activeCount;
    wallMesh.visible = roofMesh.visible = false;
    group.add(wallMesh);
    group.add(roofMesh);
    walls = wallMesh;
    roofs = roofMesh;
    houseStates = new Uint8Array(houses.length);

    if (lastProgress >= 0) {
      settled = false;
      updateBuild(lastProgress);
    }
    return true;
  }

  function flushAllHouses(): void {
    if (!housesBuilt) {
      allHousesShown = true;
      hydrateHouses();
      return;
    }
    if (allHousesShown) return;
    allHousesShown = true;
    if (walls && roofs) {
      walls.count = roofs.count = houses.length;
    }
    if (lastProgress >= 0) {
      settled = false;
      updateBuild(lastProgress);
    }
  }

  if (!deferHouses) {
    hydrateHouses();
  }

  function updateBuild(p: number): void {
    if (p >= 0.41 && !housesBuilt) {
      hydrateHouses();
    }
    if (p >= 0.72 && housesBuilt && !allHousesShown) {
      allHousesShown = true;
      if (walls && roofs) walls.count = roofs.count = houses.length;
      settled = false;
    }
    if (housesBuilt && allHousesShown && settled && p >= 0.99) return;
    const isReset = p < lastProgress;
    lastProgress = p;
    const nowSettled = housesBuilt && allHousesShown && p >= 0.99;
    if (isReset && walls && roofs) {
      houseStates.fill(DropPhase.Hidden);
      // SAFETY: THREE.InstancedMesh constructs instanceMatrix with new Float32Array(count * 16).
      (walls.instanceMatrix.array as Float32Array).fill(0);
      // SAFETY: THREE.InstancedMesh constructs instanceMatrix with new Float32Array(count * 16).
      (roofs.instanceMatrix.array as Float32Array).fill(0);
      walls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      roofs.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      walls.instanceMatrix.needsUpdate = roofs.instanceMatrix.needsUpdate = true;
    }
    settled = nowSettled;
    const pavOpacity = THREE.MathUtils.smoothstep(p, 0.22, 0.46);
    pavementMat.opacity = pavOpacity;
    pavementMat.transparent = pavOpacity < 0.999;
    pavement.visible = pavOpacity > 0;
    flatPavement.material.opacity = pavOpacity;
    flatPavement.material.transparent = pavOpacity < 0.999;
    flatPavement.visible = pavement.visible;
    waterMat.opacity = THREE.MathUtils.smoothstep(p, 0.24, 0.5);
    waterMesh.visible = waterMat.opacity > 0;
    for (let i = 0; i < drops.length; i++) {
      const { object, y, start } = drops[i];
      const state = computeDropStateInto(p, start, 0.15, 140, dropScratch);
      object.visible = state.visible;
      object.position.y = y + state.yOffset;
      object.scale.setScalar(state.scale);
    }
    for (let gIdx = 0; gIdx < shadeMeshes.length; gIdx++) {
      const { mesh, items } = shadeMeshes[gIdx];
      let anyVisible = false;
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const state = computeDropStateInto(p, item.start, 0.15, 140, dropScratch);
        const s = state.visible ? item.scale * state.scale : 0;
        if (state.visible) anyVisible = true;
        transform.rotation.set(0, item.rotY, 0);
        transform.position.set(item.x, item.y + state.yOffset, item.z);
        transform.scale.set(s, s, s);
        transform.updateMatrix();
        mesh.setMatrixAt(i, transform.matrix);
      }
      mesh.visible = anyVisible;
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (!walls || !roofs) return;
    walls.visible = roofs.visible = p > 0.42;
    if (!walls.visible) return;
    const activeCount = allHousesShown ? houses.length : visibleHouseCount;
    walls.count = roofs.count = activeCount;
    let dirty = false;
    for (let i = 0; i < activeCount; i++) {
      const prevState = houseStates[i];
      if (prevState === DropPhase.Landed) continue;
      const house = houses[i];
      const state = computeDropStateInto(p, house.start, 0.14, house.drop, dropScratch);
      if (!state.visible && prevState === DropPhase.Hidden) continue;
      const s = state.visible ? state.scale : 0;
      const yOffset = state.yOffset;
      transform.rotation.set(0, -house.angle, 0);
      transform.position.set(house.x, house.y + yOffset + (s * (house.h - 9)) / 2, house.z);
      transform.scale.set(house.w * s, (house.h + 9) * s, house.d * s);
      transform.updateMatrix();
      walls.setMatrixAt(i, transform.matrix);
      transform.position.y = house.y + yOffset + s * house.h;
      transform.scale.set((house.w + 1.5) * s, 4 * s, (house.d + 1.5) * s);
      transform.updateMatrix();
      roofs.setMatrixAt(i, transform.matrix);
      dirty = true;
      houseStates[i] = state.landed ? DropPhase.Landed : state.visible ? DropPhase.Dropping : DropPhase.Hidden;
    }
    if (dirty) {
      walls.instanceMatrix.needsUpdate = roofs.instanceMatrix.needsUpdate = true;
    }
    if (nowSettled) {
      walls.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      roofs.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    }
  }
  updateBuild(0);

  return {
    group,
    parkingSpots,
    roadPaths,
    avoidBoxes,
    groundShadows,
    hydrateHouses,
    flushAllHouses,
    updateBuild,
    updateLive(_dt, elapsed) {
      if (!reduceMotion) waterTimeUniform.value = elapsed;
    },
    setWireframeOnly(only) {
      group.visible = !only;
    },
  };
}
