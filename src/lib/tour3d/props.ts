import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { computeDropStateInto, createRng, DropPhase } from './projection';
import type { DropState, LandcoverSample, OsmBuilding, OsmRoad, TerrainSampler, WorldLayerHandle } from './types';

export interface ParkingSpotInput {
  x: number;
  z: number;
  angle: number;
  isBus?: boolean;
}

export interface AvoidBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface PropObstacle {
  x: number;
  z: number;
  r: number;
  kind: 'pine' | 'oak' | 'rock';
}

export interface PropsBuildOptions {
  deferSecondary?: boolean;
}

export interface PropsHandle extends WorldLayerHandle {
  group: THREE.Group;
  propObstacles: PropObstacle[];
  hydrateSecondaryProps(): void;
}

const pine = ['#418c62', '#70a640', '#30776b', '#90b944', '#499566'];
const broadleaf = ['#88b63b', '#bed348', '#668b3b', '#b0b949'];
const sage = ['#67873f', '#7a9749', '#567537', '#89a152', '#6f8c43', '#8c9849'];
const sandstone = ['#cf663b', '#dc794a', '#b9512d', '#c76c42', '#d79363', '#a8593c'];
const paint = ['#db3435', '#2365cf', '#fff4df', '#acbdc5', '#83a886', '#efb425', '#db6527'];

function sculptFacetedRock(base: THREE.BufferGeometry, seed: number, bedStrength: number, shearX: number, flattenTop = false): THREE.BufferGeometry {
  const g = base.index ? base.toNonIndexed() : base.clone();
  g.deleteAttribute('uv');
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    if (flattenTop && y > 0.35) y = 0.35 + (y - 0.35) * 0.25;
    const layer = Math.round(y * 3.2) / 3.2;
    const bed = THREE.MathUtils.lerp(y, layer, bedStrength);
    const n = 1 + 0.14 * Math.sin(7.3 * x + 11.7 * bed + 5.9 * z + seed) + 0.08 * Math.cos(13.1 * z - 4.7 * x + seed * 1.7);
    x = x * n + bed * shearX;
    z = z * n;
    pos.setXYZ(i, x, bed, z);
  }
  return g;
}

