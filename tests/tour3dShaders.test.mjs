import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';
import { decodePackedWorld } from '../src/lib/tour3d/binaryLoader.ts';
import { createElevationSampler, createTerrainSampler } from '../src/lib/tour3d/projection.ts';

async function loadTour3DModules() {
  const pnpmDir = new URL('../node_modules/.pnpm/', import.meta.url);
  const viteDir = fs.readdirSync(pnpmDir).find((entry) => entry.startsWith('vite@'));
  assert.ok(viteDir, 'expected vite package in node_modules/.pnpm');
  const viteEntry = path.join(pnpmDir.pathname, viteDir, 'node_modules/vite/dist/node/index.js');
  const { createServer } = await import(pathToFileURL(viteEntry).href);
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
  const [terrainMod, landmarksMod, propsMod] = await Promise.all([
    vite.ssrLoadModule('/src/lib/tour3d/terrain.ts'),
    vite.ssrLoadModule('/src/lib/tour3d/landmarks.ts'),
    vite.ssrLoadModule('/src/lib/tour3d/props.ts'),
  ]);
  return {
    buildTerrain: terrainMod.buildTerrain,
    buildLandmarks: landmarksMod.buildLandmarks,
    buildProps: propsMod.buildProps,
    close: () => vite.close(),
  };
}

