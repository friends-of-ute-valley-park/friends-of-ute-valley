/** Which trail a location fix is on, with hysteresis so junctions and parallel trails don't flicker. */

/** A fix this close to a trail counts as on it, before accuracy widens the radius. */
export const ON_TRAIL_MIN_M = 15;
/** Accuracy widens the on-trail radius, but never past this. */
export const ON_TRAIL_MAX_M = 30;
/** The current trail is kept until the fix is this much farther than the radius from it. */
export const STAY_ON_TRAIL_EXTRA_M = 10;
/** Another trail takes over only when it is at least this much closer than the current one. */
export const SWITCH_TRAIL_MARGIN_M = 8;

export interface TrailLine {
  id: string;
  name: string;
  difficulty: string;
  points: ReadonlyArray<{ x: number; z: number }>;
}

export interface TrailMatch {
  id: string;
  name: string;
  difficulty: string;
}

function distanceToPolyline(px: number, pz: number, points: TrailLine['points']): number {
  let best = Infinity;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - a.x) * dx + (pz - a.z) * dz) / lenSq)) : 0;
    const d = Math.hypot(px - (a.x + t * dx), pz - (a.z + t * dz));
    if (d < best) best = d;
  }
  return best;
}

export interface TrailMatcher {
  /** The trail under a fix, or null when off trail. */
  match(x: number, z: number, accuracy: number): TrailMatch | null;
  reset(): void;
}

export function onTrailRadius(accuracy: number): number {
  return Math.min(ON_TRAIL_MAX_M, Math.max(ON_TRAIL_MIN_M, accuracy));
}

/**
 * Returns a matcher that remembers the last trail it reported. Call `reset()` when tracking stops.
 * Same-named segments (Rockrimmon has four) count as one trail, so walking between them never flickers.
 */
export function createTrailMatcher(trails: TrailLine[]): TrailMatcher {
  let current: TrailMatch | null = null;

  return {
    match(x, z, accuracy) {
      const radius = onTrailRadius(accuracy);
      let nearest: TrailLine | null = null;
      let nearestDist = Infinity;
      let currentDist = Infinity;
      for (const trail of trails) {
        const d = distanceToPolyline(x, z, trail.points);
        if (current && trail.name === current.name && d < currentDist) currentDist = d;
        if (d < nearestDist) {
          nearestDist = d;
          nearest = trail;
        }
      }

      const keepCurrent = current !== null && currentDist <= radius + STAY_ON_TRAIL_EXTRA_M && nearestDist > currentDist - SWITCH_TRAIL_MARGIN_M;
      if (keepCurrent) return current;
      current = nearest && nearestDist <= radius ? { id: nearest.id, name: nearest.name, difficulty: nearest.difficulty } : null;
      return current;
    },
    reset() {
      current = null;
    },
  };
}