function buildRockGeometries(): THREE.BufferGeometry[] {
  const part = (
    geo: THREE.BufferGeometry,
    seed: number,
    sx: number,
    sy: number,
    sz: number,
    tx = 0,
    ty = 0,
    tz = 0,
    rx = 0,
    ry = 0,
    rz = 0,
    bed = 0.55,
    shear = 0.18,
    flatTop = false,
  ): THREE.BufferGeometry => {
    const g = sculptFacetedRock(geo, seed, bed, shear, flatTop);
    g.scale(sx, sy, sz);
    if (rx) g.rotateX(rx);
    if (ry) g.rotateY(ry);
    if (rz) g.rotateZ(rz);
    g.translate(tx, ty, tz);
    return toCreasedNormals(g, Math.PI / 4);
  };

  // 12 distinct Colorado Front Range / Ute Valley sandstone rock formations
  return [
    // 1. Tilted Hogback Fin — classic slanted Laramie sandstone slab
    part(new THREE.DodecahedronGeometry(1, 1), 1.1, 1.25, 1.35, 0.55, 0, 0.42, 0, 0.12, 0, -0.46, 0.78, 0.36),
    // 2. Stepped Mesa Block — chunky flat-topped boulder with 2 crisp ledges
    mergeGeometries([
      part(new THREE.CylinderGeometry(0.92, 1.12, 0.72, 7), 2.3, 1.15, 0.95, 0.95, 0, 0.25, 0, 0, 0.2, 0, 0.65, 0.08, true),
      part(new THREE.CylinderGeometry(0.68, 0.84, 0.52, 6), 2.9, 1.0, 0.9, 0.85, 0.12, 0.72, -0.08, 0, 0.7, 0, 0.65, 0.06, true),
    ]),
    // 3. Split Twin Boulders — two slanted blocks with a crisp cleft between them
    mergeGeometries([
      part(new THREE.DodecahedronGeometry(0.85, 0), 3.1, 0.95, 1.15, 0.8, -0.58, 0.36, 0.08, 0.1, 0.25, 0.28, 0.5, 0.15),
      part(new THREE.DodecahedronGeometry(0.78, 0), 3.8, 0.92, 0.98, 0.75, 0.54, 0.28, -0.1, -0.08, -0.35, -0.22, 0.5, -0.12),
    ]),
    // 4. Stacked Cairn Outcrop — broad foundation slab topped by an offset caprock
    mergeGeometries([
      part(new THREE.DodecahedronGeometry(1, 1), 4.2, 1.28, 0.55, 1.05, 0, 0.14, 0, 0, 0.15, 0, 0.72, 0.1, true),
      part(new THREE.DodecahedronGeometry(0.74, 0), 4.9, 0.9, 0.82, 0.78, -0.18, 0.72, 0.1, 0.08, 0.6, -0.14, 0.45, 0.12),
    ]),
    // 5. Low Whaleback Dome — wide trailside sandstone dome hugging the slope
    part(new THREE.IcosahedronGeometry(1, 1), 5.4, 1.42, 0.52, 0.92, 0, 0.12, 0, 0, 0, 0.08, 0.42, 0.14),
    // 6. Angular Crag Spire — tall faceted pinnacle with side buttress
    mergeGeometries([
      part(new THREE.ConeGeometry(0.86, 1.75, 6), 6.1, 1.0, 1.0, 0.82, 0, 0.62, 0, 0.06, 0.3, -0.16, 0.6, 0.22),
      part(new THREE.DodecahedronGeometry(0.58, 0), 6.7, 1.05, 0.8, 0.92, 0.55, 0.24, 0.2, 0, 0.8, -0.25, 0.45, 0.1),
    ]),
    // 7. Overhanging Hoodoo Ledge — weathered caprock jutting over a narrower base
    mergeGeometries([
      part(new THREE.CylinderGeometry(0.55, 0.82, 0.78, 6), 7.2, 0.95, 0.9, 0.85, 0, 0.26, 0, 0, 0.1, 0.08, 0.7, 0.1),
      part(new THREE.CylinderGeometry(1.08, 0.82, 0.48, 7), 7.8, 1.15, 0.9, 0.95, 0.14, 0.78, 0, 0.06, 0.4, -0.1, 0.72, 0.12, true),
    ]),
    // 8. Clustered Talus Pile — 4 tumbled angular sandstone chunks
    mergeGeometries([
      part(new THREE.DodecahedronGeometry(0.68, 0), 8.1, 1.0, 0.78, 0.9, -0.45, 0.22, 0.24, 0.2, 0.4, 0.18, 0.35, 0.08),
      part(new THREE.OctahedronGeometry(0.64, 0), 8.4, 1.1, 0.72, 0.85, 0.48, 0.18, -0.18, -0.18, 0.9, -0.22, 0.3, 0.05),
      part(new THREE.DodecahedronGeometry(0.52, 0), 8.7, 0.9, 0.92, 0.85, 0.08, 0.42, -0.05, 0.12, -0.5, 0.25, 0.4, 0.12),
      part(new THREE.OctahedronGeometry(0.42, 0), 8.9, 1.05, 0.62, 0.9, -0.18, 0.14, -0.56, 0.15, 0.2, -0.3, 0.3, 0.05),
    ]),
    // 9. Faceted River Cobble — compact chunky polyhedral boulder
    part(new THREE.IcosahedronGeometry(1, 0), 9.3, 1.05, 0.88, 0.96, 0, 0.32, 0, 0.14, 0.4, -0.1, 0.28, 0.06),
    // 10. Wedge Ramp Outcrop — sloped triangular hogback ramp
    part(new THREE.CylinderGeometry(0.32, 1.18, 1.35, 5), 10.2, 1.32, 0.92, 0.76, 0, 0.34, 0, 0.24, 0.15, -0.52, 0.68, 0.28),
    // 11. Fractured Ridge Spine — elongated sandstone fin with 3 stepped teeth
    mergeGeometries([
      part(new THREE.DodecahedronGeometry(0.65, 0), 11.1, 1.25, 0.82, 0.56, -0.78, 0.24, 0.06, 0, 0.1, -0.28, 0.65, 0.24),
      part(new THREE.DodecahedronGeometry(0.76, 0), 11.5, 1.12, 1.18, 0.58, 0, 0.4, 0, 0, -0.08, -0.34, 0.7, 0.28),
      part(new THREE.DodecahedronGeometry(0.58, 0), 11.9, 1.15, 0.72, 0.52, 0.76, 0.2, -0.05, 0, 0.12, -0.24, 0.65, 0.22),
    ]),
    // 12. Pebbled Outcrop Shelf — broad sandstone bench with 2 satellite stones
    mergeGeometries([
      part(new THREE.CylinderGeometry(1.02, 1.2, 0.56, 7), 12.1, 1.25, 0.85, 0.88, -0.1, 0.16, 0, 0.06, 0.2, -0.08, 0.75, 0.1, true),
      part(new THREE.DodecahedronGeometry(0.42, 0), 12.6, 1.0, 0.82, 0.9, 0.92, 0.14, 0.38, 0.1, 0.5, 0.15, 0.4, 0.08),
      part(new THREE.OctahedronGeometry(0.35, 0), 12.9, 1.05, 0.74, 0.85, 0.74, 0.12, -0.52, -0.1, -0.4, -0.2, 0.35, 0.05),
    ]),
  ];
}

// Relative colors multiply the palette tint on each instance.
function shadeByHeight(geometry: THREE.BufferGeometry, bottom: number, top: number, low: number, high: number): THREE.BufferGeometry {
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.smoothstep(pos.getY(i), bottom, top);
    const light = THREE.MathUtils.lerp(low, high, t);
    colors.set([light * (0.88 + 0.26 * t), light, light * (1.18 - 0.32 * t)], 3 * i);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

// Each whorl has a scalloped skirt, a shoulder and a slightly leaning leader.
function pineCrown(tiers: number, width: number, base: number, lean: number, lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = THREE.MathUtils.lerp(base, 0.69, t);
    const radius = width * (1 - 0.51 * t);
    const height = Math.min(1 - y, 0.36);
    const tier = new THREE.ConeGeometry(radius, height, 10, lowPower ? 1 : 2).translate(0, height / 2, 0);
    const pos = tier.attributes.position;
    for (let j = 0; j < pos.count; j++) {
      const x = pos.getX(j);
      const z = pos.getZ(j);
      const h = pos.getY(j) / height;
      const tooth = Math.round((Math.atan2(x, z) * 5) / Math.PI) % 2 !== 0;
      const spread = (h > 0 ? 1.21 : tooth ? 1.1 : 0.78) + 0.09 * Math.sin(23 * x + i);
      const lift = h === 0 && tooth ? -0.045 : 0;
      pos.setXYZ(j, x * spread, y + h * height + lift + 0.14 * z, z * spread);
    }
    tier.rotateY(i * 1.7).translate(lean * t, 0, 0);
    // Keep the cone's continuous side normals across the skirt and UV seam.
    parts.push(shadeByHeight(tier, y - 0.04, y + height * 0.7, 0.57 + t * 0.35, 1.2 + t * 0.58));
  }
  return mergeGeometries(parts);
}

