import { readFileSync } from 'node:fs';
import path from 'node:path';
import { decodeElevationOnly } from './binaryLoader';
import { createElevationSampler } from './projection';

export interface WireframePosterGrid {
  cx: number;
  cz: number;
  w: number;
  d: number;
  n: number;
  min: number;
  span: number;
  /** Base64-encoded Uint8Array (row-major n×n) quantized linearly in [min, min + span]. */
  b64: string;
}

export interface WireframePosterData {
  camY: number;
  lookY: number;
  inner: WireframePosterGrid;
  outer: WireframePosterGrid;
}

function encodeGrid(cx: number, cz: number, w: number, d: number, n: number, sampleY: (x: number, z: number) => number): WireframePosterGrid {
  const vals = new Float32Array(n * n);
  const minX = cx - w * 0.5;
  const minZ = cz - d * 0.5;
  const stepX = w / (n - 1);
  const stepZ = d / (n - 1);
  let min = Infinity;
  let max = -Infinity;
  for (let r = 0; r < n; r++) {
    const z = minZ + r * stepZ;
    for (let c = 0; c < n; c++) {
      const y = sampleY(minX + c * stepX, z);
      vals[r * n + c] = y;
      if (y < min) min = y;
      if (y > max) max = y;
    }
  }
  const span = Math.max(1, max - min);
  const bytes = Buffer.allocUnsafe(n * n);
  const inv = 255 / span;
  for (let i = 0; i < vals.length; i++) {
    bytes[i] = Math.max(0, Math.min(255, Math.round((vals[i] - min) * inv)));
  }
  return {
    cx,
    cz,
    w,
    d,
    n,
    min: Math.round(min * 10) / 10,
    span: Math.round(span * 10) / 10,
    b64: bytes.toString('base64'),
  };
}

let cachedPoster: WireframePosterData | null = null;

/** Build-time snapshot of coarse inner/outer elevation grids for the instant HTML wireframe canvas. */
export function buildWireframePosterData(): WireframePosterData {
  if (cachedPoster) return cachedPoster;
  const binPath = path.resolve(process.cwd(), 'public/data/tour3d-world.bin');
  const raw = readFileSync(binPath);
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  const { elevation } = decodeElevationOnly(ab);
  const sampler = createElevationSampler(elevation);

  cachedPoster = {
    camY: Math.round((sampler.getHeight(1020, -760) + 390) * 10) / 10,
    lookY: Math.round((sampler.getHeight(-460, 15) + 125) * 10) / 10,
    inner: encodeGrid(0, 0, 5200, 5200, 36, (x, z) => sampler.getHeight(x, z)),
    outer: encodeGrid(-5500, 0, 36000, 36000, 36, (x, z) => sampler.getHeight(x, z)),
  };
  return cachedPoster;
}
