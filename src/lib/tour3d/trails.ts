import * as THREE from 'three';
import { computeDropStateInto } from './projection';
import { createTrailPicker, type PickableTrail } from './trailPicker';
import type { DropState, ElevationSampler, OsmRoad, TerrainSampler, TrailFeatureCollection, TrailheadInfo, WorldLayerHandle, WorldPoint2D } from './types';

export interface TrailPath3D {
  id: string;
  name: string;
  difficulty: string;
  points: THREE.Vector3[];
}

export interface MarkerInfo {
  id: string;
  kind: 'trailhead' | 'trail' | 'landmark';
  title: string;
  subtitle: string;
  description: string;
  location?: string;
  directionsLink?: string;
  amenities?: Array<{ name: string; description: string }>;
  difficulty?: string;
  difficultyColor?: string;
  lengthMiles?: number;
  condition?: string;
  x: number;
  z: number;
}

export interface TrailsBuildOptions {
  deferBadges?: boolean;
  initialCamera?: THREE.PerspectiveCamera;
}

export interface TrailsHandle extends WorldLayerHandle {
  group: THREE.Group;
  setColorMode(mode: 'scenic' | 'difficulty'): void;
  getTrailPaths3D(): TrailPath3D[];
  getInteractiveSprites(): THREE.Sprite[];
  getTrailInfos(): MarkerInfo[];
  pickTrail(screenX: number, screenY: number, viewportW: number, viewportH: number, camera: THREE.PerspectiveCamera, maxDistPx?: number): MarkerInfo | null;
  setSelectedMarkerId(id: string | null): void;
  syncCamera(camera: THREE.Camera): void;
  hydrateNextBadges(maxCount: number): boolean;
  hydrateAllBadges(): void;
}

export interface ArchPlacement {
  x: number;
  z: number;
  angle: number;
}

// 38°55'06.0"N 104°51'08.5"W
export const UTE_ARCH_COORDS = { lat: 38.918333, lon: -104.852361 } as const;

export function resolveUteArchPlacement(sampler: ElevationSampler, trailPaths: ReadonlyArray<{ readonly points: readonly THREE.Vector3[] }>): ArchPlacement {
  const [archX, archZ] = sampler.latLonToWorld(UTE_ARCH_COORDS.lat, UTE_ARCH_COORDS.lon);
  let bestStraightDistSq = Infinity;
  let straightPlacement: ArchPlacement | null = null;
  let bestFallbackDistSq = Infinity;
  let fallbackPlacement: ArchPlacement = { x: archX, z: archZ, angle: 0.72 };

  for (const { points } of trailPaths) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) continue;
      const mx = (a.x + b.x) / 2;
      const mz = (a.z + b.z) / 2;
      const dSq = (mx - archX) ** 2 + (mz - archZ) ** 2;
      const angle = Math.atan2(dz, dx) - Math.PI / 2;

      if (dSq < bestFallbackDistSq) {
        bestFallbackDistSq = dSq;
        fallbackPlacement = { x: mx, z: mz, angle };
      }

      // Prefer a segment with a straight ±10m approach so neither stone pillar clips a trail bend
      if (i >= 3 && i + 2 < points.length) {
        const prev = points[i - 3];
        const next = points[i + 2];
        const ux = dx / len;
        const uz = dz / len;
        const inDx = a.x - prev.x;
        const inDz = a.z - prev.z;
        const inLen = Math.hypot(inDx, inDz);
        const outDx = next.x - b.x;
        const outDz = next.z - b.z;
        const outLen = Math.hypot(outDx, outDz);
        if (inLen > 1e-4 && outLen > 1e-4) {
          const inDot = (inDx * ux + inDz * uz) / inLen;
          const outDot = (outDx * ux + outDz * uz) / outLen;
          if (inDot >= 0.96 && outDot >= 0.96 && dSq < bestStraightDistSq) {
            bestStraightDistSq = dSq;
            straightPlacement = { x: mx, z: mz, angle };
          }
        }
      }
    }
  }
  return straightPlacement ?? fallbackPlacement;
}

export function drape(points: WorldPoint2D[], sampler: TerrainSampler, step: number, lift: number): THREE.Vector3[] {
  const path: THREE.Vector3[] = [];
  for (let i = 0; i < points.length; i++) {
    const [x, z] = points[i];
    const [a, b] = points[i - 1] ?? points[i];
    const count = i ? Math.ceil(Math.hypot(x - a, z - b) / step) : 1;
    for (let j = 1; j <= count; j++) {
      const u = a + ((x - a) * j) / count;
      const v = b + ((z - b) * j) / count;
      path.push(new THREE.Vector3(u, sampler.getHeight(u, v) + lift, v));
    }
  }
  return path;
}

export class SurfaceBatch {
  positions: number[] = [];
  colors: number[] = [];
  indices: number[] = [];
  lifts: number[] = [];

  vertex(sampler: TerrainSampler, x: number, z: number, lift: number, color: THREE.Color): void {
    this.positions.push(x, sampler.getHeight(x, z) + lift, z);
    this.colors.push(color.r, color.g, color.b);
    this.lifts.push(lift);
  }

  strip(sampler: TerrainSampler, path: THREE.Vector3[], width: number, lift: number, hex: number): void {
    if (path.length < 2) return;
    const color = new THREE.Color(hex);
    const halfW = width * 0.5;
    let prevLeft = -1;
    let prevCenter = -1;
    let prevRight = -1;

    const pushRow = (lx: number, lz: number, cx: number, cz: number, rx: number, rz: number): [number, number, number] => {
      const base = this.positions.length / 3;
      this.vertex(sampler, lx, lz, lift, color);
      this.vertex(sampler, cx, cz, lift, color);
      this.vertex(sampler, rx, rz, lift, color);
      return [base, base + 1, base + 2];
    };

    const connectRows = (aL: number, aC: number, aR: number, bL: number, bC: number, bR: number): void => {
      this.indices.push(aL, aC, bL, bL, aC, bC, aC, aR, bC, bC, aR, bR);
    };

    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      const prev = path[i - 1];
      const next = path[i + 1];

      if (!prev && next) {
        const dx = next.x - p.x;
        const dz = next.z - p.z;
        const len = Math.hypot(dx, dz) || 1;
        const tx = dx / len;
        const tz = dz / len;
        // Left side: (+tz, -tx) * halfW? Check original: p.x - tangent.y * side, p.z + tangent.x * side
        // For side = -halfW: (p.x + tz * halfW, p.z - tx * halfW)
        // For side = +halfW: (p.x - tz * halfW, p.z + tx * halfW)
        [prevLeft, prevCenter, prevRight] = pushRow(p.x + tz * halfW, p.z - tx * halfW, p.x, p.z, p.x - tz * halfW, p.z + tx * halfW);
        continue;
      }

      if (prev && !next) {
        const dx = p.x - prev.x;
        const dz = p.z - prev.z;
        const len = Math.hypot(dx, dz) || 1;
        const tx = dx / len;
        const tz = dz / len;
        const [nL, nC, nR] = pushRow(p.x + tz * halfW, p.z - tx * halfW, p.x, p.z, p.x - tz * halfW, p.z + tx * halfW);
        connectRows(prevLeft, prevCenter, prevRight, nL, nC, nR);
        continue;
      }

      if (!prev || !next) continue;

      const inDx = p.x - prev.x;
      const inDz = p.z - prev.z;
      const inLen = Math.hypot(inDx, inDz);
      const outDx = next.x - p.x;
      const outDz = next.z - p.z;
      const outLen = Math.hypot(outDx, outDz);
      if (inLen < 1e-5 || outLen < 1e-5) continue;

      const inX = inDx / inLen;
      const inZ = inDz / inLen;
      const outX = outDx / outLen;
      const outZ = outDz / outLen;
      const dot = inX * outX + inZ * outZ;

      if (dot >= 0.86) {
        let tx = inX + outX;
        let tz = inZ + outZ;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen;
        tz /= tLen;
        const miter = halfW / Math.max(0.86, tx * inX + tz * inZ);
        const [nL, nC, nR] = pushRow(p.x + tz * miter, p.z - tx * miter, p.x, p.z, p.x - tz * miter, p.z + tx * miter);
        connectRows(prevLeft, prevCenter, prevRight, nL, nC, nR);
        prevLeft = nL;
        prevCenter = nC;
        prevRight = nR;
      } else {
        // Sharp turn / switchback: non-overlapping rounded outer join sharing the SINGLE center vertex `inC`
        // (prevents alignSurfaces from lifting duplicated center vertices unevenly and creating diagonal hairlines!)
        const [inL, inC, inR] = pushRow(p.x + inZ * halfW, p.z - inX * halfW, p.x, p.z, p.x - inZ * halfW, p.z + inX * halfW);
        connectRows(prevLeft, prevCenter, prevRight, inL, inC, inR);

        const outL = this.positions.length / 3;
        this.vertex(sampler, p.x + outZ * halfW, p.z - outX * halfW, lift, color);
        const outR = this.positions.length / 3;
        this.vertex(sampler, p.x - outZ * halfW, p.z + outX * halfW, lift, color);
        const outC = inC;

        // cross > 0 means turning toward (+Z right-hand in XZ, so side = -halfW / left is outer)
        const cross = inX * outZ - inZ * outX;
        const outerSide = cross >= 0 ? -1 : 1;
        const a0 = Math.atan2(outerSide * inX, -outerSide * inZ);
        const a1 = Math.atan2(outerSide * outX, -outerSide * outZ);
        let dAngle = a1 - a0;
        while (dAngle > Math.PI) dAngle -= Math.PI * 2;
        while (dAngle < -Math.PI) dAngle += Math.PI * 2;

        const arcSteps = Math.abs(dAngle) > 1.3 ? 4 : 2;
        const startOuterIdx = outerSide < 0 ? inL : inR;
        const endOuterIdx = outerSide < 0 ? outL : outR;
        let lastArcIdx = startOuterIdx;
        for (let s = 1; s < arcSteps; s++) {
          const ang = a0 + (dAngle * s) / arcSteps;
          const vx = p.x + Math.cos(ang) * halfW;
          const vz = p.z + Math.sin(ang) * halfW;
          const idx = this.positions.length / 3;
          this.vertex(sampler, vx, vz, lift, color);
          if (outerSide < 0) {
            this.indices.push(inC, lastArcIdx, idx);
          } else {
            this.indices.push(inC, idx, lastArcIdx);
          }
          lastArcIdx = idx;
        }
        if (outerSide < 0) {
          this.indices.push(inC, lastArcIdx, endOuterIdx);
        } else {
          this.indices.push(inC, endOuterIdx, lastArcIdx);
        }

        prevLeft = outL;
        prevCenter = outC;
        prevRight = outR;
      }
    }
  }

  cap(sampler: TerrainSampler, x: number, z: number, radius: number, lift: number, hex: number, segs = 10): void {
    const color = new THREE.Color(hex);
    const centerIdx = this.positions.length / 3;
    this.vertex(sampler, x, z, lift, color);
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      this.vertex(sampler, x + Math.cos(a) * radius, z + Math.sin(a) * radius, lift, color);
    }
    for (let i = 0; i < segs; i++) {
      const next = (i + 1) % segs;
      this.indices.push(centerIdx, centerIdx + 1 + next, centerIdx + 1 + i);
    }
  }

  geometry(skipNormals = false): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    if (!skipNormals) geometry.computeVertexNormals();
    return geometry;
  }
}