function broadleafCrown(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 5; i++) {
    const angle = i * 2.4;
    const r = i === 4 ? 0 : 0.15;
    const y = i === 4 ? 0.69 : 0.45 + i * 0.045;
    const crown = new THREE.SphereGeometry(1, lowPower ? 6 : 7, 4)
      .scale(0.257, 0.265, 0.245)
      .rotateY(angle)
      .translate(r * Math.cos(angle), y, r * Math.sin(angle));
    parts.push(shadeByHeight(crown, y - 0.22, y + 0.2, 0.58, 1.73));
  }
  return mergeGeometries(parts);
}

function meadowClump(bloom?: string): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tint = new THREE.Color();
  function paintPart(g: THREE.BufferGeometry, color: string): void {
    const colors = new Float32Array(g.attributes.position.count * 3);
    tint.set(color);
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(g);
  }
  for (let i = 0; i < 5; i++) {
    const angle = i * 2.4;
    const h = 1.6 + 0.65 * Math.sin(4 * i);
    const blade = new THREE.ConeGeometry(0.47, h + 0.6, 3, 1, true).translate(0, (h - 0.6) / 2, 0);
    const p = blade.attributes.position;
    for (let j = 0; j < p.count; j++) p.setX(j, p.getX(j) + (p.getY(j) > 0 ? 1.25 : 0.38));
    blade.computeVertexNormals();
    paintPart(blade.toNonIndexed().rotateY(angle), i % 2 ? '#a5b358' : '#768b42');
    if (bloom && i < 3) paintPart(new THREE.SphereGeometry(0.91, 4, 2).toNonIndexed().scale(1, 0.78, 1).translate(1.25, h, 0).rotateY(angle), bloom);
  }
  return mergeGeometries(parts);
}

function buildBushGeometries(lowPower: boolean): THREE.BufferGeometry[] {
  const puff = (x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry => new THREE.IcosahedronGeometry(1, lowPower ? 0 : 1).scale(w, h, d).translate(x, y, z);

  // 4 distinct Colorado Gambel oak / scrub oak silhouettes (from low ground tufts to broad multi-stemmed thickets)
  return [
    // 1. Low ground-hugging scrub tuft (small ~2–3 ft plant)
    mergeGeometries([puff(-0.55, 0.3, 0.12, 0.82, 0.56, 0.78), puff(0.52, 0.34, -0.1, 0.78, 0.62, 0.74), puff(0, 0.42, 0.32, 0.68, 0.54, 0.66)]),
    // 2. Classic rounded 4-lobe scrub oak clump (medium ~3–5 ft)
    mergeGeometries([puff(-0.72, 0.4, 0, 1.06, 0.86, 0.96), puff(0.68, 0.52, 0.2, 1.08, 1.12, 0.98), puff(0.05, 0.38, -0.72, 0.92, 0.78, 0.86), puff(-0.1, 0.74, 0.24, 0.74, 0.76, 0.72)]),
    // 3. Broad spreading Gambel oak thicket (wider than tall, ~5–7 ft)
    mergeGeometries([
      puff(-1.12, 0.44, 0.22, 1.05, 0.78, 0.95),
      puff(1.08, 0.48, -0.18, 1.12, 0.86, 0.98),
      puff(-0.22, 0.68, -0.55, 1.08, 0.98, 0.96),
      puff(0.36, 0.62, 0.64, 0.98, 0.88, 0.92),
      puff(0.04, 0.92, 0.06, 0.88, 0.82, 0.84),
    ]),
    // 4. Upright multi-stemmed tall scrub oak (tallest shrub ~7–10 ft, still far shorter than 16–28m pines!)
    mergeGeometries([
      puff(-0.62, 0.56, 0.18, 0.92, 1.02, 0.86),
      puff(0.58, 0.66, -0.14, 0.96, 1.14, 0.9),
      puff(0.04, 1.12, 0.08, 0.94, 1.06, 0.88),
      puff(-0.18, 0.44, -0.68, 0.84, 0.78, 0.82),
      puff(0.28, 0.48, 0.68, 0.82, 0.82, 0.78),
    ]),
  ];
}

const vehicleGeoCache = new Map<number, THREE.BufferGeometry>();

export function vehicleGeometry(index: number, bus = false): THREE.BufferGeometry {
  const cacheKey = bus ? -1 : index % paint.length;
  const cached = vehicleGeoCache.get(cacheKey);
  if (cached) return cached;
  const parts: THREE.BufferGeometry[] = [];
  const body = bus ? '#f3ba24' : paint[index % paint.length];
  const glass = '#23394a';
  function block(color: string, x: number, y: number, z: number, w: number, h: number, d: number, taper = 1): void {
    const g = new THREE.BoxGeometry(w, h, d);
    const p = g.attributes.position;
    const colors: number[] = [];
    const tint = new THREE.Color(color);
    for (let i = 0; i < p.count; i++) {
      if (p.getY(i) > 0) p.setXYZ(i, p.getX(i) * taper, p.getY(i), p.getZ(i) * taper);
      colors.push(tint.r, tint.g, tint.b);
    }
    if (taper !== 1) g.computeVertexNormals();
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    parts.push(g.translate(x, y, z));
  }
  const length = bus ? 16 : 7.5;
  const width = bus ? 4.4 : 3.6;
  block(body, 0, bus ? 1.6 : 1.15, 0, width, bus ? 2.1 : 1.45, length);
  if (bus) {
    block(glass, 0, 3.55, -1.1, 4.3, 1.8, 13.7);
    block(body, 0, 4.65, -1.1, 4.45, 0.45, 13.8);
    for (let z = -7.8; z < 6; z += 1.9) block(body, 0, 3.55, z, 4.36, 1.8, 0.21);
    block(glass, 0, 2.3, -1.1, 4.46, 0.22, 13.7);
  } else {
    block(glass, 0, 2.4, -0.28, 3.39, 1.12, 4.85, 0.69);
    block(body, 0, 3, -0.28, 2.45, 0.22, 3.46);
  }
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      const r = bus ? 0.93 : 0.66;
      const tire = new THREE.CylinderGeometry(r, r, 0.58, 12).rotateZ(Math.PI / 2);
      tire.translate(side * width * 0.46, r, end * length * 0.31);
      const rubber = new THREE.Color('#24252b');
      const colors = new Float32Array(tire.attributes.position.count * 3);
      for (let i = 0; i < colors.length; i += 3) rubber.toArray(colors, i);
      tire.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      parts.push(tire);
      block(end > 0 ? '#fff9c4' : '#a22019', side * width * 0.33, bus ? 1.7 : 1.3, (end * length) / 2, 0.73, 0.38, 0.12);
    }
  }
  const merged = mergeGeometries(parts);
  vehicleGeoCache.set(cacheKey, merged);
  return merged;
}

