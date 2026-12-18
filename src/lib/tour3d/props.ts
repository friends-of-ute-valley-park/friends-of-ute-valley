import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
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

export interface PropsHandle extends WorldLayerHandle {
  group: THREE.Group;
  propObstacles: PropObstacle[];
}

const pine = ['#316031', '#3d7038', '#275029', '#487c3e'];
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
  g.computeVertexNormals();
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
    g.computeVertexNormals();
    return g;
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

function buildBushGeometries(): THREE.BufferGeometry[] {
  const puff = (x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry => new THREE.IcosahedronGeometry(1, 0).scale(w, h, d).translate(x, y, z);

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

export function vehicleGeometry(index: number, bus = false): THREE.BufferGeometry {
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
      block('#24252b', side * width * 0.46, r, end * length * 0.31, 0.58, 2 * r, 2 * r);
      block(end > 0 ? '#fff9c4' : '#a22019', side * width * 0.33, bus ? 1.7 : 1.3, (end * length) / 2, 0.73, 0.38, 0.12);
    }
  }
  return mergeGeometries(parts);
}

function trailIndex(trails: Array<{ points: THREE.Vector3[] }>, parking: ParkingSpotInput[], roads: OsmRoad[], buildings: OsmBuilding[]): (x: number, z: number, extraRadius?: number) => boolean {
  const cells = new Map<number, Array<{ x: number; z: number; radius: number }>>();
  function add(x: number, z: number, radius: number): void {
    const key = Math.floor(x / 16) * 65536 + Math.floor(z / 16);
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = [];
      cells.set(key, bucket);
    }
    bucket.push({ x, z, radius });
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
  return (x: number, z: number, extraRadius = 0): boolean => {
    const key = Math.floor(x / 16) * 65536 + Math.floor(z / 16);
    const span = extraRadius > 8 ? 2 : 1;
    for (let i = -span; i <= span; i++) {
      for (let j = -span; j <= span; j++) {
        const near = cells.get(key + i * 65536 + j);
        if (!near) continue;
        for (let k = 0; k < near.length; k++) {
          const p = near[k];
          const lim = p.radius + extraRadius;
          if ((x - p.x) ** 2 + (z - p.z) ** 2 <= lim * lim) return true;
        }
      }
    }
    return false;
  };
}

