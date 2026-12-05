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
  expiresAt: number;
}

/** How long a cached measurement holds without a resize, scroll or press. */
const METRICS_TTL_MS = 500;

const cachedRoots = new WeakMap<HTMLElement, CachedRoot>();
let layoutVersion = 0;
let listenersAttached = false;
let resizeObserver: ResizeObserver | null = null;

function invalidateLayout(): void {
  layoutVersion += 1;
}

function ensureBrowserObservers(): ResizeObserver | null {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return null;
  if (!listenersAttached) {
    listenersAttached = true;
    window.addEventListener('resize', invalidateLayout, { passive: true });
    window.addEventListener('scroll', invalidateLayout, { capture: true, passive: true });
    window.addEventListener('pointerdown', invalidateLayout, { capture: true, passive: true });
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
  // Frame overlays move via React offsets, stage transforms, held drags and CSS
  // arrival animations without changing size, so always read them fresh.
  if (root.hasAttribute('data-canvas-input-overlay')) return measureRoot(root);
  const observer = ensureBrowserObservers();
  if (!observer) return measureRoot(root);
  const now = performance.now();
  let entry = cachedRoots.get(root);
  if (entry?.metrics && entry.layoutVersion === layoutVersion && now < entry.expiresAt) {
    return entry.metrics;
  }
  const metrics = measureRoot(root);
  if (!entry) {
    entry = { metrics, layoutVersion, expiresAt: now + METRICS_TTL_MS };
    cachedRoots.set(root, entry);
    observer.observe(root);
    // A press or re-entry re-reads once so a layout shift before a gesture is never stale.
    const invalidateEntry = () => {
      if (entry) entry.metrics = null;
    };
    root.addEventListener('pointerdown', invalidateEntry, { capture: true, passive: true });
    root.addEventListener('pointerenter', invalidateEntry, { passive: true });
  } else {
    entry.metrics = metrics;
    entry.layoutVersion = layoutVersion;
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
