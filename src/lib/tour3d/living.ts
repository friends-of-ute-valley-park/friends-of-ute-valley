import * as THREE from 'three';
import { computeDropState, createRng } from './projection';
import { vehicleGeometry, type PropObstacle } from './props';
import type { TerrainSampler, WorldLayerHandle } from './types';

export interface LivingTrailInput {
  id: string;
  name: string;
  difficulty: string;
  points: THREE.Vector3[];
}

export interface LivingBuildOptions {
  deferWildlife?: boolean;
}

export interface LivingHandle extends WorldLayerHandle {
  group: THREE.Group;
  hydrateWildlife(): void;
}

const jerseys = ['#dc2944', '#12cddd', '#ffcc18', '#ff7221', '#305fee', '#10ba76'];
const ink = '#222839';
const cream = '#fff1cc';
const skin = ['#e3a46f', '#985535', '#f3c39b', '#bd774e', '#75452e'];
const tau = 2 * Math.PI;
type XYZ = [number, number, number];

// Reuse tessellations across the herd and trail users; Part fuses transforms directly into one output buffer.
const smallOval = new THREE.IcosahedronGeometry(1, 1);
smallOval.deleteAttribute('uv');
const largeOval = new THREE.IcosahedronGeometry(1, 2);
largeOval.deleteAttribute('uv');
const unitRod = new THREE.CylinderGeometry(1, 1, 1, 9).toNonIndexed();
unitRod.deleteAttribute('uv');

// SAFETY: Three.js BufferGeometry stores position and normal attributes as Float32Arrays.
const smallOvalPos = smallOval.attributes.position.array as Float32Array;
// SAFETY: Three.js BufferGeometry stores position and normal attributes as Float32Arrays.
const smallOvalNorm = smallOval.attributes.normal.array as Float32Array;
// SAFETY: Three.js BufferGeometry stores position and normal attributes as Float32Arrays.
const largeOvalPos = largeOval.attributes.position.array as Float32Array;
// SAFETY: Three.js BufferGeometry stores position and normal attributes as Float32Arrays.
const largeOvalNorm = largeOval.attributes.normal.array as Float32Array;
// SAFETY: Three.js BufferGeometry stores position and normal attributes as Float32Arrays.
const unitRodPos = unitRod.attributes.position.array as Float32Array;
// SAFETY: Three.js BufferGeometry stores position and normal attributes as Float32Arrays.
const unitRodNorm = unitRod.attributes.normal.array as Float32Array;

const partColorTmp = new THREE.Color();
const rodQuatTmp = new THREE.Quaternion();
const rodDirTmp = new THREE.Vector3();
const rodUpVec = new THREE.Vector3(0, 1, 0);

type PartOp =
  | { kind: 'oval'; large: boolean; cr: number; cg: number; cb: number; tx: number; ty: number; tz: number; sx: number; sy: number; sz: number; tilt: number }
  | { kind: 'rod'; cr: number; cg: number; cb: number; mx: number; my: number; mz: number; r: number; top: number; len: number; qx: number; qy: number; qz: number; qw: number }
  | { kind: 'geom'; geom: THREE.BufferGeometry; cr: number; cg: number; cb: number; tx: number; ty: number; tz: number; vertCount: number };

class Part {
  private readonly ops: PartOp[] = [];
  private totalVerts = 0;

  add(geom: THREE.BufferGeometry, color: string, x = 0, y = 0, z = 0): void {
    const vertCount = geom.index ? geom.index.count : geom.attributes.position.count;
    partColorTmp.set(color);
    this.ops.push({ kind: 'geom', geom, cr: partColorTmp.r, cg: partColorTmp.g, cb: partColorTmp.b, tx: x, ty: y, tz: z, vertCount });
    this.totalVerts += vertCount;
  }

  oval(color: string, at: XYZ, radii: XYZ, tilt = 0): void {
    const large = Math.max(radii[0], radii[1], radii[2]) > 0.9;
    partColorTmp.set(color);
    this.ops.push({
      kind: 'oval',
      large,
      cr: partColorTmp.r,
      cg: partColorTmp.g,
      cb: partColorTmp.b,
      tx: at[0],
      ty: at[1],
      tz: at[2],
      sx: radii[0],
      sy: radii[1],
      sz: radii[2],
      tilt,
    });
    this.totalVerts += large ? largeOvalPos.length / 3 : smallOvalPos.length / 3;
  }

  rod(color: string, a: XYZ, b: XYZ, r: number, top = r): void {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-6) {
      rodDirTmp.set(dx / len, dy / len, dz / len);
      rodQuatTmp.setFromUnitVectors(rodUpVec, rodDirTmp);
    } else {
      rodQuatTmp.set(0, 0, 0, 1);
    }
    partColorTmp.set(color);
    this.ops.push({
      kind: 'rod',
      cr: partColorTmp.r,
      cg: partColorTmp.g,
      cb: partColorTmp.b,
      mx: (a[0] + b[0]) * 0.5,
      my: (a[1] + b[1]) * 0.5,
      mz: (a[2] + b[2]) * 0.5,
      r,
      top,
      len,
      qx: rodQuatTmp.x,
      qy: rodQuatTmp.y,
      qz: rodQuatTmp.z,
      qw: rodQuatTmp.w,
    });
    this.totalVerts += unitRodPos.length / 3;
  }

  geometry(): THREE.BufferGeometry {
    const pos = new Float32Array(this.totalVerts * 3);
    const norm = new Float32Array(this.totalVerts * 3);
    const col = new Float32Array(this.totalVerts * 3);
    let out = 0;

    for (let opIdx = 0; opIdx < this.ops.length; opIdx++) {
      const op = this.ops[opIdx];
      const cr = op.cr;
      const cg = op.cg;
      const cb = op.cb;

      if (op.kind === 'oval') {
        const srcPos = op.large ? largeOvalPos : smallOvalPos;
        const srcNorm = op.large ? largeOvalNorm : smallOvalNorm;
        const sx = op.sx;
        const sy = op.sy;
        const sz = op.sz;
        const invSx = sx !== 0 ? 1 / sx : 0;
        const invSy = sy !== 0 ? 1 / sy : 0;
        const invSz = sz !== 0 ? 1 / sz : 0;
        const tx = op.tx;
        const ty = op.ty;
        const tz = op.tz;
        const hasTilt = op.tilt !== 0;
        const ct = hasTilt ? Math.cos(op.tilt) : 1;
        const st = hasTilt ? Math.sin(op.tilt) : 0;

        for (let i = 0; i < srcPos.length; i += 3) {
          const px = srcPos[i] * sx;
          const py = srcPos[i + 1] * sy;
          const pz = srcPos[i + 2] * sz;
          pos[out] = px + tx;
          pos[out + 1] = hasTilt ? py * ct - pz * st + ty : py + ty;
          pos[out + 2] = hasTilt ? py * st + pz * ct + tz : pz + tz;

          const nx = srcNorm[i] * invSx;
          const ny = srcNorm[i + 1] * invSy;
          const nz = srcNorm[i + 2] * invSz;
          const nLen = Math.hypot(nx, ny, nz) || 1;
          const nnx = nx / nLen;
          const nny = ny / nLen;
          const nnz = nz / nLen;
          norm[out] = nnx;
          norm[out + 1] = hasTilt ? nny * ct - nnz * st : nny;
          norm[out + 2] = hasTilt ? nny * st + nnz * ct : nnz;

          col[out] = cr;
          col[out + 1] = cg;
          col[out + 2] = cb;
          out += 3;
        }
      } else if (op.kind === 'rod') {
        const mx = op.mx;
        const my = op.my;
        const mz = op.mz;
        const r = op.r;
        const top = op.top;
        const len = op.len;
        const slopeN = len > 1e-6 ? (r - top) / len : 0;
        const qx = op.qx;
        const qy = op.qy;
        const qz = op.qz;
        const qw = op.qw;

        for (let i = 0; i < unitRodPos.length; i += 3) {
          const vy = unitRodPos[i + 1];
          const rad = vy > 0 ? top : r;
          const lx = unitRodPos[i] * rad;
          const ly = vy * len;
          const lz = unitRodPos[i + 2] * rad;

          const tx = 2 * (qy * lz - qz * ly);
          const ty = 2 * (qz * lx - qx * lz);
          const tz = 2 * (qx * ly - qy * lx);
          pos[out] = lx + qw * tx + (qy * tz - qz * ty) + mx;
          pos[out + 1] = ly + qw * ty + (qz * tx - qx * tz) + my;
          pos[out + 2] = lz + qw * tz + (qx * ty - qy * tx) + mz;

          let lnx = unitRodNorm[i];
          let lny = unitRodNorm[i + 1];
          let lnz = unitRodNorm[i + 2];
          if (lny > 0.5) {
            lnx = 0;
            lny = 1;
            lnz = 0;
          } else if (lny < -0.5) {
            lnx = 0;
            lny = -1;
            lnz = 0;
          } else {
            lny = slopeN;
            const nLen = Math.hypot(lnx, lny, lnz) || 1;
            lnx /= nLen;
            lny /= nLen;
            lnz /= nLen;
          }
          const ntx = 2 * (qy * lnz - qz * lny);
          const nty = 2 * (qz * lnx - qx * lnz);
          const ntz = 2 * (qx * lny - qy * lnx);
          norm[out] = lnx + qw * ntx + (qy * ntz - qz * nty);
          norm[out + 1] = lny + qw * nty + (qz * ntx - qx * ntz);
          norm[out + 2] = lnz + qw * ntz + (qx * nty - qy * ntx);

          col[out] = cr;
          col[out + 1] = cg;
          col[out + 2] = cb;
          out += 3;
        }
      } else {
        const g = op.geom;
        if (!g.attributes.normal) g.computeVertexNormals();
        const gPos = g.attributes.position.array;
        const gNorm = g.attributes.normal.array;
        const tx = op.tx;
        const ty = op.ty;
        const tz = op.tz;
        const idxAttr = g.index;
        if (idxAttr) {
          const indices = idxAttr.array;
          for (let i = 0; i < indices.length; i++) {
            const src = indices[i] * 3;
            pos[out] = gPos[src] + tx;
            pos[out + 1] = gPos[src + 1] + ty;
            pos[out + 2] = gPos[src + 2] + tz;
            norm[out] = gNorm[src];
            norm[out + 1] = gNorm[src + 1];
            norm[out + 2] = gNorm[src + 2];
            col[out] = cr;
            col[out + 1] = cg;
            col[out + 2] = cb;
            out += 3;
          }
        } else {
          for (let i = 0; i < gPos.length; i += 3) {
            pos[out] = gPos[i] + tx;
            pos[out + 1] = gPos[i + 1] + ty;
            pos[out + 2] = gPos[i + 2] + tz;
            norm[out] = gNorm[i];
            norm[out + 1] = gNorm[i + 1];
            norm[out + 2] = gNorm[i + 2];
            col[out] = cr;
            col[out + 1] = cg;
            col[out + 2] = cb;
            out += 3;
          }
        }
      }
    }

    const result = new THREE.BufferGeometry();
    result.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    result.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    result.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return result;
  }
}