function lightFoliage(shader: THREE.WebGLProgramParametersWithUniforms): void {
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
): PropsHandle {
  const group = new THREE.Group();
  const rng = createRng(5280);
  const range = (a: number, b: number): number => a + rng() * (b - a);
  const blocked = trailIndex(trailPoints, parkingSpots, roads, buildings);

  function placement(x: number, z: number, size: THREE.Vector3, startAt: number, angle = range(0, Math.PI * 2), y = sampler.getHeight(x, z)): Placement {
    return { x, y, z, angle, size, startAt, height: range(110, 240), tint: rng() };
  }

  const batches: Array<{ mesh: THREE.InstancedMesh; items: Placement[]; states: Uint8Array }> = [];
  const colTmp = new THREE.Color();
  const foliageMat = lowPower ? new THREE.MeshLambertMaterial({ flatShading: true, vertexColors: false }) : new THREE.MeshStandardMaterial({ flatShading: true, vertexColors: false });
  if (!lowPower) {
    foliageMat.onBeforeCompile = lightFoliage;
    foliageMat.customProgramCacheKey = () => 'ute-foliage';
  }
  const mattePaletteMat = lowPower ? new THREE.MeshLambertMaterial({ flatShading: true, vertexColors: false }) : new THREE.MeshStandardMaterial({ flatShading: true, vertexColors: false });
  const matteVertexMat = lowPower ? new THREE.MeshLambertMaterial({ flatShading: true, vertexColors: true }) : new THREE.MeshStandardMaterial({ flatShading: true, vertexColors: true });

  function batch(name: string, geometry: THREE.BufferGeometry, items: Placement[], palette?: string[]): void {
    if (!items.length) return;
    const material = palette === pine || palette === sage ? foliageMat : palette ? mattePaletteMat : matteVertexMat;
    const mesh = new THREE.InstancedMesh(geometry, material, items.length);
    mesh.name = name;
    const isSubTexelShadow = name === 'Ponderosa trunks' || name.startsWith('Scrub');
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
  const propCells = new Map<number, PropObstacle[]>();

  function addPropObstacle(x: number, z: number, r: number, kind: 'pine' | 'oak' | 'rock'): void {
    const ob: PropObstacle = { x, z, r, kind };
    propObstacles.push(ob);
    const key = Math.floor(x / 24) * 65536 + Math.floor(z / 24);
    let bucket = propCells.get(key);
    if (!bucket) {
      bucket = [];
      propCells.set(key, bucket);
    }
    bucket.push(ob);
  }

  function overlapsAnyProp(x: number, z: number, radius: number, kind: 'pine' | 'oak' | 'rock'): boolean {
    const cx = Math.floor(x / 24);
    const cz = Math.floor(z / 24);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = propCells.get((cx + dx) * 65536 + (cz + dz));
        if (!bucket) continue;
        for (const p of bucket) {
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
          if ((x - p.x) ** 2 + (z - p.z) ** 2 < minDist * minDist) return true;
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
      if (sampler.isInsidePark(x, z) === yard || blocked(x, z, kind === 'rock' ? 9 : yard ? 4 : 2)) continue;
      let inAvoid = false;
      for (const b of avoidBoxes) {
        if (x >= b.minX - 5 && x <= b.maxX + 5 && z >= b.minZ - 5 && z <= b.maxZ + 5) {
          inAvoid = true;
          break;
        }
      }
      if (inAvoid) continue;

      const lc = sampler.sampleLandcover(x, z, lcScratch);
      if (kind === 'rock') {
        const pinon = x >= -950 && x <= -680 && z >= 360 && z <= 620;
        const slope = sampler.getSlope(x, z);
        if (!pinon && lc.rock < 0.34 && slope < 0.22) continue;
        if (rng() > Math.max(lc.rock, slope, pinon ? 0.72 : 0)) continue;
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
        if (lc.scrub < 0.26 && lc.canopy < 0.22 && lc.rock < 0.35) continue;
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
        if (lc.canopy < (yard ? 0.55 : 0.34) || sampler.getSlope(x, z) > 0.61) continue;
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

  batch('Ponderosa trunks', new THREE.CylinderGeometry(0.026, 0.055, 0.42, 7).translate(0, 0.17, 0), trees, ['#69432b']);

  const crownTiers: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) {
    const tier = new THREE.ConeGeometry(0.31 - i * 0.055, 0.43 - i * 0.02, 7);
    const p = tier.attributes.position;
    for (let j = 0; j < p.count; j++) {
      const x = p.getX(j);
      const z = p.getZ(j);
      const f = 1 + 0.09 * Math.sin(17 * x + 9 * z + i);
      p.setXYZ(j, x * f, p.getY(j) + 0.06 * z, z * f);
    }
    crownTiers.push(tier.rotateY(i * 0.47).translate(0, 0.38 + i * 0.145, 0));
  }
  batch('Ponderosa crowns', mergeGeometries(crownTiers), trees, pine);

  const bushGeos = buildBushGeometries();
  for (let i = 0; i < bushGeos.length; i++) {
    batch(`Scrub oak ${i + 1}`, bushGeos[i], bushGroups[i], sage);
  }

  const rockGeos = buildRockGeometries();
  for (let i = 0; i < rockGeos.length; i++) {
    batch(`Sandstone rock ${i + 1}`, rockGeos[i], rockGroups[i], sandstone);
  }

  function puff(x: number, y: number, z: number, w: number, h: number, d: number): THREE.BufferGeometry {
    return new THREE.IcosahedronGeometry(1, 0).scale(w, h, d).translate(x, y, z);
  }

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
    clouds.push(placement(Math.cos(angle) * radius - 1400, Math.sin(angle) * radius, new THREE.Vector3(s, s * 0.9, s), range(0.22, 0.52), range(-0.4, 0.4), range(1480, 2150)));
  }
  const vertices = cloudGeo.attributes.position;
  const colors = new Float32Array(vertices.count * 3);
  const shade = new THREE.Color('#dfe5eb');
  const bright = new THREE.Color('#ffffff');
  const tint = new THREE.Color();
  for (let i = 0; i < vertices.count; i++) {
    tint.lerpColors(shade, bright, THREE.MathUtils.smoothstep(vertices.getY(i), -28, 40)).toArray(colors, i * 3);
  }
  cloudGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  batch('Clouds', cloudGeo, clouds);

  const cloudMesh = batches[batches.length - 1].mesh;
  cloudMesh.castShadow = false;
  cloudMesh.receiveShadow = false;
  const transform = new THREE.Object3D();
  const dropScratch: DropState = { visible: false, yOffset: 0, scale: 0.001, landed: false };
  let settled = false;
  let lastProgress = -1;

  function updateBuild(progress: number): void {
    if (settled && progress >= 0.995) return;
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
    updateBuild,
    updateLive(_dt, elapsed) {
      cloudMesh.position.set(390 * Math.sin(elapsed * 0.003), 0, 120 * Math.sin(elapsed * 0.004));
    },
    setWireframeOnly(only) {
      group.visible = !only;
    },
  };
}
