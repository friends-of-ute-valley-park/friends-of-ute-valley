import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib';

const ROOT = process.cwd();
const SRC_DATA_DIR = path.resolve(ROOT, process.argv[2] ?? 'data-raw/tour3d');
const TRAILS_GEOJSON_PATH = path.join(ROOT, 'public/data/ute-valley-trails.geojson');
const OUT_BIN_PATH = path.join(ROOT, 'public/data/tour3d-world.bin');
const OUT_ELEV_GZ_PATH = path.join(ROOT, 'public/data/tour3d-elev.bin.gz');
const OUT_REST_GZ_PATH = path.join(ROOT, 'public/data/tour3d-world-rest.bin.gz');

function findElevationEndOffset(buffer) {
  const dv = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let off = 28; // header: UVP3 (4) + version (2) + flags (2) + originLat (8) + originLon (8) + baseElevation (4)
  for (let i = 0; i < 2; i++) {
    const cols = dv.getUint16(off + 16, true);
    const rows = dv.getUint16(off + 18, true);
    off += 28 + cols * rows * 2;
  }
  return off;
}

async function writeSplitGzippedWorld(buffer) {
  const splitOff = findElevationEndOffset(buffer);
  const elevGz = gzipSync(buffer.subarray(0, splitOff), { level: 9 });
  const restGz = gzipSync(buffer.subarray(splitOff), { level: 9 });
  await Promise.all([writeFile(OUT_ELEV_GZ_PATH, elevGz), writeFile(OUT_REST_GZ_PATH, restGz)]);
  console.log(
    `Split gz: ${path.relative(ROOT, OUT_ELEV_GZ_PATH)} (${(elevGz.byteLength / 1024).toFixed(1)} KB) + ${path.relative(ROOT, OUT_REST_GZ_PATH)} (${(restGz.byteLength / 1024).toFixed(1)} KB)`,
  );
}

const METERS_PER_DEG_LAT = 111132.92;
const ROAD_KIND_LIST = ['residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway', 'other'];
const SPORT_LIST = ['other', 'running', 'american_football', 'tennis', 'baseball'];
const LOCAL_ROAD_RE = /Vindicator Drive|Centennial Boulevard|Rockrimmon Boulevard/;

