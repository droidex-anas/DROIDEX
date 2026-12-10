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
  zoom: string;
  expiresAt: number;
  frameScheduled: boolean;
}

/** Upper bound for intra-frame reuse when rAF is throttled or unavailable. */
const FRAME_TTL_MS = 16;

const cachedRoots = new WeakMap<HTMLElement, CachedRoot>();
let layoutVersion = 0;
let listenersAttached = false;
let resizeObserver: ResizeObserver | null = null;

function invalidateLayout(): void {
  layoutVersion += 1;
}

function zoomSignature(): string {
  const rootStyle =
    typeof document !== 'undefined' &&
    typeof document.documentElement.style.getPropertyValue === 'function'
      ? document.documentElement.style
      : null;
  const cssZoom = rootStyle
    ? `${rootStyle.getPropertyValue('--ui-zoom')}\0${rootStyle.getPropertyValue('zoom')}`
    : '';
  const dpr = typeof window !== 'undefined' ? String(window.devicePixelRatio) : '1';
  const viewportScale =
    typeof window !== 'undefined' && window.visualViewport
      ? String(window.visualViewport.scale)
      : '1';
  return `${cssZoom}\0${dpr}\0${viewportScale}`;
}

function scheduleFrameInvalidation(entry: CachedRoot): void {
  if (entry.frameScheduled || typeof requestAnimationFrame !== 'function') return;
  entry.frameScheduled = true;
  requestAnimationFrame(() => {
    entry.frameScheduled = false;
    entry.metrics = null;
  });
}

function ensureBrowserObservers(): ResizeObserver | null {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return null;
  if (!listenersAttached) {
    listenersAttached = true;
    window.addEventListener('resize', invalidateLayout, { passive: true });
    window.addEventListener('scroll', invalidateLayout, { capture: true, passive: true });
    window.addEventListener('pointerdown', invalidateLayout, { capture: true, passive: true });
    window.addEventListener('pointerup', invalidateLayout, { capture: true, passive: true });
    window.addEventListener('pointercancel', invalidateLayout, { capture: true, passive: true });
    window.visualViewport?.addEventListener('resize', invalidateLayout, { passive: true });
    window.visualViewport?.addEventListener('scroll', invalidateLayout, { passive: true });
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
  const zoom = zoomSignature();
  let entry = cachedRoots.get(root);
  if (
    entry?.metrics &&
    entry.layoutVersion === layoutVersion &&
    entry.zoom === zoom &&
    now < entry.expiresAt
  ) {
    return entry.metrics;
  }
  const metrics = measureRoot(root);
  if (!entry) {
    entry = {
      metrics,
      layoutVersion,
      zoom,
      expiresAt: now + FRAME_TTL_MS,
      frameScheduled: false,
    };
    cachedRoots.set(root, entry);
    observer.observe(root);
    // Re-entering the board re-reads once so a layout shift before a gesture is never stale.
    root.addEventListener(
      'pointerenter',
      () => {
        if (entry) entry.metrics = null;
      },
      { passive: true },
    );
  } else {
    entry.metrics = metrics;
    entry.layoutVersion = layoutVersion;
    entry.zoom = zoom;
    entry.expiresAt = now + FRAME_TTL_MS;
  }
  scheduleFrameInvalidation(entry);
  return metrics;
}

/** Convert viewport client pixels to board-local layout pixels, accounting for any active CSS zoom. */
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