function trailIndex(trails: Array<{ points: THREE.Vector3[] }>, parking: ParkingSpotInput[], roads: OsmRoad[], buildings: OsmBuilding[]): (x: number, z: number, extraRadius?: number) => boolean {
  const rawX: number[] = [];
  const rawZ: number[] = [];
  const rawR: number[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  function add(x: number, z: number, radius: number): void {
    rawX.push(x);
    rawZ.push(z);
    rawR.push(radius);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  for (const { points } of trails) {
    if (points.length) add(points[0].x, points[0].z, 13);
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 8);
      for (let j = 1; j <= n; j++) add(a.x + ((b.x - a.x) * j) / n, a.z + ((b.z - a.z) * j) / n, 13);
    }
  }
  for (const { kind, points } of roads) {
    if (kind === 'path' || points.length < 2) continue;
    const major = kind === 'motorway' || kind === 'trunk' || kind === 'primary' || kind === 'secondary' || kind === 'tertiary';
    const roadRadius = major ? 22 : 16;
    add(points[0][0], points[0][1], roadRadius);
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const [bx, bz] = points[i];
      const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 8);
      for (let j = 1; j <= n; j++) add(ax + ((bx - ax) * j) / n, az + ((bz - az) * j) / n, roadRadius);
    }
  }
  for (const spot of parking) add(spot.x, spot.z, 16);
  // Keep yard pines, bushes, and rocks strictly outside all 7,200+ FEMA house footprints!
  for (const b of buildings) add(b.cx, b.cz, b.isApartments ? 15.5 : 13.5);

  const count = rawX.length;
  if (count === 0) return () => false;

  const cellSize = 16;
  const invCell = 1 / cellSize;
  const baseCx = Math.floor(minX * invCell);
  const baseCz = Math.floor(minZ * invCell);
  const gridW = Math.floor(maxX * invCell) - baseCx + 1;
  const gridH = Math.floor(maxZ * invCell) - baseCz + 1;
  const numCells = gridW * gridH;
  const counts = new Int32Array(numCells);

  for (let i = 0; i < count; i++) {
    const cx = Math.floor(rawX[i] * invCell) - baseCx;
    const cz = Math.floor(rawZ[i] * invCell) - baseCz;
    counts[cz * gridW + cx]++;
  }

  const cellStart = new Int32Array(numCells + 1);
  let total = 0;
  for (let c = 0; c < numCells; c++) {
    cellStart[c] = total;
    total += counts[c];
  }
  cellStart[numCells] = total;

  const cursor = cellStart.slice(0, numCells);
  const ptX = new Float32Array(total);
  const ptZ = new Float32Array(total);
  const ptR = new Float32Array(total);
  for (let i = 0; i < count; i++) {
    const cx = Math.floor(rawX[i] * invCell) - baseCx;
    const cz = Math.floor(rawZ[i] * invCell) - baseCz;
    const dst = cursor[cz * gridW + cx]++;
    ptX[dst] = rawX[i];
    ptZ[dst] = rawZ[i];
    ptR[dst] = rawR[i];
  }

  return (x: number, z: number, extraRadius = 0): boolean => {
    const cx = Math.floor(x * invCell) - baseCx;
    const cz = Math.floor(z * invCell) - baseCz;
    const span = extraRadius > 8 ? 2 : 1;
    const x0 = cx - span < 0 ? 0 : cx - span;
    const x1 = cx + span >= gridW ? gridW - 1 : cx + span;
    const z0 = cz - span < 0 ? 0 : cz - span;
    const z1 = cz + span >= gridH ? gridH - 1 : cz + span;
    for (let gz = z0; gz <= z1; gz++) {
      const rowBase = gz * gridW;
      for (let gx = x0; gx <= x1; gx++) {
        const cell = rowBase + gx;
        const start = cellStart[cell];
        const end = cellStart[cell + 1];
        for (let k = start; k < end; k++) {
          const lim = ptR[k] + extraRadius;
          const dx = x - ptX[k];
          const dz = z - ptZ[k];
          if (dx * dx + dz * dz <= lim * lim) return true;
        }
      }
    }
    return false;
  };
}

