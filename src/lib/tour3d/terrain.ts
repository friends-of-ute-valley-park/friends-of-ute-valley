import * as THREE from 'three';
import { createRng } from './projection';
import type { ElevationSampler, LandcoverSample, TerrainSampler, WorldLayerHandle } from './types';

export interface TerrainHandle extends WorldLayerHandle {
  group: THREE.Group;
  setReveal(value: number): void;
  getSurfaceHeight(x: number, z: number): number;
  shadeGround(props: GroundProp[]): void;
  hydrateInnerColors(sampler: TerrainSampler): void;
  hydrateOuterColors(sampler: TerrainSampler): void;
  hydrateColors(sampler: TerrainSampler): void;
}

export interface TerrainBuildOptions {
  lowPower?: boolean;
  lowResShadows?: boolean;
}

export interface DeferredTerrainBuildOptions extends TerrainBuildOptions {
  deferColors: true;
}

type TerrainMaterial = THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;

interface FacetMeshOptions {
  centerX: number;
  centerZ: number;
  widthM: number;
  depthM: number;
  cols: number;
  rows: number;
  jitterFrac: number;
  sampler: ElevationSampler;
  isOuter: boolean;
  cutoutHalfW?: number;
  cutoutHalfD?: number;
  seed: number;
}

interface BuiltFacetTerrain {
  geometry: THREE.BufferGeometry;
  positions: Float32Array;
  colors: Float32Array;
  colorAttr: THREE.BufferAttribute;
  corners: Uint32Array;
  gridSize: number;
}

// Hoisted palette constants & scratch colors (eliminates ~900,000 Color allocations during boot!)
const FOOTHILLS_GOLD = new THREE.Color('#98bc98');
const SUNLIT_SALMON = new THREE.Color('#d5a289');
const WARM_SIENNA = new THREE.Color('#b67e78');
const SAGE_MOUNTAIN = new THREE.Color('#819cac');
const DISTANT_ALPINE = new THREE.Color('#738db2');
const PIKES_GRANITE = new THREE.Color('#b59894');
const ALPINE_SNOW = new THREE.Color('#f2f6fa');

const SUNLIT_MEADOW = new THREE.Color('#d5df6f');
const SUMMER_GRASS = new THREE.Color('#9fd847');
const SAGE_SCRUB = new THREE.Color('#7ab74b');
const PINE_FLOOR = new THREE.Color('#438761');
const COLORADO_RED_ROCK = new THREE.Color('#eb9165');
const DEEP_SANDSTONE = new THREE.Color('#d67556');
const BUFF_SANDSTONE = new THREE.Color('#ffaf6c');
const URBAN_GROUND = new THREE.Color('#abcd78');
const URBAN_GRASS = new THREE.Color('#92c95e');
const URBAN_SCRUB = new THREE.Color('#73af65');
const PARK_TURF = new THREE.Color('#83c55d');

const SCRATCH_A = new THREE.Color();
const SCRATCH_B = new THREE.Color();
const SCRATCH_HSL = { h: 0, s: 0, l: 0 };
const SCRATCH_LC: LandcoverSample = { isTurf: false, luma: 0.56, canopy: 0.15, scrub: 0.2, rock: 0.1 };

