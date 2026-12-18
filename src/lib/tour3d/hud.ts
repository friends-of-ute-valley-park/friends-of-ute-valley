import type { CameraMode, TourLandmarkStop, ZoomLimits } from './tourRig';
import type { MarkerInfo } from './trails';

export interface HudCallbacks {
  onSetCameraMode: (mode: CameraMode) => CameraMode;
  onTogglePlay: () => boolean;
  onToggleTrailColorMode: () => 'scenic' | 'difficulty';
  onScrubProgress: (t: number) => void;
  onJumpStop: (stopId: string) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetNorth: () => void;
  onCloseMarker: () => void;
  onLocate: () => void;
}

/** idle: off · locating: waiting for a fix · following: on and centered · tracking: on, user has panned away. */
export type LocateButtonState = 'idle' | 'locating' | 'following' | 'tracking';

/** What the bottom readout says about the trail under the user's fix. */
export type CurrentTrailDisplay = { kind: 'on'; name: string; difficulty: string } | { kind: 'off' } | { kind: 'approximate' };

const TRAIL_LEVELS = new Map<string, { label: string; color: string }>([
  ['easiest', { label: 'Easy', color: '#3ca25f' }],
  ['easy', { label: 'Easy', color: '#3ca25f' }],
  ['intermediate', { label: 'Intermediate', color: '#2f80cb' }],
  ['difficult', { label: 'Difficult', color: '#d64935' }],
  ['extreme', { label: 'Difficult', color: '#d64935' }],
  ['proline', { label: 'Difficult', color: '#d64935' }],
  ['access', { label: 'Access road', color: '#9e8855' }],
]);

export interface HudController {
  setLoadingState(phaseLabel: string, buildProgress: number): void;
  setTourState(progress: number, playing: boolean, mode: CameraMode, azimuthDeg: number, zoomLimits: ZoomLimits): void;
  showMarkerInfo(info: MarkerInfo | null): void;
  setLocateState(state: LocateButtonState): void;
  showLocateNotice(message: string | null, sticky?: boolean): void;
  /** null hides the readout. */
  setCurrentTrail(display: CurrentTrailDisplay | null): void;
}

function getRequiredElement(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required HUD element #${id}`);
  return el;
}

function getRequiredButton(id: string): HTMLButtonElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLButtonElement)) throw new Error(`Missing required button #${id}`);
  return el;
}

function getRequiredInput(id: string): HTMLInputElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLInputElement)) throw new Error(`Missing required input #${id}`);
  return el;
}

function getRequiredAnchor(id: string): HTMLAnchorElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLAnchorElement)) throw new Error(`Missing required anchor #${id}`);
  return el;
}