// Fast ridge-crease clearance pass preserving each vertex's stratified base lift above terrain
export function alignSurfaces(meshes: THREE.Mesh[], sampler: TerrainSampler, liftsPerMesh?: ReadonlyArray<ArrayLike<number>>): void {
  for (let m = 0; m < meshes.length; m++) {
    const mesh = meshes[m];
    const attr = mesh.geometry.getAttribute('position');
    const indexAttr = mesh.geometry.index;
    if (!indexAttr) continue;
    // SAFETY: SurfaceBatch always stores positions in a Float32BufferAttribute.
    const pos = attr.array as Float32Array;
    const indices = indexAttr.array;
    const vertCount = attr.count;
    const knownLifts = liftsPerMesh?.[m];
    const vertBaseLift = new Float32Array(vertCount);
    if (knownLifts && knownLifts.length >= vertCount) {
      for (let i = 0; i < vertCount; i++) {
        const liftVal = knownLifts[i];
        vertBaseLift[i] = liftVal > 0.22 ? liftVal : 0.22;
      }
    } else {
      for (let i = 0; i < vertCount; i++) {
        const o = i * 3;
        const diff = pos[o + 1] - sampler.getHeight(pos[o], pos[o + 2]);
        vertBaseLift[i] = diff > 0.22 ? diff : 0.22;
      }
    }
    const extraLift = new Float32Array(vertCount);
    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i];
      const i1 = indices[i + 1];
      const i2 = indices[i + 2];
      const o0 = i0 * 3;
      const o1 = i1 * 3;
      const o2 = i2 * 3;
      const cx = (pos[o0] + pos[o1] + pos[o2]) / 3;
      const cy = (pos[o0 + 1] + pos[o1 + 1] + pos[o2 + 1]) / 3;
      const cz = (pos[o0 + 2] + pos[o1 + 2] + pos[o2 + 2]) / 3;
      const targetClearance = (vertBaseLift[i0] + vertBaseLift[i1] + vertBaseLift[i2]) / 3;
      const lift = sampler.getHeight(cx, cz) + targetClearance - cy;
      if (lift <= 0) continue;
      const clamped = lift < 1.8 ? lift : 1.8;
      if (clamped > extraLift[i0]) extraLift[i0] = clamped;
      if (clamped > extraLift[i1]) extraLift[i1] = clamped;
      if (clamped > extraLift[i2]) extraLift[i2] = clamped;
    }
    let changed = false;
    for (let i = 0; i < vertCount; i++) {
      if (extraLift[i] > 0) {
        pos[i * 3 + 1] += extraLift[i];
        changed = true;
      }
    }
    if (changed) {
      attr.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
    } else if (!mesh.geometry.getAttribute('normal')) {
      mesh.geometry.computeVertexNormals();
    }
  }
}

function drawPoly(ctx: CanvasRenderingContext2D, pts: Array<[number, number]>, fill: string, stroke?: string): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    const [x, y] = pts[i];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

function regularPoly(cx: number, cy: number, r: number, sides: number, offset = -Math.PI / 2): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = 0; i < sides; i++) {
    const a = offset + (i / sides) * Math.PI * 2;
    out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
  }
  return out;
}

let cachedTrailheadBaseCanvas: HTMLCanvasElement | null = null;

