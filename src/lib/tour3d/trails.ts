import * as THREE from 'three';
import { computeDropState } from './projection';
import type { TerrainSampler, TrailFeatureCollection, TrailheadInfo, WorldLayerHandle, WorldPoint2D } from './types';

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

export interface TrailsHandle extends WorldLayerHandle {
  group: THREE.Group;
  setColorMode(mode: 'scenic' | 'difficulty'): void;
  getTrailPaths3D(): TrailPath3D[];
  getInteractiveSprites(): THREE.Sprite[];
  setSelectedMarkerId(id: string | null): void;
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

  vertex(sampler: TerrainSampler, x: number, z: number, lift: number, color: THREE.Color): void {
    this.positions.push(x, sampler.getHeight(x, z) + lift, z);
    this.colors.push(color.r, color.g, color.b);
  }

  strip(sampler: TerrainSampler, path: THREE.Vector3[], width: number, lift: number, hex: number): void {
    const color = new THREE.Color(hex);
    for (let i = 0; i < path.length; i++) {
      const p = path[i];
      const a = path[i - 1] ?? p;
      const b = path[i + 1] ?? p;
      const incoming = new THREE.Vector2(p.x - a.x, p.z - a.z).normalize();
      const outgoing = new THREE.Vector2(b.x - p.x, b.z - p.z).normalize();
      const tangent = incoming.clone().add(outgoing).normalize();
      if (tangent.lengthSq() < 1e-6) tangent.set(1, 0);
      const radius = width / (2 * Math.max(0.7, tangent.dot(i ? incoming : outgoing)));
      const n = this.positions.length / 3;
      for (const side of [-radius, 0, radius]) {
        this.vertex(sampler, p.x - tangent.y * side, p.z + tangent.x * side, lift, color);
      }
      if (i) {
        this.indices.push(n - 3, n - 2, n, n, n - 2, n + 1, n - 2, n - 1, n + 1, n + 1, n - 1, n + 2);
      }
    }
  }

  geometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colors, 3));
    geometry.setIndex(this.indices);
    geometry.computeVertexNormals();
    return geometry;
  }
}

