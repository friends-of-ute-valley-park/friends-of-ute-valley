export interface ElevationGrid {
  centerX: number;
  centerZ: number;
  widthM: number;
  depthM: number;
  cols: number;
  rows: number;
  minElevation: number;
  maxElevation: number;
  heights: Float32Array;
}

export interface ElevationData {
  originLat: number;
  originLon: number;
  baseElevation: number;
  inner: ElevationGrid;
  outer: ElevationGrid;
}

export interface LandcoverData {
  centerX: number;
  centerZ: number;
  widthM: number;
  depthM: number;
  cols: number;
  rows: number;
  canopy: Uint8Array;
  scrub: Uint8Array;
  rock: Uint8Array;
  turfBits: Uint8Array;
  lumaHalf: Uint8Array;
}

export type WorldPoint2D = [number, number];

export interface OsmRoad {
  kind: string;
  isLocal: boolean;
  points: WorldPoint2D[];
}

export interface OsmParkingLot {
  points: WorldPoint2D[];
}

export interface OsmSportsField {
  sport: string;
  points: WorldPoint2D[];
}

export interface OsmBuilding {
  cx: number;
  cz: number;
  angle: number;
  isApartments: boolean;
  multiStory: boolean;
}

export interface OsmFeaturesData {
  parkPolygons: WorldPoint2D[][];
  roads: OsmRoad[];
  parkingLots: OsmParkingLot[];
  sportsFields: OsmSportsField[];
  buildings: OsmBuilding[];
}

export interface PackedWorldData {
  elevation: ElevationData;
  landcover: LandcoverData;
  osm: OsmFeaturesData;
}

export interface TrailFeature {
  type: 'Feature';
  id: string;
  properties: {
    id: string;
    name: string;
    difficulty: 'access' | 'easiest' | 'easy' | 'intermediate' | 'difficult' | 'extreme' | 'proline' | 'unknown';
    difficultyLabel: string;
    condition: string;
    conditionLabel: string;
  };
  geometry: {
    type: 'LineString';
    coordinates: [number, number][];
  };
}

export interface TrailFeatureCollection {
  type: 'FeatureCollection';
  features: TrailFeature[];
}

export interface TrailheadAmenity {
  name: string;
  description: string;
}

export interface TrailheadInfo {
  id: number;
  name: string;
  description: string;
  location?: string;
  directionsLink?: string;
  amenities?: TrailheadAmenity[];
  lat: number;
  lon: number;
  x: number;
  z: number;
}

export interface LandcoverSample {
  isTurf: boolean;
  luma: number;
  canopy: number;
  scrub: number;
  rock: number;
}

export interface ElevationSampler {
  readonly baseElevation: number;
  readonly innerHalfW: number;
  readonly innerHalfD: number;
  latLonToWorld(lat: number, lon: number): WorldPoint2D;
  getRawElevation(x: number, z: number): number;
  getHeight(x: number, z: number): number;
  getSlope(x: number, z: number): number;
  getNormal(x: number, z: number): [number, number, number];
}

export interface TerrainSampler extends ElevationSampler {
  sampleLandcover(x: number, z: number, out?: LandcoverSample): LandcoverSample;
  isInsidePark(x: number, z: number): boolean;
  getParkOutline(): WorldPoint2D[];
}

export interface DropState {
  visible: boolean;
  yOffset: number;
  scale: number;
  landed: boolean;
}

export interface WorldLayerHandle {
  updateBuild(buildProgress: number): void;
  updateLive?(dt: number, elapsed: number, buildProgress: number): void;
  setWireframeOnly?(wireframeOnly: boolean): void;
}