// Mirrors Three.js Color.getHSL so isTurf and aerial luma match terrain.ts accurately.
function rgbToHsl(r255, g255, b255) {
  const r = r255 / 255;
  const g = g255 / 255;
  const b = b255 / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (min + max) * 0.5;
  let h = 0;
  let s = 0;
  if (min !== max) {
    const d = max - min;
    s = l <= 0.5 ? d / (max + min) : d / (2 - max - min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return { h, s, l };
}

function pointInPolygon(x, z, polygon) {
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

class BinaryWriter {
  constructor() {
    this.chunks = [];
    this.byteLength = 0;
  }
  pushBuffer(buf) {
    this.chunks.push(buf);
    this.byteLength += buf.byteLength;
  }
  u8(v) {
    const b = Buffer.allocUnsafe(1);
    b.writeUInt8(v & 0xff, 0);
    this.pushBuffer(b);
  }
  u16(v) {
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16LE(v, 0);
    this.pushBuffer(b);
  }
  u32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeUInt32LE(v, 0);
    this.pushBuffer(b);
  }
  f32(v) {
    const b = Buffer.allocUnsafe(4);
    b.writeFloatLE(v, 0);
    this.pushBuffer(b);
  }
  f64(v) {
    const b = Buffer.allocUnsafe(8);
    b.writeDoubleLE(v, 0);
    this.pushBuffer(b);
  }
  writeElevationGrid(grid) {
    this.f32(grid.centerX);
    this.f32(grid.centerZ);
    this.f32(grid.widthM);
    this.f32(grid.depthM);
    this.u16(grid.cols);
    this.u16(grid.rows);
    this.f32(grid.minElevation);
    this.f32(grid.maxElevation);

    const n = grid.heights.length;
    const lo = Buffer.allocUnsafe(n);
    const hi = Buffer.allocUnsafe(n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
      const q = Math.round((grid.heights[i] - grid.minElevation) * 10);
      const d = (q - prev) & 0xffff;
      prev = q;
      lo[i] = d & 0xff;
      hi[i] = (d >> 8) & 0xff;
    }
    this.pushBuffer(lo);
    this.pushBuffer(hi);
  }
  writePolygon(points, scale = 10) {
    this.u16(points.length);
    const buf = Buffer.allocUnsafe(points.length * 4);
    for (let i = 0; i < points.length; i++) {
      const qx = Math.round(points[i][0] * scale);
      const qz = Math.round(points[i][1] * scale);
      if (qx < -32768 || qx > 32767 || qz < -32768 || qz > 32767) {
        throw new Error(`Polygon coord out of Int16 range: (${qx}, ${qz})`);
      }
      buf.writeInt16LE(qx, i * 4);
      buf.writeInt16LE(qz, i * 4 + 2);
    }
    this.pushBuffer(buf);
  }
  concat() {
    return Buffer.concat(this.chunks, this.byteLength);
  }
}

function buildRoadAndTrailClearance(roads, trailsGeo, originLat, originLon) {
  const metersPerDegLon = 111319.49 * Math.cos((originLat * Math.PI) / 180);
  const blocked = new Set();
  const mark = (x, z, r) => {
    const minU = Math.ceil((x - r) / 4);
    const maxU = Math.floor((x + r) / 4);
    const minV = Math.ceil((z - r) / 4);
    const maxV = Math.floor((z + r) / 4);
    for (let u = minU; u <= maxU; u++) {
      for (let v = minV; v <= maxV; v++) {
        if (Math.hypot(u * 4 - x, v * 4 - z) <= r) {
          blocked.add((u + 2048) * 4096 + (v + 2048));
        }
      }
    }
  };

  for (const { kind, points } of roads) {
    if (kind === 'path' || points.length < 2) continue;
    const major = kind === 'motorway' || kind === 'trunk' || kind === 'primary' || kind === 'secondary';
    const width = major ? 15 : kind === 'tertiary' ? 11 : 8;
    const tightR = width / 2 + 2.5;
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1];
      const [bx, bz] = points[i];
      const span = Math.hypot(bx - ax, bz - az);
      if (span < 1e-4) continue;
      for (let t = 0; t <= span; t += 4) {
        const f = t / span;
        mark(ax + (bx - ax) * f, az + (bz - az) * f, tightR);
      }
    }
  }

  for (const feat of trailsGeo.features) {
    if (feat.geometry.type !== 'LineString') continue;
    const coords = feat.geometry.coordinates;
    for (let i = 1; i < coords.length; i++) {
      const [lonA, latA] = coords[i - 1];
      const [lonB, latB] = coords[i];
      const ax = (lonA - originLon) * metersPerDegLon;
      const az = (originLat - latA) * METERS_PER_DEG_LAT;
      const bx = (lonB - originLon) * metersPerDegLon;
      const bz = (originLat - latB) * METERS_PER_DEG_LAT;
      const span = Math.hypot(bx - ax, bz - az);
      if (span < 1e-4) continue;
      for (let t = 0; t <= span; t += 4) {
        const f = t / span;
        mark(ax + (bx - ax) * f, az + (bz - az) * f, 11);
      }
    }
  }

  return blocked;
}

function buildStaticAvoidBoxes() {
  return [
    { minX: -665, maxX: -157, minZ: -805, maxZ: -510 },
    { minX: -844, maxX: -802, minZ: -965, maxZ: -925 },
    { minX: 985, maxX: 1029, minZ: 169, maxZ: 213 },
    { minX: 905, maxX: 972, minZ: 188, maxZ: 236 },
    { minX: -183, maxX: -158, minZ: 582, maxZ: 646 },
    { minX: -112, maxX: 88, minZ: -338, maxZ: -238 },
    { minX: 99, maxX: 149, minZ: -112, maxZ: -90 },
    { minX: -120, maxX: 112, minZ: -492, maxZ: -318 },
    { minX: -140, maxX: 90, minZ: -245, maxZ: -90 },
    { minX: 765, maxX: 965, minZ: -95, maxZ: 105 },
    { minX: 910, maxX: 998, minZ: -78, maxZ: 106 },
    { minX: 782, maxX: 908, minZ: -116, maxZ: -52 },
    { minX: 775, maxX: 855, minZ: -70, maxZ: 105 },
    { minX: 195, maxX: 380, minZ: -860, maxZ: -750 },
    { minX: -802, maxX: -730, minZ: -908, maxZ: -848 },
    { minX: -334, maxX: -286, minZ: -123, maxZ: -75 },
    { minX: 1825, maxX: 1905, minZ: 910, maxZ: 980 },
  ];
}