interface RouteSampler {
  length: number;
  sample: (d: number, out: THREE.Vector3) => THREE.Vector3;
}

function route(points: THREE.Vector3[]): RouteSampler {
  const distances = [0];
  for (let i = 1; i < points.length; i++) distances.push(distances[i - 1] + points[i].distanceTo(points[i - 1]));
  const length = distances[distances.length - 1];
  function sample(d: number, out: THREE.Vector3): THREE.Vector3 {
    if (d <= 0) return out.copy(points[0]);
    if (d >= length) return out.copy(points[points.length - 1]);
    let lo = 0;
    let hi = points.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (distances[mid] <= d) lo = mid;
      else hi = mid;
    }
    return out.lerpVectors(points[lo], points[hi], (d - distances[lo]) / (distances[hi] - distances[lo]));
  }
  return { length, sample };
}

type Attach = (parent: THREE.Object3D, part: Part | THREE.BufferGeometry, x?: number, y?: number, z?: number) => THREE.Mesh;

function makeAttach(material: THREE.Material): Attach {
  return (parent, part, x = 0, y = 0, z = 0) => {
    const mesh = new THREE.Mesh(part instanceof Part ? part.geometry() : part, material);
    // Tiny living actors are < 1–2 shadow texels (2.69 m/texel); skip shadow casting to allow static shadow baking.
    mesh.castShadow = false;
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  };
}

const dogCoats = [
  { coat: '#e2b25c', chest: '#fff3d6', ear: '#b88538' }, // Golden Retriever
  { coat: '#6e452c', chest: '#9b6b49', ear: '#4a2c1b' }, // Chocolate Lab
  { coat: '#2b303a', chest: '#f4efe3', ear: '#1f232b' }, // Husky / Black Lab
  { coat: '#bc6037', chest: '#f8f0df', ear: '#8c3f20' }, // Red Aussie Shepherd
];

interface DogGeometry {
  body: THREE.BufferGeometry;
  tail: THREE.BufferGeometry;
}

const dogLegCache = new Map<string, THREE.BufferGeometry>();
const dogBodyCache = new Map<string, DogGeometry>();
let sharedHikerLegGeo: THREE.BufferGeometry | null = null;
const hikerArmCache = new Map<string, THREE.BufferGeometry>();

function getDogLegGeo(coat: string, chest: string): THREE.BufferGeometry {
  const cached = dogLegCache.get(coat);
  if (cached) return cached;
  const leg = new Part();
  leg.rod(coat, [0, 0, 0], [0, -1.45, 0], 0.22, 0.17);
  leg.oval(chest, [0, -1.45, 0.14], [0.24, 0.16, 0.32]);
  const geo = leg.geometry();
  dogLegCache.set(coat, geo);
  return geo;
}

function getDogBodyAndTail(palette: (typeof dogCoats)[number], collarHex: string, pointyEars: boolean): DogGeometry {
  const key = `${palette.coat}|${collarHex}|${pointyEars ? 1 : 0}`;
  const cached = dogBodyCache.get(key);
  if (cached) return cached;

  const body = new Part();
  // Plump stylized body + lighter chest
  body.oval(palette.coat, [0, 1.85, 0], [0.74, 0.78, 1.55]);
  body.oval(palette.chest, [0, 1.72, 0.92], [0.62, 0.62, 0.62]);
  body.oval(palette.coat, [0, 2.21, 1.13], [0.54, 0.85, 0.55], 0.58);
  // Bright outdoor collar
  body.add(new THREE.CylinderGeometry(0.59, 0.63, 0.28, 12).rotateX(0.35), collarHex, 0, 2.22, 1.15);
  // Eager head + snout + dark nose + floppy ears
  body.oval(palette.coat, [0, 2.74, 1.55], [0.64, 0.62, 0.74]);
  body.oval(palette.chest, [0, 2.52, 2.18], [0.36, 0.3, 0.45]);
  body.oval(ink, [0, 2.6, 2.56], [0.16, 0.14, 0.14]);
  for (const es of [-1, 1]) {
    body.oval(ink, [es * 0.31, 2.88, 2.12], [0.105, 0.13, 0.1]);
    if (pointyEars) body.add(new THREE.ConeGeometry(0.29, 0.72, 7).rotateZ(-es * 0.25), palette.ear, es * 0.4, 3.35, 1.43);
    else body.oval(palette.ear, [es * 0.56, 2.68, 1.38], [0.22, 0.46, 0.3], 0.18);
  }
  body.oval('#f57d83', [0, 2.27, 2.36], [0.16, 0.21, 0.1], -0.35);
  body.oval('#ffd653', [0, 2.02, 1.72], [0.14, 0.17, 0.08]);

  // Cheerful wagging tail
  const tailPart = new Part();
  tailPart.oval(palette.coat, [0, 0, 0], [0.25, 0.27, 0.26]);
  tailPart.rod(palette.coat, [0, 0, 0], [0, 0.95, -0.82], 0.22, 0.13);
  tailPart.oval(palette.chest, [0, 1, -0.85], [0.16, 0.31, 0.16], -0.6);

  const built = { body: body.geometry(), tail: tailPart.geometry() };
  dogBodyCache.set(key, built);
  return built;
}

function getHikerLegGeo(): THREE.BufferGeometry {
  if (sharedHikerLegGeo) return sharedHikerLegGeo;
  const leg = new Part();
  leg.rod(ink, [0, 0, 0], [0, -2.72, 0], 0.52, 0.37);
  leg.oval('#623e2e', [0, -2.76, 0.23], [0.58, 0.46, 0.87]);
  leg.oval(ink, [0, -3.03, 0.25], [0.56, 0.18, 0.86]);
  sharedHikerLegGeo = leg.geometry();
  return sharedHikerLegGeo;
}

function getHikerArmGeo(shirt: string, tan: string): THREE.BufferGeometry {
  const key = `${shirt}|${tan}`;
  const cached = hikerArmCache.get(key);
  if (cached) return cached;
  const arm = new Part();
  arm.oval(shirt, [0, 0, 0], [0.49, 0.48, 0.5]);
  arm.oval(tan, [0, -2.27, 0.23], [0.35, 0.39, 0.34]);
  arm.rod(shirt, [0, 0, 0], [0, -1.16, -0.13], 0.48, 0.38);
  arm.rod(tan, [0, -1.16, -0.13], [0, -2.27, 0.23], 0.32);
  const geo = arm.geometry();
  hikerArmCache.set(key, geo);
  return geo;
}

function leashedDog(attach: Attach, root: THREE.Group, i: number, side: number): (t: number) => void {
  const palette = dogCoats[i % dogCoats.length];
  const collarHex = jerseys[(i + 3) % jerseys.length];
  const dogGroup = new THREE.Group();
  const dogX = side * 2.25;
  const dogZ = 3.1;
  dogGroup.position.set(dogX, 0, dogZ);
  root.add(dogGroup);

  const dogGeos = getDogBodyAndTail(palette, collarHex, i % 2 !== 0);
  const dogBody = attach(dogGroup, dogGeos.body);
  const tail = attach(dogGroup, dogGeos.tail, 0, 2.09, -1.23);

  // Four trotting legs (shared geometry per coat)
  const legGeo = getDogLegGeo(palette.coat, palette.chest);
  const legPairs: Array<{ mesh: THREE.Mesh; phase: number }> = [];
  for (const s of [-1, 1]) {
    for (const end of [-1, 1]) {
      const mesh = attach(dogGroup, legGeo, s * 0.45, 1.52, end * 0.92);
      legPairs.push({ mesh, phase: s * end > 0 ? 0 : Math.PI });
    }
  }

  // Crisp visible leash connecting hiker's hand right to the dog's collar!
  const leashPart = new Part();
  const handPos: XYZ = [side * 1.33, 3.22, 0.45];
  const collarPos: XYZ = [dogX, 2.32, dogZ + 1.15];
  const sagMid: XYZ = [(handPos[0] + collarPos[0]) * 0.5, (handPos[1] + collarPos[1]) * 0.5 - 0.38, (handPos[2] + collarPos[2]) * 0.5];
  leashPart.rod(collarHex, handPos, sagMid, 0.09);
  leashPart.rod(collarHex, sagMid, collarPos, 0.09);
  attach(root, leashPart);

  return (t: number) => {
    dogBody.position.y = 0.12 * Math.abs(Math.sin(t * 7.5));
    tail.rotation.z = 0.52 * Math.sin(t * 14.5 + i);
    for (const leg of legPairs) {
      leg.mesh.rotation.x = 0.5 * Math.sin(t * 7.5 + leg.phase);
    }
  };
}

function hiker(attach: Attach, root: THREE.Group, i: number, withDog: boolean): (t: number) => void {
  const shirt = jerseys[(i + 1) % jerseys.length];
  const tan = skin[i % skin.length];
  const pack = ['#ff7420', '#068580', '#ca2435', '#e29c13'][i % 4];
  const hat = i % 3;
  const torso = new Part();
  torso.rod(shirt, [0, 2.98, 0], [0, 5.68, 0.15], 1, 1.34);
  torso.oval(tan, [0, 6.37, 0.23], [1.02, 1.16, 1.04]);
  torso.oval('#553527', [0, 6.62, -0.19], [1.05, 1, 0.88]);
  for (const side of [-1, 1]) {
    torso.oval(ink, [side * 0.4, 6.46, 1.16], [0.105, 0.16, 0.105]);
    torso.oval(tan, [side, 6.32, 0.2], [0.18, 0.25, 0.16]);
    torso.rod(ink, [side * 0.83, 5.69, 1.13], [side * 0.85, 3.74, 0.76], 0.14);
    torso.rod(ink, [side * 0.83, 5.69, 1.13], [side * 0.83, 5.69, -1.1], 0.14);
  }
  torso.oval(tan, [0, 6.2, 1.22], [0.16, 0.14, 0.17]);
  if (hat === 0) {
    torso.add(new THREE.CylinderGeometry(1.69, 1.73, 0.19, 20), '#e7b55a', 0, 7, 0.2);
    torso.add(new THREE.CylinderGeometry(0.79, 1.05, 0.88, 16), cream, 0, 7.48, 0.2);
    torso.add(new THREE.CylinderGeometry(1, 1.05, 0.2, 16), '#83492e', 0, 7.18, 0.2);
  } else {
    torso.oval(pack, [0, 7.03, 0.2], [1.12, 0.86, 1.14]);
    if (hat === 1) torso.oval(pack, [0, 6.98, 1.2], [1, 0.14, 0.81], 0.07);
    else {
      torso.add(new THREE.CylinderGeometry(1.16, 1.18, 0.36, 20), cream, 0, 6.98, 0.12);
      torso.oval(cream, [0, 7.93, 0.2], [0.33, 0.32, 0.33]);
    }
  }
  torso.oval(pack, [0, 4.54, -1.21], [1.28, 1.73, 0.89]);
  torso.oval(pack, [0, 4.1, -1.86], [0.96, 0.84, 0.44]);
  torso.rod(cream, [-0.71, 4.55, -2.19], [0.71, 4.55, -2.19], 0.075);
  if (i % 2 === 0) {
    torso.rod(cream, [-1.32, 5.97, -1.13], [1.32, 5.97, -1.13], 0.4);
    for (const x of [-0.78, 0.78]) torso.rod(ink, [x - 0.09, 5.97, -1.13], [x + 0.09, 5.97, -1.13], 0.42);
  }
  const body = attach(root, torso);
  const dogSide = i % 2 === 0 ? 1 : -1;
  const hikerLegGeo = getHikerLegGeo();
  const hikerArmGeo = getHikerArmGeo(shirt, tan);
  const limbs: Array<{ s: number; leg: THREE.Mesh; arm: THREE.Mesh }> = [];
  for (const s of [-1, 1]) {
    limbs.push({ s, leg: attach(root, hikerLegGeo, s * 0.56, 3.12, 0), arm: attach(root, hikerArmGeo, s * 1.33, 5.35, 0) });
  }
  const animateDog = withDog ? leashedDog(attach, root, i, dogSide) : undefined;
  return (t: number) => {
    body.position.y = 0.11 * Math.cos(t * 7);
    body.rotation.y = 0.065 * Math.sin(t * 3.5);
    for (const { s, leg, arm } of limbs) {
      leg.rotation.x = s * 0.46 * Math.sin(t * 3.5);
      // Keep the leash-holding arm steady slightly forward when walking a dog!
      arm.rotation.x = withDog && s === dogSide ? -0.1 : -leg.rotation.x * 0.89;
    }
    animateDog?.(t);
  };
}