function createFoliageShader(windTime: { value: number }, windStrength: number, bendStart: number, bendEnd: number, windSpeed: number): (shader: THREE.WebGLProgramParametersWithUniforms) => void {
  return (shader: THREE.WebGLProgramParametersWithUniforms): void => {
    shader.uniforms.uWindTime = windTime;
    shader.uniforms.uWindStrength = { value: windStrength };
    shader.uniforms.uBendStart = { value: bendStart };
    shader.uniforms.uBendEnd = { value: bendEnd };
    shader.uniforms.uWindSpeed = { value: windSpeed };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWindTime;
uniform float uWindStrength;
uniform float uBendStart;
uniform float uBendEnd;
uniform float uWindSpeed;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec2 windPos = instanceMatrix[3].xz;
  float windT = uWindTime * uWindSpeed;
  float gust = sin(windPos.x * 0.014 + windPos.y * 0.009 + windT * 1.15)
             + 0.45 * sin(windPos.x * 0.037 - windPos.y * 0.029 + windT * 2.1);
  float bend = smoothstep(uBendStart, uBendEnd, position.y);
  vec2 axisX = instanceMatrix[0].xz;
  vec2 axisZ = instanceMatrix[2].xz;
  float sx = max(length(axisX), 0.0001);
  float sz = max(length(axisZ), 0.0001);
  vec2 worldWind = vec2(0.86, 0.51) * (gust * uWindStrength * bend);
  transformed.x += dot(worldWind, axisX / sx);
  transformed.z += dot(worldWind, axisZ / sz);
#endif`,
      );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `
      vec3 sunDir = mat3(viewMatrix) * normalize(vec3(0.65, 0.55, 0.52));
      vec3 rimDir = mat3(viewMatrix) * normalize(vec3(-0.72, 0.35, -0.58));
      vec3 V = normalize(vViewPosition);
      float edge = pow(1.0 - clamp(dot(normal, V), 0.0, 1.0), 2.5);
      float backlight = pow(max(dot(-V, sunDir), 0.0), 2.0) * max(dot(-normal, sunDir), 0.0);
      outgoingLight += vec3(0.28, 0.44, 0.08) * backlight;
      outgoingLight += vec3(0.42, 0.34, 0.16) * edge * max(dot(normal, rimDir), 0.0);
      #include <opaque_fragment>
    `,
    );
  };
}

interface Placement {
  x: number;
  y: number;
  z: number;
  angle: number;
  size: THREE.Vector3;
  startAt: number;
  height: number;
  tint: number;
}