function loadWorld() {
  const buf = fs.readFileSync(new URL('../public/data/tour3d-world.bin', import.meta.url));
  return decodePackedWorld(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

function compileHook(material, shaderLib) {
  const shader = {
    uniforms: {},
    vertexShader: shaderLib.vertexShader,
    fragmentShader: shaderLib.fragmentShader,
  };
  material.onBeforeCompile(shader, {});
  return shader;
}

await test('terrain, water, and foliage shader hooks compile and respect reduced motion', async (t) => {
  const world = loadWorld();
  const elevSampler = createElevationSampler(world.elevation);
  const terrainSampler = createTerrainSampler(world.elevation, world.landcover, world.osm);
  const mods = await loadTour3DModules();

  try {
    await t.test('terrain injects height-based aerial haze for standard and lambert paths', () => {
      for (const lowPower of [false, true]) {
        const shaderLib = lowPower ? THREE.ShaderLib.lambert : THREE.ShaderLib.standard;
        const terrain = mods.buildTerrain(elevSampler, { deferColors: true, lowPower });
        const inner = terrain.group.getObjectByName('terrain-inner');
        const outer = terrain.group.getObjectByName('terrain-outer');
        assert.ok(inner instanceof THREE.Mesh && outer instanceof THREE.Mesh);

        for (const { mesh, isOuter } of [
          { mesh: inner, isOuter: false },
          { mesh: outer, isOuter: true },
        ]) {
          const mat = mesh.material;
          assert.ok(mat instanceof THREE.MeshStandardMaterial || mat instanceof THREE.MeshLambertMaterial);
          assert.equal(mat.customProgramCacheKey(), `ute-terrain-reveal-v2-${lowPower}-${isOuter}`);
          const shader = compileHook(mat, shaderLib);
          assert.ok(shader.uniforms.uSunDir, 'expected uSunDir uniform');
          assert.match(shader.vertexShader, /varying vec3 vTerrainWorldPos;/);
          assert.equal((shader.vertexShader.match(/vTerrainWorldPos = /g) ?? []).length, 1, 'expected single vTerrainWorldPos assignment');
          assert.doesNotMatch(shader.fragmentShader, /#include <fog_fragment>/);
          assert.match(shader.fragmentShader, /avgHeightDensity/);
          assert.match(shader.fragmentShader, /alpineHaze/);
          assert.match(shader.fragmentShader, /wireFade/);
        }
      }
    });

    await t.test('Vindicator Pond water shader animates and respects prefers-reduced-motion', () => {
      const landmarks = mods.buildLandmarks(world.osm, [], terrainSampler, [], false, { deferHouses: true });
      const pond = landmarks.group.getObjectByName('vindicator-pond-water');
      assert.ok(pond instanceof THREE.Mesh, 'expected vindicator-pond-water mesh');
      const mat = pond.material;
      assert.ok(mat instanceof THREE.MeshStandardMaterial);
      assert.equal(mat.flatShading, false);
      assert.equal(mat.customProgramCacheKey(), 'ute-pond-water');

      const shader = compileHook(mat, THREE.ShaderLib.standard);
      assert.equal(shader.uniforms.uTime.value, 0);
      assert.match(shader.vertexShader, /vPondPos = position\.xz;/);
      assert.match(shader.fragmentShader, /uniform float uTime;/);
      assert.match(shader.fragmentShader, /fresnel/);
      assert.match(shader.fragmentShader, /skyRefl/);
      assert.ok(shader.fragmentShader.indexOf('skyRefl') < shader.fragmentShader.indexOf('#include <opaque_fragment>'), 'expected water shading before opaque_fragment');

      landmarks.updateLive?.(0.016, 4.2, 1);
      assert.equal(shader.uniforms.uTime.value, 4.2);

      const prevWindow = globalThis.window;
      try {
        // SAFETY: Minimal window stub providing matchMedia for reduced-motion branch verification in Node.
        globalThis.window = {
          matchMedia: (query) => ({ matches: query === '(prefers-reduced-motion: reduce)' }),
        };
        const reduced = mods.buildLandmarks(world.osm, [], terrainSampler, [], false, { deferHouses: true });
        const reducedPond = reduced.group.getObjectByName('vindicator-pond-water');
        assert.ok(reducedPond instanceof THREE.Mesh && reducedPond.material instanceof THREE.MeshStandardMaterial);
        const reducedShader = compileHook(reducedPond.material, THREE.ShaderLib.standard);
        reduced.updateLive?.(0.016, 4.2, 1);
        assert.equal(reducedShader.uniforms.uTime.value, 0);
      } finally {
        if (prevWindow === undefined) delete globalThis.window;
        else globalThis.window = prevWindow;
      }
    });

    await t.test('foliage and meadow sway shaders apply only to foliage batches and advance uWindTime', () => {
      const props = mods.buildProps(terrainSampler, [], [], [], world.osm.roads, world.osm.buildings, false, { deferSecondary: false });
      const crowns = props.group.getObjectByName('Ponderosa crowns 1');
      const meadow = props.group.getObjectByName('Meadow 0');
      const rock = props.group.getObjectByName('Sandstone rock 1');
      const trunks = props.group.getObjectByName('Ponderosa trunks');
      assert.ok(crowns instanceof THREE.InstancedMesh, 'expected Ponderosa crowns 1');
      assert.ok(meadow instanceof THREE.InstancedMesh, 'expected Meadow 0');
      assert.ok(rock instanceof THREE.InstancedMesh, 'expected Sandstone rock 1');
      assert.ok(trunks instanceof THREE.InstancedMesh, 'expected Ponderosa trunks');

      assert.ok(crowns.material instanceof THREE.MeshStandardMaterial);
      assert.ok(meadow.material instanceof THREE.MeshStandardMaterial);
      assert.ok(rock.material instanceof THREE.MeshStandardMaterial);
      assert.ok(trunks.material instanceof THREE.MeshStandardMaterial);

      assert.equal(crowns.material.customProgramCacheKey(), 'ute-foliage-sway');
      assert.equal(meadow.material.customProgramCacheKey(), 'ute-meadow-sway');

      const crownShader = compileHook(crowns.material, THREE.ShaderLib.standard);
      const meadowShader = compileHook(meadow.material, THREE.ShaderLib.standard);
      const rockShader = compileHook(rock.material, THREE.ShaderLib.standard);
      const trunkShader = compileHook(trunks.material, THREE.ShaderLib.standard);

      assert.match(crownShader.vertexShader, /uWindTime/);
      assert.match(crownShader.vertexShader, /worldWind/);
      assert.match(meadowShader.vertexShader, /uWindTime/);
      assert.match(meadowShader.vertexShader, /worldWind/);
      assert.doesNotMatch(rockShader.vertexShader, /uWindTime|worldWind/);
      assert.doesNotMatch(trunkShader.vertexShader, /uWindTime|worldWind/);

      props.updateLive?.(0.016, 3.5, 1);
      assert.equal(crownShader.uniforms.uWindTime.value, 3.5);
      assert.equal(meadowShader.uniforms.uWindTime.value, 3.5);
    });
  } finally {
    await mods.close();
  }
});
