import type { ElevationGrid, LandcoverData, OsmBuilding, OsmParkingLot, OsmRoad, OsmSportsField, PackedWorldData, WorldPoint2D } from './types';

const ROAD_KINDS = ['residential', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway', 'other'] as const;
const SPORTS = ['other', 'running', 'american_football', 'tennis', 'baseball'] as const;

class BinaryReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  offset = 0;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
  }

  u8(): number {
    const v = this.view.getUint8(this.offset);
    this.offset += 1;
    return v;
  }

  u16(): number {
    const v = this.view.getUint16(this.offset, true);
    this.offset += 2;
    return v;
  }

  u32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  f32(): number {
    const v = this.view.getFloat32(this.offset, true);
    this.offset += 4;
    return v;
  }

  f64(): number {
    const v = this.view.getFloat64(this.offset, true);
    this.offset += 8;
    return v;
  }

  sliceBytes(length: number): Uint8Array {
    const sub = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return sub;
  }

  readElevationGrid(): ElevationGrid {
    const centerX = this.f32();
    const centerZ = this.f32();
    const widthM = this.f32();
    const depthM = this.f32();
    const cols = this.u16();
    const rows = this.u16();
    const minElevation = this.f32();
    const maxElevation = this.f32();
    const count = cols * rows;
    const lo = this.sliceBytes(count);
    const hi = this.sliceBytes(count);
    const heights = new Float32Array(count);
    let prev = 0;
    for (let i = 0; i < count; i++) {
      const delta = ((lo[i] | (hi[i] << 8)) << 16) >> 16;
      prev += delta;
      heights[i] = minElevation + prev * 0.1;
    }
    return { centerX, centerZ, widthM, depthM, cols, rows, minElevation, maxElevation, heights };
  }

  readPolygon(scale: number): WorldPoint2D[] {
    const count = this.u16();
    const points: WorldPoint2D[] = [];
    const inv = 1 / scale;
    for (let i = 0; i < count; i++) {
      const qx = this.view.getInt16(this.offset, true);
      const qz = this.view.getInt16(this.offset + 2, true);
      this.offset += 4;
      points.push([qx * inv, qz * inv]);
    }
    return points;
  }
}

export interface DecodedElevation {
  elevation: PackedWorldData['elevation'];
  byteOffset: number;
}

export function decodeElevationOnly(buffer: ArrayBuffer): DecodedElevation {
  const r = new BinaryReader(buffer);
  const m0 = r.u8();
  const m1 = r.u8();
  const m2 = r.u8();
  const m3 = r.u8();
  if (m0 !== 0x55 || m1 !== 0x56 || m2 !== 0x50 || m3 !== 0x33) {
    throw new Error('Invalid tour3d world binary header');
  }
  const version = r.u16();
  r.u16(); // flags
  if (version !== 2) {
    throw new Error(`Unsupported tour3d world binary version: ${version}`);
  }

  const originLat = r.f64();
  const originLon = r.f64();
  const baseElevation = r.f32();

  const inner = r.readElevationGrid();
  const outer = r.readElevationGrid();

  return {
    elevation: { originLat, originLon, baseElevation, inner, outer },
    byteOffset: r.offset,
  };
}