/** A standalone walking hiker (about 8 m tall in world units), facing +Z, feet at y ≈ 0. */
export interface HikerFigure {
  root: THREE.Group;
  animate: (t: number) => void;
}

export function buildHikerFigure(variant: number): HikerFigure {
  const root = new THREE.Group();
  const attach = makeAttach(new THREE.MeshStandardMaterial({ roughness: 0.83, vertexColors: true }));
  return { root, animate: hiker(attach, root, variant, false) };
}

function meadowWeed(mullein: boolean): THREE.BufferGeometry {
  const plant = new Part();
  const leaf = mullein ? '#91b578' : '#438043';
  const height = mullein ? 2.25 : 1.67;
  plant.rod('#587637', [0, 0, 0], [0, height, 0], 0.068, 0.047);
  plant.rod('#89532e', [0, 0, 0], [0.09, -0.42, 0], 0.11, 0.025);
  for (let i = 0; i < 9; i++) {
    const angle = i * 2.4;
    const y = mullein ? 0.16 + i * 0.085 : 0.18 + i * 0.135;
    const length = 0.53 - i * 0.031;
    const blade = new THREE.IcosahedronGeometry(1, mullein ? 1 : 0)
      .scale(mullein ? 0.21 : 0.15, 0.076, length)
      .rotateX(-0.48)
      .translate(0, y + length * 0.4, length * 0.79)
      .rotateY(angle);
    plant.add(blade, i % 2 ? leaf : mullein ? '#b0c88b' : '#68973e');
  }
  if (mullein) {
    plant.oval('#a18328', [0, 2.04, 0], [0.145, 0.63, 0.145]);
    for (let i = 0; i < 14; i++) plant.oval(i % 3 ? '#ffd12e' : '#ffea70', [0.12 * Math.sin(i * 2.4), 1.57 + i * 0.078, 0.12 * Math.cos(i * 2.4)], [0.12, 0.15, 0.12]);
  } else {
    for (const x of [-0.42, 0, 0.38]) {
      const y = height - Math.abs(x) * 0.82;
      plant.rod(leaf, [0, 0.8, 0], [x, y, 0], 0.045);
      plant.oval('#57732c', [x, y, 0], [0.2, 0.22, 0.2]);
      for (let j = 0; j < 6; j++) plant.oval(j % 2 ? '#b42992' : '#ed6bd0', [x + 0.13 * Math.sin(j), y + 0.22, 0.13 * Math.cos(j)], [0.12, 0.21, 0.12]);
    }
  }
  return plant.geometry();
}

// Local +Z faces the boardwalk. The volunteer kneels on one knee and braces
// his free hand on the other while the working hand follows the plant.
function meadowVolunteer(root: THREE.Group, attach: Attach): (time: number) => void {
  const shirt = '#b73524';
  const denim = '#385470';
  const face = '#ecb18b';
  const glove = '#e7ad4a';
  const base = new Part();
  base.oval(denim, [0, 1.62, 0], [1.04, 0.66, 0.84]);
  for (const side of [-1, 1]) {
    const knee: XYZ = side < 0 ? [-1.02, 1.92, 1.46] : [0.81, 0.47, 0.86];
    const ankle: XYZ = side < 0 ? [-1.08, 0.4, 1.6] : [0.8, 0.38, -1.03];
    base.rod(denim, [side * 0.55, 1.64, 0], knee, 0.55, 0.46);
    base.oval(denim, knee, [0.49, 0.49, 0.49]);
    base.rod(denim, knee, ankle, 0.45, 0.35);
    base.oval('#603d2a', ankle, [0.48, 0.43, 0.74]);
    base.oval(ink, [ankle[0], 0.12, ankle[2]], [0.49, 0.15, 0.76]);
  }
  // Open, tapered five-gallon pail with a rolled lip and folded wire bail.
  const bx = 3.15;
  const bz = 0.48;
  const orange = '#ff640b';
  base.add(new THREE.CylinderGeometry(0.98, 0.81, 1.95, 28, 1, true), orange, bx, 1, bz);
  base.add(new THREE.CylinderGeometry(0.78, 0.95, 1.94, 28, 1, true).rotateX(Math.PI), '#bd430c', bx, 1, bz);
  base.add(new THREE.CylinderGeometry(0.85, 0.81, 0.27, 28), '#a33c10', bx, 0.19, bz);
  for (const y of [1.62, 1.78, 1.98]) base.add(new THREE.TorusGeometry(0.97, y === 1.98 ? 0.084 : 0.045, 6, 28).rotateX(Math.PI / 2), '#ff8125', bx, y, bz);
  base.add(new THREE.TorusGeometry(1.03, 0.04, 6, 24, Math.PI).rotateX(2.2), '#939da1', bx, 1.52, bz);
  base.rod(ink, [bx - 0.28, 0.92, bz + 0.82], [bx + 0.28, 0.92, bz + 0.82], 0.085);
  attach(root, base);

  const torso = new Part();
  torso.add(new THREE.CylinderGeometry(1.33, 1.09, 2.04, 18).scale(1, 1, 0.79), shirt, 0, 1.04, 0);
  torso.oval(shirt, [0, 1.99, 0], [1.49, 0.46, 1.04]);
  torso.rod(face, [0, 2.15, 0], [0, 2.99, 0], 0.63);
  const body = attach(root, torso, 0, 1.69, 0);
  const portrait = new Part();
  // Keep the cheeks rounded and carry their width down to a more defined jaw.
  const jaw = new THREE.SphereGeometry(1, 24, 20);
  const vertices = jaw.attributes.position;
  for (let i = 0; i < vertices.count; i++) {
    const y = vertices.getY(i);
    const width = 1 + 0.32 * Math.min(y, 0) ** 2;
    vertices.setXYZ(i, vertices.getX(i) * width, y * 1.26, vertices.getZ(i) * width + Math.max(0, -y) * 0.14);
  }
  jaw.computeVertexNormals();
  portrait.add(jaw, face);
  const rim = new THREE.CatmullRomCurve3(
    [
      [-0.4, 0.16],
      [-0.32, 0.21],
      [0.32, 0.21],
      [0.4, 0.16],
      [0.33, -0.16],
      [0.25, -0.21],
      [-0.25, -0.21],
      [-0.33, -0.16],
    ].map(([x, y]) => new THREE.Vector3(x, y, 0)),
    true,
  );
  portrait.oval('#b9b8b1', [0, 0.28, -0.43], [1.08, 0.89, 0.81]);
  for (const side of [-1, 1]) {
    portrait.oval(face, [side * 0.99, -0.06, 0.06], [0.17, 0.28, 0.16]);
    portrait.oval('#dad8cf', [side * 0.97, 0.48, 0.06], [0.21, 0.49, 0.54], 0.45);
    portrait.oval('#c8c7c0', [side * 0.98, 0.19, -0.38], [0.21, 0.51, 0.45], 0.36);
    portrait.oval(ink, [side * 0.41, 0.09, 0.91], [0.088, 0.106, 0.072]);
    portrait.rod('#736455', [side * 0.17, 0.43, 0.95], [side * 0.67, 0.36, 0.69], 0.052, 0.036);

    portrait.add(new THREE.TubeGeometry(rim, 32, 0.037, 6, true).rotateY(side * 0.32), '#30363a', side * 0.47, 0.09, 0.97);
    portrait.rod(ink, [side * 0.85, 0.22, 0.85], [side * 1.04, 0.18, 0.05], 0.04);
  }
  portrait.rod(ink, [-0.13, 0.19, 1.09], [0.13, 0.19, 1.09], 0.038);
  portrait.oval(face, [0, -0.1, 1.03], [0.185, 0.225, 0.2]);
  portrait.add(new THREE.TorusGeometry(0.44, 0.06, 6, 16, 2.04).rotateZ(-2.59).scale(1, 0.58, 1), '#693b2a', 0, -0.26, 0.99);
  portrait.add(new THREE.CylinderGeometry(1.12, 1.55, 0.27, 32), '#fffdf5', 0, 0.84, 0);
  portrait.add(new THREE.CylinderGeometry(0.99, 1.16, 0.76, 32), '#ffffff', 0, 1.34, 0);
  portrait.add(new THREE.CylinderGeometry(1.14, 1.17, 0.14, 32), '#dce3df', 0, 1.06, 0);
  const head = attach(body, portrait, 0, 3.47, 0.18);

  const arm = workArms(root, attach, body, shirt, face, glove);
  const brace = arm(-1);
  const reach = arm(1);
  const knee = new THREE.Vector3(-1.11, 2.49, 1.52);
  const hand = new THREE.Vector3();
  const plants = [false, true].map((mullein, i) => {
    const geo = meadowWeed(mullein);
    const weed = attach(root, geo);
    const patch = attach(root, geo, i ? -2.35 : 2.6, 0, i ? 1.97 : 3.17);
    patch.rotation.z = i ? 0.22 : -0.18;
    const collected = attach(root, geo, bx + (i ? 0.17 : -0.18), 0.96, bz - 0.1);
    collected.rotation.z = i ? -0.28 : 0.32;
    return { weed, x: i ? 1.61 : 0.48, z: i ? 2.35 : 2.65 };
  });
  return (time) => {
    const t = time % 7;
    const active = Math.floor(time / 7) % 2;
    const ease = (a: number, b: number) => THREE.MathUtils.smoothstep(t, a, b);
    const bend = ease(0.35, 1.5) - ease(1.8, 2.72);
    const turn = ease(2.55, 3.68) - ease(4.7, 5.98);
    body.rotation.set(0.1 + 0.86 * bend, 0.85 * turn, -0.12 * turn, 'YXZ');
    head.rotation.x = 0.1 - 0.34 * bend + 0.22 * turn;
    brace(knee);
    const { x, z } = plants[active];
    const grip = ease(0.35, 1.5) - ease(4.6, 5.95);
    const lift = ease(1.8, 2.85);
    hand.set(1.48 + (x - 1.48) * grip + (bx - x) * turn, 1.95 + grip * (-1.29 + lift * 2.96 - 0.78 * ease(3.7, 4.19)), 1.23 + (z - 1.23) * grip + (bz - z) * turn);
    reach(hand);
    plants.forEach(({ weed, x, z }, i) => {
      if (i !== active || t < 1.5) {
        weed.position.set(x, 0, z);
        weed.scale.setScalar(1);
      } else {
        const drop = THREE.MathUtils.clamp((t - 4.19) / 0.49, 0, 1);
        if (t < 4.19) {
          weed.position.copy(hand);
          weed.position.y -= 0.66;
        } else {
          weed.position.set(bx, 2.18 - drop * drop * 1.7, bz);
        }
        weed.scale.setScalar(1 - ease(4.59, 4.86));
        if (t >= 5.35) {
          weed.position.set(x, 0, z);
          weed.scale.setScalar(ease(5.35, 6.95));
        }
      }
    });
  };
}

