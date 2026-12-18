import * as THREE from 'three';

export interface TrailPoint3D {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface PickableTrail<T> {
  readonly value: T;
  readonly points: ReadonlyArray<TrailPoint3D>;
  /** World-space half-width of the rendered trail ribbon (meters). */
  readonly halfWidthM?: number;
}

export interface TrailPicker<T> {
  pick(screenX: number, screenY: number, viewportW: number, viewportH: number, camera: THREE.PerspectiveCamera, maxDistPx?: number): T | null;
}

interface IndexedTrail<T> {
  value: T;
  points: ReadonlyArray<TrailPoint3D>;
  halfWidthM: number;
  cx: number;
  cy: number;
  cz: number;
  radius: number;
}

interface HitCandidate<T> {
  value: T;
  onRibbon: boolean;
  distPx: number;
  depth: number;
  hx: number;
  hy: number;
  hz: number;
}

const DEFAULT_HALF_WIDTH_M = 4.1;
const DEFAULT_MAX_DIST_PX = 12;
const OCCLUSION_MARGIN_M = 3.0;
const OCCLUSION_END_CLEARANCE_M = 12.0;

function isOccludedByTerrain(camX: number, camY: number, camZ: number, hx: number, hy: number, hz: number, getHeight: (x: number, z: number) => number): boolean {
  const dx = hx - camX;
  const dy = hy - camY;
  const dz = hz - camZ;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= OCCLUSION_END_CLEARANCE_M * 2) return false;

  const maxT = 1 - OCCLUSION_END_CLEARANCE_M / dist;
  const steps = Math.min(48, Math.max(8, Math.ceil(dist / 25)));
  for (let i = 1; i <= steps; i++) {
    const t = (i / (steps + 1)) * maxT;
    const sx = camX + dx * t;
    const sy = camY + dy * t;
    const sz = camZ + dz * t;
    if (getHeight(sx, sz) > sy + OCCLUSION_MARGIN_M) {
      return true;
    }
  }
  return false;
}

/**
 * Picks the trail ribbon under a screen coordinate using screen-space distance to projected
 * 3D trail polylines (expanding to the projected ribbon width when zoomed in) and optional
 * terrain heightfield occlusion so trails hidden behind ridges cannot be clicked through them.
 */