function packWorld(elevation, landcover, osm, trailsGeo) {
  const w = new BinaryWriter();

  // Header (28 bytes)
  w.pushBuffer(Buffer.from('UVP3', 'ascii'));
  w.u16(2); // version 2: 160x160 luma4 + delta byte-split roads + serpentine pre-filtered houses
  w.u16(0);
  w.f64(elevation.originLat);
  w.f64(elevation.originLon);
  w.f32(elevation.baseElevation);

  // Elevation inner & outer
  w.writeElevationGrid(elevation.inner);
  w.writeElevationGrid(elevation.outer);

  // Landcover (exact 320x320 canopy/scrub/rock/turf + half-res 160x160 luma4 matching terrain facet spacing)
  w.f32(landcover.centerX);
  w.f32(landcover.centerZ);
  w.f32(landcover.widthM);
  w.f32(landcover.depthM);
  w.u16(landcover.cols);
  w.u16(landcover.rows);

  const cols = landcover.cols;
  const rows = landcover.rows;
  const cellCount = cols * rows;
  const canopy = Buffer.allocUnsafe(cellCount);
  const scrub = Buffer.allocUnsafe(cellCount);
  const rock = Buffer.allocUnsafe(cellCount);
  const turfBits = Buffer.alloc(Math.ceil(cellCount / 8));
  const lumaFull = new Float32Array(cellCount);

  for (let i = 0; i < cellCount; i++) {
    canopy[i] = landcover.canopy[i];
    scrub[i] = landcover.scrub[i];
    rock[i] = landcover.rock[i];
    const { h, s, l } = rgbToHsl(landcover.rgb[i * 3], landcover.rgb[i * 3 + 1], landcover.rgb[i * 3 + 2]);
    if (h > 0.16 && h < 0.44 && s > 0.14) {
      turfBits[i >> 3] |= 1 << (i & 7);
    }
    lumaFull[i] = l;
  }

  const lumaCols = cols >> 1;
  const lumaRows = rows >> 1;
  const lumaHalf = Buffer.allocUnsafe(lumaCols * lumaRows);
  for (let r = 0; r < lumaRows; r++) {
    for (let c = 0; c < lumaCols; c++) {
      const avg = (lumaFull[r * 2 * cols + c * 2] + lumaFull[r * 2 * cols + c * 2 + 1] + lumaFull[(r * 2 + 1) * cols + c * 2] + lumaFull[(r * 2 + 1) * cols + c * 2 + 1]) * 0.25;
      lumaHalf[r * lumaCols + c] = Math.max(0, Math.min(15, Math.round(avg * 15)));
    }
  }

  w.pushBuffer(canopy);
  w.pushBuffer(scrub);
  w.pushBuffer(rock);
  w.pushBuffer(turfBits);
  w.pushBuffer(lumaHalf);

  // Park polygons (length >= 4)
  const validParkPolys = (osm.parkPolygons || []).filter((p) => p.length >= 4);
  w.u16(validParkPolys.length);
  for (const poly of validParkPolys) {
    w.writePolygon(poly, 10);
  }

  // Kept parking lots: Tech Center + Rockrimmon Shopping anchor
  const keptLots = (osm.parkingLots || []).filter(({ points }) => {
    if (points.length < 3) return false;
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
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    return Math.hypot(cx - 1862, cz - 945) <= 95 || pointInPolygon(334, -810, points);
  });
  w.u16(keptLots.length);
  for (const lot of keptLots) {
    w.writePolygon(lot.points, 10);
  }

  // Kept sports fields: Eagleview campus box
  const keptFields = (osm.sportsFields || []).filter((f) => {
    if (!f.points || f.points.length < 3) return false;
    const [x, z] = f.points[0];
    return x > -665 && x < -150 && z > -805 && z < -510;
  });
  w.u16(keptFields.length);
  for (const field of keptFields) {
    const sportCode = Math.max(0, SPORT_LIST.indexOf(field.sport));
    w.u8(sportCode);
    w.writePolygon(field.points, 10);
  }

  // Kept roads: delta byte-split Int16 (0.25m precision, +-8191m range)
  const keptRoads = (osm.roads || []).filter((r) => r.kind !== 'path' && r.points.length >= 2 && r.points.some(([x, z]) => Math.abs(x) <= 2750 && Math.abs(z) <= 2750));
  w.u16(keptRoads.length);
  let totalRoadPts = 0;
  const roadFlags = Buffer.allocUnsafe(keptRoads.length);
  const roadCounts = Buffer.allocUnsafe(keptRoads.length * 2);
  for (let i = 0; i < keptRoads.length; i++) {
    const road = keptRoads[i];
    const kindIdx = ROAD_KIND_LIST.indexOf(road.kind);
    const kindCode = kindIdx >= 0 ? kindIdx : ROAD_KIND_LIST.length - 1;
    const isLocal = LOCAL_ROAD_RE.test(road.name || '') ? 8 : 0;
    roadFlags[i] = kindCode | isLocal;
    roadCounts.writeUInt16LE(road.points.length, i * 2);
    totalRoadPts += road.points.length;
  }
  w.u32(totalRoadPts);
  w.pushBuffer(roadFlags);
  w.pushBuffer(roadCounts);

  const roadDxLo = Buffer.allocUnsafe(totalRoadPts);
  const roadDxHi = Buffer.allocUnsafe(totalRoadPts);
  const roadDzLo = Buffer.allocUnsafe(totalRoadPts);
  const roadDzHi = Buffer.allocUnsafe(totalRoadPts);
  let rIdx = 0;
  for (const road of keptRoads) {
    let prevX = 0;
    let prevZ = 0;
    for (const [x, z] of road.points) {
      const qx = Math.round(x * 4);
      const qz = Math.round(z * 4);
      if (qx < -32768 || qx > 32767 || qz < -32768 || qz > 32767) {
        throw new Error(`Road coord out of Int16 range: (${qx}, ${qz})`);
      }
      const dx = (qx - prevX) & 0xffff;
      const dz = (qz - prevZ) & 0xffff;
      prevX = qx;
      prevZ = qz;
      roadDxLo[rIdx] = dx & 0xff;
      roadDxHi[rIdx] = (dx >> 8) & 0xff;
      roadDzLo[rIdx] = dz & 0xff;
      roadDzHi[rIdx] = (dz >> 8) & 0xff;
      rIdx++;
    }
  }
  w.pushBuffer(roadDxLo);
  w.pushBuffer(roadDxHi);
  w.pushBuffer(roadDzLo);
  w.pushBuffer(roadDzHi);

  // Pre-filter real FEMA houses against roads, trails, park boundary, and campus avoidBoxes
  const blockedCells = buildRoadAndTrailClearance(keptRoads, trailsGeo, elevation.originLat, elevation.originLon);
  const avoidBoxes = buildStaticAvoidBoxes();
  const keptHouses = [];
  for (const b of osm.buildings || []) {
    const x = b.cx;
    const z = b.cz;
    if (Math.abs(x) > 3200 || Math.abs(z) > 3200) continue;
    if (avoidBoxes.some((box) => x >= box.minX - 4 && x <= box.maxX + 4 && z >= box.minZ - 4 && z <= box.maxZ + 4)) {
      continue;
    }
    if (validParkPolys.some((poly) => pointInPolygon(x, z, poly))) continue;
    const key = (Math.round(x / 4) + 2048) * 4096 + (Math.round(z / 4) + 2048);
    if (blockedCells.has(key)) continue;
    keptHouses.push(b);
  }

  // Serpentine sort in 80m Z bands for maximal delta compression
  keptHouses.sort((a, b) => {
    const rowA = Math.floor(a.cz / 80);
    const rowB = Math.floor(b.cz / 80);
    if (rowA !== rowB) return rowA - rowB;
    return (rowA & 1) === 0 ? a.cx - b.cx : b.cx - a.cx;
  });

  const hCount = keptHouses.length;
  w.u16(hCount);
  const dxLo = Buffer.allocUnsafe(hCount);
  const dxHi = Buffer.allocUnsafe(hCount);
  const dzLo = Buffer.allocUnsafe(hCount);
  const dzHi = Buffer.allocUnsafe(hCount);
  const angles = Buffer.allocUnsafe(hCount);
  const flags = Buffer.allocUnsafe(hCount);

  let prevX = 0;
  let prevZ = 0;
  for (let i = 0; i < hCount; i++) {
    const b = keptHouses[i];
    const qx = Math.round(b.cx * 10);
    const qz = Math.round(b.cz * 10);
    if (qx < -32768 || qx > 32767 || qz < -32768 || qz > 32767) {
      throw new Error(`House coord out of Int16 range at ${i}: (${qx}, ${qz})`);
    }
    const dx = (qx - prevX) & 0xffff;
    const dz = (qz - prevZ) & 0xffff;
    prevX = qx;
    prevZ = qz;
    dxLo[i] = dx & 0xff;
    dxHi[i] = (dx >> 8) & 0xff;
    dzLo[i] = dz & 0xff;
    dzHi[i] = (dz >> 8) & 0xff;
    const normAngle = Math.atan2(Math.sin(b.angle), Math.cos(b.angle));
    angles.writeInt8(Math.max(-127, Math.min(127, Math.round((normAngle / Math.PI) * 127))), i);
    flags[i] = (b.kind === 'apartments' ? 1 : 0) | (b.levels > 1 ? 2 : 0);
  }
  w.pushBuffer(dxLo);
  w.pushBuffer(dxHi);
  w.pushBuffer(dzLo);
  w.pushBuffer(dzHi);
  w.pushBuffer(angles);
  w.pushBuffer(flags);

  return {
    buffer: w.concat(),
    stats: {
      parkPolys: validParkPolys.length,
      keptLots: keptLots.length,
      keptFields: keptFields.length,
      keptRoads: keptRoads.length,
      totalRoadPts,
      totalBuildings: (osm.buildings || []).length,
      keptHouses: hCount,
    },
  };
}