function getTrailheadBaseCanvas(): HTMLCanvasElement {
  if (cachedTrailheadBaseCanvas) return cachedTrailheadBaseCanvas;
  const W = 512;
  const H = 560;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to acquire 2D context for trailhead badge');
  ctx.clearRect(0, 0, W, H);

  const cx = W / 2;
  const cy = 236;
  const sides = 12;

  ctx.save();
  ctx.shadowColor = 'rgba(20, 26, 20, 0.28)';
  ctx.shadowBlur = 18;
  ctx.shadowOffsetY = 8;
  drawPoly(
    ctx,
    [
      [cx - 52, cy + 178],
      [cx, H - 18],
      [cx, cy + 178],
    ],
    '#5e8156',
  );
  drawPoly(
    ctx,
    [
      [cx, cy + 178],
      [cx, H - 18],
      [cx + 52, cy + 178],
    ],
    '#405d3b',
  );
  ctx.restore();

  const outerPts = regularPoly(cx, cy, 208, sides);
  const midGreenPts = regularPoly(cx, cy, 182, sides);
  const woodOuterPts = regularPoly(cx, cy, 174, sides);
  const innerPts = regularPoly(cx, cy, 158, sides);

  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    const angle = ((i + 0.5) / sides) * Math.PI * 2 - Math.PI / 2;
    const sun = Math.cos(angle + Math.PI * 0.72);
    const outerShade = sun > 0.3 ? '#7ea372' : sun > -0.25 ? '#618558' : '#466541';
    const bevelShade = sun > 0.2 ? '#597b50' : '#3d5838';
    const woodShade = sun > 0.2 ? '#c78c52' : sun > -0.3 ? '#aa703b' : '#8a5529';
    drawPoly(ctx, [outerPts[i], outerPts[j], midGreenPts[j], midGreenPts[i]], outerShade);
    drawPoly(ctx, [midGreenPts[i], midGreenPts[j], woodOuterPts[j], woodOuterPts[i]], bevelShade);
    drawPoly(ctx, [woodOuterPts[i], woodOuterPts[j], innerPts[j], innerPts[i]], woodShade);
  }

  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < innerPts.length; i++) {
    const [x, y] = innerPts[i];
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.clip();
  // Opaque base fill guarantees zero transparent gaps inside the badge art where background trails could bleed through!
  ctx.fillStyle = '#f2e4c7';
  ctx.fillRect(0, 0, W, H);

  drawPoly(
    ctx,
    [
      [80, 70],
      [260, 70],
      [210, 170],
      [80, 180],
    ],
    '#ecd7b0',
  );
  drawPoly(
    ctx,
    [
      [260, 70],
      [430, 70],
      [340, 165],
      [210, 170],
    ],
    '#f4e3be',
  );
  drawPoly(
    ctx,
    [
      [210, 170],
      [340, 165],
      [430, 230],
      [180, 230],
    ],
    '#f9ebd0',
  );
  drawPoly(
    ctx,
    [
      [80, 180],
      [210, 170],
      [180, 240],
      [80, 240],
    ],
    '#e7cca0',
  );

  const sunPts = regularPoly(305, 198, 22, 7);
  drawPoly(ctx, sunPts, '#f5c758');
  drawPoly(ctx, [[305, 198], sunPts[0], sunPts[1], sunPts[2]], '#fde083');

  drawPoly(
    ctx,
    [
      [150, 248],
      [215, 194],
      [255, 220],
      [295, 206],
      [345, 248],
    ],
    '#c86f46',
  );
  drawPoly(
    ctx,
    [
      [215, 194],
      [255, 220],
      [235, 250],
      [190, 250],
    ],
    '#b05633',
  );

  drawPoly(
    ctx,
    [
      [85, 205],
      [140, 174],
      [190, 215],
      [168, 305],
      [85, 305],
    ],
    '#b55432',
  );
  drawPoly(
    ctx,
    [
      [140, 174],
      [190, 215],
      [162, 265],
      [128, 238],
    ],
    '#cf6d44',
  );
  drawPoly(
    ctx,
    [
      [85, 205],
      [128, 238],
      [116, 305],
      [85, 305],
    ],
    '#8e3c22',
  );

  drawPoly(
    ctx,
    [
      [270, 242],
      [312, 198],
      [346, 205],
      [375, 162],
      [428, 175],
      [428, 318],
      [268, 318],
    ],
    '#cf693c',
  );
  drawPoly(
    ctx,
    [
      [312, 198],
      [346, 205],
      [326, 290],
      [286, 286],
    ],
    '#df7d4d',
  );
  drawPoly(
    ctx,
    [
      [375, 162],
      [404, 174],
      [388, 295],
      [346, 295],
    ],
    '#e58754',
  );
  drawPoly(
    ctx,
    [
      [346, 205],
      [375, 162],
      [362, 288],
      [326, 290],
    ],
    '#a94827',
  );

  drawPoly(
    ctx,
    [
      [85, 296],
      [235, 282],
      [428, 296],
      [428, 400],
      [85, 400],
    ],
    '#a4b15e',
  );
  drawPoly(
    ctx,
    [
      [85, 324],
      [220, 316],
      [202, 396],
      [85, 396],
    ],
    '#8f9e4f',
  );
  drawPoly(
    ctx,
    [
      [295, 312],
      [428, 304],
      [428, 396],
      [308, 396],
    ],
    '#98a656',
  );

  drawPoly(
    ctx,
    [
      [210, 398],
      [278, 398],
      [295, 342],
      [254, 308],
      [284, 268],
      [266, 250],
      [242, 272],
      [262, 306],
      [224, 344],
    ],
    '#e9ce8e',
  );
  drawPoly(
    ctx,
    [
      [210, 398],
      [240, 398],
      [254, 346],
      [224, 344],
    ],
    '#d8b772',
  );

  const drawPine = (px: number, py: number, s: number): void => {
    drawPoly(
      ctx,
      [
        [px - 7 * s, py],
        [px + 7 * s, py],
        [px + 5 * s, py - 34 * s],
        [px - 5 * s, py - 34 * s],
      ],
      '#5d3920',
    );
    const tiers = [
      { y0: -26, y1: -86, w: 46 },
      { y0: -64, y1: -124, w: 38 },
      { y0: -102, y1: -162, w: 26 },
    ];
    for (const t of tiers) {
      drawPoly(
        ctx,
        [
          [px - t.w * s, py + t.y0 * s],
          [px, py + t.y1 * s],
          [px + 4 * s, py + (t.y0 + 8) * s],
        ],
        '#6d944c',
      );
      drawPoly(
        ctx,
        [
          [px + 4 * s, py + (t.y0 + 8) * s],
          [px, py + t.y1 * s],
          [px + t.w * s, py + t.y0 * s],
        ],
        '#486c36',
      );
    }
  };
  drawPine(232, 294, 0.38);
  drawPine(390, 316, 0.36);
  drawPine(188, 312, 1.0);

  drawPoly(
    ctx,
    [
      [122, 346],
      [148, 314],
      [178, 326],
      [176, 356],
      [136, 362],
    ],
    '#d77549',
  );
  drawPoly(
    ctx,
    [
      [148, 314],
      [178, 326],
      [176, 356],
      [156, 336],
    ],
    '#b3502d',
  );
  drawPoly(
    ctx,
    [
      [320, 314],
      [344, 298],
      [362, 312],
      [352, 328],
      [326, 326],
    ],
    '#5a7e3a',
  );
  drawPoly(
    ctx,
    [
      [304, 356],
      [328, 338],
      [352, 350],
      [344, 368],
      [312, 366],
    ],
    '#b8976d',
  );
  ctx.restore();

  ctx.save();
  ctx.shadowColor = 'rgba(20, 14, 8, 0.35)';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 6;
  drawPoly(
    ctx,
    [
      [34, 392],
      [116, 386],
      [112, 434],
      [52, 444],
      [70, 416],
    ],
    '#9e6231',
    '#6e3f1d',
  );
  drawPoly(
    ctx,
    [
      [478, 392],
      [396, 386],
      [400, 434],
      [460, 444],
      [442, 416],
    ],
    '#8f5528',
    '#633818',
  );
  drawPoly(
    ctx,
    [
      [86, 430],
      [118, 412],
      [118, 438],
    ],
    '#5b3215',
  );
  drawPoly(
    ctx,
    [
      [426, 430],
      [394, 412],
      [394, 438],
    ],
    '#5b3215',
  );

  ctx.beginPath();
  ctx.moveTo(74, 362);
  ctx.quadraticCurveTo(cx, 340, 438, 362);
  ctx.lineTo(428, 426);
  ctx.quadraticCurveTo(cx, 406, 84, 426);
  ctx.closePath();
  const woodGrad = ctx.createLinearGradient(0, 346, 0, 428);
  woodGrad.addColorStop(0, '#c7884c');
  woodGrad.addColorStop(0.45, '#ae6d36');
  woodGrad.addColorStop(1, '#8c5326');
  ctx.fillStyle = woodGrad;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = '#6b3d1b';
  ctx.stroke();
  ctx.restore();

  ctx.strokeStyle = 'rgba(92, 50, 20, 0.32)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(92, 376);
  ctx.quadraticCurveTo(cx, 356, 420, 376);
  ctx.moveTo(90, 412);
  ctx.quadraticCurveTo(cx, 392, 422, 412);
  ctx.stroke();
  cachedTrailheadBaseCanvas = canvas;
  return canvas;
}

function createTrailheadBadgeTexture(title: string): THREE.CanvasTexture {
  const base = getTrailheadBaseCanvas();
  const canvas = document.createElement('canvas');
  canvas.width = base.width;
  canvas.height = base.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to acquire 2D context for trailhead badge');
  ctx.drawImage(base, 0, 0);
  const cx = canvas.width / 2;

  const shortTitle = title.replace(/ Park Trailhead$/i, ' Trailhead');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let fontSize = 31;
  ctx.font = `800 ${fontSize}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  while (ctx.measureText(shortTitle).width > 316 && fontSize > 19) {
    fontSize -= 1;
    ctx.font = `800 ${fontSize}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  }
  ctx.fillStyle = '#4e2a11';
  ctx.fillText(shortTitle, cx, 391);
  ctx.fillStyle = '#f8e0a4';
  ctx.fillText(shortTitle, cx, 388);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function createMiniTrailBadgeTexture(title: string, badgeLabel: string, accentHex: string, isLandmark = false): THREE.CanvasTexture {
  const W = 440;
  const H = 300;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to acquire 2D context for trail badge');
  ctx.clearRect(0, 0, W, H);

  const cx = W / 2;

  ctx.save();
  ctx.shadowColor = 'rgba(20, 24, 20, 0.30)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;
  drawPoly(
    ctx,
    [
      [cx - 28, 224],
      [cx, H - 14],
      [cx, 224],
    ],
    accentHex,
  );
  drawPoly(
    ctx,
    [
      [cx, 224],
      [cx, H - 14],
      [cx + 28, 224],
    ],
    '#2f3a32',
  );

  const outer: Array<[number, number]> = [
    [52, 24],
    [W - 52, 24],
    [W - 18, 66],
    [W - 18, 192],
    [W - 52, 232],
    [52, 232],
    [18, 192],
    [18, 66],
  ];
  drawPoly(ctx, outer, accentHex, '#2a332d');
  ctx.restore();

  const wood: Array<[number, number]> = [
    [60, 36],
    [W - 60, 36],
    [W - 30, 72],
    [W - 30, 184],
    [W - 60, 218],
    [60, 218],
    [30, 184],
    [30, 72],
  ];
  drawPoly(ctx, wood, '#b97c43');

  const face: Array<[number, number]> = [
    [68, 46],
    [W - 68, 46],
    [W - 40, 78],
    [W - 40, 176],
    [W - 68, 208],
    [68, 208],
    [40, 176],
    [40, 78],
  ];
  drawPoly(ctx, face, '#fbf5e6');
  drawPoly(
    ctx,
    [
      [68, 46],
      [W - 68, 46],
      [W - 46, 98],
      [46, 98],
    ],
    'rgba(210, 188, 140, 0.25)',
  );

  ctx.font = '800 22px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const pillText = isLandmark ? `★ ${badgeLabel.toUpperCase()}` : badgeLabel.toUpperCase();
  const pillW = Math.min(280, ctx.measureText(pillText).width + 38);
  const pillX = cx - pillW / 2;
  ctx.fillStyle = accentHex;
  ctx.beginPath();
  ctx.roundRect(pillX, 62, pillW, 38, 19);
  ctx.fill();
  ctx.fillStyle = '#fffdf7';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(pillText, cx, 82);

  let fontSize = 38;
  ctx.font = `800 ${fontSize}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  while (ctx.measureText(title).width > 330 && fontSize > 22) {
    fontSize -= 2;
    ctx.font = `800 ${fontSize}px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  }
  ctx.fillStyle = '#24292d';
  ctx.fillText(title, cx, 144);

  ctx.font = '800 22px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillStyle = '#564734';
  ctx.fillText('Tap for info', cx, 186);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

