import type { Point } from './canvasGeometry';

interface RootMetrics {
  left: number;
  top: number;
  scaleX: number;
  scaleY: number;
}

interface CachedRoot {
  metrics: RootMetrics | null;
  layoutVersion: number;
  stageVersion: number;
  expiresAt: number;
  inStage: boolean;
}

/** How long a cached measurement holds without a resize, scroll, press or stage move. */
const METRICS_TTL_MS = 500;

const cachedRoots = new WeakMap<HTMLElement, CachedRoot>();
let layoutVersion = 0;
let stageVersion = 0;
let listenersAttached = false;
let resizeObserver: ResizeObserver | null = null;

/** Invalidates cached coordinates for elements carried inside the transformed board stage. */
export function invalidateStageCoordinates(): void {
  stageVersion += 1;
}

function invalidateLayout(): void {
  layoutVersion += 1;
}

function ensureBrowserObservers(): ResizeObserver | null {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return null;
  if (!listenersAttached) {
    listenersAttached = true;
    window.addEventListener('resize', invalidateLayout, { passive: true });
    window.addEventListener('scroll', invalidateLayout, { capture: true, passive: true });
  }
  resizeObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      const cached = cachedRoots.get(entry.target as HTMLElement);
      if (cached) cached.metrics = null;
    }
  });
  return resizeObserver;
}

function measureRoot(root: HTMLElement): RootMetrics {
  const box = root.getBoundingClientRect();
  return {
    left: box.left,
    top: box.top,
    scaleX: box.width === 0 ? 1 : root.offsetWidth / box.width,
    scaleY: box.height === 0 ? 1 : root.offsetHeight / box.height,
  };
}

function rootMetrics(root: HTMLElement): RootMetrics {
  const observer = ensureBrowserObservers();
  if (!observer) return measureRoot(root);
  const now = performance.now();
  let entry = cachedRoots.get(root);
  if (
    entry?.metrics &&
    entry.layoutVersion === layoutVersion &&
    (!entry.inStage || entry.stageVersion === stageVersion) &&
    now < entry.expiresAt
  ) {
    return entry.metrics;
  }
  const metrics = measureRoot(root);
  if (!entry) {
    const inStage = root.hasAttribute('data-canvas-input-overlay');
    entry = { metrics, layoutVersion, stageVersion, expiresAt: now + METRICS_TTL_MS, inStage };
    cachedRoots.set(root, entry);
    observer.observe(root);
    // A new press re-reads once so any layout shift before a gesture is never stale.
    root.addEventListener(
      'pointerdown',
      () => {
        if (entry) entry.metrics = null;
      },
      { capture: true, passive: true },
    );
  } else {
    entry.metrics = metrics;
    entry.layoutVersion = layoutVersion;
    entry.stageVersion = stageVersion;
    entry.expiresAt = now + METRICS_TTL_MS;
  }
  return metrics;
}

/** Client pixels include the app's CSS zoom; board geometry does not. */
export function boardPoint(root: HTMLElement, client: Point): Point {
  const { left, top, scaleX, scaleY } = rootMetrics(root);
  return {
    x: (client.x - left) * scaleX,
    y: (client.y - top) * scaleY,
  };
}

/** Wheel units become board-local pixels before either pan or zoom uses them. */
export function boardWheelDelta(root: HTMLElement, event: WheelEvent): Point {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    const style = getComputedStyle(root);
    const linePx = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2;
    return { x: event.deltaX * linePx, y: event.deltaY * linePx };
  }
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return { x: event.deltaX * root.clientWidth, y: event.deltaY * root.clientHeight };
  }
  const { scaleX, scaleY } = rootMetrics(root);
  return {
    x: event.deltaX * scaleX,
    y: event.deltaY * scaleY,
  };
}