export function createTrailPicker<T>(trails: ReadonlyArray<PickableTrail<T>>, getHeight?: (x: number, z: number) => number): TrailPicker<T> {
  const indexed: IndexedTrail<T>[] = [];
  for (const trail of trails) {
    if (trail.points.length < 2) continue;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const p of trail.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.z < minZ) minZ = p.z;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
      if (p.z > maxZ) maxZ = p.z;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const radius = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5;
    indexed.push({
      value: trail.value,
      points: trail.points,
      halfWidthM: trail.halfWidthM ?? DEFAULT_HALF_WIDTH_M,
      cx,
      cy,
      cz,
      radius,
    });
  }

  return {
    pick(screenX, screenY, viewportW, viewportH, camera, maxDistPx = DEFAULT_MAX_DIST_PX) {
      if (viewportW <= 0 || viewportH <= 0 || indexed.length === 0) return null;

      camera.updateMatrixWorld();
      const v = camera.matrixWorldInverse.elements;
      const p = camera.projectionMatrix.elements;
      const near = Math.max(0.01, camera.near);
      const far = camera.far;
      const halfW = viewportW * 0.5;
      const halfH = viewportH * 0.5;
      const focalLenPx = Math.max(Math.abs(p[0]) * halfW, Math.abs(p[5]) * halfH);
      const camX = camera.position.x;
      const camY = camera.position.y;
      const camZ = camera.position.z;

      const candidates: HitCandidate<T>[] = [];

      for (const entry of indexed) {
        const cvx = v[0] * entry.cx + v[4] * entry.cy + v[8] * entry.cz + v[12];
        const cvy = v[1] * entry.cx + v[5] * entry.cy + v[9] * entry.cz + v[13];
        const cvz = v[2] * entry.cx + v[6] * entry.cy + v[10] * entry.cz + v[14];
        const centerDepth = -cvz;
        const boundR = entry.radius + entry.halfWidthM;
        if (centerDepth + boundR < near || centerDepth - boundR > far) continue;

        if (centerDepth > boundR + near) {
          const ccx = p[0] * cvx + p[4] * cvy + p[8] * cvz + p[12];
          const ccy = p[1] * cvx + p[5] * cvy + p[9] * cvz + p[13];
          const ccw = p[3] * cvx + p[7] * cvy + p[11] * cvz + p[15];
          const csx = (ccx / ccw + 1) * halfW;
          const csy = (1 - ccy / ccw) * halfH;
          const offAxis = Math.hypot(cvx, cvy) / centerDepth;
          const projR = (boundR * (1 + offAxis) * focalLenPx) / (centerDepth - boundR);
          if (Math.hypot(csx - screenX, csy - screenY) > projR + maxDistPx) continue;
        }

        const pts = entry.points;
        let prevPt = pts[0];
        let prevVx = v[0] * prevPt.x + v[4] * prevPt.y + v[8] * prevPt.z + v[12];
        let prevVy = v[1] * prevPt.x + v[5] * prevPt.y + v[9] * prevPt.z + v[13];
        let prevVz = v[2] * prevPt.x + v[6] * prevPt.y + v[10] * prevPt.z + v[14];

        for (let i = 1; i < pts.length; i++) {
          const currPt = pts[i];
          const currVx = v[0] * currPt.x + v[4] * currPt.y + v[8] * currPt.z + v[12];
          const currVy = v[1] * currPt.x + v[5] * currPt.y + v[9] * currPt.z + v[13];
          const currVz = v[2] * currPt.x + v[6] * currPt.y + v[10] * currPt.z + v[14];

          let da = -prevVz;
          let db = -currVz;
          if (da >= near || db >= near) {
            let ax = prevVx;
            let ay = prevVy;
            let az = prevVz;
            let wAx = prevPt.x;
            let wAy = prevPt.y;
            let wAz = prevPt.z;

            let bx = currVx;
            let by = currVy;
            let bz = currVz;
            let wBx = currPt.x;
            let wBy = currPt.y;
            let wBz = currPt.z;

            if (da < near) {
              const tClip = (near - da) / (db - da);
              ax += (bx - ax) * tClip;
              ay += (by - ay) * tClip;
              az = -near;
              wAx += (wBx - wAx) * tClip;
              wAy += (wBy - wAy) * tClip;
              wAz += (wBz - wAz) * tClip;
              da = near;
            } else if (db < near) {
              const tClip = (near - db) / (da - db);
              bx += (ax - bx) * tClip;
              by += (ay - by) * tClip;
              bz = -near;
              wBx += (wAx - wBx) * tClip;
              wBy += (wAy - wBy) * tClip;
              wBz += (wAz - wBz) * tClip;
              db = near;
            }

            const cAx = p[0] * ax + p[4] * ay + p[8] * az + p[12];
            const cAy = p[1] * ax + p[5] * ay + p[9] * az + p[13];
            const cAw = p[3] * ax + p[7] * ay + p[11] * az + p[15];
            const sAx = (cAx / cAw + 1) * halfW;
            const sAy = (1 - cAy / cAw) * halfH;

            const cBx = p[0] * bx + p[4] * by + p[8] * bz + p[12];
            const cBy = p[1] * bx + p[5] * by + p[9] * bz + p[13];
            const cBw = p[3] * bx + p[7] * by + p[11] * bz + p[15];
            const sBx = (cBx / cBw + 1) * halfW;
            const sBy = (1 - cBy / cBw) * halfH;

            const sdx = sBx - sAx;
            const sdy = sBy - sAy;
            const sLenSq = sdx * sdx + sdy * sdy;
            const t = sLenSq > 1e-6 ? Math.max(0, Math.min(1, ((screenX - sAx) * sdx + (screenY - sAy) * sdy) / sLenSq)) : 0;
            const distPx = Math.hypot(screenX - (sAx + sdx * t), screenY - (sAy + sdy * t));

            const invWA = 1 / cAw;
            const invWB = 1 / cBw;
            const u = (t * invWB) / ((1 - t) * invWA + t * invWB);
            const depth = da + (db - da) * u;
            if (depth <= far) {
              const ribbonHalfPx = (entry.halfWidthM * focalLenPx) / depth;
              const thresholdPx = Math.max(maxDistPx, ribbonHalfPx);
              if (distPx <= thresholdPx) {
                candidates.push({
                  value: entry.value,
                  onRibbon: distPx <= ribbonHalfPx,
                  distPx,
                  depth,
                  hx: wAx + (wBx - wAx) * u,
                  hy: wAy + (wBy - wAy) * u,
                  hz: wAz + (wBz - wAz) * u,
                });
              }
            }
          }

          prevPt = currPt;
          prevVx = currVx;
          prevVy = currVy;
          prevVz = currVz;
        }
      }

      if (candidates.length === 0) return null;

      candidates.sort((a, b) => {
        if (a.onRibbon !== b.onRibbon) return a.onRibbon ? -1 : 1;
        if (a.onRibbon) {
          if (Math.abs(a.depth - b.depth) > 12) return a.depth - b.depth;
          return a.distPx - b.distPx;
        }
        if (Math.abs(a.distPx - b.distPx) > 1.5) return a.distPx - b.distPx;
        return a.depth - b.depth;
      });

      if (!getHeight) return candidates[0].value;

      for (const hit of candidates) {
        if (!isOccludedByTerrain(camX, camY, camZ, hit.hx, hit.hy, hit.hz, getHeight)) {
          return hit.value;
        }
      }
      return null;
    },
  };
}
