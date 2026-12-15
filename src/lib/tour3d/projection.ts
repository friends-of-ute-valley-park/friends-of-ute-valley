import type { DropState, ElevationData, ElevationGrid, LandcoverData, LandcoverSample, OsmFeaturesData, TerrainSampler, WorldPoint2D } from './types';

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

export function createTerrainSampler(elevation: ElevationData, landcover: LandcoverData, osm: OsmFeaturesData): TerrainSampler {
  const metersPerDegLon = 111319.49 * Math.cos((elevation.originLat * Math.PI) / 180);
  const inner = elevation.inner;
  const outer = elevation.outer;
  const innerHalfW = inner.widthM / 2;
  const innerHalfD = inner.depthM / 2;
  const baseElevation = elevation.baseElevation;
  const lumaCols = landcover.cols >> 1;

  const validPolys: WorldPoint2D[][] = [];
  for (const poly of osm.parkPolygons) {
    if (poly.length >= 4) validPolys.push(poly);
  }
  validPolys.sort((a, b) => polygonArea(b) - polygonArea(a));
  const primaryOutline: WorldPoint2D[] = validPolys[0] ?? [
    [-1450, -1450],
    [-550, -1100],
    [250, -450],
    [1550, 150],
    [1650, 750],
    [550, 720],
    [-850, 780],
    [-1350, 450],
  ];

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

  function sampleLandcover(x: number, z: number): LandcoverSample {
    const minX = landcover.centerX - landcover.widthM / 2;
    const minZ = landcover.centerZ - landcover.depthM / 2;
    const u = (x - minX) / landcover.widthM;
    const v = (z - minZ) / landcover.depthM;
    if (u < 0 || u > 1 || v < 0 || v > 1) {
      return { isTurf: false, luma: 0.56, canopy: 0.15, scrub: 0.2, rock: 0.1 };
    }
    const c = Math.max(0, Math.min(landcover.cols - 1, Math.floor(u * landcover.cols)));
    const r = Math.max(0, Math.min(landcover.rows - 1, Math.floor(v * landcover.rows)));
    const idx = r * landcover.cols + c;
    const lumaIdx = (r >> 1) * lumaCols + (c >> 1);
    return {
      isTurf: (landcover.turfBits[idx >> 3] & (1 << (idx & 7))) !== 0,
      luma: landcover.lumaHalf[lumaIdx] / 15,
      canopy: landcover.canopy[idx] / 100,
      scrub: landcover.scrub[idx] / 100,
      rock: landcover.rock[idx] / 100,
    };
  }

  function isInsidePark(x: number, z: number): boolean {
    for (const poly of validPolys) {
      if (pointInPolygon(x, z, poly)) return true;
    }
    if (validPolys.length === 0) return pointInPolygon(x, z, primaryOutline);
    return false;
  }

  function getParkOutline(): WorldPoint2D[] {
    return primaryOutline;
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

export function computeDropState(buildProgress: number, startAt: number, duration: number, dropHeight = 140): DropState {
  if (buildProgress <= startAt) {
    return { visible: false, yOffset: dropHeight, scale: 0.001, landed: false };
  }
  const t = Math.min(1, (buildProgress - startAt) / Math.max(0.001, duration));
  if (t >= 1) {
    return { visible: true, yOffset: 0, scale: 1, landed: true };
  }
  const fallSplit = 0.74;
  if (t < fallSplit) {
    const f = t / fallSplit;
    const yOffset = dropHeight * (1 - f * f);
    const scale = 0.35 + 0.65 * Math.min(1, f * 1.45);
    return { visible: true, yOffset, scale, landed: false };
  }
  const b = (t - fallSplit) / (1 - fallSplit);
  const bounce = Math.sin(b * Math.PI) * (1 - b) * (dropHeight * 0.065);
  const squash = 1 + Math.sin(b * Math.PI) * 0.09 * (1 - b);
  return { visible: true, yOffset: bounce, scale: squash, landed: false };
}