function workArms(root: THREE.Group, attach: Attach, body: THREE.Mesh, shirt: string, face: string, glove: string) {
  const up = new THREE.Vector3(0, 1, 0);
  const sleeve = new Part();
  sleeve.rod(shirt, [0, 0, 0], [0, 0.72, 0], 0.53, 0.43);
  sleeve.oval(shirt, [0, 0, 0], [0.52, 0.3, 0.52]);
  sleeve.rod(face, [0, 0.69, 0], [0, 1, 0], 0.31);
  const sleeveGeo = sleeve.geometry();
  const forearm = new Part();
  forearm.oval(face, [0, 0, 0], [0.32, 0.26, 0.32]);
  forearm.rod(face, [0, 0, 0], [0, 0.72, 0], 0.3, 0.24);
  forearm.rod('#804522', [0, 0.59, 0], [0, 0.72, 0], 0.37);
  forearm.rod(glove, [0, 0.72, 0], [0, 1, 0], 0.35, 0.3);
  const forearmGeo = forearm.geometry();
  function arm(side: number) {
    const mitten = new Part();
    mitten.oval(glove, [0, 0, 0], [0.4, 0.37, 0.39]);
    mitten.oval('#ffca64', [-side * 0.27, 0.17, 0.19], [0.18, 0.19, 0.21]);
    const upper = attach(root, sleeveGeo);
    const lower = attach(root, forearmGeo);
    const hand = attach(root, mitten);
    const shoulder = new THREE.Vector3();
    const elbow = new THREE.Vector3();
    const delta = new THREE.Vector3();
    function link(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3) {
      delta.subVectors(b, a);
      mesh.position.copy(a);
      mesh.scale.y = delta.length();
      mesh.quaternion.setFromUnitVectors(up, delta.normalize());
    }
    return (target: THREE.Vector3) => {
      shoulder
        .set(side * 1.28, 1.94, 0)
        .applyQuaternion(body.quaternion)
        .add(body.position);
      elbow.lerpVectors(shoulder, target, 0.5);
      // Fold the elbow farther out as the glove comes closer to the shoulder.
      const fold = Math.sqrt(Math.max(0.12, 1.35 ** 2 - shoulder.distanceToSquared(target) / 4));
      elbow.x += side * 0.78 * fold;
      elbow.z -= 0.62 * fold;
      link(upper, shoulder, elbow);
      link(lower, elbow, target);
      hand.position.copy(target);
    };
  }
  return arm;
}

type CrewJob = 'pick-mattock' | 'rake' | 'seed';

function trailWorker(root: THREE.Group, attach: Attach, job: CrewJob, i: number, ground: number): (time: number) => void {
  const shirt = ['#e86229', '#098989', '#e6a721', '#366aba', '#b72f38'][i];
  const face = skin[i];
  const hair = ['#543726', '#2e2020', '#97532d', '#c7b7a6', '#302623'][i];
  const boots = new Part();
  boots.oval(ink, [0, 2.95, 0], [1.07, 0.58, 0.84]);
  for (const side of [-1, 1]) {
    const knee: XYZ = [side * 0.78, 1.67, 0.43 + side * 0.35];
    boots.rod(ink, [side * 0.52, 3, 0], knee, 0.54, 0.44);
    boots.oval(ink, knee, [0.45, 0.45, 0.45]);
    boots.rod(ink, knee, [side * 0.92, 0.41, side * 0.43], 0.44, 0.34);
    boots.oval('#704121', [side * 0.92, 0.43, side * 0.43 + 0.17], [0.48, 0.5, 0.76]);
    boots.oval('#2c2521', [side * 0.92, 0.16, side * 0.43 + 0.17], [0.5, 0.17, 0.78]);
  }
  attach(root, boots);
  const torso = new Part();
  torso.add(new THREE.CylinderGeometry(1.29, 1.01, 2.12, 16).scale(1, 1, 0.79), shirt, 0, 1, 0);
  torso.oval(shirt, [0, 1.94, 0], [1.41, 0.49, 1]);
  torso.rod(face, [0, 2.08, 0], [0, 2.9, 0], 0.54);
  const body = attach(root, torso, 0, 2.95, 0);
  const head = new Part();
  head.oval(face, [0, 0, 0], [1.03, 1.14, 0.99]);
  head.oval(hair, [0, 0.28, -0.42], [1.08, 1.04, 0.81]);
  if (i % 2) head.oval(hair, [0, -0.06, -1.23], [0.5, 0.85, 0.53], -0.44);
  head.oval(shirt, [0, 0.82, -0.02], [1.18, 0.65, 1.19]);
  head.oval(shirt, [0, 0.63, 0.94], [1.09, 0.115, 0.86]);
  // A continuous curved shield with a narrow brow and side protection.
  const arc = 1.36;
  const brow = new THREE.TorusGeometry(1.105, 0.05, 6, 28, arc * 2).rotateZ(-Math.PI / 2 - arc).rotateX(-Math.PI / 2);
  head.add(brow, '#30404a', 0, 0.32, 0.025);
  for (const side of [-1, 1]) {
    head.rod('#30404a', [side * 1.07, 0.32, 0.25], [side * 1.02, 0.17, -0.56], 0.064);
    head.oval(ink, [side * 0.4, 0.06, 0.91], [0.092, 0.13, 0.08]);
  }
  head.oval(face, [0, -0.18, 1], [0.16, 0.16, 0.17]);
  head.add(new THREE.TorusGeometry(0.39, 0.05, 6, 16, 2).rotateZ(-2.57).scale(1, 0.58, 1), '#592d20', 0, -0.25, 0.9);
  const look = attach(body, head, 0, 3.27, 0.19);
  const shield = new THREE.Mesh(
    new THREE.CylinderGeometry(1.105, 1.07, 0.51, 28, 1, true, -arc, 2 * arc),
    new THREE.MeshBasicMaterial({ color: '#a6e5f4', transparent: true, opacity: 0.29, depthWrite: false }),
  );
  shield.position.set(0, 0.055, 0.025);
  look.add(shield);
  const arm = workArms(root, attach, body, shirt, face, '#e7ad4a');
  const left = arm(-1);
  const right = arm(1);
  const grip = new THREE.Vector3();

  if (job === 'seed') {
    const pail = new Part();
    const white = '#fffefa';
    pail.add(new THREE.CylinderGeometry(0.98, 0.81, 1.95, 28, 1, true), white, 0, -0.97, 0);
    pail.add(new THREE.CylinderGeometry(0.82, 0.94, 0.35, 28, 1, true).rotateX(Math.PI), '#ced7da', 0, -0.17, 0);
    pail.add(new THREE.CylinderGeometry(0.93, 0.81, 1.64, 28), '#d5aa53', 0, -1.12, 0);
    for (const y of [0, -0.19, -0.34]) pail.add(new THREE.TorusGeometry(0.97, 0.065, 6, 24).rotateX(Math.PI / 2), white, 0, y, 0);
    pail.add(new THREE.TorusGeometry(1.01, 0.05, 6, 24, Math.PI).rotateY(Math.PI / 2), ink, 0, -0.36, 0);
    const bucket = attach(root, pail, -1.57, 3.02, 1.63);
    const seeds = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({ color: '#ffe38f' }), 36);
    seeds.frustumCulled = false;
    root.add(seeds);
    const matrix = new THREE.Matrix4();
    return (time) => {
      const t = (time % 3.6) / 3.6;
      const cast = THREE.MathUtils.smoothstep(t, 0.24, 0.47);
      const reset = THREE.MathUtils.smoothstep(t, 0.7, 0.98);
      const sweep = cast - reset;
      body.rotation.set(0.34 - sweep * 0.22, -0.38 + sweep * 0.75, 0, 'YXZ');
      look.rotation.x = 0.16;
      left(grip.copy(bucket.position).setY(3.67));
      right(grip.set(-1.14 + 3.41 * sweep, 2.94 + 1.3 * sweep + 0.81 * Math.sin(sweep * Math.PI), 1.69 + 1.02 * sweep));
      seeds.count = 0;
      for (let j = 0; j < 36; j++) {
        const release = 0.346 + j * 0.0027;
        const u = (t - release) / (0.38 + 0.05 * Math.sin(5 * j));
        if (u < 0 || u > 1) continue;
        const start = THREE.MathUtils.smoothstep(release, 0.24, 0.47);
        const y = 2.94 + 1.3 * start + 0.81 * Math.sin(start * Math.PI);
        const x = -1.14 + 3.41 * start + u * (j / 9 - 2.55);
        const z = 1.69 + 1.02 * start + u * (1.5 + 1.63 * (0.5 + 0.5 * Math.sin(j * 17)));
        const arc = 2.7 + 2.1 * Math.cos(19 * j);
        matrix.makeScale(0.058, 0.083, 0.058).setPosition(x, y + arc * u - (y + arc - ground) * u * u, z);
        seeds.setMatrixAt(seeds.count++, matrix);
      }
      seeds.instanceMatrix.needsUpdate = true;
    };
  }

  // The tool's origin is the socket. Both gloves follow points on the same rigid handle.
  const rake = job === 'rake';
  const tool = new Part();
  const steel = '#495660';
  tool.rod('#dca05b', [0, 0, 0], [0, rake ? 6.6 : 5.1, 0], 0.13);
  tool.rod(steel, [0, 0, 0], [0, 0.55, 0], 0.205, 0.17);
  if (rake) {
    tool.rod(steel, [-1.58, 0, 0], [1.58, 0, 0], 0.115);
    for (let j = -5; j <= 5; j++) tool.rod(steel, [j * 0.3, 0, 0], [j * 0.3, -0.16, -0.58], 0.063, 0.041);
    for (const side of [-1, 1]) tool.rod(steel, [0, 0.86, 0], [side * 1.08, 0, 0], 0.067);
  } else {
    tool.rod(steel, [0, 0, 0], [0, -0.26, 1.43], 0.24, 0.025);
    tool.rod(steel, [0, 0, 0], [0, -0.09, -0.68], 0.24, 0.17);
    tool.add(new THREE.CylinderGeometry(0.49, 0.18, 0.68, 4).scale(1, 1, 0.28).rotateX(-1.92), steel, 0, -0.19, -0.96);
  }
  const handle = attach(root, tool);
  handle.rotation.set(0, -0.43, 0, 'YXZ');
  return (time) => {
    const t = (time / (rake ? 2.6 : 3.1) + i * 0.37) % 1;
    if (rake) {
      const pull = THREE.MathUtils.smoothstep(t, 0, 0.56) - THREE.MathUtils.smoothstep(t, 0.61, 1);
      const lift = Math.sin((Math.max(0, t - 0.56) * Math.PI) / 0.44);
      body.rotation.x = 0.57 - 0.29 * pull;
      handle.rotation.x = -0.81 + 0.33 * pull;
      handle.position.set(-0.55, ground + 0.52 + 0.6 * lift, 5.07 - 1.52 * pull);
    } else {
      const swing = THREE.MathUtils.smoothstep(t, 0.14, 0.64) - THREE.MathUtils.smoothstep(t, 0.7, 0.94);
      body.rotation.x = 0.61 - 0.54 * swing;
      handle.rotation.x = -0.7 - 1.51 * swing;
      handle.position.set(-0.5, ground + 1.04 + 5.7 * swing, 4.69 + 1.03 * Math.sin(swing * Math.PI));
    }
    look.rotation.x = 0.25 - body.rotation.x * 0.64;
    left(
      grip
        .set(0, rake ? 3.41 : 2.84, 0)
        .applyQuaternion(handle.quaternion)
        .add(handle.position),
    );
    right(
      grip
        .set(0, rake ? 4.88 : 4.28, 0)
        .applyQuaternion(handle.quaternion)
        .add(handle.position),
    );
  };
}

