import * as THREE from 'three';
import { computeDropState, createRng, pointInPolygon } from './projection';
import { alignSurfaces, drape, SurfaceBatch } from './trails';
import type { OsmFeaturesData, TerrainSampler, TrailheadInfo, WorldLayerHandle, WorldPoint2D as Point } from './types';

export const UTE_ARCH_POS = { x: -310, z: -99 };

export interface ParkingSpot {
  x: number;
  z: number;
  angle: number;
  isBus?: boolean;
}

export interface LandmarksHandle extends WorldLayerHandle {
  group: THREE.Group;
  parkingSpots: ParkingSpot[];
  roadPaths: THREE.Vector3[][];
  avoidBoxes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>;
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
  for (const { kind, isLocal, points } of osm.roads) {
    if (kind === 'path' || points.length < 2) continue;
    const major = kind === 'motorway' || kind === 'trunk' || kind === 'primary' || kind === 'secondary';
    const width = major ? 15 : kind === 'tertiary' ? 11 : 8;
    const path = drape(points, sampler, 20, 0.8);
    surface.strip(sampler, path, width, 0.8, major ? 0x565e68 : width === 11 ? 0x616973 : 0x717982);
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
            surface.strip(sampler, [a.clone().lerp(b, start / span), a.clone().lerp(b, end / span)], 1, 1.12, 0xffebbe);
          }
          if (nextDash + 7 > length + span) break;
          nextDash += 18;
        }
      }
      length += span;
    }
    if ((major || isLocal || kind === 'tertiary') && length > 300) {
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

export function buildLandmarks(osm: OsmFeaturesData, trailheads: TrailheadInfo[], sampler: TerrainSampler, trailPaths: Array<{ points: THREE.Vector3[] }> = []): LandmarksHandle {
  const group = new THREE.Group();
  const surface = new SurfaceBatch();
  const roadPaths = buildStreets(osm, sampler, surface);

  const avoidBoxes = [{ minX: -665, maxX: -157, minZ: -805, maxZ: -510 }];
  const parkingSpots: ParkingSpot[] = [];

  function pad(points: Point[], hex: number, lift: number): void {
    const color = new THREE.Color(hex);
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
      const n = surface.positions.length / 3;
      for (const [x, z] of corners) surface.vertex(sampler, x, z, lift, color);
      surface.indices.push(n, n + 2, n + 1);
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

  const modeledLotAnchors: Array<[number, number, number]> = [[1862, 945, 95]];
  for (const { points } of osm.parkingLots) {
    const b = bounds(points);
    const cx = (b.minX + b.maxX) / 2;
    const cz = (b.minZ + b.maxZ) / 2;
    const nearModeled = modeledLotAnchors.some(([ax, az, r]) => Math.hypot(cx - ax, cz - az) <= r);
    if (!nearModeled) continue;
    pad(points, 0x555d68, 0.95);
    avoidBoxes.push(b);
  }

  const roadSegments: Array<[number, number, number, number]> = [];
  for (const { kind, points } of osm.roads) {
    if (kind === 'path' || points.length < 2) continue;
    for (let i = 1; i < points.length; i++) {
      roadSegments.push([points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]]);
    }
  }

  function nearestRoadPoint(px: number, pz: number): Point | null {
    let bestDistSq = Infinity;
    let best: Point | null = null;
    for (let i = 0; i < roadSegments.length; i++) {
      const [ax, az, bx, bz] = roadSegments[i];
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
    return best && bestDistSq < 260 * 260 ? best : null;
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
  const tech = trailheads.find((h) => h.id === 3);

  // 1. Vindicator Trailhead (exact z18 satellite lot, 22 standard + 1 accessible = 23 spaces)
  const vindLotPoly: Point[] = [
    [-839, -956],
    [-827, -965],
    [-802, -939],
    [-816, -925],
    [-844, -951],
  ];
  pad(vindLotPoly, 0x555d68, 1.05);
  avoidBoxes.push(bounds(vindLotPoly));
  surface.strip(
    sampler,
    drape(
      [
        [-825, -983],
        [-835, -974],
        [-841, -965],
        [-840, -956],
        [-834, -951],
      ],
      sampler,
      5,
      0.96,
    ),
    9.0,
    0.96,
    0x555d68,
  );
  const vindFrame = frame(-822, -945, 0.785);
  const vindStallW = 3.45;
  for (const rowSign of [-1, 1]) {
    const v = rowSign * 6.8;
    const cols = rowSign < 0 ? 12 : 11;
    for (let i = 0; i <= cols; i++) {
      const u = (i - cols / 2) * vindStallW;
      const isAda = rowSign > 0 && i === 0;
      const lineHex = isAda || (rowSign > 0 && i === 1) ? 0x3b88d8 : 0xd9d8c7;
      paint([vindFrame(u, v - 2.6), vindFrame(u, v + 2.6)], 0.24, 1.38, lineHex);
      if (i < cols) {
        if (isAda) {
          const [ax, az] = vindFrame(u + vindStallW / 2, v);
          pad(rectangle(frame(ax, az, 0.785), vindStallW - 0.5, 4.4), 0x2b74c2, 1.3);
        }
        if (!isAda && i % 2 === 0) {
          spot(vindFrame(u + vindStallW / 2, v), -0.785 + (rowSign > 0 ? Math.PI : 0), false, 4.8);
        }
      }
    }
  }

  // 2. South Rockrimmon Trailhead + Ute Valley Trail roundabout (28 standard + 2 accessible = 30 spaces)
  const rbCx = 1007;
  const rbCz = 191;
  const rbCircle = (r: number): Point[] => {
    const pts: Point[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      pts.push([rbCx + Math.cos(a) * r, rbCz + Math.sin(a) * r]);
    }
    return pts;
  };
  pad(rbCircle(19), 0x565e68, 0.92);
  pad(rbCircle(12.8), 0xc79276, 1.12);
  pad(rbCircle(9.4), 0x7e994e, 1.32);
  avoidBoxes.push({ minX: rbCx - 22, maxX: rbCx + 22, minZ: rbCz - 22, maxZ: rbCz + 22 });

  const srLotPoly: Point[] = [
    [905, 208],
    [908, 194],
    [921, 188],
    [940, 189],
    [958, 199],
    [972, 211],
    [972, 228],
    [954, 236],
    [932, 233],
    [911, 221],
  ];
  pad(srLotPoly, 0x555d68, 1.05);
  pad(
    [
      [908, 213],
      [912, 209],
      [917, 211],
      [913, 216],
    ],
    0xd0b892,
    1.28,
  );
  pad(
    [
      [952, 228],
      [958, 225],
      [965, 227],
      [959, 232],
    ],
    0xd0b892,
    1.28,
  );
  avoidBoxes.push(bounds(srLotPoly));

  surface.strip(
    sampler,
    drape(
      [
        [1003, 208],
        [996, 218],
        [984, 224],
        [970, 223],
        [960, 219],
      ],
      sampler,
      5,
      0.98,
    ),
    9.2,
    0.98,
    0x555d68,
  );
  const srFrame = frame(939, 211, 0.5);
  const srStallW = 3.55;
  const srRows: Array<{ v: number; cols: number; uShift: number; adaCount: number; faceSign: number }> = [
    { v: -10.8, cols: 12, uShift: 1.5, adaCount: 2, faceSign: -1 },
    { v: -0.6, cols: 9, uShift: -1.5, adaCount: 0, faceSign: 1 },
    { v: 9.6, cols: 9, uShift: -1.5, adaCount: 0, faceSign: 1 },
  ];
  for (const row of srRows) {
    for (let i = 0; i <= row.cols; i++) {
      const u = (i - row.cols / 2) * srStallW + row.uShift;
      const isAda = i < row.adaCount;
      const borderAda = i <= row.adaCount && row.adaCount > 0;
      paint([srFrame(u, row.v - 2.3), srFrame(u, row.v + 2.3)], 0.24, 1.38, borderAda ? 0x3b88d8 : 0xd9d8c7);
      if (i < row.cols) {
        const cx = u + srStallW / 2;
        if (isAda) {
          const [ax, az] = srFrame(cx, row.v);
          pad(rectangle(frame(ax, az, 0.5), srStallW - 0.5, 4.0), 0x2b74c2, 1.3);
        }
        if (!isAda && i % 2 === 0 && lotRng() < 0.68) {
          spot(srFrame(cx, row.v), -0.5 + (row.faceSign > 0 ? Math.PI : 0), false, 6.0);
        }
      }
    }
  }

  // 3. Tech Center & Rockrimmon Shopping Center lots
  lot(tech?.x ?? 1862, tech?.z ?? 945, 4, 2, -1.2, false, 0.45);
  lot(334, -810, 8, 2, 0.14, false, 0.58);

  // 4. Popes Valley Trailhead connector
  avoidBoxes.push({ minX: -183, maxX: -158, minZ: 582, maxZ: 646 });
  const popesConnectorMain: Point[] = [
    [-170, 647],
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
  spot([-184, 646], 0.15);
  spot([-152, 644], -0.08);

  function sidewalk(pts: Point[], width = 3.2): void {
    surface.strip(sampler, drape(pts, sampler, 6, 1.22), width, 1.22, 0xe4dfd1);
  }
  function campusRoad(pts: Point[], width = 8.4): void {
    surface.strip(sampler, drape(pts, sampler, 6, 0.94), width, 0.94, 0x626a74);
  }
  function connectToRoad(pt: Point, width = 8.8): void {
    const rp = nearestRoadPoint(pt[0], pt[1]);
    if (rp && Math.hypot(rp[0] - pt[0], rp[1] - pt[1]) > 2) {
      campusRoad([pt, rp], width);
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
      [-468, -730],
    ],
    2.8,
  );
  sidewalk(
    [
      [-394, -742],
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
      [-422, -672],
      [-382, -660],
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
  pad(rectangle(frame(4, -408, 0.51), 192, 146), 0x6c9646, 0.58);
  pad(rectangle(frame(-26, -172, 0.51), 174, 112), 0x6c9646, 0.58);
  campusRoad(
    [
      [132, -472],
      [104, -412],
      [90, -346],
      [90, -242],
      [90, -124],
      [148, -124],
      [174, -144],
      [186, -144],
    ],
    9.0,
  );
  connectToRoad([132, -472], 9.0);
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
  for (const bayU of [-28, 16, 60]) {
    for (const v of [-12, -4, 4, 12]) {
      paint([hpFrame(bayU - 3.6, v - 2.6), hpFrame(bayU + 3.6, v - 2.6)], 0.4, 1.38, 0xd9d8c7);
      if (lotRng() < 0.55) spot(hpFrame(bayU, v), -0.44 + (bayU < 0 ? 0 : Math.PI));
    }
  }
  sidewalk(
    [
      [6, -348],
      [-4, -318],
    ],
    6.5,
  );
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
    8.4,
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
  pad(rectangle(entEastFrame, 34, 114), 0x5a626c, 1.06);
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
  const materials = new Map<number, THREE.MeshStandardMaterial>();
  function getMat(color: number, roughness = 0.78): THREE.MeshStandardMaterial {
    let m = materials.get(color);
    if (!m) {
      m = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness });
      materials.set(color, m);
    }
    return m;
  }
  function block(parent: THREE.Group, color: number, w: number, h: number, d: number, x: number, y: number, z: number): void {
    const mesh = new THREE.Mesh(cube, getMat(color));
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.castShadow = mesh.receiveShadow = true;
    parent.add(mesh);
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
  const flatPavement = new THREE.Mesh(flatGeo, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide, transparent: true }));
  flatPavement.castShadow = true;
  flatPavement.receiveShadow = true;
  group.add(flatPavement);

  const diamond = frame(-318, -583, -0.36);
  pad(fields.find((f) => f.sport === 'baseball')?.points ?? rectangle(frame(-297, -572, 0), 57, 60), 0x81ac54, 1.3);
  const bases = [diamond(1, 1), diamond(21, 1), diamond(21, 21), diamond(1, 21)];
  pad(bases, 0xd99358, 1.8);
  paint([...bases, bases[0]], 0.8);
  pad([diamond(5, 5), diamond(17, 5), diamond(17, 17), diamond(5, 17)], 0x87ae53, 2.2);

  function wing(x: number, z: number, w: number, d: number, h: number, roof: number, angle: number, start: number): THREE.Group {
    const baseY = footprintMaxY(x, z, w, d, angle);
    const building = assembly(x, z, angle, start, baseY);
    block(building, 0xede7da, w, h + 18, d, 0, (h - 18) / 2, 0);
    block(building, roof, w + 2, 2, d + 2, 0, h, 0);
    for (const side of [-1, 1]) {
      block(building, 0xe8dfcc, w + 2.4, 1.2, 1.2, 0, h + 1.6, (side * d) / 2);
      for (let u = -w / 2 + 9; u < w / 2 - 5; u += 14) {
        block(building, 0x405467, 11, 3.4, 0.7, u, h - 4.5, (side * d) / 2);
      }
    }
    block(building, 0xb8bec2, 10, 2.2, 6, -w / 4, h + 2, 0);
    block(building, 0xa8afb5, 8, 2.0, 5, w / 5, h + 1.9, 2);
    return building;
  }

  // Eagleview Middle School buildings
  const evNwWing = wing(-335, -714, 74, 34, 13, 0xf0f2f4, 0.42, 0.38);
  block(evNwWing, 0x445565, 16, 9, 4, 10, 4.5, -17);
  block(evNwWing, 0xbd5739, 24, 1.8, 10, 10, 9.2, -20);
  const evSeWing = wing(-258, -672, 96, 34, 14, 0xf0f2f4, 0.42, 0.41);
  block(evSeWing, 0xe5e0d4, 24, 15 + 18, 16, 30, (15 - 18) / 2, -14);
  block(evSeWing, 0xeceff2, 26, 2, 18, 30, 15, -14);
  wing(-354, -634, 68, 38, 15, 0xc6b694, 0.4, 0.43);
  wing(-316, -619, 24, 28, 12, 0xcab998, 0.4, 0.45);
  const skybridge = assembly(-312, -660, -1.16, 0.47, footprintMaxY(-312, -660, 46, 9, -1.16));
  block(skybridge, 0x4b5f72, 46, 20, 9, 0, 0, 0);
  block(skybridge, 0x3b444d, 48, 1.8, 10.5, 0, 10.4, 0);
  const shed = assembly(-476, -722, 0, 0.48);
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
    emissive: 0x133240,
    emissiveIntensity: 0.32,
    roughness: 0.2,
    metalness: 0.32,
    flatShading: true,
    transparent: true,
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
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
        [-742, -896],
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

  // Ute Valley Stone Arch straddling over Rocky Top Loop
  const archX = UTE_ARCH_POS.x;
  const archZ = UTE_ARCH_POS.z;
  let archAngle = 0.72;
  let bestArchDistSq = Infinity;
  let snappedArchX = archX;
  let snappedArchZ = archZ;
  for (const { points } of trailPaths) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const mx = (a.x + b.x) / 2;
      const mz = (a.z + b.z) / 2;
      const dSq = (mx - archX) ** 2 + (mz - archZ) ** 2;
      if (dSq < bestArchDistSq) {
        bestArchDistSq = dSq;
        snappedArchX = mx;
        snappedArchZ = mz;
        archAngle = Math.atan2(b.z - a.z, b.x - a.x) + Math.PI / 2;
      }
    }
  }
  UTE_ARCH_POS.x = snappedArchX;
  UTE_ARCH_POS.z = snappedArchZ;
  avoidBoxes.push({ minX: snappedArchX - 24, maxX: snappedArchX + 24, minZ: snappedArchZ - 24, maxZ: snappedArchZ + 24 });

  const archGroup = assembly(snappedArchX, snappedArchZ, archAngle, 0.44);
  const rockGeo = new THREE.DodecahedronGeometry(1, 1);
  function archStone(color: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0): void {
    const m = new THREE.Mesh(rockGeo, getMat(color, 0.92));
    m.position.set(x, y, z);
    m.scale.set(sx, sy, sz);
    m.rotation.set(rx, ry, rz);
    m.castShadow = m.receiveShadow = true;
    archGroup.add(m);
  }
  const creamStone = 0xe4d5b7;
  const buffStone = 0xd6c09a;
  const ochreStone = 0xc5a67c;
  const warmShadowStone = 0xb5956c;
  archStone(warmShadowStone, -12.5, 1.0, 0.5, 5.4, 5.2, 5.2, 0.08, 0.25, -0.1);
  archStone(buffStone, -11.4, 7.2, 0.2, 4.8, 6.0, 4.6, 0.1, 0.3, -0.18);
  archStone(creamStone, -9.4, 13.4, -0.2, 4.6, 5.0, 4.4, -0.08, 0.2, -0.32);
  archStone(warmShadowStone, 13.0, 1.2, -0.4, 6.8, 5.6, 6.0, -0.05, -0.2, 0.08);
  archStone(ochreStone, 11.8, 7.8, -0.2, 6.4, 6.8, 5.6, -0.06, -0.18, 0.12);
  archStone(buffStone, 9.6, 14.4, 0.2, 6.0, 5.8, 5.0, 0.08, 0.15, 0.22);
  archStone(creamStone, -3.2, 18.6, 0, 6.8, 4.0, 4.8, 0.05, 0.1, 0.2);
  archStone(creamStone, 3.8, 20.2, 0.1, 7.8, 4.8, 5.2, -0.06, -0.15, -0.1);
  archStone(buffStone, 6.8, 25.2, -0.2, 4.6, 4.2, 3.8, 0.12, 0.4, -0.18);
  archStone(ochreStone, -20.0, 2.8, 3.0, 6.0, 4.8, 4.6, 0.18, 0.5, 0.1);
  archStone(creamStone, -18.0, 7.4, 2.0, 4.0, 3.6, 3.4, -0.1, 0.2, -0.15);
  archStone(buffStone, 21.0, 2.6, -2.5, 5.4, 4.0, 4.2, 0.1, -0.4, 0.12);

  // Sanborn, South White Campus, Entegris & Rockrimmon Shopping Center
  avoidBoxes.push({ minX: -120, maxX: 112, minZ: -492, maxZ: -318 });
  const sanbornBaseY = footprintMaxY(4, -408, 146, 106, 0.51);
  const sanborn = assembly(4, -408, 0.51, 0.46, sanbornBaseY);
  block(sanborn, 0xdfd8ca, 146, 40, 106, 0, -4, 0);
  block(sanborn, 0x424d57, 149, 2.2, 109, 0, 16.5, 0);
  for (const side of [-1, 1]) {
    block(sanborn, 0x36495c, 136, 3.4, 1.1, 0, 11.8, side * 53);
    block(sanborn, 0x36495c, 136, 3.0, 1.1, 0, 6.2, side * 53);
    block(sanborn, 0x36495c, 1.1, 3.4, 96, side * 73, 11.8, 0);
    block(sanborn, 0x36495c, 1.1, 3.0, 96, side * 73, 6.2, 0);
  }
  for (const px of [-36, 36]) {
    for (const pz of [-22, 22]) {
      block(sanborn, 0xe8ebed, 16, 3.4, 11, px, 19.2, pz);
    }
  }
  block(sanborn, 0x3c5266, 20, 12, 6, 4, 3.5, 54);
  block(sanborn, 0xc36542, 24, 1.6, 8, 4, 10.2, 56);

  avoidBoxes.push({ minX: -140, maxX: 90, minZ: -245, maxZ: -90 });
  const southHpBaseY = footprintMaxY(-26, -172, 138, 100, 0.51);
  const southHp = assembly(-26, -172, 0.51, 0.49, southHpBaseY);
  block(southHp, 0xd8d1c2, 138, 39, 74, 0, -4.5, 0);
  block(southHp, 0xf3f4f6, 141, 2.2, 77, 0, 15.5, 0);
  block(southHp, 0xe0d9cb, 92, 32.5, 22, -6, -5.75, 44);
  block(southHp, 0xf5f6f8, 94, 2.0, 24, -6, 11.0, 44);
  for (const side of [-1, 1]) {
    block(southHp, 0x3b4f62, 128, 3.4, 1.1, 0, 10.8, side * 37);
    block(southHp, 0x3b4f62, 1.1, 3.4, 64, side * 69, 10.8, 0);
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
  block(entegris, 0xdce2e6, 112, 43, 146, 0, -2.5, 0);
  block(entegris, 0xf5f6f8, 114, 2.2, 148, 0, 19.5, 0);
  block(entegris, 0x343f49, 115.2, 3.2, 20.6, 0, 20.2, -64.1);
  block(entegris, 0xd95c48, 10.6, 3.4, 134.8, 52.3, 20.4, 7.2);
  block(entegris, 0xd95c48, 86.4, 3.4, 11.4, 14.2, 20.4, 69.1);
  block(entegris, 0x364d63, 1.2, 4.2, 122, 56, 13.8, 6);
  block(entegris, 0x364d63, 1.2, 3.8, 122, 56, 7.2, 6);
  block(entegris, 0x364d63, 96, 4.2, 1.2, 4, 13.8, 73);
  block(entegris, 0x364d63, 96, 3.8, 1.2, 4, 7.2, 73);
  for (const rx of [-26, -4, 18, 34]) {
    for (const rz of [-36, -10, 16, 42]) {
      block(entegris, 0xd8cdb7, 9, 3.2, 13, rx, 22.0, rz);
    }
  }

  avoidBoxes.push({ minX: 195, maxX: 380, minZ: -860, maxZ: -750 });
  const shoppingBaseY = footprintMaxY(255, -805, 88, 66, 0.14);
  const shopping = assembly(255, -805, 0.14, 0.52, shoppingBaseY);
  block(shopping, 0xdfd6c3, 88, 32, 66, 0, -4, 0);
  block(shopping, 0xf0ede6, 90, 2.0, 68, 0, 12.5, 0);
  block(shopping, 0x3b4f62, 1.2, 3.8, 56, 44, 6.2, 0);
  block(shopping, 0xc4603d, 6, 2.0, 58, 46, 9.6, 0);

  const pavementMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    flatShading: true,
    side: THREE.DoubleSide,
    transparent: true,
  });
  const pavement = new THREE.Mesh(surface.geometry(), pavementMat);
  pavement.receiveShadow = true;
  alignSurfaces([pavement], sampler);
  group.add(pavement);

  // Real FEMA houses (already pre-filtered against roads, trails, park polygon, and campus avoidBoxes at pack time!)
  const rng = createRng(8845);
  const houses: Array<{
    x: number;
    y: number;
    z: number;
    angle: number;
    w: number;
    h: number;
    d: number;
    start: number;
    drop: number;
  }> = [];

  for (const b of osm.buildings) {
    const w = (b.isApartments ? 14 : 10.5) + rng() * 2.0;
    const d = (b.isApartments ? 10 : 8.5) + rng() * 1.8;
    const h = (b.multiStory ? 7.2 : 5.2) + rng() * 1.6;
    houses.push({
      x: b.cx,
      z: b.cz,
      angle: b.angle,
      w,
      h,
      d,
      y: sampler.getHeight(b.cx, b.cz),
      start: 0.42 + 0.25 * Math.min(1, Math.hypot(b.cx, b.cz) / 3000) + rng() * 0.03,
      drop: 110 + 80 * rng(),
    });
  }

  const hip = new THREE.BufferGeometry();
  hip.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, -0.5, 0, 0.5, -0.26, 1, 0, 0.26, 1, 0], 3));
  hip.setIndex([0, 4, 1, 1, 4, 5, 1, 5, 2, 2, 5, 3, 3, 5, 4, 3, 4, 0, 0, 1, 2, 0, 2, 3]);
  hip.computeVertexNormals();

  function instances(geometry: THREE.BufferGeometry, palette: number[]): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ flatShading: true }), houses.length);
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.Color();
    for (let i = 0; i < houses.length; i++) {
      col.setHex(palette[Math.floor(rng() * palette.length)]);
      mesh.setColorAt(i, col);
    }
    group.add(mesh);
    return mesh;
  }

  // Gently softened neighborhood house palette (50% muted vs park so Rockrimmon & Tech Center stay warm without overpowering the park)
  const walls = instances(cube, [0xf5e8d2, 0xe0d9ca, 0xc5d0d5, 0xdecaae]);
  const roofs = instances(hip, [0x697a8d, 0x5f5e61, 0xb57660, 0x907464, 0x7f8f7f]);
  const transform = new THREE.Object3D();
  let settled = false;

  function updateBuild(p: number): void {
    if (settled && p >= 0.99) return;
    settled = p >= 0.99;
    pavementMat.opacity = THREE.MathUtils.smoothstep(p, 0.22, 0.46);
    pavement.visible = pavementMat.opacity > 0;
    flatPavement.material.opacity = pavementMat.opacity;
    flatPavement.visible = pavement.visible;
    waterMat.opacity = THREE.MathUtils.smoothstep(p, 0.24, 0.5);
    waterMesh.visible = waterMat.opacity > 0;
    for (const { object, y, start } of drops) {
      const state = computeDropState(p, start, 0.15);
      object.visible = state.visible;
      object.position.y = y + state.yOffset;
      object.scale.setScalar(state.scale);
    }
    walls.visible = roofs.visible = p > 0.42;
    if (!walls.visible) return;
    for (let i = 0; i < houses.length; i++) {
      const house = houses[i];
      const { scale, yOffset, visible } = computeDropState(p, house.start, 0.14, house.drop);
      const s = visible ? scale : 0;
      transform.rotation.y = -house.angle;
      transform.position.set(house.x, house.y + yOffset + (s * (house.h - 9)) / 2, house.z);
      transform.scale.set(house.w * s, (house.h + 9) * s, house.d * s);
      transform.updateMatrix();
      walls.setMatrixAt(i, transform.matrix);
      transform.position.y = house.y + yOffset + s * house.h;
      transform.scale.set((house.w + 1.5) * s, 4 * s, (house.d + 1.5) * s);
      transform.updateMatrix();
      roofs.setMatrixAt(i, transform.matrix);
    }
    walls.instanceMatrix.needsUpdate = roofs.instanceMatrix.needsUpdate = true;
  }
  updateBuild(0);

  return {
    group,
    parkingSpots,
    roadPaths,
    avoidBoxes,
    updateBuild,
    setWireframeOnly(only) {
      group.visible = !only;
    },
  };
}
