import type { WorldPoint2D } from './types';

/** How far outside the park outline a fix may be and still count (trailhead lots sit just outside it). */
export const PARK_BUFFER_M = 150;
/** Fixes looser than this get the blue "we're not sure" accuracy outline. */
export const ACCURACY_OUTLINE_M = 50;
/** Fixes looser than this are not shown at all. */
export const ACCURACY_MAX_M = 150;
/** Give up on the first fix after this long. */
export const FIRST_FIX_TIMEOUT_MS = 20_000;

function distanceToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  const t = lenSq > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq)) : 0;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function insidePolygon(x: number, z: number, poly: WorldPoint2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i];
    const [xj, zj] = poly[j];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** 0 when the point is inside any polygon, otherwise the distance in meters to the nearest polygon edge. */
export function distanceOutsidePolygons(x: number, z: number, polygons: WorldPoint2D[][]): number {
  let best = Infinity;
  for (const poly of polygons) {
    if (poly.length < 3) continue;
    if (insidePolygon(x, z, poly)) return 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      best = Math.min(best, distanceToSegment(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
    }
  }
  return best;
}

export function isWithinParkArea(x: number, z: number, polygons: WorldPoint2D[][], bufferM = PARK_BUFFER_M): boolean {
  return distanceOutsidePolygons(x, z, polygons) <= bufferM;
}

export type LocateStatus = 'idle' | 'locating' | 'tracking';

export type LocateNoticeKind = 'outside' | 'denied' | 'unavailable' | 'timeout' | 'imprecise' | 'unsupported';

export interface LocateNotice {
  kind: LocateNoticeKind;
  message: string;
  /** Stays until dismissed (the user has to go do something). */
  sticky: boolean;
}

export interface LocateFix {
  x: number;
  z: number;
  accuracy: number;
  /** Degrees clockwise from true north, when the device reports it while moving. */
  heading: number | null;
  /** Meters per second, when reported. */
  speed: number | null;
}

export interface RawPosition {
  latitude: number;
  longitude: number;
  accuracy: number;
  heading: number | null;
  speed: number | null;
}

/** Mirrors GeolocationPositionError codes. */
export interface RawPositionError {
  code: number;
}

export interface LocationSource {
  /** Starts delivering positions. Returns a function that stops them. */
  watch(onPosition: (pos: RawPosition) => void, onError: (err: RawPositionError) => void): () => void;
}

export type TimerHandle = ReturnType<typeof setTimeout>;

export interface LocateControllerOptions {
  source: LocationSource | null;
  toWorld: (lat: number, lon: number) => WorldPoint2D;
  /** `extraM` widens the supported area, used to ask "could any part of this fix's error circle be in the park?" */
  isSupportedArea: (x: number, z: number, extraM?: number) => boolean;
  onStatus: (status: LocateStatus) => void;
  onFix: (fix: LocateFix) => void;
  onNotice: (notice: LocateNotice | null) => void;
  deniedMessage?: string;
  firstFixTimeoutMs?: number;
  setTimer?: (fn: () => void, ms: number) => TimerHandle;
  clearTimer?: (handle: TimerHandle) => void;
}

export interface LocateController {
  getStatus(): LocateStatus;
  start(): void;
  stop(): void;
  /** Stop listening (tab hidden) but keep the marker and state. */
  suspend(): void;
  /** Start listening again after suspend() if Find Me was on. */
  resume(): void;
}

const PERMISSION_DENIED = 1;

export const NOTICE_TEXT = {
  outside: 'Find Me only works in and around Ute Valley Park.',
  denied: "Location access is blocked for this site. Allow it in your browser's site settings, then tap Find me again.",
  unavailable: "Couldn't get your location. Check that location services are on, then try again.",
  timeout: "Couldn't find your location. Try again with a clear view of the sky.",
  imprecise: (best: number) => `Your GPS signal is too weak to place you (±${Math.round(best)} m). Try again with a clear view of the sky.`,
  unsupported: "This browser can't share your location.",
} as const;

export function createLocateController(options: LocateControllerOptions): LocateController {
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number): TimerHandle => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: TimerHandle) => clearTimeout(handle));
  const timeoutMs = options.firstFixTimeoutMs ?? FIRST_FIX_TIMEOUT_MS;

  let status: LocateStatus = 'idle';
  let stopWatch: (() => void) | null = null;
  let timer: TimerHandle | null = null;
  let bestCoarseAccuracy = Infinity;
  // Each watch gets a generation so a late callback from a cancelled watch is ignored.
  let generation = 0;

  function setStatus(next: LocateStatus): void {
    if (status === next) return;
    status = next;
    options.onStatus(next);
  }

  function clearFirstFixTimer(): void {
    if (timer !== null) clearTimer(timer);
    timer = null;
  }

  function unwatch(): void {
    generation++;
    stopWatch?.();
    stopWatch = null;
  }

  function fail(notice: LocateNotice): void {
    stop();
    options.onNotice(notice);
  }

  function handlePosition(pos: RawPosition): void {
    if (!Number.isFinite(pos.latitude) || !Number.isFinite(pos.longitude)) return;
    const accuracy = Number.isFinite(pos.accuracy) ? pos.accuracy : Infinity;
    const [x, z] = options.toWorld(pos.latitude, pos.longitude);
    if (accuracy > ACCURACY_MAX_M) {
      // Too coarse to draw. If even its whole error circle misses the park (e.g. IP geolocation from
      // home), say so now instead of waiting out the timer. Otherwise keep waiting for a better fix;
      // while tracking, keep the last good one rather than reacting to a one-off wild reading.
      if (status === 'locating' && Number.isFinite(accuracy) && !options.isSupportedArea(x, z, accuracy)) {
        fail({ kind: 'outside', message: NOTICE_TEXT.outside, sticky: false });
        return;
      }
      bestCoarseAccuracy = Math.min(bestCoarseAccuracy, accuracy);
      return;
    }
    if (!options.isSupportedArea(x, z)) {
      fail({ kind: 'outside', message: NOTICE_TEXT.outside, sticky: false });
      return;
    }
    clearFirstFixTimer();
    if (status === 'locating') options.onNotice(null);
    setStatus('tracking');
    const heading = pos.heading !== null && Number.isFinite(pos.heading) ? pos.heading : null;
    const speed = pos.speed !== null && Number.isFinite(pos.speed) ? pos.speed : null;
    options.onFix({ x, z, accuracy, heading, speed });
  }

  function handleError(err: RawPositionError): void {
    if (err.code === PERMISSION_DENIED) {
      fail({ kind: 'denied', message: options.deniedMessage ?? NOTICE_TEXT.denied, sticky: true });
      return;
    }
    // Brief signal loss while tracking is normal; keep the last good position.
    if (status === 'locating') {
      fail({ kind: 'unavailable', message: NOTICE_TEXT.unavailable, sticky: false });
    }
  }

  function watch(): void {
    if (!options.source) return;
    unwatch();
    const gen = generation;
    stopWatch = options.source.watch(
      (pos) => {
        if (gen === generation) handlePosition(pos);
      },
      (err) => {
        if (gen === generation) handleError(err);
      },
    );
  }

  function start(): void {
    if (status !== 'idle') return;
    if (!options.source) {
      options.onNotice({ kind: 'unsupported', message: NOTICE_TEXT.unsupported, sticky: false });
      return;
    }
    options.onNotice(null);
    bestCoarseAccuracy = Infinity;
    setStatus('locating');
    armFirstFixTimer();
    watch();
  }

  function armFirstFixTimer(): void {
    clearFirstFixTimer();
    timer = setTimer(() => {
      timer = null;
      if (status !== 'locating') return;
      if (Number.isFinite(bestCoarseAccuracy)) {
        fail({ kind: 'imprecise', message: NOTICE_TEXT.imprecise(bestCoarseAccuracy), sticky: false });
      } else {
        fail({ kind: 'timeout', message: NOTICE_TEXT.timeout, sticky: false });
      }
    }, timeoutMs);
  }

  function stop(): void {
    clearFirstFixTimer();
    unwatch();
    setStatus('idle');
  }

  return {
    getStatus: () => status,
    start,
    stop,
    suspend() {
      if (status === 'idle') return;
      // Don't let the first-fix timeout expire while the tab is hidden; it restarts on resume.
      clearFirstFixTimer();
      unwatch();
    },
    resume() {
      if (status === 'idle' || stopWatch) return;
      if (status === 'locating') armFirstFixTimer();
      watch();
    },
  };
}