interface ClosestHit2D {
  x: number;
  z: number;
  distSq: number;
}

interface RoadHit2D {
  hit: boolean;
  pt: WorldPoint2D;
}

function closestPointOnPolyline2D(px: number, pz: number, poly: WorldPoint2D[]): ClosestHit2D {
  let bestX = px;
  let bestZ = pz;
  let bestDistSq = Infinity;
  for (let i = 1; i < poly.length; i++) {
    const ax = poly[i - 1][0];
    const az = poly[i - 1][1];
    const dx = poly[i][0] - ax;
    const dz = poly[i][1] - az;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq)) : 0;
    const qx = ax + dx * t;
    const qz = az + dz * t;
    const distSq = (px - qx) ** 2 + (pz - qz) ** 2;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      bestX = qx;
      bestZ = qz;
    }
  }
  return { x: bestX, z: bestZ, distSq: bestDistSq };
}

interface Segment2D {
  ax: number;
  az: number;
  bx: number;
  bz: number;
}

class SegmentGrid2D {
  private readonly cellSize: number;
  private readonly cells = new Map<number, Segment2D[]>();

  constructor(polylines: WorldPoint2D[][], cellSize = 64) {
    this.cellSize = cellSize;
    const inv = 1 / cellSize;
    for (let p = 0; p < polylines.length; p++) {
      const poly = polylines[p];
      for (let i = 1; i < poly.length; i++) {
        const ax = poly[i - 1][0];
        const az = poly[i - 1][1];
        const bx = poly[i][0];
        const bz = poly[i][1];
        const seg: Segment2D = { ax, az, bx, bz };
        const minCx = Math.floor(Math.min(ax, bx) * inv);
        const maxCx = Math.floor(Math.max(ax, bx) * inv);
        const minCz = Math.floor(Math.min(az, bz) * inv);
        const maxCz = Math.floor(Math.max(az, bz) * inv);
        for (let cx = minCx; cx <= maxCx; cx++) {
          for (let cz = minCz; cz <= maxCz; cz++) {
            const key = (cx + 1024) * 2048 + (cz + 1024);
            let bucket = this.cells.get(key);
            if (!bucket) {
              bucket = [];
              this.cells.set(key, bucket);
            }
            bucket.push(seg);
          }
        }
      }
    }
  }

  nearestWithin(px: number, pz: number, maxDist: number): RoadHit2D {
    const maxSq = maxDist * maxDist;
    const span = Math.ceil(maxDist / this.cellSize);
    const bcx = Math.floor(px / this.cellSize);
    const bcz = Math.floor(pz / this.cellSize);
    let bestDistSq = maxSq;
    let bestX = px;
    let bestZ = pz;
    let hit = false;
    for (let dxC = -span; dxC <= span; dxC++) {
      for (let dzC = -span; dzC <= span; dzC++) {
        const bucket = this.cells.get((bcx + dxC + 1024) * 2048 + (bcz + dzC + 1024));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const s = bucket[i];
          const dx = s.bx - s.ax;
          const dz = s.bz - s.az;
          const lenSq = dx * dx + dz * dz;
          const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / lenSq)) : 0;
          const qx = s.ax + dx * t;
          const qz = s.az + dz * t;
          const dSq = (px - qx) ** 2 + (pz - qz) ** 2;
          if (dSq <= bestDistSq) {
            bestDistSq = dSq;
            bestX = qx;
            bestZ = qz;
            hit = true;
          }
        }
      }
    }
    return { hit, pt: [bestX, bestZ] };
  }

  hasWithin(px: number, pz: number, maxDist: number): boolean {
    const maxSq = maxDist * maxDist;
    const span = Math.ceil(maxDist / this.cellSize);
    const bcx = Math.floor(px / this.cellSize);
    const bcz = Math.floor(pz / this.cellSize);
    for (let dxC = -span; dxC <= span; dxC++) {
      for (let dzC = -span; dzC <= span; dzC++) {
        const bucket = this.cells.get((bcx + dxC + 1024) * 2048 + (bcz + dzC + 1024));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const s = bucket[i];
          const dx = s.bx - s.ax;
          const dz = s.bz - s.az;
          const lenSq = dx * dx + dz * dz;
          const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / lenSq)) : 0;
          const qx = s.ax + dx * t;
          const qz = s.az + dz * t;
          if ((px - qx) ** 2 + (pz - qz) ** 2 <= maxSq) return true;
        }
      }
    }
    return false;
  }
}

function addDashedBoundary(batch: SurfaceBatch, outline: WorldPoint2D[], sampler: TerrainSampler, isBlocked: (x: number, z: number) => boolean, dashLen = 18, gapLen = 14): void {
  const closed = [...outline, outline[0]];
  const dense = drape(closed, sampler, 5, 1.66);
  if (dense.length < 2) return;

  let dist = 0;
  const period = dashLen + gapLen;
  let currentDash: THREE.Vector3[] = [];
  let dashIndex = 0;

  for (let i = 0; i < dense.length; i++) {
    const p = dense[i];
    if (i > 0) dist += p.distanceTo(dense[i - 1]);
    const inDash = dist % period < dashLen && !isBlocked(p.x, p.z);
    if (inDash) {
      currentDash.push(p);
    } else if (currentDash.length >= 2) {
      const hex = dashIndex % 2 === 0 ? 0x2c7d5c : 0xe9f3eb;
      batch.strip(sampler, currentDash, 2.5, 1.66, hex);
      dashIndex++;
      currentDash = [];
    } else {
      currentDash = [];
    }
  }
  if (currentDash.length >= 2) {
    const hex = dashIndex % 2 === 0 ? 0x2c7d5c : 0xe9f3eb;
    batch.strip(sampler, currentDash, 2.5, 1.66, hex);
  }
}