export function createHud(stops: TourLandmarkStop[], callbacks: HudCallbacks): HudController {
  const statusEl = getRequiredElement('hud-status');
  const modeTourBtn = getRequiredButton('btn-mode-tour');
  const modeFreeBtn = getRequiredButton('btn-mode-free');
  const playBtn = getRequiredButton('btn-play');
  const trailModeBtn = getRequiredButton('btn-trail-mode');
  const zoomInBtn = getRequiredButton('btn-zoom-in');
  const zoomOutBtn = getRequiredButton('btn-zoom-out');
  const compassBtn = getRequiredButton('btn-compass');
  const compassDial = getRequiredElement('compass-dial');
  const scrubber = getRequiredInput('tour-scrubber');
  const stopsContainer = getRequiredElement('landmark-stops');
  const legendEl = getRequiredElement('trail-legend');
  const hintEl = getRequiredElement('controls-hint');
  const hudBottomEl = document.querySelector('.hud-bottom');
  const isTouchUi = window.matchMedia('(pointer: coarse)').matches;

  const markerCard = getRequiredElement('marker-card');
  const markerMeta = getRequiredElement('marker-meta');
  const markerTitle = getRequiredElement('marker-title');
  const markerDesc = getRequiredElement('marker-desc');
  const markerLocation = getRequiredElement('marker-location');
  const markerAmenities = getRequiredElement('marker-amenities');
  const markerDirections = getRequiredAnchor('marker-directions');
  const markerClose = getRequiredButton('marker-close');

  const locateBtn = getRequiredButton('btn-locate');
  const locateLabel = getRequiredElement('locate-label');
  const locateToast = getRequiredElement('locate-toast');
  const locateToastText = getRequiredElement('locate-toast-text');
  const locateToastClose = getRequiredButton('locate-toast-close');
  const locateAnnouncer = getRequiredElement('locate-announcer');
  const currentTrailEl = getRequiredElement('current-trail');
  const currentTrailText = getRequiredElement('current-trail-text');
  let locateToastTimer = 0;

  let isScrubbing = false;
  let lastClosestStopId = '';
  let stopsRowTouched = false;

  stopsContainer.addEventListener(
    'touchstart',
    () => {
      stopsRowTouched = true;
    },
    { passive: true },
  );
  stopsContainer.addEventListener(
    'touchend',
    () => {
      window.setTimeout(() => {
        stopsRowTouched = false;
      }, 1500);
    },
    { passive: true },
  );

  const stopButtons = new Map<string, HTMLButtonElement>();
  for (const stop of stops) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'stop-chip';
    btn.textContent = stop.label;
    btn.addEventListener('click', () => {
      callbacks.onJumpStop(stop.id);
      btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    });
    stopsContainer.appendChild(btn);
    stopButtons.set(stop.id, btn);
  }

  function applyModeUi(mode: CameraMode): void {
    modeTourBtn.classList.toggle('is-active', mode === 'tour');
    modeFreeBtn.classList.toggle('is-active', mode === 'free');
    compassBtn.hidden = mode !== 'free';
    hudBottomEl?.classList.toggle('is-free-roam', mode === 'free');
    if (mode === 'tour') {
      hintEl.textContent = isTouchUi ? 'Drag to scrub · Pinch to zoom · Tap any trail or marker' : 'Drag to scrub tour · Scroll to zoom · Click any trail or marker';
    } else {
      hintEl.textContent = isTouchUi ? '1-finger pan · Pinch zoom · Twist rotate · 2-finger ↑↓ tilt' : 'Drag to pan · Right-drag or Shift+drag to rotate · Scroll to zoom';
    }
  }

  modeTourBtn.addEventListener('click', () => applyModeUi(callbacks.onSetCameraMode('tour')));
  modeFreeBtn.addEventListener('click', () => applyModeUi(callbacks.onSetCameraMode('free')));

  playBtn.addEventListener('click', () => {
    const playing = callbacks.onTogglePlay();
    playBtn.textContent = playing ? 'Pause' : 'Play';
    playBtn.classList.toggle('is-active', playing);
  });

  trailModeBtn.addEventListener('click', () => {
    const mode = callbacks.onToggleTrailColorMode();
    trailModeBtn.textContent = mode === 'scenic' ? 'Trails: Scenic' : 'Trails: Difficulty';
    trailModeBtn.classList.toggle('is-active', mode === 'difficulty');
    legendEl.classList.toggle('is-visible', mode === 'difficulty');
  });

  zoomInBtn.addEventListener('click', () => callbacks.onZoomIn());
  zoomOutBtn.addEventListener('click', () => callbacks.onZoomOut());
  compassBtn.addEventListener('click', () => callbacks.onResetNorth());

  locateBtn.addEventListener('click', () => callbacks.onLocate());
  locateToastClose.addEventListener('click', () => {
    window.clearTimeout(locateToastTimer);
    locateToast.hidden = true;
  });

  markerClose.addEventListener('click', () => {
    markerCard.hidden = true;
    callbacks.onCloseMarker();
  });

  scrubber.addEventListener('pointerdown', () => {
    isScrubbing = true;
  });
  scrubber.addEventListener('pointerup', () => {
    isScrubbing = false;
  });
  scrubber.addEventListener('input', () => {
    callbacks.onScrubProgress(Number(scrubber.value) / 1000);
  });

  type StatusDisplay = { kind: 'hidden' } | { kind: 'visible'; text: string };
  let lastStatus: StatusDisplay | null = null;
  let lastScrubberVal = -1;
  let lastMode: CameraMode | null = null;
  let lastAzimuthStr = '';
  let lastCanZoomIn: boolean | null = null;
  let lastCanZoomOut: boolean | null = null;
  let lastPlayLabel = '';
  let lastPlayActive: boolean | null = null;

  return {
    setLoadingState(phaseLabel: string, buildProgress: number) {
      const next: StatusDisplay = buildProgress >= 0.96 ? { kind: 'hidden' } : { kind: 'visible', text: `${phaseLabel} · ${Math.round(buildProgress * 100)}%` };
      if (lastStatus?.kind === next.kind && (next.kind === 'hidden' || (lastStatus.kind === 'visible' && lastStatus.text === next.text))) {
        return;
      }
      lastStatus = next;
      statusEl.classList.toggle('is-hidden', next.kind === 'hidden');
      if (next.kind === 'visible') {
        statusEl.textContent = next.text;
      }
    },
    setTourState(progress: number, playing: boolean, mode: CameraMode, azimuthDeg: number, zoomLimits: ZoomLimits) {
      if (!isScrubbing) {
        const nextVal = Math.round(progress * 1000);
        if (nextVal !== lastScrubberVal) {
          lastScrubberVal = nextVal;
          scrubber.value = String(nextVal);
        }
      }
      if (mode !== lastMode) {
        lastMode = mode;
        applyModeUi(mode);
      }
      if (mode === 'free') {
        const az = azimuthDeg.toFixed(1);
        if (az !== lastAzimuthStr) {
          lastAzimuthStr = az;
          compassDial.style.transform = `rotate(${az}deg)`;
        }
      }
      if (zoomLimits.canZoomIn !== lastCanZoomIn) {
        lastCanZoomIn = zoomLimits.canZoomIn;
        zoomInBtn.disabled = !zoomLimits.canZoomIn;
      }
      if (zoomLimits.canZoomOut !== lastCanZoomOut) {
        lastCanZoomOut = zoomLimits.canZoomOut;
        zoomOutBtn.disabled = !zoomLimits.canZoomOut;
      }
      const playLabel = mode === 'free' ? 'Resume Tour' : playing ? 'Pause' : 'Play';
      if (playLabel !== lastPlayLabel) {
        lastPlayLabel = playLabel;
        playBtn.textContent = playLabel;
      }
      const playActive = mode === 'tour' && playing;
      if (playActive !== lastPlayActive) {
        lastPlayActive = playActive;
        playBtn.classList.toggle('is-active', playActive);
      }

      let closestId = stops[0]?.id ?? '';
      let minDist = Infinity;
      for (const s of stops) {
        let d = Math.abs(s.t - progress);
        if (d > 0.5) d = 1 - d;
        if (d < minDist) {
          minDist = d;
          closestId = s.id;
        }
      }
      if (closestId !== lastClosestStopId) {
        if (lastClosestStopId) {
          stopButtons.get(lastClosestStopId)?.classList.remove('is-active');
        }
        const activeBtn = stopButtons.get(closestId);
        activeBtn?.classList.add('is-active');
        lastClosestStopId = closestId;
        if (!stopsRowTouched && mode === 'tour') {
          activeBtn?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        }
      }
    },
    setLocateState(state: LocateButtonState) {
      locateBtn.dataset.state = state;
      // One string for the visible text, accessible name, and tooltip, naming what a tap does now.
      const label = state === 'locating' ? 'Finding you…' : state === 'following' ? 'Stop finding me' : state === 'tracking' ? 'Center on me' : 'Find me';
      locateBtn.setAttribute('aria-label', label);
      locateBtn.title = label;
      locateLabel.textContent = label;
    },
    showLocateNotice(message: string | null, sticky = false) {
      window.clearTimeout(locateToastTimer);
      // The always-present announcer is cleared first so a repeated message is read again.
      locateAnnouncer.textContent = '';
      if (!message) {
        locateToast.hidden = true;
        return;
      }
      locateToastText.textContent = message;
      locateToast.hidden = false;
      requestAnimationFrame(() => {
        locateAnnouncer.textContent = message;
      });
      if (!sticky) {
        locateToastTimer = window.setTimeout(() => {
          locateToast.hidden = true;
        }, 6500);
      }
    },
    setCurrentTrail(display: CurrentTrailDisplay | null) {
      if (!display) {
        currentTrailEl.hidden = true;
        currentTrailText.replaceChildren();
        return;
      }
      currentTrailEl.dataset.kind = display.kind;
      currentTrailEl.style.removeProperty('--trail-color');
      if (display.kind === 'on') {
        const level = TRAIL_LEVELS.get(display.difficulty);
        const name = document.createElement('span');
        name.textContent = display.name;
        const nodes: Array<HTMLElement | string> = [name];
        if (level) {
          currentTrailEl.style.setProperty('--trail-color', level.color);
          const levelEl = document.createElement('span');
          levelEl.className = 'current-trail-level';
          levelEl.textContent = level.label;
          nodes.push(' ', levelEl);
        }
        currentTrailText.replaceChildren(...nodes);
        currentTrailEl.title = `You're on ${display.name}`;
      } else {
        const text = display.kind === 'off' ? 'Off trail' : 'Location approximate';
        currentTrailText.textContent = text;
        currentTrailEl.title = text;
      }
      currentTrailEl.hidden = false;
    },
    showMarkerInfo(info: MarkerInfo | null) {
      if (!info) {
        markerCard.hidden = true;
        return;
      }
      markerTitle.textContent = info.title;
      markerDesc.textContent = info.description;

      const metaNodes: HTMLElement[] = [];
      const badge = document.createElement('span');
      badge.className = 'marker-badge';
      badge.textContent = info.subtitle;
      badge.style.background = info.difficultyColor ?? (info.kind === 'landmark' ? '#c68240' : '#4f7a4c');
      metaNodes.push(badge);

      if (info.lengthMiles !== undefined) {
        const len = document.createElement('span');
        len.className = 'marker-stat';
        len.textContent = `${info.lengthMiles.toFixed(2)} mi`;
        metaNodes.push(len);
      }
      if (info.condition) {
        const cond = document.createElement('span');
        cond.className = 'marker-stat';
        cond.textContent = `· ${info.condition}`;
        metaNodes.push(cond);
      }

      markerMeta.replaceChildren(...metaNodes);

      if (info.kind === 'trailhead' && info.location) {
        markerLocation.textContent = info.location;
        markerLocation.hidden = false;
      } else {
        markerLocation.textContent = '';
        markerLocation.hidden = true;
      }

      if (info.kind === 'trailhead' && info.amenities && info.amenities.length > 0) {
        const items: HTMLLIElement[] = [];
        for (const { name, description } of info.amenities) {
          const li = document.createElement('li');
          const label = document.createElement('strong');
          const val = document.createElement('span');
          label.textContent = name === 'Facilities' ? 'Bathrooms & Facilities' : name;
          val.textContent = description;
          li.append(label, val);
          items.push(li);
        }
        markerAmenities.replaceChildren(...items);
        markerAmenities.hidden = false;
      } else {
        markerAmenities.replaceChildren();
        markerAmenities.hidden = true;
      }

      if (info.kind === 'trailhead' && info.directionsLink) {
        markerDirections.href = info.directionsLink;
        markerDirections.hidden = false;
      } else {
        markerDirections.removeAttribute('href');
        markerDirections.hidden = true;
      }

      markerCard.hidden = false;
    },
  };
}
