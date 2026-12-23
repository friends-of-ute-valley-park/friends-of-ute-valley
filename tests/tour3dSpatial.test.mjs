import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { decodePackedWorld } from '../src/lib/tour3d/binaryLoader.ts';
import { createElevationSampler, createTerrainSampler, pointInPolygon } from '../src/lib/tour3d/projection.ts';

async function loadTerrainBuilder() {
  const pnpmDir = new URL('../node_modules/.pnpm/', import.meta.url);
  const viteDir = fs.readdirSync(pnpmDir).find((entry) => entry.startsWith('vite@'));
  assert.ok(viteDir, 'expected vite package in node_modules/.pnpm');
  const viteEntry = path.join(pnpmDir.pathname, viteDir, 'node_modules/vite/dist/node/index.js');
  const { createServer } = await import(pathToFileURL(viteEntry).href);
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
  const terrMod = await vite.ssrLoadModule('/src/lib/tour3d/terrain.ts');
  return { buildTerrain: terrMod.buildTerrain, close: () => vite.close() };
}

function loadWorld() {
  const buf = fs.readFileSync(new URL('../public/data/tour3d-world.bin', import.meta.url));
  return decodePackedWorld(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function bruteSurfaceHeight(positions, x, z, fallback) {
  for (let o = 0; o < positions.length; o += 9) {
    const ax = positions[o];
    const az = positions[o + 2];
    const bx = positions[o + 3];
    const bz = positions[o + 5];
    const cx = positions[o + 6];
    const cz = positions[o + 8];

    const v0x = cx - ax;
    const v0z = cz - az;
    const v1x = bx - ax;
    const v1z = bz - az;
    const v2x = x - ax;
    const v2z = z - az;

    const denom = v0x * v1z - v1x * v0z;
    if (Math.abs(denom) < 1e-8) continue;
    const invDenom = 1 / denom;
    const u = (v2x * v1z - v1x * v2z) * invDenom;
    if (u < -1e-5 || u > 1 + 1e-5) continue;
    const v = (v0x * v2z - v2x * v0z) * invDenom;
    if (v < -1e-5 || u + v > 1 + 1e-5) continue;

    const ay = positions[o + 1];
    const by = positions[o + 4];
    const cy = positions[o + 7];
    return ay + u * (cy - ay) + v * (by - ay);
  }
  return fallback;
}

await test('Z-banded isInsidePark matches brute-force pointInPolygon across 5,000 points and vertices', () => {
  const world = loadWorld();
  const sampler = createTerrainSampler(world.elevation, world.landcover, world.osm);
  const validPolys = world.osm.parkPolygons.filter((poly) => poly.length >= 4);

  const bruteInside = (x, z) => validPolys.some((poly) => pointInPolygon(x, z, poly));

  for (let i = 0; i < 5000; i++) {
    const x = ((i * 191.73) % 3600) - 1600;
    const z = ((i * 263.41) % 2800) - 1550;
    assert.equal(sampler.isInsidePark(x, z), bruteInside(x, z), `mismatch at (${x}, ${z})`);
  }

  for (const poly of validPolys) {
    for (let i = 0; i < poly.length; i++) {
      const [px, pz] = poly[i];
      const [nx, nz] = poly[(i + 1) % poly.length];
      assert.equal(sampler.isInsidePark(px, pz), bruteInside(px, pz), `vertex mismatch at (${px}, ${pz})`);
      const mx = (px + nx) * 0.5;
      const mz = (pz + nz) * 0.5;
      assert.equal(sampler.isInsidePark(mx, mz), bruteInside(mx, mz), `edge midpoint mismatch at (${mx}, ${mz})`);
    }
  }
});

await test('flat CSR getSurfaceHeight matches brute-force triangle lookup across 2,000 points', async () => {
  const world = loadWorld();
  const elevSampler = createElevationSampler(world.elevation);
  const loader = await loadTerrainBuilder();
  try {
    const terrain = loader.buildTerrain(elevSampler, { deferColors: true, lowPower: false });
    const innerMesh = terrain.group.getObjectByName('terrain-inner');
    assert.ok(innerMesh && 'geometry' in innerMesh, 'expected terrain-inner mesh');
    const posAttr = innerMesh.geometry.getAttribute('position');
    const positions = posAttr.array;

    for (let i = 0; i < 2000; i++) {
      const x = ((i * 73.137) % 5400) - 2700;
      const z = ((i * 97.313) % 5400) - 2700;
      const expected = bruteSurfaceHeight(positions, x, z, elevSampler.getHeight(x, z));
      const got = terrain.getSurfaceHeight(x, z);
      assert.ok(Math.abs(got - expected) < 1e-3, `height mismatch at (${x}, ${z}): got=${got} expected=${expected}`);
    }
  } finally {
    await loader.close();
  }
});