export function buildTrails(trailsData: TrailFeatureCollection, trailheads: TrailheadInfo[], sampler: TerrainSampler, roads: OsmRoad[] = [], options?: TrailsBuildOptions): TrailsHandle {
  const deferBadges = options?.deferBadges ?? false;
  const initialCamera = options?.initialCamera;
  const group = new THREE.Group();
  const casing = new SurfaceBatch();
  const inner = new SurfaceBatch();
  const boundary = new SurfaceBatch();
  const sand = new THREE.Color(0xf0dc9e);
  const palette = new Map<string, number>([
    ['easiest', 0x3ca25f],
    ['easy', 0x3ca25f],
    ['intermediate', 0x2f80cb],
    ['difficult', 0xd64935],
    ['extreme', 0xd64935],
    ['proline', 0xd64935],
    ['access', 0xbda46d],
    ['unknown', 0xf0dc9e],
  ]);

  const diffRankMap = new Map<string, number>([
    ['access', 0],
    ['unknown', 0],
    ['easiest', 1],
    ['easy', 1],
    ['intermediate', 2],
    ['difficult', 3],
    ['extreme', 3],
    ['proline', 3],
  ]);

  // Spatially indexed non-path road segments for fast endpoint snapping & boundary dash suppression
  const roadPolys: WorldPoint2D[][] = [];
  for (const r of roads) {
    if (r.kind !== 'path' && r.points.length >= 2) roadPolys.push(r.points);
  }
  const roadGrid = new SegmentGrid2D(roadPolys, 64);
  const nearAnyRoad = (x: number, z: number, dist: number): RoadHit2D => roadGrid.nearestWithin(x, z, dist);

  // Pre-project all trails into world 2D so we can cleanly route around roundabouts, roads, lots, and T-junctions
  const rawTrailPolys: WorldPoint2D[][] = [];
  for (const feat of trailsData.features) {
    const rawPts: WorldPoint2D[] = [];
    for (const [lon, lat] of feat.geometry.coordinates) {
      rawPts.push(sampler.latLonToWorld(lat, lon));
    }
    const worldPts: WorldPoint2D[] = [];
    const isRegionalSouth = /ute valley regional trail, south/i.test(feat.properties.name);
    for (let i = 0; i < rawPts.length; i++) {
      const [ax, az] = i > 0 ? rawPts[i - 1] : rawPts[i];
      const [bx, bz] = rawPts[i];
      // Subdivide segments near South Rockrimmon roundabout & SE exit road so interpolated chords never dip inside asphalt!
      const nearRbOrExit = isRegionalSouth && ((bx >= 960 && bx <= 1075 && bz >= 165 && bz <= 250) || (ax >= 960 && ax <= 1075 && az >= 165 && az <= 250));
      const steps = i > 0 && nearRbOrExit ? Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4)) : 1;
      for (let s = i === 0 ? 0 : 1; s <= steps; s++) {
        let x = ax + ((bx - ax) * s) / steps;
        let z = az + ((bz - az) * s) / steps;
        if (isRegionalSouth) {
          // 1. Maintain >=23.6m clearance around South Rockrimmon roundabout (1011, 187.2, outer asphalt r=18)
          const dx = x - 1011;
          const dz = z - 187.2;
          const d = Math.hypot(dx, dz);
          if (d < 23.6 && d > 0.1) {
            x = 1011 + (dx / d) * 23.6;
            z = 187.2 + (dz / d) * 23.6;
          }
          // 2. Shift the SE exit road overlap section (1018..1068, 204..238) ~9.5m southwest toward the park so it clears the road cleanly
          if (x >= 1014 && x <= 1072 && z >= 200 && z <= 245) {
            const blendIn = THREE.MathUtils.smoothstep(x, 1014, 1026);
            const blendOut = 1 - THREE.MathUtils.smoothstep(x, 1054, 1072);
            const shift = 9.5 * blendIn * blendOut;
            x -= shift * 0.58;
            z += shift * 0.81;
          }
        }
        worldPts.push([x, z]);
      }
    }
    const name = feat.properties.name;
    // Snap Piñon Park Dr. street entrance cleanly to the curb so it never intrudes into the intersection
    if (/pinion park dr/i.test(name) && worldPts.length >= 2) {
      if (Math.hypot(worldPts[0][0] + 932, worldPts[0][1] - 594.6) < 12) {
        worldPts[0] = [-925.35, 588.05];
      }
    }
    // Snap North Douglas Canal start cleanly to the street curb directly opposite Piñon Valley Park's north crosswalk
    if (/north douglas canal/i.test(name) && worldPts.length >= 2) {
      if (Math.hypot(worldPts[0][0] + 1096.5, worldPts[0][1] - 389) < 8) {
        worldPts[0] = [-1094.8, 390.6];
      }
    }
    // Trim Triple Treat end to Vindicator parking lot edge (-805.53, -930.47)
    if (/^triple treat$/i.test(name) && worldPts.length >= 2) {
      const last = worldPts.length - 1;
      if (Math.hypot(worldPts[last][0] + 809, worldPts[last][1] + 934.6) < 10) {
        worldPts[last] = [-805.53, -930.47];
      }
    }
    // Trim Regional-Vindicator Connector end cleanly to driveway edge (-841, -973.1)
    if (/regional-vindicator connector/i.test(name) && worldPts.length >= 2) {
      const last = worldPts.length - 1;
      if (Math.hypot(worldPts[last][0] + 837.6, worldPts[last][1] + 970.2) < 10) {
        worldPts[last] = [-841.0, -973.1];
      }
    }
    // Extend Oak Valley Reach dead-end cleanly to the tertiary road curb (-1667.9, -1157.8)
    if (/oak valley reach/i.test(name) && worldPts.length >= 2) {
      const last = worldPts.length - 1;
      if (Math.hypot(worldPts[last][0] + 1676, worldPts[last][1] + 1161.3) < 12) {
        worldPts.push([-1667.9, -1157.8]);
      }
    }
    // Weld Black & Blue Loop (Black) and (Blue) swapped endpoints to their shared join (1844.43, 831.83)
    if (/black & blue loop/i.test(name) && worldPts.length >= 2) {
      if (Math.hypot(worldPts[0][0] - 1844.43, worldPts[0][1] - 831.83) < 3) {
        worldPts[0] = [1844.43, 831.83];
      }
      const last = worldPts.length - 1;
      if (Math.hypot(worldPts[last][0] - 1844.43, worldPts[last][1] - 831.83) < 3) {
        worldPts[last] = [1844.43, 831.83];
      }
    }
    rawTrailPolys.push(worldPts);
  }

  const paths: TrailPath3D[] = [];
  for (let idx = 0; idx < trailsData.features.length; idx++) {
    const feat = trailsData.features[idx];
    const worldPts = rawTrailPolys[idx].map((pt): WorldPoint2D => [pt[0], pt[1]]);
    const rank = diffRankMap.get(feat.properties.difficulty) ?? 1;
    // Stratified per-trail lifts strictly ABOVE roads (0.60..1.00) so trail casings are never sliced beside/across roads!
    const casingLift = 1.06 + rank * 0.032 + (idx % 11) * 0.008;
    const innerLift = 1.38 + rank * 0.068 + (idx % 11) * 0.014;
    const colorHex = palette.get(feat.properties.difficulty) ?? 0xf0dc9e;

    let capStart = true;
    let capEnd = true;
    let tuckStartLift: number | null = null;
    let tuckEndLift: number | null = null;

    // Suppress lot/driveway caps at trimmed trailhead terminals
    if (/^triple treat$|regional-vindicator connector|oak valley reach/i.test(feat.properties.name)) {
      capEnd = false;
    }
    if (/pinion park dr|north douglas canal/i.test(feat.properties.name)) {
      capStart = false;
    }

    for (const isStart of [true, false]) {
      if (worldPts.length < 2) continue;
      const endIdx = isStart ? 0 : worldPts.length - 1;
      const [ex, ez] = worldPts[endIdx];

      // Check T-junction against any other trail
      let bestTrailDistSq = Infinity;
      let bestTrailPt: WorldPoint2D = [ex, ez];
      let bestOtherRank = -1;
      let bestOtherIdx = -1;
      for (let j = 0; j < rawTrailPolys.length; j++) {
        if (j === idx) continue;
        const c = closestPointOnPolyline2D(ex, ez, rawTrailPolys[j]);
        if (c.distSq < bestTrailDistSq) {
          bestTrailDistSq = c.distSq;
          bestTrailPt = [c.x, c.z];
          bestOtherRank = diffRankMap.get(trailsData.features[j].properties.difficulty) ?? 1;
          bestOtherIdx = j;
        }
      }

      if (bestTrailDistSq <= 8.5 * 8.5 && bestOtherIdx >= 0) {
        worldPts[endIdx] = bestTrailPt;
        if (isStart) capStart = false;
        else capEnd = false;
        const otherInnerLift = 1.38 + bestOtherRank * 0.068 + (bestOtherIdx % 11) * 0.014;
        // Tuck terminating trail cleanly beneath the receiving trail's inner ribbon so oblique T-junctions slice crisply with zero slivers!
        if (innerLift >= otherInnerLift - 0.03) {
          const targetLift = Math.max(casingLift + 0.06, otherInnerLift - 0.09);
          if (isStart) tuckStartLift = targetLift;
          else tuckEndLift = targetLift;
        }
      } else if (nearAnyRoad(ex, ez, 8.5).hit) {
        if (isStart) capStart = false;
        else capEnd = false;
      }
    }

    const points = drape(worldPts, sampler, 5, innerLift);

    // Suppress Triple Treat's rendered blue ribbon across the Vindicator wooden boardwalk so the wooden planks shine cleanly!
    const renderSegments: THREE.Vector3[][] = [];
    if (/^triple treat$/i.test(feat.properties.name)) {
      let current: THREE.Vector3[] = [];
      for (const p of points) {
        const onBoardwalk = p.x >= -816 && p.x <= -786 && p.z >= -916 && p.z <= -870;
        if (onBoardwalk) {
          if (current.length >= 2) renderSegments.push(current);
          current = [];
        } else {
          current.push(p);
        }
      }
      if (current.length >= 2) renderSegments.push(current);
    } else {
      renderSegments.push(points);
    }

    const innerStartVert = inner.positions.length / 3;
    for (const seg of renderSegments) {
      casing.strip(sampler, seg, 8.2, casingLift, 0x7b5e3b);
      inner.strip(sampler, seg, 5.6, innerLift, colorHex);
    }
    const innerEndVert = inner.positions.length / 3;

    // Longitudinal end-tuck so BOTH edge vertices of an oblique terminating ribbon receive the full drop beneath the receiving trail!
    if ((tuckStartLift !== null || tuckEndLift !== null) && points.length >= 2) {
      const p0 = points[0];
      const p1 = points[Math.min(2, points.length - 1)];
      const sDx = p1.x - p0.x;
      const sDz = p1.z - p0.z;
      const sLen = Math.hypot(sDx, sDz) || 1;
      const sUx = sDx / sLen;
      const sUz = sDz / sLen;

      const pLast = points[points.length - 1];
      const pPrev = points[Math.max(0, points.length - 3)];
      const eDx = pPrev.x - pLast.x;
      const eDz = pPrev.z - pLast.z;
      const eLen = Math.hypot(eDx, eDz) || 1;
      const eUx = eDx / eLen;
      const eUz = eDz / eLen;

      for (let vi = innerStartVert; vi < innerEndVert; vi++) {
        const vx = inner.positions[vi * 3];
        const vz = inner.positions[vi * 3 + 2];
        let drop = 0;
        if (tuckStartLift !== null) {
          const rx = vx - p0.x;
          const rz = vz - p0.z;
          const along = rx * sUx + rz * sUz;
          const perp = Math.abs(rx * sUz - rz * sUx);
          if (along <= 10 && perp <= 5.5) {
            const f = 1 - THREE.MathUtils.clamp((along - 2.2) / 7.8, 0, 1);
            drop = Math.max(drop, (innerLift - tuckStartLift) * f);
          }
        }
        if (tuckEndLift !== null) {
          const rx = vx - pLast.x;
          const rz = vz - pLast.z;
          const along = rx * eUx + rz * eUz;
          const perp = Math.abs(rx * eUz - rz * eUx);
          if (along <= 10 && perp <= 5.5) {
            const f = 1 - THREE.MathUtils.clamp((along - 2.2) / 7.8, 0, 1);
            drop = Math.max(drop, (innerLift - tuckEndLift) * f);
          }
        }
        if (drop > 0) {
          inner.positions[vi * 3 + 1] -= drop;
          inner.lifts[vi] -= drop;
        }
      }
    }
    if (points.length >= 2) {
      if (capStart) {
        const pStart = points[0];
        casing.cap(sampler, pStart.x, pStart.z, 4.1, casingLift, 0x7b5e3b);
        inner.cap(sampler, pStart.x, pStart.z, 2.8, innerLift, colorHex);
      }
      if (capEnd) {
        const pEnd = points[points.length - 1];
        casing.cap(sampler, pEnd.x, pEnd.z, 4.1, casingLift, 0x7b5e3b);
        inner.cap(sampler, pEnd.x, pEnd.z, 2.8, innerLift, colorHex);
      }
    }
    paths.push({
      id: feat.id,
      name: feat.properties.name,
      difficulty: feat.properties.difficulty,
      points,
    });
  }

  const sanbornCampusRoad: WorldPoint2D[] = [
    [-98, -326],
    [-116, -264],
    [-138, -184],
    [-126, -134],
    [-52, -92],
    [22, -76],
    [70, -104],
    [90, -124],
  ];
  const outline = sampler.getParkOutline();
  if (outline.length) {
    const trailGrid = new SegmentGrid2D(rawTrailPolys, 64);
    const isBoundaryBlocked = (x: number, z: number): boolean => {
      // Clear South Rockrimmon roundabout, Sanborn campus road, & trailhead entrances/connectors
      if (Math.hypot(x - 1011, z - 187.2) < 23.5) return true;
      if (Math.hypot(x + 170, z - 643) < 16) return true;
      if (Math.hypot(x + 928, z - 592) < 14) return true;
      if (closestPointOnPolyline2D(x, z, sanbornCampusRoad).distSq <= 7.5 * 7.5) return true;
      if (roadGrid.hasWithin(x, z, 9.5)) return true;
      if (trailGrid.hasWithin(x, z, 8.5)) return true;
      return false;
    };
    addDashedBoundary(boundary, outline, sampler, isBoundaryBlocked, 18, 14);
  }

  const batches = [casing, inner, boundary];
  const ribbons: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  for (let order = 0; order < batches.length; order++) {
    const mat = new THREE.MeshStandardMaterial({
      flatShading: true,
      side: THREE.DoubleSide,
      vertexColors: true,
      transparent: true,
      depthWrite: order !== 2,
      polygonOffset: true,
      polygonOffsetFactor: -(order + 1),
      polygonOffsetUnits: -(order + 1),
      emissive: order === 2 ? 0x1e4a38 : 0,
      emissiveIntensity: order === 2 ? 0.28 : 0,
    });
    const mesh = new THREE.Mesh(batches[order].geometry(true), mat);
    mesh.renderOrder = order + 1;
    group.add(mesh);
    ribbons.push(mesh);
  }

  alignSurfaces(
    ribbons,
    sampler,
    batches.map((b) => b.lifts),
  );
  const colors = ribbons[1].geometry.getAttribute('color');
  let blend = -1;
  let target = 0;

  function recolor(t: number): void {
    if (blend === t) return;
    blend = t;
    for (let i = 0; i < colors.count; i++) {
      colors.setXYZ(i, THREE.MathUtils.lerp(sand.r, inner.colors[i * 3], t), THREE.MathUtils.lerp(sand.g, inner.colors[i * 3 + 1], t), THREE.MathUtils.lerp(sand.b, inner.colors[i * 3 + 2], t));
    }
    colors.needsUpdate = true;
  }
  recolor(0);

  interface FloatingMarker {
    id: string;
    anchor: THREE.Group;
    sprite: THREE.Sprite;
    stem?: THREE.Mesh;
    baseStemH: number;
    groundY: number;
    baseSpriteY: number;
    baseScaleX: number;
    baseScaleY: number;
    isTrailhead: boolean;
    isLandmark: boolean;
    curMult: number;
    distScale: number;
    phase: number;
    startAt: number;
  }

  interface PendingBadge {
    sprite: THREE.Sprite;
    kind: 'trailhead' | 'mini';
    title: string;
    badgeLabel: string;
    accentHex: string;
    isLandmark: boolean;
    x: number;
    y: number;
    z: number;
  }

  const pendingBadges: PendingBadge[] = [];
  const markers: FloatingMarker[] = [];
  const interactiveSprites: THREE.Sprite[] = [];

  // Unit-height stems anchored at base y=0 so scaling stem.scale.y keeps them planted on ground
  const sharedThStemGeo = new THREE.CylinderGeometry(0.85, 0.38, 1, 6).translate(0, 0.5, 0);
  const sharedThStemMat = new THREE.MeshStandardMaterial({
    color: 0x5c8054,
    flatShading: true,
    transparent: true,
    opacity: 0.72,
  });
  const sharedThRingMat = new THREE.MeshBasicMaterial({
    color: 0x5c8054,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.65,
    depthWrite: false,
  });

  function buildDrapedRing(cx: number, cz: number, groundY: number, innerR = 4.2, outerR = 7.6, segs = 16): THREE.BufferGeometry {
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const ix = cx + ca * innerR;
      const iz = cz + sa * innerR;
      const ox = cx + ca * outerR;
      const oz = cz + sa * outerR;
      // Drape both ring radii smoothly over sloped terrain with uniform 1.8m clearance above local ground!
      pos.push(ca * innerR, sampler.getHeight(ix, iz) - groundY + 1.85, sa * innerR);
      pos.push(ca * outerR, sampler.getHeight(ox, oz) - groundY + 1.85, sa * outerR);
    }
    for (let i = 0; i < segs; i++) {
      const next = (i + 1) % segs;
      const i0 = i * 2;
      const o0 = i * 2 + 1;
      const i1 = next * 2;
      const o1 = next * 2 + 1;
      idx.push(i0, o0, i1, i1, o0, o1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    return geo;
  }

  for (let idx = 0; idx < trailheads.length; idx++) {
    const th = trailheads[idx];
    const anchor = new THREE.Group();
    anchor.name = th.name;
    const groundY = sampler.getHeight(th.x, th.z);
    anchor.position.set(th.x, groundY, th.z);

    const markerId = `trailhead-${th.id}`;
    const info: MarkerInfo = {
      id: markerId,
      kind: 'trailhead',
      title: th.name,
      subtitle: 'Trailhead Access',
      description: th.description,
      location: th.location,
      directionsLink: th.directionsLink,
      amenities: th.amenities,
      x: th.x,
      z: th.z,
    };

    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: deferBadges ? null : createTrailheadBadgeTexture(th.name),
        transparent: true,
        depthTest: true,
        depthWrite: false,
      }),
    );
    if (deferBadges) {
      pendingBadges.push({
        sprite,
        kind: 'trailhead',
        title: th.name,
        badgeLabel: '',
        accentHex: '',
        isLandmark: false,
        x: th.x,
        y: groundY + 26,
        z: th.z,
      });
    }
    // Anchor sprite at its bottom pointer tip so it connects pixel-perfectly to the stem from every camera angle!
    sprite.center.set(0.5, 0.04);
    sprite.scale.set(112, 122, 1);
    sprite.position.set(0, 26, 0);
    sprite.renderOrder = 6;
    sprite.userData.markerInfo = info;
    anchor.add(sprite);
    interactiveSprites.push(sprite);

    const stem = new THREE.Mesh(sharedThStemGeo, sharedThStemMat);
    stem.scale.set(1, 26, 1);
    anchor.add(stem);

    const ring = new THREE.Mesh(buildDrapedRing(th.x, th.z, groundY), sharedThRingMat);
    ring.renderOrder = 4;
    anchor.add(ring);

    group.add(anchor);
    markers.push({
      id: markerId,
      anchor,
      sprite,
      stem,
      baseStemH: 26,
      groundY,
      baseSpriteY: 26,
      baseScaleX: 112,
      baseScaleY: 122,
      isTrailhead: true,
      isLandmark: false,
      curMult: 1,
      distScale: 1,
      phase: idx * 1.35,
      startAt: 0.54 + (0.14 * idx) / Math.max(1, trailheads.length - 1),
    });
  }

  const trailNotes = new Map<string, string>([
    ['Ute Valley Regional Trail', 'Wide, scenic spine trail connecting Vindicator, High Arches, and South Rockrimmon across the valley.'],
    ['Rattlesnake Ridge', 'Technical sandstone ridge singletrack along the western crest with sweeping Front Range vistas.'],
    ['BeaUTEiful Loop', 'Flowy intermediate loop weaving through scrub oak, pine groves, and red-rock rollers.'],
    ['Triple Treat', 'Popular undulating connector from Vindicator Pond past the red sandstone hogback.'],
    ['High Arches', 'Scenic foothill trail leading right past Ute Valley Park’s natural Laramie Formation stone arch.'],
    ['Rocky Top Loop', 'Challenging rocky ridgeline loop with punchy climbs and panoramic views over the park.'],
    ['Winding Woods', 'Shaded, meandering ponderosa pine singletrack along the quieter southwestern slopes.'],
    ['Black & Blue Loop', 'Eastern loop network connecting South Rockrimmon and Tech Center trailheads.'],
    ['Almond Butter', 'Playful downhill-oriented mountain bike trail in the Popes Valley downhill zone.'],
    ['Nachos', 'Steep, rocky technical singletrack winding through the western red sandstone ledges.'],
    ['Sunnyside', 'Open sunny hillside traverse with rolling views toward Pikes Peak and the Rampart Range.'],
  ]);

  const featuredPatterns: Array<{ match: RegExp; highlightMatch?: RegExp; displayName: string }> = [
    {
      match: /ute valley regional trail, south/i,
      highlightMatch: /ute valley regional trail/i,
      displayName: 'Ute Valley Regional Trail',
    },
    { match: /^rattlesnake ridge$/i, displayName: 'Rattlesnake Ridge' },
    { match: /^beauteiful loop$/i, displayName: 'BeaUTEiful Loop' },
    { match: /^triple treat$/i, displayName: 'Triple Treat' },
    { match: /^high arches$/i, displayName: 'High Arches' },
    { match: /^rocky top loop$/i, displayName: 'Rocky Top Loop' },
    { match: /^winding woods$/i, displayName: 'Winding Woods' },
    { match: /black & blue loop \(blue\)/i, highlightMatch: /black & blue loop/i, displayName: 'Black & Blue Loop' },
    { match: /^almond butter$/i, displayName: 'Almond Butter' },
    { match: /^nachos$/i, displayName: 'Nachos' },
    { match: /^sunnyside$/i, displayName: 'Sunnyside' },
  ];

  const diffHexByKey = new Map<string, string>([
    ['easiest', '#3ca25f'],
    ['easy', '#3ca25f'],
    ['intermediate', '#2f80cb'],
    ['difficult', '#cf4b36'],
    ['extreme', '#cf4b36'],
    ['proline', '#cf4b36'],
    ['access', '#9e8855'],
    ['unknown', '#7d8a68'],
  ]);

  const miniStemGeo = new THREE.CylinderGeometry(0.5, 0.28, 1, 6).translate(0, 0.5, 0);

  function normalizeDifficultyLabel(raw: string, difficulty: string): string {
    if (difficulty === 'difficult' || difficulty === 'extreme' || difficulty === 'proline' || /difficult/i.test(raw)) {
      return 'Difficult';
    }
    if (difficulty === 'intermediate') return 'Intermediate';
    if (difficulty === 'easy' || difficulty === 'easiest') return 'Easy';
    if (difficulty === 'access') return 'Access';
    return raw;
  }

  function addMiniMarker(info: MarkerInfo, accentHex: string, badgeLabel: string, idx: number, isLandmark = false): void {
    const anchor = new THREE.Group();
    anchor.name = info.title;
    const groundY = sampler.getHeight(info.x, info.z);
    anchor.position.set(info.x, groundY, info.z);

    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: deferBadges ? null : createMiniTrailBadgeTexture(info.title, badgeLabel, accentHex, isLandmark),
        transparent: true,
        depthTest: true,
        depthWrite: false,
      }),
    );
    if (deferBadges) {
      pendingBadges.push({
        sprite,
        kind: 'mini',
        title: info.title,
        badgeLabel,
        accentHex,
        isLandmark,
        x: info.x,
        y: groundY + (isLandmark ? 22 : 16),
        z: info.z,
      });
    }
    const baseW = isLandmark ? 78 : 70;
    const baseH = isLandmark ? 53 : 48;
    const baseY = isLandmark ? 22 : 16;
    // Pivot directly at bottom pointer tip so the vertical stem meets the tip with zero parallax offset!
    sprite.center.set(0.5, 0.05);
    sprite.scale.set(baseW, baseH, 1);
    sprite.position.set(0, baseY, 0);
    sprite.renderOrder = 5;
    sprite.userData.markerInfo = info;
    anchor.add(sprite);
    interactiveSprites.push(sprite);

    // Omit ground-piercing pole on the Stone Arch landmark so nothing pokes through the open sandstone archway!
    let stem: THREE.Mesh | undefined;
    if (!isLandmark) {
      stem = new THREE.Mesh(miniStemGeo, new THREE.MeshStandardMaterial({ color: accentHex, flatShading: true, transparent: true, opacity: 0.72 }));
      stem.scale.set(1, baseY, 1);
      anchor.add(stem);
    }

    group.add(anchor);
    markers.push({
      id: info.id,
      anchor,
      sprite,
      stem,
      baseStemH: isLandmark ? 0 : baseY,
      groundY,
      baseSpriteY: baseY,
      baseScaleX: baseW,
      baseScaleY: baseH,
      isTrailhead: false,
      isLandmark,
      curMult: 1,
      distScale: 1,
      phase: 0.7 + idx * 0.9,
      startAt: 0.62 + (0.18 * idx) / 12,
    });
  }

  interface TrailHighlightHandle {
    group: THREE.Group;
    haloMat: THREE.MeshBasicMaterial;
    coreMat: THREE.MeshStandardMaterial;
  }
  interface TrailHighlightSpec {
    matchingPaths: TrailPath3D[];
    accentColor: number;
  }
  const trailHighlightSpecs = new Map<string, TrailHighlightSpec>();
  const trailHighlights = new Map<string, TrailHighlightHandle>();

  function getOrBuildTrailHighlight(markerId: string): TrailHighlightHandle | null {
    const existing = trailHighlights.get(markerId);
    if (existing) return existing;
    const spec = trailHighlightSpecs.get(markerId);
    if (!spec) return null;

    const hlGroup = new THREE.Group();
    const haloBatch = new SurfaceBatch();
    const coreBatch = new SurfaceBatch();
    for (const seg of spec.matchingPaths) {
      haloBatch.strip(sampler, seg.points, 14.5, 1.52, 0xfffef4);
      coreBatch.strip(sampler, seg.points, 8.8, 1.82, spec.accentColor);
    }
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xfffef4,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });
    const coreMat = new THREE.MeshStandardMaterial({
      color: spec.accentColor,
      emissive: spec.accentColor,
      emissiveIntensity: 0.72,
      roughness: 0.35,
      flatShading: true,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    });
    const haloMesh = new THREE.Mesh(haloBatch.geometry(true), haloMat);
    const coreMesh = new THREE.Mesh(coreBatch.geometry(true), coreMat);
    haloMesh.renderOrder = 3;
    coreMesh.renderOrder = 4;
    alignSurfaces([haloMesh, coreMesh], sampler, [haloBatch.lifts, coreBatch.lifts]);
    hlGroup.add(haloMesh, coreMesh);
    group.add(hlGroup);
    const built = { group: hlGroup, haloMat, coreMat };
    trailHighlights.set(markerId, built);
    return built;
  }

  function computePathsLengthMeters(matchingPaths: TrailPath3D[]): number {
    let meters = 0;
    for (const seg of matchingPaths) {
      for (let i = 1; i < seg.points.length; i++) {
        meters += seg.points[i].distanceTo(seg.points[i - 1]);
      }
    }
    return meters;
  }

  const trailInfos: MarkerInfo[] = [];
  const trailInfoByPathId = new Map<string, MarkerInfo>();

  for (let idx = 0; idx < featuredPatterns.length; idx++) {
    const { match, highlightMatch, displayName } = featuredPatterns[idx];
    const feat = trailsData.features.find((f) => match.test(f.properties.name));
    const pathObj = feat ? paths.find((p) => p.id === feat.id) : undefined;
    if (!feat || !pathObj || pathObj.points.length < 2) continue;

    const segPattern = highlightMatch ?? match;
    const matchingPaths: TrailPath3D[] = [];
    for (const p of paths) {
      if (segPattern.test(p.name)) matchingPaths.push(p);
    }

    const meters = computePathsLengthMeters(matchingPaths);
    const frac = displayName === 'High Arches' ? 0.74 : displayName === 'Rocky Top Loop' ? 0.38 : displayName === 'Winding Woods' ? 0.72 : 0.5;
    const midPt = pathObj.points[Math.floor(pathObj.points.length * frac)];
    const accent = diffHexByKey.get(feat.properties.difficulty) ?? '#3ca25f';
    const markerId = `trail-${feat.id}`;

    trailHighlightSpecs.set(markerId, {
      matchingPaths,
      accentColor: new THREE.Color(accent).getHex(),
    });

    const cleanDiffLabel = normalizeDifficultyLabel(feat.properties.difficultyLabel, feat.properties.difficulty);
    const info: MarkerInfo = {
      id: markerId,
      kind: 'trail',
      title: displayName,
      subtitle: cleanDiffLabel,
      description: trailNotes.get(displayName) ?? 'Multi-use natural surface trail inside Ute Valley Park.',
      difficulty: cleanDiffLabel,
      difficultyColor: accent,
      lengthMiles: Math.max(0.1, Math.round((meters / 1609.34) * 100) / 100),
      condition: feat.properties.conditionLabel,
      x: midPt.x,
      z: midPt.z,
    };
    trailInfos.push(info);
    for (const seg of matchingPaths) {
      trailInfoByPathId.set(seg.id, info);
    }
    addMiniMarker(info, accent, cleanDiffLabel, idx, false);
  }

  for (let idx = 0; idx < trailsData.features.length; idx++) {
    const feat = trailsData.features[idx];
    if (trailInfoByPathId.has(feat.id)) continue;
    const pathObj = paths[idx];
    if (!pathObj || pathObj.points.length < 2) continue;

    const meters = computePathsLengthMeters([pathObj]);
    const midPt = pathObj.points[Math.floor(pathObj.points.length * 0.5)];
    const accent = diffHexByKey.get(feat.properties.difficulty) ?? '#7d8a68';
    const markerId = `trail-${feat.id}`;
    const cleanDiffLabel = normalizeDifficultyLabel(feat.properties.difficultyLabel, feat.properties.difficulty);
    const defaultDesc = feat.properties.difficulty === 'access' ? 'Access road connecting into Ute Valley Park.' : 'Multi-use natural surface trail inside Ute Valley Park.';
    const info: MarkerInfo = {
      id: markerId,
      kind: 'trail',
      title: feat.properties.name,
      subtitle: cleanDiffLabel,
      description: trailNotes.get(feat.properties.name) ?? defaultDesc,
      difficulty: cleanDiffLabel,
      difficultyColor: accent,
      lengthMiles: Math.max(0.01, Math.round((meters / 1609.34) * 100) / 100),
      condition: feat.properties.conditionLabel,
      x: midPt.x,
      z: midPt.z,
    };
    trailHighlightSpecs.set(markerId, {
      matchingPaths: [pathObj],
      accentColor: new THREE.Color(accent).getHex(),
    });
    trailInfos.push(info);
    trailInfoByPathId.set(feat.id, info);
  }

  const pickableTrails: PickableTrail<MarkerInfo>[] = [];
  for (const pathObj of paths) {
    const info = trailInfoByPathId.get(pathObj.id);
    if (info && pathObj.points.length >= 2) {
      pickableTrails.push({ value: info, points: pathObj.points, halfWidthM: 4.1 });
    }
  }
  const trailPicker = createTrailPicker(pickableTrails, (x, z) => sampler.getHeight(x, z));

  const archPlacement = resolveUteArchPlacement(sampler, paths);
  addMiniMarker(
    {
      id: 'landmark-stone-arch',
      kind: 'landmark',
      title: 'Ute Valley Arch',
      subtitle: 'Natural Stone Arch',
      description: 'Natural Laramie Formation sandstone archway spanning directly over the trail.',
      x: archPlacement.x,
      z: archPlacement.z,
    },
    '#c68240',
    'Stone Arch',
    11,
    true,
  );

  if (deferBadges && initialCamera && pendingBadges.length > 1) {
    initialCamera.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(initialCamera.projectionMatrix, initialCamera.matrixWorldInverse));
    const sphere = new THREE.Sphere(new THREE.Vector3(), 60);
    const visibleBadges: PendingBadge[] = [];
    const offscreenBadges: PendingBadge[] = [];
    for (const badge of pendingBadges) {
      sphere.center.set(badge.x, badge.y, badge.z);
      if (frustum.intersectsSphere(sphere)) visibleBadges.push(badge);
      else offscreenBadges.push(badge);
    }
    pendingBadges.length = 0;
    for (const b of visibleBadges) pendingBadges.push(b);
    for (const b of offscreenBadges) pendingBadges.push(b);
  }

  let badgeCursor = 0;
  function hydrateNextBadges(maxCount: number): boolean {
    const limit = Math.min(pendingBadges.length, badgeCursor + Math.max(1, maxCount));
    while (badgeCursor < limit) {
      const item = pendingBadges[badgeCursor++];
      const tex = item.kind === 'trailhead' ? createTrailheadBadgeTexture(item.title) : createMiniTrailBadgeTexture(item.title, item.badgeLabel, item.accentHex, item.isLandmark);
      item.sprite.material.map = tex;
      item.sprite.material.needsUpdate = true;
    }
    return badgeCursor >= pendingBadges.length;
  }

  function hydrateAllBadges(): void {
    if (badgeCursor >= pendingBadges.length) return;
    hydrateNextBadges(pendingBadges.length - badgeCursor);
  }

  let selectedMarkerId: string | null = null;
  const markerWorldPos = new THREE.Vector3();

  function syncCamera(camera: THREE.Camera): void {
    for (const m of markers) {
      markerWorldPos.copy(m.anchor.position);
      const dist = camera.position.distanceTo(markerWorldPos);
      // Cap projected screen size cleanly at max zoom so badges never crop off the top of the viewport or obscure lots/arch!
      const refDist = m.isTrailhead ? 520 : 420;
      const minScale = m.isTrailhead ? 0.28 : 0.34;
      m.distScale = THREE.MathUtils.clamp(dist / refDist, minScale, 1.12);
    }
  }

  const dropScratch: DropState = { visible: false, yOffset: 0, scale: 0.001, landed: false };

  function updateBuild(p: number): void {
    if (p >= 0.52 && badgeCursor < pendingBadges.length) {
      hydrateAllBadges();
    }
    const fade = THREE.MathUtils.smoothstep(p, 0.24, 0.64);
    for (let i = 0; i < ribbons.length; i++) {
      const mesh = ribbons[i];
      mesh.visible = fade > 0;
      const nextOpacity = fade * (i === 2 ? 0.85 : 1);
      mesh.material.opacity = nextOpacity;
      if (i !== 2) {
        const shouldBeTransparent = nextOpacity < 0.999;
        if (mesh.material.transparent !== shouldBeTransparent) {
          mesh.material.transparent = shouldBeTransparent;
        }
      }
      const indexCount = mesh.geometry.index?.count ?? 0;
      const drawCount = fade >= 0.99 ? indexCount : 3 * Math.floor((indexCount * Math.min(1, fade * 1.15)) / 3);
      mesh.geometry.setDrawRange(0, drawCount);
    }
    for (const m of markers) {
      const state = computeDropStateInto(p, m.startAt, 0.14, 175, dropScratch);
      m.anchor.visible = state.visible;
      m.anchor.position.y = m.groundY + state.yOffset;
      m.anchor.scale.setScalar(state.scale);
    }
  }
  updateBuild(0);

  return {
    group,
    updateBuild,
    syncCamera,
    updateLive(dt, elapsed, buildProgress) {
      recolor(THREE.MathUtils.clamp(target, blend - dt * 4, blend + dt * 4));
      const hasTrailHighlight = selectedMarkerId !== null && trailHighlightSpecs.has(selectedMarkerId);
      if (buildProgress >= 0.95) {
        const damp = 1 - Math.exp(-9 * Math.min(0.05, dt));
        for (const m of markers) {
          const isSelected = m.id === selectedMarkerId;
          const targetMult = isSelected ? 1.48 : 1.0;
          m.curMult += (targetMult - m.curMult) * damp;
          const totalScale = m.curMult * m.distScale;
          m.sprite.scale.set(m.baseScaleX * totalScale, m.baseScaleY * totalScale, 1);
          m.sprite.renderOrder = isSelected ? 20 : m.isTrailhead ? 6 : 5;
          const bob = Math.sin(elapsed * 1.7 + m.phase) * (2.6 * m.distScale);
          if (m.isLandmark) {
            m.sprite.position.y = m.baseSpriteY + (isSelected ? 6 : 0) + bob;
          } else {
            const stemH = Math.max(4, m.baseStemH * m.distScale) + (isSelected ? 5 * m.distScale : 0);
            if (m.stem) m.stem.scale.set(Math.max(0.55, m.distScale), stemH, Math.max(0.55, m.distScale));
            m.sprite.position.y = stemH + bob;
          }
        }
        const baseTargetOpacity = hasTrailHighlight ? 0.55 : 1.0;
        for (let i = 0; i < 2; i++) {
          const mat = ribbons[i].material;
          if (Math.abs(baseTargetOpacity - mat.opacity) > 0.002) {
            mat.opacity += (baseTargetOpacity - mat.opacity) * damp;
          } else {
            mat.opacity = baseTargetOpacity;
          }
          const wantTransparent = mat.opacity < 0.999;
          if (mat.transparent !== wantTransparent) mat.transparent = wantTransparent;
        }
        if (hasTrailHighlight && selectedMarkerId !== null) {
          getOrBuildTrailHighlight(selectedMarkerId);
        }
        if (trailHighlights.size > 0) {
          const pulse = 0.65 + 0.28 * Math.sin(elapsed * 4.2);
          for (const [id, hl] of trailHighlights) {
            const active = id === selectedMarkerId;
            hl.group.visible = active;
            if (active) {
              hl.coreMat.emissiveIntensity = pulse;
              hl.haloMat.opacity = 0.8 + 0.16 * Math.sin(elapsed * 4.2);
            }
          }
        }
      } else if (trailHighlights.size > 0) {
        for (const hl of trailHighlights.values()) {
          hl.group.visible = false;
        }
      }
    },
    setColorMode(mode) {
      target = mode === 'difficulty' ? 1 : 0;
    },
    setWireframeOnly(only) {
      group.visible = !only;
    },
    getTrailPaths3D: () => paths,
    getInteractiveSprites: () => interactiveSprites,
    getTrailInfos: () => trailInfos,
    pickTrail: (screenX, screenY, viewportW, viewportH, camera, maxDistPx) => trailPicker.pick(screenX, screenY, viewportW, viewportH, camera, maxDistPx),
    setSelectedMarkerId(id) {
      selectedMarkerId = id;
    },
    hydrateNextBadges,
    hydrateAllBadges,
  };
}
