import type { DropState, ElevationData, ElevationGrid, ElevationSampler, LandcoverData, LandcoverSample, OsmFeaturesData, TerrainSampler, WorldPoint2D } from './types';

export const DropPhase = {
  Hidden: 0,
  Dropping: 1,
  Landed: 2,
} as const;

export const ELEV_EXAG_INNER = 1.28;
export const ELEV_EXAG_OUTER = 1.18;

const METERS_PER_DEG_LAT = 111132.92;

function sampleGridBilinear(grid: ElevationGrid, x: number, z: number): number {
  const minX = grid.centerX - grid.widthM / 2;
  const minZ = grid.centerZ - grid.depthM / 2;
  const u = ((x - minX) / grid.widthM) * (grid.cols - 1);
  const v = ((z - minZ) / grid.depthM) * (grid.rows - 1);

  const c0 = Math.max(0, Math.min(grid.cols - 2, Math.floor(u)));
  const r0 = Math.max(0, Math.min(grid.rows - 2, Math.floor(v)));
  const fx = Math.max(0, Math.min(1, u - c0));
  const fz = Math.max(0, Math.min(1, v - r0));

  const h00 = grid.heights[r0 * grid.cols + c0];
  const h10 = grid.heights[r0 * grid.cols + c0 + 1];
  const h01 = grid.heights[(r0 + 1) * grid.cols + c0];
  const h11 = grid.heights[(r0 + 1) * grid.cols + c0 + 1];

  const hx0 = h00 + (h10 - h00) * fx;
  const hx1 = h01 + (h11 - h01) * fx;
  return hx0 + (hx1 - hx0) * fz;
}

export function pointInPolygon(x: number, z: number, polygon: WorldPoint2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const zi = polygon[i][1];
    const xj = polygon[j][0];
    const zj = polygon[j][1];
    const intersects = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function polygonArea(poly: WorldPoint2D[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }
  return Math.abs(a) * 0.5;
}

interface PolyBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  padMinZ: number;
  invBandH: number;
  bandCount: number;
  ex0: Float64Array;
  ez0: Float64Array;
  ex1: Float64Array;
  ez1: Float64Array;
  bandStart: Int32Array;
  bandEdges: Int32Array;
}

const DEFAULT_OUTLINE: WorldPoint2D[] = [
  [-1450, -1450],
  [-550, -1100],
  [250, -450],
  [1550, 150],
  [1650, 750],
  [550, 720],
  [-850, 780],
  [-1350, 450],
];

function computePolyBounds(poly: WorldPoint2D[]): PolyBounds {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0];
    const z = poly[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const bandCount = 64;
  const padMinZ = minZ - 1e-4;
  const padSpan = Math.max(1e-3, maxZ + 1e-4 - padMinZ);
  const invBandH = bandCount / padSpan;

  let edgeCount = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (poly[i][1] !== poly[j][1]) edgeCount++;
  }

  const ex0 = new Float64Array(edgeCount);
  const ez0 = new Float64Array(edgeCount);
  const ex1 = new Float64Array(edgeCount);
  const ez1 = new Float64Array(edgeCount);
  const counts = new Int32Array(bandCount);

  let e = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const zi = poly[i][1];
    const xj = poly[j][0];
    const zj = poly[j][1];
    if (zi === zj) continue;
    ex0[e] = xi;
    ez0[e] = zi;
    ex1[e] = xj;
    ez1[e] = zj;
    const eMinZ = zi < zj ? zi : zj;
    const eMaxZ = zi > zj ? zi : zj;
    const b0 = Math.max(0, Math.min(bandCount - 1, Math.floor((eMinZ - padMinZ) * invBandH)));
    const b1 = Math.max(0, Math.min(bandCount - 1, Math.floor((eMaxZ - padMinZ) * invBandH)));
    for (let b = b0; b <= b1; b++) counts[b]++;
    e++;
  }

  const bandStart = new Int32Array(bandCount + 1);
  let totalRefs = 0;
  for (let b = 0; b < bandCount; b++) {
    bandStart[b] = totalRefs;
    totalRefs += counts[b];
  }
  bandStart[bandCount] = totalRefs;

  const cursor = bandStart.slice(0, bandCount);
  const bandEdges = new Int32Array(totalRefs);
  for (let idx = 0; idx < edgeCount; idx++) {
    const zi = ez0[idx];
    const zj = ez1[idx];
    const eMinZ = zi < zj ? zi : zj;
    const eMaxZ = zi > zj ? zi : zj;
    const b0 = Math.max(0, Math.min(bandCount - 1, Math.floor((eMinZ - padMinZ) * invBandH)));
    const b1 = Math.max(0, Math.min(bandCount - 1, Math.floor((eMaxZ - padMinZ) * invBandH)));
    for (let b = b0; b <= b1; b++) {
      bandEdges[cursor[b]++] = idx;
    }
  }

  return { minX, maxX, minZ, maxZ, padMinZ, invBandH, bandCount, ex0, ez0, ex1, ez1, bandStart, bandEdges };
}