function hash2D(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function smoothNoise2D(x: number, z: number): number {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2D(xi, zi);
  const b = hash2D(xi + 1, zi);
  const c = hash2D(xi, zi + 1);
  const d = hash2D(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function computeFacetColor(cx: number, cz: number, y: number, slope: number, ny: number, sampler: TerrainSampler, isOuter: boolean, jitter: number, out: THREE.Color): void {
  const rawElev = sampler.getRawElevation(cx, cz);

  if (isOuter) {
    const distFromOrigin = Math.hypot(cx, cz);
    const westness = Math.max(0, Math.min(1, (-cx - 1200) / 14000));
    const elevFactor = Math.max(0, Math.min(1, (rawElev - 1950) / 1500));
    const steepness = Math.max(0, Math.min(1, (slope - 0.14) / 0.45));

    out.copy(FOOTHILLS_GOLD);
    if (elevFactor > 0.06 || westness > 0.08) {
      const mtnMix = Math.min(1, elevFactor * 1.15 + westness * 0.48);
      SCRATCH_A.copy(SUNLIT_SALMON).lerp(WARM_SIENNA, steepness * 0.6);
      SCRATCH_B.copy(SAGE_MOUNTAIN).lerp(DISTANT_ALPINE, Math.min(1, elevFactor * 0.88 + distFromOrigin / 26000));
      SCRATCH_A.lerp(SCRATCH_B, Math.max(0, Math.min(0.8, (elevFactor - 0.34) * 1.4 + (1 - ny) * 0.18)));
      out.lerp(SCRATCH_A, mtnMix);
    }
    if (rawElev > 3450) {
      const graniteMix = Math.max(0, Math.min(1, (rawElev - 3450) / 380));
      out.lerp(PIKES_GRANITE, graniteMix * 0.65);
    }
    if (rawElev > 3720) {
      const snowMix = Math.max(0, Math.min(1, (rawElev - 3720) / 360)) * Math.max(0.35, Math.min(1, ny * 1.25));
      out.lerp(ALPINE_SNOW, snowMix * 0.88);
    }

    out.getHSL(SCRATCH_HSL);
    out.setHSL(SCRATCH_HSL.h + (jitter - 0.5) * 0.015, Math.min(0.64, SCRATCH_HSL.s), Math.max(0.28, Math.min(0.76, SCRATCH_HSL.l + (jitter - 0.5) * 0.055)));
    return;
  }

  const lc = sampler.sampleLandcover(cx, cz, SCRATCH_LC);
  const insidePark = sampler.isInsidePark(cx, cz);

  const hogbackLineDist = Math.abs((cx + 520) * 0.88 - (cz + 180) * 0.47);
  const nearHogback = insidePark && (hogbackLineDist < 340 || (cx > -950 && cx < 450 && cz > -550 && cz < 650));

  out.copy(insidePark ? SUNLIT_MEADOW : URBAN_GROUND);

  if (insidePark) {
    out.lerp(SUMMER_GRASS, 0.18 + smoothNoise2D(cx / 140, cz / 140) * 0.55 + (lc.scrub > 0.12 ? 0.22 : 0));

    const scrubMix = Math.min(1, lc.scrub * 0.92 + (lc.canopy > 0.18 ? 0.28 : 0));
    out.lerp(SAGE_SCRUB, scrubMix * 0.72);

    if (lc.canopy > 0.2) {
      out.lerp(PINE_FLOOR, Math.min(0.88, (lc.canopy - 0.18) * 1.2));
    }

    const rockStrength = Math.max(0, (slope - 0.18) * 3.2) + lc.rock * (nearHogback ? 1.05 : 0.62) + (nearHogback && slope > 0.14 ? 0.42 : 0);

    if (rockStrength > 0.36) {
      const rockT = Math.min(1, (rockStrength - 0.36) * 1.4);
      SCRATCH_A.copy(COLORADO_RED_ROCK).lerp(BUFF_SANDSTONE, Math.max(0, (jitter - 0.45) * 0.8));
      SCRATCH_A.lerp(DEEP_SANDSTONE, Math.min(0.8, slope * 1.35));
      out.lerp(SCRATCH_A, rockT);
    }
  } else {
    out.lerp(URBAN_GRASS, smoothNoise2D(cx / 65, cz / 65));
    if (lc.canopy > 0.24) {
      out.lerp(URBAN_SCRUB, Math.min(0.5, lc.canopy * 0.68));
    }
    if (lc.isTurf) {
      out.lerp(PARK_TURF, 0.4);
    }
    if (slope > 0.27 || lc.rock > 0.6) {
      out.lerp(BUFF_SANDSTONE, Math.min(0.55, Math.max((slope - 0.27) * 2.0, (lc.rock - 0.55) * 0.9)));
    }
  }

  const lumaShift = (lc.luma - 0.42) * (insidePark ? 0.12 : 0.09);
  out.getHSL(SCRATCH_HSL);
  const elevGlow = Math.min(0.035, Math.max(-0.03, (y - 60) * 0.00022));
  if (insidePark) {
    out.setHSL(
      SCRATCH_HSL.h + (jitter - 0.5) * 0.012,
      Math.max(0.24, Math.min(0.7, SCRATCH_HSL.s + 0.06)),
      Math.max(0.25, Math.min(0.76, SCRATCH_HSL.l + lumaShift + elevGlow + (jitter - 0.5) * 0.055)),
    );
  } else {
    out.setHSL(
      SCRATCH_HSL.h + (jitter - 0.5) * 0.01,
      Math.max(0.16, Math.min(0.44, SCRATCH_HSL.s * 0.84)),
      Math.max(0.36, Math.min(0.7, SCRATCH_HSL.l * 0.975 + 0.008 + lumaShift + (jitter - 0.5) * 0.042)),
    );
  }
}

function buildFacetedTerrainGeometry(opts: FacetMeshOptions): BuiltFacetTerrain {
  const { centerX, centerZ, widthM, depthM, cols, rows, jitterFrac, sampler, isOuter, cutoutHalfW, cutoutHalfD, seed } = opts;
  const rng = createRng(seed);

  const minX = centerX - widthM / 2;
  const minZ = centerZ - depthM / 2;
  const cellW = widthM / (cols - 1);
  const cellD = depthM / (rows - 1);

  const vx = new Float32Array(cols * rows);
  const vy = new Float32Array(cols * rows);
  const vz = new Float32Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      let x = minX + c * cellW;
      let z = minZ + r * cellD;

      const isBorder = r === 0 || r === rows - 1 || c === 0 || c === cols - 1;
      const nearCutout = cutoutHalfW !== undefined && cutoutHalfD !== undefined && Math.abs(x) < cutoutHalfW + cellW * 1.4 && Math.abs(z) < cutoutHalfD + cellD * 1.4;

      if (!isBorder && !nearCutout) {
        x += (rng() - 0.5) * cellW * jitterFrac * 2;
        z += (rng() - 0.5) * cellD * jitterFrac * 2;
      }

      let y = sampler.getHeight(x, z);
      if (isOuter && cutoutHalfW !== undefined && cutoutHalfD !== undefined) {
        if (Math.abs(x) < cutoutHalfW - 40 && Math.abs(z) < cutoutHalfD - 40) {
          y -= 28;
        }
      }

      vx[idx] = x;
      vy[idx] = y;
      vz[idx] = z;
    }
  }

  const maxTris = (rows - 1) * (cols - 1) * 2;
  const positions = new Float32Array(maxTris * 9);
  const colors = new Float32Array(maxTris * 9);
  const barycentrics = new Float32Array(maxTris * 9);
  const corners = new Uint32Array(maxTris * 3);
  const reveals = new Float32Array(maxTris * 3);
  let triCount = 0;

  function emitTriangle(i0: number, i1: number, i2: number): void {
    const x0 = vx[i0];
    const y0 = vy[i0];
    const z0 = vz[i0];
    const x1 = vx[i1];
    const y1 = vy[i1];
    const z1 = vz[i1];
    const x2 = vx[i2];
    const y2 = vy[i2];
    const z2 = vz[i2];

    const cx = (x0 + x1 + x2) / 3;
    const cz = (z0 + z1 + z2) / 3;

    if (isOuter && cutoutHalfW !== undefined && cutoutHalfD !== undefined) {
      const margin = cellW * 0.75;
      if (Math.abs(cx) < cutoutHalfW - margin && Math.abs(cz) < cutoutHalfD - margin) {
        return;
      }
    }

    const facetJitter = hash2D(cx * 0.017, cz * 0.017);
    const radialDist = Math.hypot(cx + 120, cz + 80);
    const waveNorm = isOuter ? 0.42 + Math.min(0.5, (radialDist - 2200) / 22000) : Math.min(0.46, radialDist / 3800);
    const organicNoise = smoothNoise2D(cx * 0.0009, cz * 0.0009) * 0.16 + facetJitter * 0.12;
    const revealAt = Math.max(0.02, Math.min(0.94, waveNorm + organicNoise - 0.08));

    const pOff = triCount * 9;
    positions[pOff] = x0;
    positions[pOff + 1] = y0;
    positions[pOff + 2] = z0;
    positions[pOff + 3] = x1;
    positions[pOff + 4] = y1;
    positions[pOff + 5] = z1;
    positions[pOff + 6] = x2;
    positions[pOff + 7] = y2;
    positions[pOff + 8] = z2;

    barycentrics[pOff] = 1;
    barycentrics[pOff + 4] = 1;
    barycentrics[pOff + 8] = 1;

    const rOff = triCount * 3;
    corners[rOff] = i0;
    corners[rOff + 1] = i1;
    corners[rOff + 2] = i2;
    reveals[rOff] = revealAt;
    reveals[rOff + 1] = revealAt;
    reveals[rOff + 2] = revealAt;
    triCount++;
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i00 = r * cols + c;
      const i10 = r * cols + (c + 1);
      const i01 = (r + 1) * cols + c;
      const i11 = (r + 1) * cols + (c + 1);

      if (rng() > 0.5) {
        emitTriangle(i00, i01, i10);
        emitTriangle(i10, i01, i11);
      } else {
        emitTriangle(i00, i01, i11);
        emitTriangle(i00, i11, i10);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  const finalPositions = triCount === maxTris ? positions : positions.subarray(0, triCount * 9);
  const finalColors = triCount === maxTris ? colors : colors.subarray(0, triCount * 9);
  const finalBary = triCount === maxTris ? barycentrics : barycentrics.subarray(0, triCount * 9);
  const finalReveals = triCount === maxTris ? reveals : reveals.subarray(0, triCount * 3);
  const colorAttr = new THREE.BufferAttribute(finalColors, 3);
  geometry.setAttribute('position', new THREE.BufferAttribute(finalPositions, 3));
  geometry.setAttribute('color', colorAttr);
  geometry.setAttribute('aBarycentric', new THREE.BufferAttribute(finalBary, 3));
  geometry.setAttribute('aFacetReveal', new THREE.BufferAttribute(finalReveals, 1));
  geometry.computeVertexNormals();
  const built = { geometry, positions: finalPositions, colors: finalColors, colorAttr, corners: corners.subarray(0, triCount * 3), gridSize: vx.length };
  softenFacets(built, geometry.getAttribute('normal').array);
  return built;
}

// Keep separate triangle corners for the wireframe reveal, but share all of
// each corner's lighting and color with its neighbors on the elevation grid.
function softenFacets({ corners, gridSize }: BuiltFacetTerrain, values: THREE.TypedArray): void {
  const sum = new Float32Array(gridSize * 3);
  const count = new Uint8Array(gridSize);
  for (let i = 0; i < corners.length; i++) {
    const vertex = corners[i];
    count[vertex]++;
    for (let k = 0; k < 3; k++) sum[vertex * 3 + k] += values[i * 3 + k];
  }
  for (let i = 0; i < corners.length; i++) {
    const vertex = corners[i];
    for (let k = 0; k < 3; k++) {
      const index = i * 3 + k;
      values[index] = sum[vertex * 3 + k] / count[vertex];
    }
  }
}

function populateFacetColors(built: BuiltFacetTerrain, sampler: TerrainSampler, isOuter: boolean): void {
  const pos = built.positions;
  const col = built.colors;
  const colorTmp = new THREE.Color();
  for (let o = 0; o < pos.length; o += 9) {
    const x0 = pos[o];
    const y0 = pos[o + 1];
    const z0 = pos[o + 2];
    const x1 = pos[o + 3];
    const y1 = pos[o + 4];
    const z1 = pos[o + 5];
    const x2 = pos[o + 6];
    const y2 = pos[o + 7];
    const z2 = pos[o + 8];
    const cx = (x0 + x1 + x2) / 3;
    const cy = (y0 + y1 + y2) / 3;
    const cz = (z0 + z1 + z2) / 3;
    const abx = x1 - x0;
    const aby = y1 - y0;
    const abz = z1 - z0;
    const acx = x2 - x0;
    const acy = y2 - y0;
    const acz = z2 - z0;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    const slope = sampler.getSlope(cx, cz);
    const facetJitter = hash2D(cx * 0.017, cz * 0.017);
    computeFacetColor(cx, cz, cy, slope, Math.abs(ny / nLen), sampler, isOuter, facetJitter, colorTmp);
    const cr = colorTmp.r;
    const cg = colorTmp.g;
    const cb = colorTmp.b;
    col[o] = cr;
    col[o + 1] = cg;
    col[o + 2] = cb;
    col[o + 3] = cr;
    col[o + 4] = cg;
    col[o + 5] = cb;
    col[o + 6] = cr;
    col[o + 7] = cg;
    col[o + 8] = cb;
  }
  softenFacets(built, col);
  built.colorAttr.needsUpdate = true;
}

type GroundProp = { x: number; z: number; r: number };

// Bake soft contact shadows in map coordinates so they follow every terrain facet,
// including on devices where the sun's shadow map is disabled.
function groundShade(props: GroundProp[], size: number): THREE.DataTexture {
  // Both resolutions cover the same 4096 m square as vGroundUv.
  const scale = size / 4096;
  const pixels = new Uint8Array(size * size);
  for (const { x, z, r } of props) {
    const cx = size / 2 + x * scale;
    const cz = size / 2 + z * scale;
    const radius = (1.7 + r * 1.94) * scale;
    if (cx + radius < 0 || cx - radius >= size || cz + radius < 0 || cz - radius >= size) continue;
    const invR2 = 1 / (radius * radius);
    const left = Math.max(0, Math.ceil(cx - radius));
    const right = Math.min(size - 1, Math.floor(cx + radius));
    for (let row = Math.max(0, Math.ceil(cz - radius)); row < size && row <= cz + radius; row++) {
      for (let col = left; col <= right; col++) {
        const d2 = ((row - cz) ** 2 + (col - cx) ** 2) * invR2;
        if (d2 >= 1) continue;
        const idx = row * size + col;
        pixels[idx] = Math.max(pixels[idx], 255 * (1 - d2) ** 2);
      }
    }
  }
  const texture = new THREE.DataTexture(pixels, size, size, THREE.RedFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function createTerrainRevealMaterial(revealUniform: { value: number }, wireThickness: number, isOuter: boolean, lowPower: boolean, shade?: { value: THREE.DataTexture | null }): TerrainMaterial {
  const mat = lowPower
    ? new THREE.MeshLambertMaterial({
        vertexColors: true,
        polygonOffset: isOuter,
        polygonOffsetFactor: isOuter ? 2 : 0,
        polygonOffsetUnits: isOuter ? 2 : 0,
      })
    : new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: isOuter ? 0.96 : 0.9,
        metalness: 0.0,
        polygonOffset: isOuter,
        polygonOffsetFactor: isOuter ? 2 : 0,
        polygonOffsetUnits: isOuter ? 2 : 0,
      });

  mat.onBeforeCompile = (shader) => {
    if (shade) {
      shader.uniforms.uGroundShade = shade;
      shader.vertexShader =
        'varying vec2 vGroundUv;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vGroundUv = position.xz / 4096.0 + 0.5;`,
        );
      shader.fragmentShader =
        'uniform sampler2D uGroundShade; varying vec2 vGroundUv;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
float shade = texture2D(uGroundShade, vGroundUv).r * smoothstep(0.65, 1.0, uReveal);
diffuseColor.rgb *= 1.0 - shade * vec3(0.57, 0.51, 0.35);`,
        );
    }
    shader.uniforms.uReveal = revealUniform;
    shader.uniforms.uWireThickness = { value: wireThickness };
    shader.uniforms.uSunDir = { value: new THREE.Vector3(0.55, 0.45, 0.45).normalize() };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec3 aBarycentric;
attribute float aFacetReveal;
varying vec3 vBarycentric;
varying float vFacetReveal;
varying vec3 vTerrainWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vBarycentric = aBarycentric;
vFacetReveal = aFacetReveal;
vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uReveal;
uniform float uWireThickness;
uniform vec3 uSunDir;
varying vec3 vBarycentric;
varying float vFacetReveal;
varying vec3 vTerrainWorldPos;`,
      )
      .replace('#include <fog_fragment>', '// Height-based aerial haze is applied after cel/rim shading below.')
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
vec3 viewDirW = normalize(vViewPosition);
float fresnelRim = pow(1.0 - max(dot(normal, viewDirW), 0.0), 3.2);
float litLuma = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
float celBand = smoothstep(0.50, 0.68, litLuma);
gl_FragColor.rgb += gl_FragColor.rgb * celBand * 0.09;
gl_FragColor.rgb += vec3(1.0, 0.93, 0.78) * fresnelRim * 0.11;

vec3 toFrag = vTerrainWorldPos - cameraPosition;
float hazeDist = length(toFrag);
vec3 rayDir = toFrag / max(hazeDist, 0.001);
float startDist = 1800.0;
float effDist = max(0.0, hazeDist - startDist);
float baseY = 90.0;
float falloff = 0.00085;
float yStart = max(0.0, cameraPosition.y + rayDir.y * min(hazeDist, startDist) - baseY);
float yEnd = max(0.0, vTerrainWorldPos.y - baseY);
float dyHaze = yEnd - yStart;
float avgHeightDensity = abs(dyHaze) > 1.0
  ? (exp(-falloff * yStart) - exp(-falloff * yEnd)) / (falloff * dyHaze)
  : exp(-falloff * 0.5 * (yStart + yEnd));
float farRamp = smoothstep(startDist, 6500.0, hazeDist);
float opticalDepth = 0.000055 * effDist * avgHeightDensity;
float hazeBlend = smoothstep(0.08, 0.50, uReveal);
float hazeAmt = min(0.52, 1.0 - exp(-opticalDepth)) * farRamp * hazeBlend;
float sunAmt = max(dot(rayDir, uSunDir), 0.0);
vec3 alpineHaze = vec3(0.79, 0.88, 0.96);
vec3 sunHaze = vec3(0.99, 0.94, 0.84);
float warmMix = clamp(pow(sunAmt, 4.0) * 0.45 + smoothstep(0.08, -0.05, rayDir.y) * 0.28, 0.0, 0.72);
vec3 hazeCol = mix(alpineHaze, sunHaze, warmMix);
gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeCol, hazeAmt);

float revealBand = 0.14;
float shadedT = smoothstep(vFacetReveal - revealBand * 0.35, vFacetReveal + revealBand * 0.65, uReveal);
if (uReveal <= 0.001) shadedT = 0.0;
if (uReveal >= 0.999) shadedT = 1.0;

if (shadedT < 0.999) {
  vec3 d = fwidth(vBarycentric);
  vec3 a3 = smoothstep(vec3(0.0), d * uWireThickness, vBarycentric);
  float edgeFactor = min(min(a3.x, a3.y), a3.z);

  vec3 paperColor = vec3(0.985, 0.982, 0.968);
  vec3 inkColor = vec3(0.14, 0.16, 0.19);
  vec3 wireframeCol = mix(inkColor, paperColor, edgeFactor);
  float wireFade = 1.0 - exp(-0.0000000001 * hazeDist * hazeDist);
  wireframeCol = mix(wireframeCol, paperColor, wireFade);

  float waveEdge = sin(shadedT * 3.14159265) * (1.0 - edgeFactor);
  vec3 mixed = mix(wireframeCol, gl_FragColor.rgb, shadedT);
  mixed = mix(mixed, vec3(0.88, 0.52, 0.28), waveEdge * 0.42);
  gl_FragColor.rgb = mixed;
}`,
      );
  };

  mat.customProgramCacheKey = () => `ute-terrain-reveal-v2-${lowPower}-${isOuter}`;
  return mat;
}

export function buildTerrain(sampler: TerrainSampler, options?: TerrainBuildOptions): TerrainHandle;
export function buildTerrain(sampler: ElevationSampler, options: DeferredTerrainBuildOptions): TerrainHandle;
export function buildTerrain(sampler: TerrainSampler | ElevationSampler, options?: TerrainBuildOptions | DeferredTerrainBuildOptions): TerrainHandle {
  const deferColors = options !== undefined && 'deferColors' in options && options.deferColors;
  const lowPower = options?.lowPower ?? false;
  const innerRes = lowPower ? 96 : 156;
  const outerRes = lowPower ? 72 : 118;
  const group = new THREE.Group();
  group.name = 'terrain';

  const revealUniform = { value: 0 };

  const inner = buildFacetedTerrainGeometry({
    centerX: 0,
    centerZ: 0,
    widthM: 5200,
    depthM: 5200,
    cols: innerRes,
    rows: innerRes,
    jitterFrac: 0.24,
    sampler,
    isOuter: false,
    seed: 1337,
  });
  const shade = new THREE.Uniform<THREE.DataTexture | null>(null);
  const innerMat = createTerrainRevealMaterial(revealUniform, 1.15, false, lowPower, shade);
  const innerMesh = new THREE.Mesh(inner.geometry, innerMat);
  innerMesh.receiveShadow = true;
  innerMesh.castShadow = false;
  innerMesh.name = 'terrain-inner';
  group.add(innerMesh);

  // Flat CSR 2D spatial grid + direct 2D barycentric intersection over inner terrain triangles
  const posArr = inner.positions;
  const gridMinX = -2600;
  const gridMinZ = -2600;
  const cellSize = 36;
  const invCellSize = 1 / cellSize;
  const gridDim = 146;
  const cellCounts = new Int32Array(gridDim * gridDim);

  for (let o = 0; o < posArr.length; o += 9) {
    const x0 = posArr[o];
    const z0 = posArr[o + 2];
    const x1 = posArr[o + 3];
    const z1 = posArr[o + 5];
    const x2 = posArr[o + 6];
    const z2 = posArr[o + 8];
    const minCx = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.min(x0, x1, x2) - gridMinX) * invCellSize)));
    const maxCx = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.max(x0, x1, x2) - gridMinX) * invCellSize)));
    const minCz = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.min(z0, z1, z2) - gridMinZ) * invCellSize)));
    const maxCz = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.max(z0, z1, z2) - gridMinZ) * invCellSize)));
    for (let cz = minCz; cz <= maxCz; cz++) {
      const rowBase = cz * gridDim;
      for (let cx = minCx; cx <= maxCx; cx++) {
        cellCounts[rowBase + cx]++;
      }
    }
  }

  const cellStart = new Int32Array(gridDim * gridDim + 1);
  let totalRefs = 0;
  for (let i = 0; i < cellCounts.length; i++) {
    cellStart[i] = totalRefs;
    totalRefs += cellCounts[i];
  }
  cellStart[cellCounts.length] = totalRefs;

  const cellCursor = cellStart.slice(0, cellCounts.length);
  const triOffsets = new Int32Array(totalRefs);
  for (let o = 0; o < posArr.length; o += 9) {
    const x0 = posArr[o];
    const z0 = posArr[o + 2];
    const x1 = posArr[o + 3];
    const z1 = posArr[o + 5];
    const x2 = posArr[o + 6];
    const z2 = posArr[o + 8];
    const minCx = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.min(x0, x1, x2) - gridMinX) * invCellSize)));
    const maxCx = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.max(x0, x1, x2) - gridMinX) * invCellSize)));
    const minCz = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.min(z0, z1, z2) - gridMinZ) * invCellSize)));
    const maxCz = Math.max(0, Math.min(gridDim - 1, Math.floor((Math.max(z0, z1, z2) - gridMinZ) * invCellSize)));
    for (let cz = minCz; cz <= maxCz; cz++) {
      const rowBase = cz * gridDim;
      for (let cx = minCx; cx <= maxCx; cx++) {
        triOffsets[cellCursor[rowBase + cx]++] = o;
      }
    }
  }

  function getSurfaceHeight(x: number, z: number): number {
    const gx = Math.floor((x - gridMinX) * invCellSize);
    const gz = Math.floor((z - gridMinZ) * invCellSize);
    if (gx >= 0 && gx < gridDim && gz >= 0 && gz < gridDim) {
      const cell = gz * gridDim + gx;
      const start = cellStart[cell];
      const end = cellStart[cell + 1];
      for (let i = start; i < end; i++) {
        const o = triOffsets[i];
        const ax = posArr[o];
        const az = posArr[o + 2];
        const bx = posArr[o + 3];
        const bz = posArr[o + 5];
        const cx = posArr[o + 6];
        const cz = posArr[o + 8];

        const v0x = cx - ax;
        const v0z = cz - az;
        const v1x = bx - ax;
        const v1z = bz - az;
        const v2x = x - ax;
        const v2z = z - az;

        const denom = v0x * v1z - v1x * v0z;
        if (denom > -1e-8 && denom < 1e-8) continue;
        const invDenom = 1 / denom;
        const u = (v2x * v1z - v1x * v2z) * invDenom;
        if (u < -1e-5 || u > 1 + 1e-5) continue;
        const v = (v0x * v2z - v2x * v0z) * invDenom;
        if (v < -1e-5 || u + v > 1 + 1e-5) continue;

        const ay = posArr[o + 1];
        const by = posArr[o + 4];
        const cy = posArr[o + 7];
        return ay + u * (cy - ay) + v * (by - ay);
      }
    }
    return sampler.getHeight(x, z);
  }

  const outer = buildFacetedTerrainGeometry({
    centerX: -5500,
    centerZ: 0,
    widthM: 36000,
    depthM: 36000,
    cols: outerRes,
    rows: outerRes,
    jitterFrac: 0.22,
    sampler,
    isOuter: true,
    cutoutHalfW: 2560,
    cutoutHalfD: 2560,
    seed: 7331,
  });
  const outerMat = createTerrainRevealMaterial(revealUniform, 1.05, true, lowPower);
  const outerMesh = new THREE.Mesh(outer.geometry, outerMat);
  outerMesh.receiveShadow = false;
  outerMesh.name = 'terrain-outer';
  group.add(outerMesh);

  let innerColorsReady = false;
  let outerColorsReady = false;

  if (!deferColors && 'sampleLandcover' in sampler) {
    populateFacetColors(inner, sampler, false);
    populateFacetColors(outer, sampler, true);
    innerColorsReady = true;
    outerColorsReady = true;
  }

  let forcedWireframe = false;

  function hydrateInnerColors(fullSampler: TerrainSampler): void {
    if (innerColorsReady) return;
    populateFacetColors(inner, fullSampler, false);
    innerColorsReady = true;
  }

  function hydrateOuterColors(fullSampler: TerrainSampler): void {
    if (outerColorsReady) return;
    populateFacetColors(outer, fullSampler, true);
    outerColorsReady = true;
  }

  return {
    group,
    getSurfaceHeight,
    shadeGround(props) {
      shade.value = groundShade(props, lowPower || options?.lowResShadows ? 1024 : 2048);
    },
    hydrateInnerColors,
    hydrateOuterColors,
    hydrateColors(fullSampler: TerrainSampler) {
      hydrateInnerColors(fullSampler);
      hydrateOuterColors(fullSampler);
    },
    setReveal(value: number) {
      revealUniform.value = forcedWireframe ? 0 : Math.max(0, Math.min(1, value));
    },
    updateBuild(buildProgress: number) {
      if (forcedWireframe) {
        revealUniform.value = 0;
        return;
      }
      const t = Math.max(0, Math.min(1, (buildProgress - 0.06) / 0.56));
      revealUniform.value = t;
    },
    setWireframeOnly(wireframeOnly: boolean) {
      forcedWireframe = wireframeOnly;
      if (wireframeOnly) revealUniform.value = 0;
    },
  };
}