async function main() {
  if (process.argv.includes('--split-only')) {
    const buffer = await readFile(OUT_BIN_PATH);
    await writeSplitGzippedWorld(buffer);
    return;
  }
  const [elevRaw, lcRaw, osmRaw, trailsRaw] = await Promise.all([
    readFile(path.join(SRC_DATA_DIR, 'elevation.json'), 'utf8'),
    readFile(path.join(SRC_DATA_DIR, 'landcover.json'), 'utf8'),
    readFile(path.join(SRC_DATA_DIR, 'osm-features.json'), 'utf8'),
    readFile(TRAILS_GEOJSON_PATH, 'utf8'),
  ]);
  const elevation = JSON.parse(elevRaw);
  const landcover = JSON.parse(lcRaw);
  const osm = JSON.parse(osmRaw);
  const trailsGeo = JSON.parse(trailsRaw);

  const { buffer, stats } = packWorld(elevation, landcover, osm, trailsGeo);
  await writeFile(OUT_BIN_PATH, buffer);
  await writeSplitGzippedWorld(buffer);

  const rawKB = buffer.byteLength / 1024;
  const gzKB = gzipSync(buffer, { level: 9 }).byteLength / 1024;
  const brKB = brotliCompressSync(buffer, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } }).byteLength / 1024;
  const origRawKB = (Buffer.byteLength(elevRaw) + Buffer.byteLength(lcRaw) + Buffer.byteLength(osmRaw)) / 1024;

  console.log(`Wrote ${path.relative(ROOT, OUT_BIN_PATH)} (v2)`);
  console.log('Stats:', stats);
  console.log(`Size: ${rawKB.toFixed(1)} KB raw | ${gzKB.toFixed(1)} KB gz | ${brKB.toFixed(1)} KB br (down from ${origRawKB.toFixed(1)} KB raw JSON)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