export function createElevationSampler(elevation: ElevationData): ElevationSampler {
  const metersPerDegLon = 111319.49 * Math.cos((elevation.originLat * Math.PI) / 180);
  const inner = elevation.inner;
  const outer = elevation.outer;
  const innerHalfW = inner.widthM / 2;
  const innerHalfD = inner.depthM / 2;
  const baseElevation = elevation.baseElevation;

  function latLonToWorld(lat: number, lon: number): WorldPoint2D {
    return [(lon - elevation.originLon) * metersPerDegLon, (elevation.originLat - lat) * METERS_PER_DEG_LAT];
  }

  function getRawElevation(x: number, z: number): number {
    const dx = Math.abs(x - inner.centerX);
    const dz = Math.abs(z - inner.centerZ);
    const margin = 220;
    if (dx <= innerHalfW - margin && dz <= innerHalfD - margin) {
      return sampleGridBilinear(inner, x, z);
    }
    if (dx >= innerHalfW || dz >= innerHalfD) {
      return sampleGridBilinear(outer, x, z);
    }
    const tx = Math.max(0, Math.min(1, (dx - (innerHalfW - margin)) / margin));
    const tz = Math.max(0, Math.min(1, (dz - (innerHalfD - margin)) / margin));
    const t = Math.max(tx, tz);
    const smoothT = t * t * (3 - 2 * t);
    const hi = sampleGridBilinear(inner, x, z);
    const ho = sampleGridBilinear(outer, x, z);
    return hi + (ho - hi) * smoothT;
  }

  function getHeight(x: number, z: number): number {
    const raw = getRawElevation(x, z);
    const rel = raw - baseElevation;
    const dx = Math.abs(x - inner.centerX);
    const dz = Math.abs(z - inner.centerZ);
    const distNorm = Math.min(1, Math.max(dx / innerHalfW, dz / innerHalfD));
    const exag = ELEV_EXAG_INNER + (ELEV_EXAG_OUTER - ELEV_EXAG_INNER) * Math.max(0, Math.min(1, (distNorm - 0.85) / 0.5));
    return rel * exag;
  }

  function getSlope(x: number, z: number): number {
    const eps = 24;
    const hx1 = getRawElevation(x + eps, z);
    const hx0 = getRawElevation(x - eps, z);
    const hz1 = getRawElevation(x, z + eps);
    const hz0 = getRawElevation(x, z - eps);
    const gx = (hx1 - hx0) / (2 * eps);
    const gz = (hz1 - hz0) / (2 * eps);
    return Math.hypot(gx, gz);
  }

  function getNormal(x: number, z: number): [number, number, number] {
    const eps = 18;
    const hx1 = getHeight(x + eps, z);
    const hx0 = getHeight(x - eps, z);
    const hz1 = getHeight(x, z + eps);
    const hz0 = getHeight(x, z - eps);
    const nx = -(hx1 - hx0) / (2 * eps);
    const nz = -(hz1 - hz0) / (2 * eps);
    const ny = 1;
    const len = Math.hypot(nx, ny, nz);
    return [nx / len, ny / len, nz / len];
  }

  return {
    baseElevation,
    innerHalfW,
    innerHalfD,
    latLonToWorld,
    getRawElevation,
    getHeight,
    getSlope,
    getNormal,
  };
}