/** The real device location, via navigator.geolocation. */
export function browserLocationSource(geo: Geolocation): LocationSource {
  return {
    watch(onPosition, onError) {
      const id = geo.watchPosition(
        (p) =>
          onPosition({
            latitude: p.coords.latitude,
            longitude: p.coords.longitude,
            accuracy: p.coords.accuracy,
            heading: p.coords.heading,
            speed: p.coords.speed,
          }),
        (e) => onError({ code: e.code }),
        { enableHighAccuracy: true, maximumAge: 5000 },
      );
      return () => geo.clearWatch(id);
    },
  };
}

export interface FakeLocationSource extends LocationSource {
  /** Move the fake device. Delivered to the active watcher, if any. */
  push(lat: number, lon: number, accuracy?: number): void;
}

/**
 * Debug stand-in for GPS, enabled with `?fakeGps=lat,lon[,accuracy]`,
 * or `?fakeGps=denied` / `?fakeGps=unavailable` to exercise the error paths.
 */
export function parseFakeGps(param: string | null): FakeLocationSource | null {
  if (param === null) return null;
  const trimmed = param.trim().toLowerCase();
  let current: RawPosition | null = null;
  let errorCode: number | null = null;
  if (trimmed === 'denied') errorCode = PERMISSION_DENIED;
  else if (trimmed === 'unavailable') errorCode = 2;
  else {
    const [lat, lon, acc] = trimmed.split(',').map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    current = { latitude: lat, longitude: lon, accuracy: Number.isFinite(acc) ? acc : 8, heading: null, speed: null };
  }

  let listener: ((pos: RawPosition) => void) | null = null;
  return {
    watch(onPosition, onError) {
      listener = onPosition;
      const handle = setTimeout(() => {
        if (errorCode !== null) onError({ code: errorCode });
        else if (current) onPosition(current);
      }, 350);
      return () => {
        clearTimeout(handle);
        if (listener === onPosition) listener = null;
      };
    },
    push(lat, lon, accuracy = 8) {
      const prev = current;
      let heading: number | null = null;
      let speed: number | null = null;
      if (prev) {
        const dNorth = (lat - prev.latitude) * 111132.92;
        const dEast = (lon - prev.longitude) * 111319.49 * Math.cos((lat * Math.PI) / 180);
        if (Math.hypot(dNorth, dEast) > 0.5) {
          heading = ((Math.atan2(dEast, dNorth) * 180) / Math.PI + 360) % 360;
          speed = 1.4;
        }
      }
      errorCode = null;
      current = { latitude: lat, longitude: lon, accuracy, heading, speed };
      listener?.(current);
    },
  };
}