// Fast ridge-crease clearance pass directly using terrain's pre-built numeric surface height lookup.
export function alignSurfaces(meshes: THREE.Mesh[], sampler: TerrainSampler): void {
  for (const mesh of meshes) {
    const attr = mesh.geometry.getAttribute('position');
    const indexAttr = mesh.geometry.index;
    if (!indexAttr) continue;
    const indices = indexAttr.array;
    const extraLift = new Float32Array(attr.count);
    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i];
      const i1 = indices[i + 1];
      const i2 = indices[i + 2];
      const cx = (attr.getX(i0) + attr.getX(i1) + attr.getX(i2)) / 3;
      const cy = (attr.getY(i0) + attr.getY(i1) + attr.getY(i2)) / 3;
      const cz = (attr.getZ(i0) + attr.getZ(i1) + attr.getZ(i2)) / 3;
      const lift = sampler.getHeight(cx, cz) + 0.18 - cy;
      if (lift <= 0) continue;
      const clamped = Math.min(lift, 1.8);
      if (clamped > extraLift[i0]) extraLift[i0] = clamped;
      if (clamped > extraLift[i1]) extraLift[i1] = clamped;
      if (clamped > extraLift[i2]) extraLift[i2] = clamped;
    }
    let changed = false;
    for (let i = 0; i < attr.count; i++) {
      if (extraLift[i] > 0) {
        attr.setY(i, attr.getY(i) + extraLift[i]);
        changed = true;
      }
    }
    if (changed) {
      attr.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingSphere();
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

function createTrailheadBadgeTexture(title: string): THREE.CanvasTexture {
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
  ctx.fillText(title, cx, 146);

  ctx.font = '700 18px ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.fillStyle = '#786851';
  ctx.fillText('Tap for info', cx, 188);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function addDashedBoundary(batch: SurfaceBatch, outline: WorldPoint2D[], sampler: TerrainSampler, dashLen = 18, gapLen = 14): void {
  const closed = [...outline, outline[0]];
  const dense = drape(closed, sampler, 5, 1.35);
  if (dense.length < 2) return;

  let dist = 0;
  const period = dashLen + gapLen;
  let currentDash: THREE.Vector3[] = [];
  let dashIndex = 0;

  for (let i = 0; i < dense.length; i++) {
    const p = dense[i];
    if (i > 0) dist += p.distanceTo(dense[i - 1]);
    const inDash = dist % period < dashLen;
    if (inDash) {
      currentDash.push(p);
    } else if (currentDash.length >= 2) {
      const hex = dashIndex % 2 === 0 ? 0x2c7d5c : 0xe9f3eb;
      batch.strip(sampler, currentDash, 2.5, 1.35, hex);
      dashIndex++;
      currentDash = [];
    } else {
      currentDash = [];
    }
  }
  if (currentDash.length >= 2) {
    const hex = dashIndex % 2 === 0 ? 0x2c7d5c : 0xe9f3eb;
    batch.strip(sampler, currentDash, 2.5, 1.35, hex);
  }
}

export function buildTrails(trailsData: TrailFeatureCollection, trailheads: TrailheadInfo[], sampler: TerrainSampler): TrailsHandle {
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

  const paths: TrailPath3D[] = [];
  for (const feat of trailsData.features) {
    const worldPts: WorldPoint2D[] = [];
    for (const [lon, lat] of feat.geometry.coordinates) {
      worldPts.push(sampler.latLonToWorld(lat, lon));
    }
    const points = drape(worldPts, sampler, 5, 1.15);
    casing.strip(sampler, points, 8.2, 0.72, 0x7b5e3b);
    inner.strip(sampler, points, 5.6, 1.15, palette.get(feat.properties.difficulty) ?? 0xf0dc9e);
    paths.push({
      id: feat.id,
      name: feat.properties.name,
      difficulty: feat.properties.difficulty,
      points,
    });
  }

  const outline = sampler.getParkOutline();
  if (outline.length) addDashedBoundary(boundary, outline, sampler, 18, 14);

  const batches = [casing, inner, boundary];
  const ribbons: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  for (let order = 0; order < batches.length; order++) {
    const mat = new THREE.MeshStandardMaterial({
      flatShading: true,
      side: THREE.DoubleSide,
      vertexColors: true,
      transparent: true,
      depthWrite: order !== 2,
      emissive: order === 2 ? 0x1e4a38 : 0,
      emissiveIntensity: order === 2 ? 0.28 : 0,
    });
    const mesh = new THREE.Mesh(batches[order].geometry(), mat);
    mesh.renderOrder = order + 1;
    group.add(mesh);
    ribbons.push(mesh);
  }

  alignSurfaces(ribbons, sampler);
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
    groundY: number;
    baseSpriteY: number;
    baseScaleX: number;
    baseScaleY: number;
    curMult: number;
    phase: number;
    startAt: number;
  }

  const markers: FloatingMarker[] = [];
  const interactiveSprites: THREE.Sprite[] = [];

  const sharedThStemGeo = new THREE.CylinderGeometry(0.9, 0.4, 34, 6);
  const sharedThStemMat = new THREE.MeshStandardMaterial({
    color: 0x5c8054,
    flatShading: true,
    transparent: true,
    opacity: 0.72,
  });
  const sharedThRingGeo = new THREE.RingGeometry(4.5, 8.2, 12).rotateX(-Math.PI / 2);
  const sharedThRingMat = new THREE.MeshBasicMaterial({
    color: 0x5c8054,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.65,
  });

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

    const texture = createTrailheadBadgeTexture(th.name);
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: true,
        depthWrite: false,
      }),
    );
    sprite.scale.set(112, 122, 1);
    sprite.position.set(0, 86, 0);
    sprite.renderOrder = 6;
    sprite.userData.markerInfo = info;
    anchor.add(sprite);
    interactiveSprites.push(sprite);

    const stem = new THREE.Mesh(sharedThStemGeo, sharedThStemMat);
    stem.position.set(0, 17, 0);
    anchor.add(stem);

    const ring = new THREE.Mesh(sharedThRingGeo, sharedThRingMat);
    ring.position.set(0, 1.5, 0);
    anchor.add(ring);

    group.add(anchor);
    markers.push({
      id: markerId,
      anchor,
      sprite,
      groundY,
      baseSpriteY: 86,
      baseScaleX: 112,
      baseScaleY: 122,
      curMult: 1,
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

  const miniStemGeo = new THREE.CylinderGeometry(0.55, 0.3, 18, 6);
  const landmarkStemGeo = new THREE.CylinderGeometry(0.55, 0.3, 24, 6);

  function addMiniMarker(info: MarkerInfo, accentHex: string, badgeLabel: string, idx: number, isLandmark = false): void {
    const anchor = new THREE.Group();
    anchor.name = info.title;
    const groundY = sampler.getHeight(info.x, info.z);
    anchor.position.set(info.x, groundY, info.z);

    const texture = createMiniTrailBadgeTexture(info.title, badgeLabel, accentHex, isLandmark);
    const sprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: texture,
        transparent: true,
        depthTest: true,
        depthWrite: false,
      }),
    );
    const baseW = isLandmark ? 76 : 64;
    const baseH = isLandmark ? 52 : 44;
    const baseY = isLandmark ? 56 : 40;
    sprite.scale.set(baseW, baseH, 1);
    sprite.position.set(0, baseY, 0);
    sprite.renderOrder = 5;
    sprite.userData.markerInfo = info;
    anchor.add(sprite);
    interactiveSprites.push(sprite);

    const stemH = isLandmark ? 24 : 18;
    const stem = new THREE.Mesh(isLandmark ? landmarkStemGeo : miniStemGeo, new THREE.MeshStandardMaterial({ color: accentHex, flatShading: true, transparent: true, opacity: 0.72 }));
    stem.position.set(0, stemH / 2 + 1, 0);
    anchor.add(stem);

    group.add(anchor);
    markers.push({
      id: info.id,
      anchor,
      sprite,
      groundY,
      baseSpriteY: baseY,
      baseScaleX: baseW,
      baseScaleY: baseH,
      curMult: 1,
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
    const haloMesh = new THREE.Mesh(haloBatch.geometry(), haloMat);
    const coreMesh = new THREE.Mesh(coreBatch.geometry(), coreMat);
    haloMesh.renderOrder = 3;
    coreMesh.renderOrder = 4;
    alignSurfaces([haloMesh, coreMesh], sampler);
    hlGroup.add(haloMesh, coreMesh);
    group.add(hlGroup);
    const built = { group: hlGroup, haloMat, coreMat };
    trailHighlights.set(markerId, built);
    return built;
  }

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

    let meters = 0;
    for (const seg of matchingPaths) {
      for (let i = 1; i < seg.points.length; i++) {
        meters += seg.points[i].distanceTo(seg.points[i - 1]);
      }
    }
    const frac = displayName === 'High Arches' ? 0.74 : displayName === 'Rocky Top Loop' ? 0.38 : displayName === 'Winding Woods' ? 0.72 : 0.5;
    const midPt = pathObj.points[Math.floor(pathObj.points.length * frac)];
    const accent = diffHexByKey.get(feat.properties.difficulty) ?? '#3ca25f';
    const markerId = `trail-${feat.id}`;

    trailHighlightSpecs.set(markerId, {
      matchingPaths,
      accentColor: new THREE.Color(accent).getHex(),
    });

    addMiniMarker(
      {
        id: markerId,
        kind: 'trail',
        title: displayName,
        subtitle: feat.properties.difficultyLabel,
        description: trailNotes.get(displayName) ?? 'Multi-use natural surface trail inside Ute Valley Park.',
        difficulty: feat.properties.difficultyLabel,
        difficultyColor: accent,
        lengthMiles: Math.max(0.1, Math.round((meters / 1609.34) * 100) / 100),
        condition: feat.properties.conditionLabel,
        x: midPt.x,
        z: midPt.z,
      },
      accent,
      feat.properties.difficultyLabel,
      idx,
      false,
    );
  }

  addMiniMarker(
    {
      id: 'landmark-stone-arch',
      kind: 'landmark',
      title: 'Ute Valley Arch',
      subtitle: 'Natural Stone Arch',
      description: 'Natural Laramie Formation sandstone archway spanning directly over the trail.',
      x: -310,
      z: -99,
    },
    '#c68240',
    'Stone Arch',
    11,
    true,
  );

  let selectedMarkerId: string | null = null;

  function updateBuild(p: number): void {
    const fade = THREE.MathUtils.smoothstep(p, 0.24, 0.64);
    for (let i = 0; i < ribbons.length; i++) {
      const mesh = ribbons[i];
      mesh.visible = fade > 0;
      mesh.material.opacity = fade * (i === 2 ? 0.85 : 1);
      const indexCount = mesh.geometry.index?.count ?? 0;
      mesh.geometry.setDrawRange(0, 12 * Math.floor((indexCount * Math.min(1, fade * 1.15)) / 12));
    }
    for (const m of markers) {
      const state = computeDropState(p, m.startAt, 0.14, 175);
      m.anchor.visible = state.visible;
      m.anchor.position.y = m.groundY + state.yOffset;
      m.anchor.scale.setScalar(state.scale);
    }
  }
  updateBuild(0);

  return {
    group,
    updateBuild,
    updateLive(dt, elapsed, buildProgress) {
      recolor(THREE.MathUtils.clamp(target, blend - dt * 4, blend + dt * 4));
      const hasTrailHighlight = selectedMarkerId !== null && trailHighlightSpecs.has(selectedMarkerId);
      if (buildProgress >= 0.95) {
        const damp = 1 - Math.exp(-9 * Math.min(0.05, dt));
        for (const m of markers) {
          const isSelected = m.id === selectedMarkerId;
          const targetMult = isSelected ? 1.55 : 1.0;
          m.curMult += (targetMult - m.curMult) * damp;
          m.sprite.scale.set(m.baseScaleX * m.curMult, m.baseScaleY * m.curMult, 1);
          m.sprite.renderOrder = isSelected ? 20 : m.baseScaleX > 90 ? 6 : 5;
          m.sprite.position.y = m.baseSpriteY + (isSelected ? 10 : 0) + Math.sin(elapsed * 1.7 + m.phase) * 3.8;
        }
        const baseTargetOpacity = hasTrailHighlight ? 0.55 : 1.0;
        ribbons[0].material.opacity += (baseTargetOpacity - ribbons[0].material.opacity) * damp;
        ribbons[1].material.opacity += (baseTargetOpacity - ribbons[1].material.opacity) * damp;
        const pulse = 0.65 + 0.28 * Math.sin(elapsed * 4.2);
        if (hasTrailHighlight && selectedMarkerId !== null) {
          getOrBuildTrailHighlight(selectedMarkerId);
        }
        trailHighlights.forEach((hl, id) => {
          const active = id === selectedMarkerId;
          hl.group.visible = active;
          if (active) {
            hl.coreMat.emissiveIntensity = pulse;
            hl.haloMat.opacity = 0.8 + 0.16 * Math.sin(elapsed * 4.2);
          }
        });
      } else {
        trailHighlights.forEach((hl) => {
          hl.group.visible = false;
        });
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
    setSelectedMarkerId(id) {
      selectedMarkerId = id;
    },
  };
}