export function decodeWorldRest(elevation: PackedWorldData['elevation'], buffer: ArrayBuffer, startOffset = 0): PackedWorldData {
  const r = new BinaryReader(buffer);
  r.offset = startOffset;

  const lcCenterX = r.f32();
  const lcCenterZ = r.f32();
  const lcWidthM = r.f32();
  const lcDepthM = r.f32();
  const lcCols = r.u16();
  const lcRows = r.u16();
  const cellCount = lcCols * lcRows;
  const canopy = r.sliceBytes(cellCount);
  const scrub = r.sliceBytes(cellCount);
  const rock = r.sliceBytes(cellCount);
  const turfBits = r.sliceBytes(Math.ceil(cellCount / 8));
  const lumaHalf = r.sliceBytes((lcCols >> 1) * (lcRows >> 1));

  const landcover: LandcoverData = {
    centerX: lcCenterX,
    centerZ: lcCenterZ,
    widthM: lcWidthM,
    depthM: lcDepthM,
    cols: lcCols,
    rows: lcRows,
    canopy,
    scrub,
    rock,
    turfBits,
    lumaHalf,
  };

  const numParkPolys = r.u16();
  const parkPolygons: WorldPoint2D[][] = [];
  for (let i = 0; i < numParkPolys; i++) {
    parkPolygons.push(r.readPolygon(10));
  }

  const numLots = r.u16();
  const parkingLots: OsmParkingLot[] = [];
  for (let i = 0; i < numLots; i++) {
    parkingLots.push({ points: r.readPolygon(10) });
  }

  const numFields = r.u16();
  const sportsFields: OsmSportsField[] = [];
  for (let i = 0; i < numFields; i++) {
    const sportCode = r.u8();
    const sport = SPORTS[sportCode] ?? 'other';
    sportsFields.push({ sport, points: r.readPolygon(10) });
  }

  const numRoads = r.u16();
  const totalRoadPts = r.u32();
  const roadFlags = r.sliceBytes(numRoads);
  const roadCounts = new Uint16Array(numRoads);
  for (let i = 0; i < numRoads; i++) {
    roadCounts[i] = r.u16();
  }
  const roadDxLo = r.sliceBytes(totalRoadPts);
  const roadDxHi = r.sliceBytes(totalRoadPts);
  const roadDzLo = r.sliceBytes(totalRoadPts);
  const roadDzHi = r.sliceBytes(totalRoadPts);

  const roads: OsmRoad[] = [];
  let rIdx = 0;
  for (let i = 0; i < numRoads; i++) {
    const flag = roadFlags[i];
    const kind = ROAD_KINDS[flag & 7] ?? 'other';
    const isLocal = (flag & 8) !== 0;
    const count = roadCounts[i];
    const points: WorldPoint2D[] = [];
    let prevX = 0;
    let prevZ = 0;
    for (let j = 0; j < count; j++) {
      const dx = roadDxLo[rIdx] | (roadDxHi[rIdx] << 8);
      const dz = roadDzLo[rIdx] | (roadDzHi[rIdx] << 8);
      prevX = ((prevX + dx) << 16) >> 16;
      prevZ = ((prevZ + dz) << 16) >> 16;
      points.push([prevX * 0.25, prevZ * 0.25]);
      rIdx++;
    }
    roads.push({ kind, isLocal, points });
  }

  const numHouses = r.u16();
  const dxLo = r.sliceBytes(numHouses);
  const dxHi = r.sliceBytes(numHouses);
  const dzLo = r.sliceBytes(numHouses);
  const dzHi = r.sliceBytes(numHouses);
  const anglesRaw = r.sliceBytes(numHouses);
  const houseFlags = r.sliceBytes(numHouses);

  const buildings: OsmBuilding[] = [];
  let prevX = 0;
  let prevZ = 0;
  for (let i = 0; i < numHouses; i++) {
    const dx = dxLo[i] | (dxHi[i] << 8);
    const dz = dzLo[i] | (dzHi[i] << 8);
    prevX = ((prevX + dx) << 16) >> 16;
    prevZ = ((prevZ + dz) << 16) >> 16;
    const signedAngle = (anglesRaw[i] << 24) >> 24;
    const flag = houseFlags[i];
    buildings.push({
      cx: prevX * 0.1,
      cz: prevZ * 0.1,
      angle: (signedAngle / 127) * Math.PI,
      isApartments: (flag & 1) !== 0,
      multiStory: (flag & 2) !== 0,
    });
  }

  return {
    elevation,
    landcover,
    osm: { parkPolygons, roads, parkingLots, sportsFields, buildings },
  };
}

export function decodePackedWorld(buffer: ArrayBuffer): PackedWorldData {
  const { elevation, byteOffset } = decodeElevationOnly(buffer);
  return decodeWorldRest(elevation, buffer, byteOffset);
}