export function buildProps(
  sampler: TerrainSampler,
  trailPoints: Array<{ points: THREE.Vector3[] }>,
  parkingSpots: ParkingSpotInput[],
  avoidBoxes: AvoidBox[],
  roads: OsmRoad[] = [],
  buildings: OsmBuilding[] = [],
  lowPower = false,
  options?: PropsBuildOptions,
): PropsHandle {
  const deferSecondary = options?.deferSecondary ?? false;
  const group = new THREE.Group();
  const rng = createRng(5280);
  const range = (a: number, b: number): number => a + rng() * (b - a);
  const blocked = trailIndex(trailPoints, parkingSpots, roads, buildings);

  function placement(x: number, z: number, size: THREE.Vector3, startAt: number, angle = range(0, Math.PI * 2), y = sampler.getHeight(x, z)): Placement {
    return { x, y, z, angle, size, startAt, height: range(110, 240), tint: rng() };
  }

  const batches: Array<{ mesh: THREE.InstancedMesh; items: Placement[]; states: Uint8Array }> = [];
  const colTmp = new THREE.Color();
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const windTimeUniform = { value: 0 };
  const foliageMat = lowPower ? new THREE.MeshLambertMaterial({ vertexColors: true }) : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  if (!lowPower) {
    foliageMat.onBeforeCompile = createFoliageShader(windTimeUniform, 0.015, 0.22, 0.98, 1.0);
    foliageMat.customProgramCacheKey = () => 'ute-foliage-sway';
  }
  const meadowMat = lowPower ? new THREE.MeshLambertMaterial({ vertexColors: true }) : new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 });
  if (!lowPower) {
    meadowMat.onBeforeCompile = createFoliageShader(windTimeUniform, 0.075, 0.05, 1.85, 1.45);
    meadowMat.customProgramCacheKey = () => 'ute-meadow-sway';
  }
  const matteVertexMat = lowPower ? new THREE.MeshLambertMaterial({ vertexColors: true }) : new THREE.MeshStandardMaterial({ vertexColors: true });

  function batch(name: string, geometry: THREE.BufferGeometry, items: Placement[], palette?: string[]): void {
    if (!items.length) return;
    const material = name.startsWith('Meadow') ? meadowMat : palette === pine || palette === sage || palette === broadleaf ? foliageMat : matteVertexMat;
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    mesh.name = name;
    const isSubTexelShadow = name === 'Ponderosa trunks' || name === 'Yard crowns' || name.startsWith('Scrub') || name.startsWith('Meadow');
    mesh.castShadow = !isSubTexelShadow;
    mesh.receiveShadow = !isSubTexelShadow;
    mesh.frustumCulled = false;
    if (palette) {
      for (let i = 0; i < items.length; i++) {
        colTmp.set(palette[Math.floor(items[i].tint * palette.length)]);
        mesh.setColorAt(i, colTmp);
      }
    }
    batches.push({ mesh, items, states: new Uint8Array(items.length) });
    group.add(mesh);
  }

  const trees: Placement[] = [];
  const bushGroups: Placement[][] = [[], [], [], []];
  const rockGroups: Placement[][] = Array.from({ length: 12 }, () => []);
  const propObstacles: PropObstacle[] = [];
  const propMinX = -1520;
  const propMinZ = -1480;
  const propInvCell = 1 / 24;
  const propGridW = 146;
  const propGridH = 110;
  const propCells = Array.from<PropObstacle[] | undefined>({ length: propGridW * propGridH });

  function addPropObstacle(x: number, z: number, r: number, kind: 'pine' | 'oak' | 'rock'): void {
    const ob: PropObstacle = { x, z, r, kind };
    propObstacles.push(ob);
    const gx = Math.floor((x - propMinX) * propInvCell);
    const gz = Math.floor((z - propMinZ) * propInvCell);
    if (gx < 0 || gx >= propGridW || gz < 0 || gz >= propGridH) return;
    const idx = gz * propGridW + gx;
    let bucket = propCells[idx];
    if (!bucket) {
      bucket = [];
      propCells[idx] = bucket;
    }
    bucket.push(ob);
  }

  function overlapsAnyProp(x: number, z: number, radius: number, kind: 'pine' | 'oak' | 'rock'): boolean {
    const cx = Math.floor((x - propMinX) * propInvCell);
    const cz = Math.floor((z - propMinZ) * propInvCell);
    const z0 = cz - 1 < 0 ? 0 : cz - 1;
    const z1 = cz + 1 >= propGridH ? propGridH - 1 : cz + 1;
    const x0 = cx - 1 < 0 ? 0 : cx - 1;
    const x1 = cx + 1 >= propGridW ? propGridW - 1 : cx + 1;
    for (let gz = z0; gz <= z1; gz++) {
      const rowBase = gz * propGridW;
      for (let gx = x0; gx <= x1; gx++) {
        const bucket = propCells[rowBase + gx];
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const p = bucket[k];
          let minDist = p.r + radius;
          if (kind === 'pine' && p.kind === 'pine') {
            // Allow natural woodland canopies nearby while strictly preventing intersecting trunks!
            minDist = Math.max(4.6, (p.r + radius) * 0.52);
          } else if (kind === 'oak' && p.kind === 'pine') {
            minDist = p.r + radius * 0.85 + 0.6;
          } else if (kind === 'oak' && p.kind === 'oak') {
            minDist = p.r + radius + 0.65;
          } else if (kind === 'rock') {
            minDist = p.r + radius + (p.kind === 'pine' ? 1.5 : 0.95);
          }
          const dx = x - p.x;
          const dz = z - p.z;
          if (dx * dx + dz * dz < minDist * minDist) return true;
        }
      }
    }
    return false;
  }

  const lcScratch: LandcoverSample = { isTurf: false, luma: 0.56, canopy: 0.15, scrub: 0.2, rock: 0.1 };

  function scatter(kind: 'pine' | 'yard' | 'oak' | 'rock', count: number): void {
    let remaining = count;
    for (let tries = 0; remaining > 0 && tries < 220000; tries++) {
      const yard = kind === 'yard';
      const x = range(-1510, 1940);
      const z = range(-1460, 1120);

      // O(1) landcover rejection before polygon/spatial-hash checks (preserves exact RNG call order)
      const lc = sampler.sampleLandcover(x, z, lcScratch);
      let rockPinon = false;
      let rockSlope = 0;
      if (kind === 'rock') {
        rockPinon = x >= -950 && x <= -680 && z >= 360 && z <= 620;
        rockSlope = sampler.getSlope(x, z);
        if (!rockPinon && lc.rock < 0.34 && rockSlope < 0.22) continue;
      } else if (kind === 'oak') {
        if (lc.scrub < 0.26 && lc.canopy < 0.22 && lc.rock < 0.35) continue;
      } else if (lc.canopy < (yard ? 0.55 : 0.34)) {
        continue;
      }

      if (sampler.isInsidePark(x, z) === yard || blocked(x, z, kind === 'rock' ? 9 : yard ? 4 : 2)) continue;
      let inAvoid = false;
      for (const b of avoidBoxes) {
        if (x >= b.minX - 5 && x <= b.maxX + 5 && z >= b.minZ - 5 && z <= b.maxZ + 5) {
          inAvoid = true;
          break;
        }
      }
      if (inAvoid) continue;

      if (kind === 'rock') {
        if (rng() > Math.max(lc.rock, rockSlope, rockPinon ? 0.72 : 0)) continue;
        // Organic mix of smaller trailside stones (2.2m) up to bold Front Range hogback outcrops (10.2m)
        const r = 2.2 + rng() ** 1.3 * 8.0;
        const variant = Math.floor(rng() * 12);
        const sy = r * range(0.68, 1.32);
        const sz = r * range(0.75, 1.15);
        const rockFootprintR = Math.max(r, sz) * 1.22;
        // Enforce size-aware separation from pines, scrub oak, AND other rocks!
        if (overlapsAnyProp(x, z, rockFootprintR, 'rock')) continue;
        // Hogback fins & ridges align loosely with Front Range strike; boulders & talus rotate freely
        const rockYaw = variant === 0 || variant === 9 || variant === 10 ? range(-0.95, -0.25) : range(0, Math.PI * 2);
        rockGroups[variant].push(placement(x, z, new THREE.Vector3(r, sy, sz), range(0.26, 0.54), rockYaw));
        addPropObstacle(x, z, rockFootprintR, 'rock');
      } else if (kind === 'oak') {
        if (rng() > Math.max(lc.scrub, lc.canopy * 0.45, lc.rock * 0.8)) continue;
        // Varied Gambel oak / scrub oak heights: small low tufts (~2 ft) up to spreading waist/head-high thickets (~8-10 ft), never tree-sized!
        const variant = Math.floor(rng() * 4);
        const baseW = variant === 0 ? range(1.05, 1.85) : variant === 1 ? range(1.45, 2.45) : variant === 2 ? range(1.85, 3.1) : range(1.6, 2.65);
        const baseH = variant === 0 ? range(0.85, 1.45) : variant === 1 ? range(1.25, 2.15) : variant === 2 ? range(1.45, 2.55) : range(1.85, 3.05);
        const baseD = baseW * range(0.82, 1.18);
        const oakFootprintR = Math.max(baseW, baseD) * (variant === 2 ? 1.75 : 1.45);
        if (overlapsAnyProp(x, z, oakFootprintR, 'oak')) continue;
        bushGroups[variant].push(placement(x, z, new THREE.Vector3(baseW, baseH, baseD), range(0.34, 0.78)));
        addPropObstacle(x, z, oakFootprintR, 'oak');
      } else {
        if (sampler.getSlope(x, z) > 0.61) continue;
        if (rng() > ((lc.canopy - 0.25) / 0.75) ** 1.4) continue;
        const h = range(16, 28);
        const pineR = h * 0.34;
        if (overlapsAnyProp(x, z, pineR, 'pine')) continue;
        trees.push(placement(x, z, new THREE.Vector3(h, h, h), range(0.34, 0.78)));
        addPropObstacle(x, z, pineR, 'pine');
      }
      remaining--;
    }
  }

  scatter('pine', 1450);
  scatter('yard', 200);
  scatter('oak', 1550);
  scatter('rock', 660);

  // Fill open yards with small round trees. Keep this pass independent of park placement.
  const yardRng = createRng(309);
  const yards: Placement[] = [];
  for (const building of buildings) {
    const theta = yardRng() * Math.PI * 2;
    const x = building.cx + 16 * Math.cos(theta);
    const z = building.cz + 16 * Math.sin(theta);
    if (x < -1500 || x > 1930 || z < -1450 || z > 1110 || blocked(x, z) || sampler.isInsidePark(x, z) || overlapsAnyProp(x, z, 4, 'oak')) continue;
    if (avoidBoxes.some((b) => x > b.minX - 5 && x < b.maxX + 5 && z > b.minZ - 5 && z < b.maxZ + 5)) continue;
    const h = 9 + yardRng() * 6;
    yards.push({ x, z, y: sampler.getHeight(x, z), angle: theta, size: new THREE.Vector3(h, h, h), startAt: 0.48 + yardRng() * 0.24, height: 120, tint: yardRng() });
    addPropObstacle(x, z, 4, 'pine');
  }
  const canopy = new THREE.SphereGeometry(1, 6, lowPower ? 3 : 4).scale(0.35, 0.39, 0.35).translate(0, 0.58, 0);
  batch('Yard crowns', shadeByHeight(canopy, 0.18, 0.95, 0.5, 1.75), yards, broadleaf);
  batch('Ponderosa trunks', shadeByHeight(new THREE.CylinderGeometry(0.026, 0.055, 0.42, 6, 1, true).translate(0, 0.17, 0), 0, 0.26, 0.65, 1.18), trees.concat(yards), ['#69432b']);

  const crowns = [pineCrown(4, 0.34, 0.21, 0.02, lowPower), pineCrown(3, 0.31, 0.28, -0.055, lowPower), pineCrown(5, 0.28, 0.15, 0, lowPower), broadleafCrown(lowPower)];
  const stands: Placement[][] = crowns.map(() => []);
  for (const tree of trees) {
    // Cluster the rounder crowns in groves without consuming the placement RNG.
    const grove = Math.sin(tree.x / 48) + Math.cos(tree.z / 37);
    const variant = grove > 0.18 ? 3 : Math.floor((tree.angle * 3) / (2 * Math.PI));
    stands[variant].push(tree);
  }
  crowns.forEach((crown, i) => batch(i === 3 ? 'Broadleaf crowns' : `Ponderosa crowns ${i + 1}`, crown, stands[i], i === 3 ? broadleaf : pine));

  const bushGeos = buildBushGeometries(lowPower);
  for (let i = 0; i < bushGeos.length; i++) {
    batch(`Scrub oak ${i + 1}`, shadeByHeight(bushGeos[i], 0, 1.65, 0.55, 1.6), bushGroups[i], sage);
  }

  const rockGeos = buildRockGeometries();
  for (let i = 0; i < rockGeos.length; i++) {
    batch(`Sandstone rock ${i + 1}`, shadeByHeight(rockGeos[i], 0, 0.95, 0.74, 1.32), rockGroups[i], sandstone);
  }

  function puff(x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry {
    return new THREE.IcosahedronGeometry(1, 1).scale(w, h, d).translate(x, y, z);
  }

  const cloudGeo = mergeGeometries([
    puff(-93, 0, 0, 66, 32, 53),
    puff(-40, 18, 0, 82, 51, 69),
    puff(18, 37, -5, 76, 63, 60),
    puff(81, 10, 3, 83, 43, 60),
    puff(28, 0, 39, 85, 34, 51),
    puff(-9, 0, -47, 96, 31, 46),
  ]);
  const clouds: Placement[] = [];
  for (let i = 0; i < 9; i++) {
    const angle = (i / 9) * Math.PI * 2 + range(-0.18, 0.18);
    const radius = range(5200, 9200);
    const s = range(1.9, 3.1);
    clouds.push(
      placement(Math.cos(angle) * radius - 1400, Math.sin(angle) * radius, new THREE.Vector3(s * 1.45, s * (0.6 + 0.38 * Math.cos(i)), s), range(0.22, 0.52), range(-0.4, 0.4), range(1480, 2150)),
    );
  }
  const vertices = cloudGeo.attributes.position;
  const colors = new Float32Array(vertices.count * 3);
  const shade = new THREE.Color('#bed1e2');
  const bright = new THREE.Color('#ffffff');
  const tint = new THREE.Color();
  for (let i = 0; i < vertices.count; i++) {
    tint.lerpColors(shade, bright, THREE.MathUtils.smoothstep(vertices.getY(i), -28, 40)).toArray(colors, i * 3);
  }
  cloudGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  batch('Clouds', cloudGeo, clouds);

  const cloudMesh = batches[batches.length - 1].mesh;
  cloudMesh.material = new THREE.MeshBasicMaterial({ vertexColors: true });
  cloudMesh.castShadow = false;
  cloudMesh.receiveShadow = false;

  const transform = new THREE.Object3D();
  const dropScratch: DropState = { visible: false, yOffset: 0, scale: 0.001, landed: false };
  let settled = false;
  let lastProgress = -1;
  let secondaryReady = false;

  function hydrateSecondaryProps(): void {
    if (secondaryReady) return;
    secondaryReady = true;
    // Scatter small drifts together, sampling the actual faceted surface under each plant.
    const meadowRng = createRng(719);
    const blooms = [undefined, '#ffc529', '#9474ff', '#fff1cc', '#ff6981'];
    const patches: Placement[][] = blooms.map(() => []);
    for (let i = 0; i < (lowPower ? 2600 : 4200); i++) {
      const cx = meadowRng() * 3450 - 1510;
      const cz = meadowRng() * 2580 - 1460;
      if (!sampler.isInsidePark(cx, cz) || sampler.getSlope(cx, cz) > 0.4 || avoidBoxes.some((b) => cx > b.minX - 16 && cx < b.maxX + 16 && cz > b.minZ - 16 && cz < b.maxZ + 16)) continue;
      const variant = meadowRng() < 0.32 ? 0 : 1 + Math.floor(meadowRng() * (blooms.length - 1));
      for (let j = 0; j < 5; j++) {
        const x = cx + meadowRng() * 22 - 11;
        const z = cz + meadowRng() * 14 - 7;
        if (blocked(x, z) || overlapsAnyProp(x, z, 1, 'oak') || !sampler.isInsidePark(x, z)) continue;
        const scale = 0.7 + meadowRng() * 0.92;
        patches[j === 1 ? 0 : variant].push({
          x,
          y: sampler.getHeight(x, z),
          z,
          size: new THREE.Vector3(scale, scale, scale),
          angle: meadowRng() * Math.PI * 2,
          startAt: 0.4 + meadowRng() * 0.37,
          height: 18,
          tint: 0,
        });
      }
    }
    blooms.forEach((bloom, i) => batch(`Meadow ${i}`, meadowClump(bloom), patches[i]));

    for (let i = 0; i <= paint.length; i++) {
      const bus = i === paint.length;
      const spotItems: Placement[] = [];
      for (let j = 0; j < parkingSpots.length; j++) {
        const p = parkingSpots[j];
        const matches = p.isBus ? bus : j % paint.length === i;
        if (!matches) continue;
        // Compact parked cars (0.85x) sit cleanly centered inside painted parking stalls without overlapping neighbors!
        const carScale = bus ? 1 : 0.85;
        spotItems.push(placement(p.x, p.z, new THREE.Vector3(carScale, carScale, carScale), range(0.56, 0.84), p.angle, sampler.getHeight(p.x, p.z) + 1.18));
      }
      if (spotItems.length) {
        batch(bus ? 'School buses' : 'Parked cars', vehicleGeometry(i, bus), spotItems);
      }
    }

    if (lastProgress >= 0) {
      settled = false;
      updateBuild(lastProgress);
    }
  }

  if (!deferSecondary) {
    hydrateSecondaryProps();
  }

  function updateBuild(progress: number): void {
    if (progress >= 0.38 && !secondaryReady) {
      hydrateSecondaryProps();
    }
    if (secondaryReady && settled && progress >= 0.995) return;
    const isReset = progress < lastProgress;
    lastProgress = progress;
    settled = progress >= 0.995;
    for (let b = 0; b < batches.length; b++) {
      const { mesh, items, states } = batches[b];
      if (isReset) {
        states.fill(DropPhase.Hidden);
        // SAFETY: THREE.InstancedMesh constructs instanceMatrix with new Float32Array(count * 16).
        (mesh.instanceMatrix.array as Float32Array).fill(0);
        mesh.instanceMatrix.needsUpdate = true;
        mesh.count = 0;
        if (progress <= 0) continue;
      }
      let dirty = false;
      let maxVisible = 0;
      for (let i = 0; i < items.length; i++) {
        const prevState = states[i];
        if (prevState === DropPhase.Landed) {
          maxVisible = i + 1;
          continue;
        }
        const p = items[i];
        const state = computeDropStateInto(progress, p.startAt, 0.135, p.height, dropScratch);
        if (!state.visible && prevState === DropPhase.Hidden) {
          continue;
        }
        transform.position.set(p.x, p.y + state.yOffset, p.z);
        transform.rotation.y = p.angle;
        transform.scale.copy(p.size).multiplyScalar(state.visible ? state.scale : 0);
        transform.updateMatrix();
        mesh.setMatrixAt(i, transform.matrix);
        dirty = true;
        if (state.landed) {
          states[i] = DropPhase.Landed;
          maxVisible = i + 1;
        } else if (state.visible) {
          states[i] = DropPhase.Dropping;
          maxVisible = i + 1;
        } else {
          states[i] = DropPhase.Hidden;
        }
      }
      mesh.count = maxVisible;
      if (dirty) mesh.instanceMatrix.needsUpdate = true;
    }
  }
  updateBuild(0);

  return {
    group,
    propObstacles,
    hydrateSecondaryProps,
    updateBuild,
    updateLive(_dt, elapsed) {
      cloudMesh.position.set(390 * Math.sin(elapsed * 0.003), 0, 120 * Math.sin(elapsed * 0.004));
      if (!reduceMotion) {
        windTimeUniform.value = elapsed;
      }
    },
    setWireframeOnly(only) {
      group.visible = !only;
    },
  };
}