export function createTerrainSampler(elevation: ElevationData, landcover: LandcoverData, osm: OsmFeaturesData): TerrainSampler {
  const elevSampler = createElevationSampler(elevation);
  const lumaCols = landcover.cols >> 1;

  const validPolys: WorldPoint2D[][] = [];
  for (const poly of osm.parkPolygons) {
    if (poly.length >= 4) validPolys.push(poly);
  }
  validPolys.sort((a, b) => polygonArea(b) - polygonArea(a));
  const primaryOutline: WorldPoint2D[] = validPolys[0] ?? DEFAULT_OUTLINE;
  const polyBounds: PolyBounds[] = (validPolys.length > 0 ? validPolys : [primaryOutline]).map(computePolyBounds);

  function sampleLandcover(x: number, z: number, out?: LandcoverSample): LandcoverSample {
    const target = out ?? { isTurf: false, luma: 0.56, canopy: 0.15, scrub: 0.2, rock: 0.1 };
    const minX = landcover.centerX - landcover.widthM / 2;
    const minZ = landcover.centerZ - landcover.depthM / 2;
    const u = (x - minX) / landcover.widthM;
    const v = (z - minZ) / landcover.depthM;
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      target.isTurf = false;
      target.luma = 0.56;
      target.canopy = 0.15;
      target.scrub = 0.2;
      target.rock = 0.1;
      return target;
    }
    const c = Math.max(0, Math.min(landcover.cols - 1, Math.floor(u * landcover.cols)));
    const r = Math.max(0, Math.min(landcover.rows - 1, Math.floor(v * landcover.rows)));
    const idx = r * landcover.cols + c;
    const lumaIdx = (r >> 1) * lumaCols + (c >> 1);
    target.isTurf = (landcover.turfBits[idx >> 3] & (1 << (idx & 7))) !== 0;
    target.luma = landcover.lumaHalf[lumaIdx] / 15;
    target.canopy = landcover.canopy[idx] / 100;
    target.scrub = landcover.scrub[idx] / 100;
    target.rock = landcover.rock[idx] / 100;
    return target;
  }

  function isInsidePark(x: number, z: number): boolean {
    for (let i = 0; i < polyBounds.length; i++) {
      const b = polyBounds[i];
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
        const band = Math.max(0, Math.min(b.bandCount - 1, Math.floor((z - b.padMinZ) * b.invBandH)));
        const start = b.bandStart[band];
        const end = b.bandStart[band + 1];
        let inside = false;
        for (let k = start; k < end; k++) {
          const e = b.bandEdges[k];
          const xi = b.ex0[e];
          const zi = b.ez0[e];
          const xj = b.ex1[e];
          const zj = b.ez1[e];
          if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi) {
            inside = !inside;
          }
        }
        if (inside) return true;
      }
    }
    return false;
  }

  function getParkOutline(): WorldPoint2D[] {
    return primaryOutline;
  }

  return {
    ...elevSampler,
    sampleLandcover,
    isInsidePark,
    getParkOutline,
  };
}

export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeDropStateInto(buildProgress: number, startAt: number, duration: number, dropHeight: number, out: DropState): DropState {
  if (buildProgress <= startAt) {
    out.visible = false;
    out.yOffset = dropHeight;
    out.scale = 0.001;
    out.landed = false;
    return out;
  }
  const t = Math.min(1, (buildProgress - startAt) / Math.max(0.001, duration));
  if (t >= 1) {
    out.visible = true;
    out.yOffset = 0;
    out.scale = 1;
    out.landed = true;
    return out;
  }
  const fallSplit = 0.74;
  if (t < fallSplit) {
    const f = t / fallSplit;
    out.visible = true;
    out.yOffset = dropHeight * (1 - f * f);
    out.scale = 0.35 + 0.65 * Math.min(1, f * 1.45);
    out.landed = false;
    return out;
  }
  const b = (t - fallSplit) / (1 - fallSplit);
  out.visible = true;
  out.yOffset = Math.sin(b * Math.PI) * (1 - b) * (dropHeight * 0.065);
  out.scale = 1 + Math.sin(b * Math.PI) * 0.09 * (1 - b);
  out.landed = false;
  return out;
}

export function computeDropState(buildProgress: number, startAt: number, duration: number, dropHeight = 140): DropState {
  return computeDropStateInto(buildProgress, startAt, duration, dropHeight, { visible: false, yOffset: dropHeight, scale: 0.001, landed: false });
}