export function buildLivingWorld(sampler: TerrainSampler, trails: LivingTrailInput[], roadPaths: THREE.Vector3[][], propObstacles: PropObstacle[] = [], options?: LivingBuildOptions): LivingHandle {
  const deferWildlife = options?.deferWildlife ?? false;
  const group = new THREE.Group();
  const rng = createRng(8165);
  const material = new THREE.MeshStandardMaterial({ roughness: 0.83, vertexColors: true });

  const attach = makeAttach(material);

  const actors: Array<{
    root: THREE.Group;
    move: (time: number) => void;
    start: number;
    duration: number;
    height: number;
    flying: boolean;
    time: number;
    landed: boolean;
  }> = [];

  function actor(name: string, move: (time: number) => void, flying = false): THREE.Group {
    const root = new THREE.Group();
    root.name = name;
    group.add(root);
    const duration = flying ? 0.18 : 0.105;
    actors.push({
      root,
      move,
      start: 0.6 + rng() * (0.34 - duration),
      duration,
      flying,
      height: flying ? 375 : 110 + 130 * rng(),
      time: 0,
      landed: false,
    });
    return root;
  }

  const wheel = new Part();
  wheel.add(new THREE.TorusGeometry(1.71, 0.28, 8, 28).rotateY(Math.PI / 2), ink);
  wheel.add(new THREE.TorusGeometry(1.46, 0.09, 5, 28).rotateY(Math.PI / 2), '#bacbd0');
  wheel.rod(ink, [-0.37, 0, 0], [0.37, 0, 0], 0.24);
  for (let j = 0; j < 5; j++) {
    const y = Math.sin((j * Math.PI) / 5) * 1.46;
    const z = Math.cos((j * Math.PI) / 5) * 1.46;
    wheel.rod('#9ca7ae', [0, y, z], [0, -y, -z], 0.045);
  }
  wheel.oval('#ffb320', [0, 1.05, 0], [0.09, 0.26, 0.13]);
  const wheelGeo = wheel.geometry();

  const bikeCache = new Map<string, THREE.BufferGeometry>();
  const thighCache = new Map<string, THREE.BufferGeometry>();
  const shinCache = new Map<string, THREE.BufferGeometry>();
  const shoeCache = new Map<string, THREE.BufferGeometry>();
  const crankCache = new Map<number, THREE.BufferGeometry>();

  function getBikeGeo(helmet: string): THREE.BufferGeometry {
    const cached = bikeCache.get(helmet);
    if (cached) return cached;
    const bike = new Part();
    const back: XYZ = [0, 2, -3];
    const seat: XYZ = [0, 4.15, -1];
    const crank: XYZ = [0, 1.82, 0];
    const stem: XYZ = [0, 4.06, 2];
    const tubes: Array<[XYZ, XYZ]> = [
      [back, seat],
      [seat, crank],
      [crank, back],
      [seat, stem],
      [crank, stem],
    ];
    for (const [a, b] of tubes) bike.rod(helmet, a, b, 0.21);
    bike.rod(ink, [0, 2, 3], [0, 4.86, 1.78], 0.18);
    bike.rod(ink, [-1.38, 4.86, 1.78], [1.38, 4.86, 1.78], 0.17);
    bike.rod(ink, [-0.43, 1.82, 0], [0.43, 1.82, 0], 0.51);
    bike.rod(cream, [0, 2.52, 0.15], [0, 3.37, 0.88], 0.26);
    bike.oval(ink, seat, [0.63, 0.32, 0.96]);
    const geo = bike.geometry();
    bikeCache.set(helmet, geo);
    return geo;
  }

  function getThighGeo(tan: string): THREE.BufferGeometry {
    const cached = thighCache.get(tan);
    if (cached) return cached;
    const thigh = new Part();
    thigh.rod(ink, [0, 0, 0], [0, -1.85, 0], 0.54, 0.41);
    thigh.oval(tan, [0, -1.85, 0], [0.39, 0.39, 0.39]);
    const geo = thigh.geometry();
    thighCache.set(tan, geo);
    return geo;
  }

  function getShinGeo(tan: string): THREE.BufferGeometry {
    const cached = shinCache.get(tan);
    if (cached) return cached;
    const shin = new Part();
    shin.rod(tan, [0, 0, 0], [0, -1.85, 0], 0.35, 0.23);
    shin.rod(cream, [0, -1.22, 0], [0, -1.85, 0], 0.3, 0.25);
    const geo = shin.geometry();
    shinCache.set(tan, geo);
    return geo;
  }

  function getShoeGeo(paint: string): THREE.BufferGeometry {
    const cached = shoeCache.get(paint);
    if (cached) return cached;
    const shoe = new Part();
    shoe.oval(paint, [0, 0, 0.17], [0.44, 0.31, 0.74]);
    shoe.oval(ink, [0, -0.23, 0.17], [0.43, 0.14, 0.72]);
    const geo = shoe.geometry();
    shoeCache.set(paint, geo);
    return geo;
  }

  function getCrankGeo(side: number): THREE.BufferGeometry {
    const cached = crankCache.get(side);
    if (cached) return cached;
    const arm = new Part();
    arm.rod(ink, [0, 0, 0], [0, 0.63, 0], 0.11);
    arm.rod(ink, [0, 0.63, 0], [side * 0.43, 0.63, 0], 0.12);
    const geo = arm.geometry();
    crankCache.set(side, geo);
    return geo;
  }

  function biker(root: THREE.Group, i: number, speed: number): (t: number) => void {
    const paint = jerseys[i % jerseys.length];
    const helmet = jerseys[(i + 2) % jerseys.length];
    const tan = skin[i % skin.length];
    const wheels = [-3, 3].map((z) => attach(root, wheelGeo, 0, 2, z));
    attach(root, getBikeGeo(helmet));

    const rider = new Part();
    rider.oval(ink, [0, 4.6, -0.95], [1.15, 0.76, 1]);
    rider.oval(paint, [0, 5.96, 0.04], [1.42, 2.19, 1.15], 0.72);
    rider.oval(tan, [0, 7.36, 1.54], [0.96, 1.07, 0.98]);
    rider.oval(ink, [0, 7.52, 2.17], [0.89, 0.36, 0.57]);
    rider.oval(helmet, [0, 8.05, 1.51], [1.29, 0.86, 1.44]);
    for (const s of [-1, 1]) {
      rider.oval(ink, [s * 1.12, 4.87, 1.79], [0.39, 0.33, 0.4]);
      rider.oval(ink, [s * 0.47, 8.78, 1.49], [0.14, 0.1, 0.67]);
      rider.rod(cream, [s * 1.18, 6.28, 0.84], [s * 1.26, 6.12, 0.91], 0.45);
      rider.rod(paint, [s * 0.87, 6.74, 0.69], [s * 1.35, 5.82, 1], 0.49, 0.35);
      rider.rod(tan, [s * 1.35, 5.82, 1], [s * 1.1, 4.84, 1.81], 0.31);
    }
    rider.oval(helmet, [0, 8.02, 2.52], [1.1, 0.13, 0.74], 0.14);
    if (i % 2) rider.oval(ink, [0, 6.62, -0.86], [1.02, 1.45, 0.61], 0.72);
    const body = attach(root, rider);
    const thighGeo = getThighGeo(tan);
    const shinGeo = getShinGeo(tan);
    const shoeGeo = getShoeGeo(paint);
    const legs = [-1, 1].map((side) => {
      const x = side * 0.75;
      return { side, thigh: attach(root, thighGeo, x, 4.55, -0.98), shin: attach(root, shinGeo, x), shoe: attach(root, shoeGeo, x), crank: attach(root, getCrankGeo(side), side * 0.44, 1.82) };
    });
    return (t: number) => {
      const cadence = t * speed * 0.78;
      for (const tire of wheels) tire.rotation.x = (t * speed) / 1.99;
      body.position.y = 0.055 * Math.sin(2 * cadence);
      for (const { side, thigh, shin, shoe, crank } of legs) {
        const phase = cadence + (side < 0 ? Math.PI : 0);
        crank.rotation.x = phase;
        const y = 1.82 + 0.63 * Math.cos(phase) + 0.36;
        const z = 0.63 * Math.sin(phase);
        shoe.position.setY(y).setZ(z);
        // The knee is the forward intersection of two equal-length leg segments.
        const drop = thigh.position.y - y;
        const reach = z - thigh.position.z;
        const angle = Math.atan2(reach, drop);
        const bend = Math.acos(Math.min(1, Math.hypot(drop, reach) / 3.7));
        thigh.rotation.x = -angle - bend;
        shin.position.setY(thigh.position.y - 1.85 * Math.cos(angle + bend)).setZ(thigh.position.z + 1.85 * Math.sin(angle + bend));
        shin.rotation.x = bend - angle;
      }
    };
  }

  const paths: Array<RouteSampler & { name: string }> = [];
  for (const t of trails) {
    const r = route(t.points);
    if (r.length > 0) paths.push({ length: r.length, sample: r.sample, name: t.name });
  }

  function preferred(pattern: RegExp): Array<RouteSampler & { name: string }> {
    return [...paths].sort((a, b) => Number(pattern.test(b.name)) - Number(pattern.test(a.name)) || b.length - a.length);
  }
  const bikes = preferred(/beauteiful|ute valley regional|triple treat|rocky top|black & blue|almond butter|rattlesnake ridge/i);
  const hikes = preferred(/high arches|winding woods|ute valley regional|rattlesnake ridge|sunnyside/i);
  const roads: RouteSampler[] = [];
  for (const pts of roadPaths) {
    const r = route(pts);
    if (r.length > 0) roads.push(r);
  }
  roads.sort((a, b) => b.length - a.length);

  function travelers(routes: RouteSampler[], count: number, kind: 'Biker' | 'Hiker' | 'Car'): void {
    if (!routes.length) return;
    for (let i = 0; i < count; i++) {
      const path = routes[i % routes.length];
      const speed = (kind === 'Car' ? 11 : kind === 'Biker' ? 6 : 2.2) * (0.84 + 0.32 * rng());
      const offset = rng() * 2 * path.length;
      const before = new THREE.Vector3();
      const after = new THREE.Vector3();
      let animate: ((t: number) => void) | undefined;

      const root = actor(kind, (t) => {
        const phase = (offset + t * speed) % (2 * path.length);
        const d = path.length - Math.abs(path.length - phase);
        path.sample(d, root.position);
        path.sample(d - 4, before);
        path.sample(d + 4, after);
        const heading = Math.atan2(after.x - before.x, after.z - before.z);
        const radius = Math.min(speed * 0.55, path.length * 0.2);
        const turn =
          THREE.MathUtils.smoothstep(phase, path.length - radius, path.length + radius) +
          THREE.MathUtils.smoothstep(phase, 2 * path.length - radius, 2 * path.length + radius) +
          THREE.MathUtils.smoothstep(phase, -radius, radius) -
          1;
        const dirSign = Math.cos(turn * Math.PI);
        if (kind === 'Car') {
          const segDx = after.x - before.x;
          const segDz = after.z - before.z;
          const segLen = Math.max(1e-4, Math.hypot(segDx, segDz));
          const rightX = (-segDz / segLen) * dirSign;
          const rightZ = (segDx / segLen) * dirSign;
          const laneOffset = 3.1;
          root.position.x += rightX * laneOffset;
          root.position.z += rightZ * laneOffset;
          before.x += rightX * laneOffset;
          before.z += rightZ * laneOffset;
          after.x += rightX * laneOffset;
          after.z += rightZ * laneOffset;
        }
        const { x, z } = root.position;
        const surfaceY = sampler.getHeight(x, z) + (kind === 'Car' ? 0.88 : 1.18);
        root.position.y = kind === 'Car' ? surfaceY : Math.max(root.position.y, surfaceY);
        before.y = kind === 'Car' ? sampler.getHeight(before.x, before.z) + 0.88 : Math.max(before.y, sampler.getHeight(before.x, before.z) + 1.18);
        after.y = kind === 'Car' ? sampler.getHeight(after.x, after.z) + 0.88 : Math.max(after.y, sampler.getHeight(after.x, after.z) + 1.18);
        const pitch = Math.atan2(after.y - before.y, Math.hypot(after.x - before.x, after.z - before.z));
        const bend = (x - before.x) * (after.z - z) - (z - before.z) * (after.x - x);
        root.rotation.set(kind === 'Hiker' ? 0 : -pitch * dirSign, heading + turn * Math.PI, kind === 'Biker' ? THREE.MathUtils.clamp(bend * 0.035, -0.32, 0.32) : 0, 'YXZ');
        animate?.(t + i);
      });
      animate = kind === 'Biker' ? biker(root, i, speed) : kind === 'Hiker' ? hiker(attach, root, i, i % 5 < 2) : undefined;
      if (kind === 'Car') attach(root, vehicleGeometry(i));
    }
  }

  travelers(bikes, 26, 'Biker');
  travelers(hikes, 24, 'Hiker');
  travelers(roads, 20, 'Car');

  const deerCache = new Map<string, { body: THREE.BufferGeometry; neck: THREE.BufferGeometry; leg0: THREE.BufferGeometry; leg1: THREE.BufferGeometry }>();

  function getDeerGeos(coat: string, buck: boolean, fawn: boolean) {
    const key = `${coat}|${buck ? 1 : 0}|${fawn ? 1 : 0}`;
    const cached = deerCache.get(key);
    if (cached) return cached;

    const legs = [new Part(), new Part()];
    const ivory = '#fffaf0';
    const body = new Part();
    const neck = new Part();
    body.oval(coat, [0, 3.6, 0], [1.45, 1.78, 3.56]);
    body.oval(ivory, [0, 2.56, 0], [1.05, 1, 2.49]);
    body.oval(ivory, [0, 3.25, 2.76], [0.85, 0.93, 0.88]);
    body.oval(ivory, [0, 3.72, -2.55], [1.19, 1.4, 1.04]);
    body.oval('#362221', [0, 3.58, -3.48], [0.29, 0.89, 0.29], 0.35);
    for (const s of [-1, 1]) {
      for (const end of [-1, 1]) {
        const leg = legs[s === end ? 0 : 1];
        const x = s * 0.75;
        const z = end * 1.99;
        leg.rod(coat, [x, 0, z], [x, -1.56, z - end * 0.22], 0.49, 0.29);
        leg.rod('#633923', [x, -1.5, z - end * 0.22], [x, -3.04, z], 0.29, 0.19);
        leg.oval(ink, [x, -3.08, z + 0.06], [0.26, 0.26, 0.37]);
      }
      if (fawn) {
        for (let j = -2; j <= 2; j++) {
          const y = 4.32 + (j % 2 === 0 ? 0.21 : 0);
          const z = j * 0.76;
          const x = 1.45 * Math.sqrt(1 - ((y - 3.6) / 1.78) ** 2 - (z / 3.56) ** 2);
          body.oval(ivory, [s * x, y, z], [0.1, 0.13, 0.17]);
        }
      }
      neck.oval(coat, [s * 0.81, 3.63, 1.43], [0.46, 1.07, 0.42], -0.38);
      neck.oval('#e79e77', [s * 0.83, 3.73, 1.65], [0.29, 0.73, 0.25], -0.38);
      neck.oval(ink, [s * 0.77, 2.92, 2.46], [0.19, 0.22, 0.2]);
      neck.oval(ivory, [s * 0.86, 3, 2.61], [0.055, 0.06, 0.055]);
      if (buck) {
        neck.rod('#ffdda2', [s * 0.47, 3.14, 1.6], [s * 1.24, 4.96, 1.13], 0.22, 0.1);
        neck.rod('#ffdda2', [s * 0.94, 4.22, 1.32], [s * 1.81, 5.05, 1.79], 0.17, 0.08);
        neck.rod('#ffdda2', [s * 0.71, 3.75, 1.45], [s * 0.7, 4.46, 2.24], 0.17, 0.08);
      }
    }
    neck.rod(coat, [0, 0, 0], [0, 2.76, 1.55], 1.08, 0.68);
    neck.oval(coat, [0, 2.78, 1.94], [0.91, 0.98, 1.37], 0.25);
    neck.oval(ivory, [0, 2.41, 2.94], [0.6, 0.51, 0.57]);
    neck.oval('#41281f', [0, 2.54, 3.35], [0.39, 0.31, 0.33]);
    const built = { body: body.geometry(), neck: neck.geometry(), leg0: legs[0].geometry(), leg1: legs[1].geometry() };
    deerCache.set(key, built);
    return built;
  }

  function deer(root: THREE.Group, buck: boolean, fawn: boolean): (time: number, graze: number) => void {
    const coat = rng() < 0.5 ? '#8c4320' : '#a6562b';
    const geos = getDeerGeos(coat, buck, fawn);
    attach(root, geos.body);
    const head = attach(root, geos.neck, 0, 3.67, 1.87);
    const pairs = [attach(root, geos.leg0, 0, 3.32), attach(root, geos.leg1, 0, 3.32)];
    return (time, graze) => {
      head.rotation.x = 0.08 + 1.49 * graze;
      head.rotation.y = 0.29 * Math.sin(time * 0.86) * (1 - graze);
      const stride = Math.sin(time * 1.65);
      const lift = Math.cos(time * 1.65);
      for (let j = 0; j < pairs.length; j++) {
        const step = (j ? -1 : 1) * stride;
        pairs[j].position.z = step * 0.24;
        pairs[j].position.y = 3.32 + Math.max(0, j ? lift : -lift) * 0.14;
      }
    };
  }

  let wildlifeReady = false;
  let lastProgress = -1;

  function hydrateWildlife(): void {
    if (wildlifeReady) return;
    wildlifeReady = true;

    const shadowDisc = new THREE.CircleGeometry(1, 16).rotateX(-Math.PI / 2).scale(2.3, 1, 4.3);
    const shadowMaterial = new THREE.MeshBasicMaterial({
      color: '#392114',
      transparent: true,
      opacity: 0.32,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const herds: Array<Array<[number, number]>> = [
      [
        [-472, -468],
        [-442, -492],
        [-438, -452],
        [-505, -456],
        [-478, -432],
      ],
      [
        [-1025, -985],
        [-992, -1012],
        [-1058, -962],
        [-1008, -948],
      ],
      [
        [-755, 225],
        [-722, 198],
        [-782, 196],
        [-736, 255],
      ],
      [
        [-68, 338],
        [-32, 362],
        [-104, 354],
        [-38, 304],
        [-6, 332],
      ],
      [
        [648, 228],
        [662, 264],
        [616, 206],
        [688, 246],
        [642, 188],
      ],
      [
        [1415, 595],
        [1450, 622],
        [1388, 624],
        [1432, 566],
      ],
    ];

    // Spatial hash grids so every deer's roaming ellipse stays strictly inside the park and clear of trails & pine crowns!
    const trailSegCell = 32;
    const trailSegGrid = new Map<number, Array<{ ax: number; az: number; bx: number; bz: number }>>();
    for (const tr of trails) {
      const pts = tr.points;
      for (let i = 1; i < pts.length; i++) {
        const ax = pts[i - 1].x;
        const az = pts[i - 1].z;
        const bx = pts[i].x;
        const bz = pts[i].z;
        const seg = { ax, az, bx, bz };
        const minCx = Math.floor(Math.min(ax, bx) / trailSegCell);
        const maxCx = Math.floor(Math.max(ax, bx) / trailSegCell);
        const minCz = Math.floor(Math.min(az, bz) / trailSegCell);
        const maxCz = Math.floor(Math.max(az, bz) / trailSegCell);
        for (let gx = minCx; gx <= maxCx; gx++) {
          for (let gz = minCz; gz <= maxCz; gz++) {
            const key = (gx + 1024) * 2048 + (gz + 1024);
            let bucket = trailSegGrid.get(key);
            if (!bucket) {
              bucket = [];
              trailSegGrid.set(key, bucket);
            }
            bucket.push(seg);
          }
        }
      }
    }

    const propCell = 24;
    const propGrid = new Map<number, PropObstacle[]>();
    for (const ob of propObstacles) {
      const key = (Math.floor(ob.x / propCell) + 1024) * 2048 + (Math.floor(ob.z / propCell) + 1024);
      let bucket = propGrid.get(key);
      if (!bucket) {
        bucket = [];
        propGrid.set(key, bucket);
      }
      bucket.push(ob);
    }

    function pointNearAnyTrail(px: number, pz: number, clearance: number): boolean {
      const cSq = clearance * clearance;
      const gx0 = Math.floor(px / trailSegCell);
      const gz0 = Math.floor(pz / trailSegCell);
      for (let dxC = -1; dxC <= 1; dxC++) {
        for (let dzC = -1; dzC <= 1; dzC++) {
          const bucket = trailSegGrid.get((gx0 + dxC + 1024) * 2048 + (gz0 + dzC + 1024));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const s = bucket[i];
            const dx = s.bx - s.ax;
            const dz = s.bz - s.az;
            const lenSq = dx * dx + dz * dz;
            const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - s.ax) * dx + (pz - s.az) * dz) / lenSq)) : 0;
            const qx = s.ax + dx * t;
            const qz = s.az + dz * t;
            if ((px - qx) ** 2 + (pz - qz) ** 2 < cSq) return true;
          }
        }
      }
      return false;
    }

    function pointNearAnyProp(px: number, pz: number): boolean {
      const gx0 = Math.floor(px / propCell);
      const gz0 = Math.floor(pz / propCell);
      for (let dxC = -1; dxC <= 1; dxC++) {
        for (let dzC = -1; dzC <= 1; dzC++) {
          const bucket = propGrid.get((gx0 + dxC + 1024) * 2048 + (gz0 + dzC + 1024));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const ob = bucket[i];
            const margin = ob.kind === 'pine' ? 7.5 : 5.2;
            const minD = ob.r + margin;
            if ((px - ob.x) ** 2 + (pz - ob.z) ** 2 < minD * minD) return true;
          }
        }
      }
      return false;
    }

    function isDeerOrbitClear(cx: number, cz: number, r: number): boolean {
      for (let k = -1; k < 12; k++) {
        const a = k < 0 ? 0 : (k / 12) * tau;
        const px = k < 0 ? cx : cx + (r + 1.8) * Math.sin(a);
        const pz = k < 0 ? cz : cz + (r * 0.7 + 1.8) * Math.cos(a);
        if (!sampler.isInsidePark(px, pz)) return false;
        if (pointNearAnyTrail(px, pz, 10.5)) return false;
        if (pointNearAnyProp(px, pz)) return false;
      }
      return true;
    }

    function findClearDeerCenter(startX: number, startZ: number, r: number): [number, number] {
      if (isDeerOrbitClear(startX, startZ, r)) return [startX, startZ];
      for (let ring = 6; ring <= 64; ring += 6) {
        for (let s = 0; s < 16; s++) {
          const ang = (s / 16) * tau;
          const candX = startX + Math.cos(ang) * ring;
          const candZ = startZ + Math.sin(ang) * ring;
          if (isDeerOrbitClear(candX, candZ, r)) return [candX, candZ];
        }
      }
      return [startX, startZ];
    }

    for (const herd of herds) {
      for (let i = 0; i < herd.length; i++) {
        const [rawCx, rawCz] = herd[i];
        const radius = 5 + rng();
        const [cx, cz] = findClearDeerCenter(rawCx, rawCz, radius);
        const phase = rng() * tau;
        let animateDeer: (time: number, graze: number) => void;
        let shadowMesh: THREE.Mesh | null = null;
        const root = actor('Mule deer', (t) => {
          const a = phase + t * 0.075;
          const x = cx + radius * Math.sin(a);
          const z = cz + radius * 0.7 * Math.cos(a);
          root.position.set(x, sampler.getHeight(x, z), z);
          root.rotation.y = Math.atan2(Math.cos(a), -0.7 * Math.sin(a));
          animateDeer(t + phase, THREE.MathUtils.smoothstep(Math.sin(t * 0.49 + phase), 0.14, 0.84));
          if (shadowMesh) {
            const dx = Math.sin(root.rotation.y);
            const dz = Math.cos(root.rotation.y);
            shadowMesh.rotation.x = -Math.atan((sampler.getHeight(x + 4 * dx, z + 4 * dz) - sampler.getHeight(x - 4 * dx, z - 4 * dz)) / 8);
            shadowMesh.rotation.z = Math.atan((sampler.getHeight(x + 2 * dz, z - 2 * dx) - sampler.getHeight(x - 2 * dz, z + 2 * dx)) / 4);
          }
        });
        const model = new THREE.Group();
        const fawn = i === herd.length - 1;
        model.scale.setScalar(fawn ? 0.91 : i < 2 ? 1.35 : 1.2);
        root.add(model);
        animateDeer = deer(model, i < 2, fawn);
        shadowMesh = new THREE.Mesh(shadowDisc, shadowMaterial);
        if (fawn) shadowMesh.scale.setScalar(0.7);
        shadowMesh.position.y = 0.25;
        root.add(shadowMesh);
      }
    }

    const hawk = new Part();
    hawk.oval('#45291d', [0, 0, 0], [1.16, 1.15, 3.82]);
    hawk.oval('#78452c', [0, 0.24, 2.64], [0.94, 0.96, 1.12]);
    hawk.oval('#f0d7ac', [0, -0.56, 1.28], [1, 0.72, 2.04]);
    for (const side of [-1, 1]) hawk.oval(ink, [side * 0.75, 0.45, 3.19], [0.2, 0.21, 0.2]);
    for (let j = -2; j <= 2; j++) {
      hawk.add(new THREE.IcosahedronGeometry(1, 1).scale(0.59, 0.22, 2.07).rotateY(-j * 0.19), j % 2 ? '#b54927' : '#ce6436', j * 0.61, 0, -3.7);
    }
    hawk.oval('#edb13e', [0, -0.18, 3.24], [0.51, 0.44, 0.96]);
    const birdBody = hawk.geometry();
    const wings: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) {
      const wing = new Part();
      wing.oval('#623d29', [s * 3.24, 0, 0.36], [4.06, 0.61, 2.36]);
      wing.oval('#35241f', [s * 6.94, 0, -0.29], [3.56, 0.4, 1.84]);
      for (let j = 0; j < 5; j++) {
        const feather = new THREE.IcosahedronGeometry(1, 1).scale(2.22 - j * 0.12, 0.18, 0.48).rotateY(s * (0.21 * j - 0.16));
        wing.add(feather, j % 2 ? '#402b24' : '#342422', s * (9.46 - j * 0.33), 0.06, 0.83 - j * 0.66);
      }
      wings.push(wing.geometry());
    }
    for (let i = 0; i < 7; i++) {
      const phase = rng() * tau;
      const radius = 112 + rng() * 169;
      const altitude = 140 + rng() * 140;
      const cx = -1010 + 315 * i;
      const cz = 0.61 * cx - 100;
      let leftWing: THREE.Mesh | null = null;
      let rightWing: THREE.Mesh | null = null;
      const root = actor(
        'Red-tailed hawk',
        (t) => {
          const a = phase + (t * 17) / radius;
          const x = cx + radius * Math.sin(a);
          const z = cz + radius * Math.cos(a);
          root.position.set(x, sampler.getHeight(x, z) + altitude, z);
          root.rotation.set(0, a + Math.PI / 2, 0.22, 'YXZ');
          const lift = 0.13 + 0.37 * Math.sin(4 * t + phase) * Math.max(0, Math.cos(t * 0.62 + phase));
          if (leftWing) leftWing.rotation.z = -lift;
          if (rightWing) rightWing.rotation.z = lift;
        },
        true,
      );
      // High-altitude hawks are narrower than a shadow-map texel (~2.7m), so disable shadow casting to prevent clipped/flickering ground artifacts
      const bodyMesh = attach(root, birdBody);
      leftWing = attach(root, wings[0]);
      rightWing = attach(root, wings[1]);
      bodyMesh.castShadow = false;
      leftWing.castShadow = false;
      rightWing.castShadow = false;
    }

    // Playful orange cat and tabby cat chasing fluttering butterflies outside house 4363 (791.4, -228.0)
    interface CatPalette {
      coat: string;
      belly: string;
      stripe: string;
      nose: string;
      innerEar: string;
    }

    function yardCat(root: THREE.Group, palette: CatPalette, phaseOffset: number): (t: number, hop: number) => void {
      const body = new Part();
      // Sleek cat torso + creamy chest/belly
      body.oval(palette.coat, [0, 1.12, 0], [0.52, 0.54, 1.14]);
      body.oval(palette.belly, [0, 0.98, 0.52], [0.4, 0.38, 0.62]);
      body.oval(palette.coat, [0, 1.49, 0.82], [0.39, 0.58, 0.39], 0.6);
      // Distinct back & flank stripes
      for (const sz of [-0.52, -0.05, 0.42]) {
        body.oval(palette.stripe, [0, 1.38, sz], [0.53, 0.24, 0.16]);
      }
      // Round head + muzzle + pink nose + dark eyes + pointed triangular cat ears
      body.oval(palette.coat, [0, 1.82, 1.08], [0.52, 0.46, 0.5]);
      body.oval(palette.stripe, [0, 2.16, 1.06], [0.16, 0.14, 0.24]);
      body.oval(palette.belly, [0, 1.66, 1.5], [0.3, 0.22, 0.2]);
      body.oval(palette.nose, [0, 1.72, 1.68], [0.1, 0.08, 0.08]);
      for (const s of [-1, 1]) {
        body.oval(ink, [s * 0.23, 1.88, 1.48], [0.09, 0.1, 0.08]);
        body.oval(cream, [s * 0.24, 1.92, 1.55], [0.028, 0.03, 0.02]);
        for (const dy of [-0.045, 0.045]) body.rod(cream, [s * 0.17, 1.67, 1.64], [s * 0.64, 1.67 + dy, 1.6], 0.015, 0.007);
        body.add(new THREE.ConeGeometry(0.24, 0.58, 4).rotateZ(-s * 0.22), palette.coat, s * 0.32, 2.32, 1.04);
        body.add(new THREE.ConeGeometry(0.13, 0.36, 4).rotateZ(-s * 0.22), palette.innerEar, s * 0.31, 2.28, 1.14);
      }
      const bodyMesh = attach(root, body);

      // Perky curved upright cat tail with stripe accent
      const tailPart = new Part();
      tailPart.rod(palette.coat, [0, 0, 0], [0, 0.92, -0.44], 0.15, 0.12);
      tailPart.rod(palette.stripe, [0, 0.92, -0.44], [0, 1.52, -0.18], 0.12, 0.09);
      tailPart.oval(palette.stripe, [0, 0.92, -0.44], [0.13, 0.13, 0.13]);
      tailPart.oval(palette.stripe, [0, 1.52, -0.18], [0.095, 0.1, 0.1]);
      const tail = attach(root, tailPart, 0, 1.32, -1.0);

      // Four nimble legs with cream paws
      const legs: Array<{ mesh: THREE.Mesh; phase: number; isFront: boolean }> = [];
      for (const s of [-1, 1]) {
        for (const end of [-1, 1]) {
          const leg = new Part();
          leg.rod(palette.coat, [0, 0, 0], [0, -0.88, 0], 0.15, 0.12);
          leg.oval(palette.belly, [0, -0.9, 0.08], [0.16, 0.11, 0.2]);
          const mesh = attach(root, leg, s * 0.31, 0.94, end * 0.68);
          legs.push({ mesh, phase: s * end > 0 ? 0 : Math.PI, isFront: end > 0 });
        }
      }

      return (t: number, hop: number) => {
        bodyMesh.position.y = 0.09 * Math.abs(Math.sin(t * 9 + phaseOffset));
        tail.rotation.z = 0.42 * Math.sin(t * 7.5 + phaseOffset);
        tail.rotation.x = 0.15 * Math.sin(t * 4.2 + phaseOffset);
        for (const leg of legs) {
          // When hopping toward a low butterfly, reach front paws playfully up!
          leg.mesh.rotation.x = leg.isFront && hop > 0.25 ? -0.95 * hop : 0.62 * Math.sin(t * 9 + leg.phase + phaseOffset);
        }
      };
    }

    function butterfly(root: THREE.Group, wingColor: string, accentColor: string): (t: number) => void {
      const body = new Part();
      body.rod('#26201e', [0, 0, -0.34], [0, 0, 0.34], 0.06, 0.05);
      const bodyMesh = attach(root, body);
      bodyMesh.castShadow = false;

      const wingMeshes: THREE.Mesh[] = [];
      for (const s of [-1, 1]) {
        const wing = new Part();
        wing.oval(wingColor, [s * 0.52, 0.04, 0.16], [0.56, 0.06, 0.38], 0.08);
        wing.oval(accentColor, [s * 0.4, 0.03, -0.26], [0.42, 0.06, 0.29], -0.06);
        wing.oval(ink, [s * 0.76, 0.082, 0.23], [0.16, 0.038, 0.14]);
        wing.oval(accentColor, [s * 0.76, 0.11, 0.23], [0.085, 0.025, 0.08]);
        const mesh = attach(root, wing, s * 0.05, 0, 0);
        mesh.castShadow = false;
        wingMeshes.push(mesh);
      }

      return (t: number) => {
        const flap = 0.72 * Math.sin(t * 24);
        wingMeshes[0].rotation.z = -flap;
        wingMeshes[1].rotation.z = flap;
      };
    }

    const catShadowDisc = new THREE.CircleGeometry(1, 12).rotateX(-Math.PI / 2).scale(0.88, 1, 1.48);
    const catYardConfigs: Array<{
      name: string;
      palette: CatPalette;
      wingColor: string;
      accentColor: string;
      cx: number;
      cz: number;
      rx: number;
      rz: number;
      speed: number;
      phase: number;
    }> = [
      {
        name: 'Orange cat',
        palette: { coat: '#ee862b', belly: '#fff0d4', stripe: '#c85a16', nose: '#eb8d99', innerEar: '#f7b6b2' },
        wingColor: '#ffb72b',
        accentColor: '#ffe98a',
        cx: 780.2,
        cz: -242.4,
        rx: 2.9,
        rz: 2.5,
        speed: 0.72,
        phase: 0.3,
      },
      {
        name: 'Tabby cat',
        palette: { coat: '#9c8f80', belly: '#f0e9dc', stripe: '#433932', nose: '#dd8a92', innerEar: '#e8b4b4' },
        wingColor: '#48c3f7',
        accentColor: '#fff6d1',
        cx: 788.6,
        cz: -245.4,
        rx: 2.8,
        rz: 2.4,
        speed: 0.84,
        phase: 2.4,
      },
    ];

    for (let i = 0; i < catYardConfigs.length; i++) {
      const cfg = catYardConfigs[i];
      const butterflyPath = (t: number): [number, number, number] => {
        const a = cfg.phase + t * cfg.speed;
        const x = cfg.cx + cfg.rx * Math.sin(a) + 0.65 * Math.cos(a * 2.1);
        const z = cfg.cz + cfg.rz * Math.sin(a * 2) * 0.58 + 0.5 * Math.cos(a);
        // Swoop gracefully between 1.9 and 4.3 units above ground
        const alt = 3.05 + 1.15 * Math.sin(t * 2.1 + cfg.phase * 1.7);
        return [x, z, alt];
      };

      let animateButterfly: ((t: number) => void) | null = null;
      const bfRoot = actor('Butterfly', (t) => {
        const [bx, bz, alt] = butterflyPath(t);
        const [nx, nz] = butterflyPath(t + 0.08);
        bfRoot.position.set(bx, sampler.getHeight(bx, bz) + alt, bz);
        bfRoot.rotation.set(0.14 * Math.sin(t * 4.5 + i), Math.atan2(nx - bx, nz - bz), 0, 'YXZ');
        animateButterfly?.(t + i * 1.3);
      });
      animateButterfly = butterfly(bfRoot, cfg.wingColor, cfg.accentColor);

      let animateCat: ((t: number, hop: number) => void) | null = null;
      const catModel = new THREE.Group();
      const catRoot = actor(cfg.name, (t) => {
        const [cx, cz] = butterflyPath(t - 0.58);
        const [tx, tz, bAlt] = butterflyPath(t);
        // Playful little pounce-hop when the butterfly swoops low!
        const hop = THREE.MathUtils.smoothstep(2.55 - bAlt, 0, 0.72);
        const hopLift = hop * 0.85 * Math.abs(Math.sin(t * 6.5 + i));
        catRoot.position.set(cx, sampler.getHeight(cx, cz), cz);
        catRoot.rotation.y = Math.atan2(tx - cx, tz - cz);
        catModel.position.y = hopLift;
        catModel.rotation.x = -hop * 0.28;
        animateCat?.(t, hop);
      });
      catRoot.add(catModel);
      animateCat = yardCat(catModel, cfg.palette, i * 2.1);
      const catShadow = new THREE.Mesh(catShadowDisc, shadowMaterial);
      catShadow.position.y = 0.16;
      catRoot.add(catShadow);
    }

    // Open meadow just southwest of the Vindicator boardwalk fork.
    // Match the meadow pad's lift above the terrain in buildLandmarks.
    const meadowY = sampler.getHeight(-816, -890) + 0.42;
    const volunteer = actor('Meadow volunteer', (t) => {
      volunteer.position.set(-816, meadowY, -890);
      work(t);
    });
    const worker = new THREE.Group();
    worker.rotation.y = 2.55;
    worker.scale.setScalar(1.4);
    volunteer.add(worker);
    const work = meadowVolunteer(worker, attach);
    const shade = new THREE.Mesh(shadowDisc, shadowMaterial);
    shade.position.set(0, 0.08, 0.32);
    shade.scale.set(0.71, 1, 0.45);
    worker.add(shade);
    const pailShade = shade.clone();
    pailShade.position.set(3.15, 0.08, 0.48);
    pailShade.scale.set(0.43, 1, 0.23);
    worker.add(pailShade);

    // Field-side shoulder of High Arches. Each pair breaks and rakes the soil
    // toward the seeder, with the trail center left open for passing visitors.
    const crew: [CrewJob, number, number, number][] = [
      ['pick-mattock', -751, -665, -1.01],
      ['rake', -749, -654, -1.18],
      ['seed', -747, -643, -1.34],
      ['rake', -745, -631, -1.52],
      ['pick-mattock', -741, -620, -1.65],
    ];
    crew.forEach(([job, x, z, yaw], i) => {
      const y = sampler.getHeight(x, z);
      const root = actor('High Arches ' + job, (t) => {
        root.position.set(x, y, z);
        animate(t);
      });
      root.rotation.y = yaw;
      const ground = sampler.getHeight(x + 4 * Math.sin(yaw), z + 4 * Math.cos(yaw)) - y;
      const animate = trailWorker(root, attach, job, i, ground);
      // Small clods and exposed soil along the disturbed trail edge.
      const soil = new Part();
      for (let j = 0; j < 13; j++) {
        const dx = ((j % 5) - 2) * 0.86 + 0.24 * Math.sin(j);
        const dz = 3.85 + 0.79 * Math.cos(4 * j);
        const h = sampler.getHeight(x + dx * Math.cos(yaw) + dz * Math.sin(yaw), z - dx * Math.sin(yaw) + dz * Math.cos(yaw)) - y;
        soil.add(new THREE.IcosahedronGeometry(1).scale(1.4, 0.1, 0.88).rotateY(j), j % 2 ? '#b68a53' : '#bf935f', dx, h, dz);
        if (job === 'pick-mattock') soil.add(new THREE.OctahedronGeometry(1).scale(0.18 + (j % 3) * 0.14, 0.16, 0.28).rotateY(j), '#99693d', dx, h + 0.08, dz);
      }
      attach(root, soil);
      const shade = new THREE.Mesh(shadowDisc, shadowMaterial);
      shade.scale.set(0.78, 1, 0.33);
      shade.position.y = 0.11;
      root.add(shade);
    });

    if (lastProgress >= 0) {
      updateBuild(lastProgress);
    }
  }

  if (!deferWildlife) {
    hydrateWildlife();
  }

  function updateBuild(progress: number): void {
    if (progress >= 0.59 && !wildlifeReady) {
      hydrateWildlife();
    }
    lastProgress = progress;
    for (const a of actors) {
      if (a.landed && progress >= a.start + a.duration) continue;
      const state = computeDropState(progress, a.start, a.duration, a.height);
      a.root.visible = state.visible;
      a.landed = state.landed;
      a.time = 0;
      if (!state.visible) continue;
      const descent = 1 - THREE.MathUtils.smoothstep(progress, a.start, a.start + a.duration);
      a.move(a.flying ? -8 * descent : 0);
      a.root.scale.setScalar(state.scale);
      a.root.position.y += a.flying ? a.height * descent : state.yOffset;
    }
  }
  updateBuild(0);

  return {
    group,
    hydrateWildlife,
    updateBuild,
    updateLive(dt) {
      if (!group.visible) return;
      for (const a of actors) {
        if (!a.landed) continue;
        a.time += dt;
        a.move(a.time);
      }
    },
    setWireframeOnly(only) {
      group.visible = !only;
    },
  };
}
