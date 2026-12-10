import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { boardPoint, boardWheelDelta } from './boardCoordinates';

type ObserverCallback = (entries: Array<{ target: Element }>) => void;

const observedByCallback = new Map<ObserverCallback, Set<Element>>();

class FakeResizeObserver {
  private readonly callback: ObserverCallback;

  constructor(callback: ObserverCallback) {
    this.callback = callback;
    observedByCallback.set(callback, new Set());
  }

  observe(target: Element): void {
    observedByCallback.get(this.callback)?.add(target);
  }

  unobserve(target: Element): void {
    observedByCallback.get(this.callback)?.delete(target);
  }

  disconnect(): void {
    observedByCallback.delete(this.callback);
  }

  static trigger(target: Element): void {
    for (const [callback, targets] of observedByCallback) {
      if (targets.has(target)) callback([{ target }]);
    }
  }
}

class FakeWheelEvent {
  static readonly DOM_DELTA_PIXEL = 0;
  static readonly DOM_DELTA_LINE = 1;
  static readonly DOM_DELTA_PAGE = 2;
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;

  constructor(init: { deltaX: number; deltaY: number; deltaMode?: number }) {
    this.deltaX = init.deltaX;
    this.deltaY = init.deltaY;
    this.deltaMode = init.deltaMode ?? 0;
  }
}

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function makeRoot(
  initial: Box,
  offset: { width: number; height: number } = { width: initial.width, height: initial.height },
  options: { overlay?: boolean } = {},
) {
  let rect = initial;
  let rectReads = 0;
  const target = new EventTarget();
  const root = Object.assign(target, {
    hasAttribute(name: string): boolean {
      return Boolean(options.overlay) && name === 'data-canvas-input-overlay';
    },
    getBoundingClientRect(): DOMRect {
      rectReads += 1;
      return {
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        toJSON: () => ({}),
      };
    },
    offsetWidth: offset.width,
    offsetHeight: offset.height,
  });

  return {
    root: root as unknown as HTMLElement,
    reads: () => rectReads,
    moveTo(next: Box) {
      rect = next;
    },
  };
}

let uiZoom = '1';
const fakeDocument = {
  documentElement: {
    style: {
      getPropertyValue(name: string): string {
        return name === '--ui-zoom' ? uiZoom : '';
      },
    },
  },
};
const fakeWindow = Object.assign(new EventTarget(), {
  devicePixelRatio: 1,
});
const queuedFrames: FrameRequestCallback[] = [];
function fakeRequestAnimationFrame(callback: FrameRequestCallback): number {
  queuedFrames.push(callback);
  return queuedFrames.length;
}
function flushAnimationFrames(): void {
  const batch = queuedFrames.splice(0, queuedFrames.length);
  for (const callback of batch) callback(performance.now());
}

const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const savedDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const savedResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
const savedWheelEvent = Object.getOwnPropertyDescriptor(globalThis, 'WheelEvent');
const savedRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame');

before(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: fakeDocument });
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: FakeResizeObserver,
  });
  Object.defineProperty(globalThis, 'WheelEvent', { configurable: true, value: FakeWheelEvent });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: fakeRequestAnimationFrame,
  });
});

after(() => {
  if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
  else delete (globalThis as { window?: unknown }).window;
  if (savedDocument) Object.defineProperty(globalThis, 'document', savedDocument);
  else delete (globalThis as { document?: unknown }).document;
  if (savedResizeObserver) Object.defineProperty(globalThis, 'ResizeObserver', savedResizeObserver);
  else delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  if (savedWheelEvent) Object.defineProperty(globalThis, 'WheelEvent', savedWheelEvent);
  else delete (globalThis as { WheelEvent?: unknown }).WheelEvent;
  if (savedRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', savedRaf);
  else delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
});

test('boardPoint and boardWheelDelta reuse cached root metrics while geometry stays steady', () => {
  // App CSS zoom of 2x: 400px offsetWidth renders into 800px client box -> scale 0.5
  const { root, reads } = makeRoot(
    { left: 100, top: 50, width: 800, height: 600 },
    { width: 400, height: 300 },
  );

  assert.deepEqual(boardPoint(root, { x: 140, y: 90 }), { x: 20, y: 20 });
  assert.deepEqual(boardPoint(root, { x: 200, y: 150 }), { x: 50, y: 50 });
  assert.deepEqual(
    boardWheelDelta(root, new FakeWheelEvent({ deltaX: 20, deltaY: -40 }) as unknown as WheelEvent),
    { x: 10, y: -20 },
  );
  assert.equal(reads(), 1);
});

test('cached root metrics invalidate on gesture bounds, layout events, next animation frame, and CSS zoom', (t) => {
  t.after(() => {
    uiZoom = '1';
  });
  const { root, reads, moveTo } = makeRoot({ left: 10, top: 20, width: 500, height: 400 });

  assert.deepEqual(boardPoint(root, { x: 30, y: 50 }), { x: 20, y: 30 });
  assert.equal(reads(), 1);

  moveTo({ left: 40, top: 20, width: 500, height: 400 });
  fakeWindow.dispatchEvent(new Event('pointerdown'));
  assert.deepEqual(boardPoint(root, { x: 60, y: 50 }), { x: 20, y: 30 });
  assert.equal(reads(), 2);

  moveTo({ left: 70, top: 20, width: 500, height: 400 });
  fakeWindow.dispatchEvent(new Event('pointerup'));
  assert.deepEqual(boardPoint(root, { x: 90, y: 50 }), { x: 20, y: 30 });
  assert.equal(reads(), 3);

  moveTo({ left: 100, top: 20, width: 500, height: 400 });
  fakeWindow.dispatchEvent(new Event('resize'));
  assert.deepEqual(boardPoint(root, { x: 130, y: 50 }), { x: 30, y: 30 });
  assert.equal(reads(), 4);

  moveTo({ left: 150, top: 70, width: 500, height: 400 });
  FakeResizeObserver.trigger(root);
  assert.deepEqual(boardPoint(root, { x: 160, y: 80 }), { x: 10, y: 10 });
  assert.equal(reads(), 5);

  moveTo({ left: 220, top: 90, width: 500, height: 400 });
  root.dispatchEvent(new Event('pointerenter'));
  assert.deepEqual(boardPoint(root, { x: 250, y: 120 }), { x: 30, y: 30 });
  assert.equal(reads(), 6);

  // Position-only layout shifts without any event are picked up on the next animation frame.
  moveTo({ left: 300, top: 100, width: 500, height: 400 });
  flushAnimationFrames();
  assert.deepEqual(boardPoint(root, { x: 325, y: 140 }), { x: 25, y: 40 });
  assert.equal(reads(), 7);

  // CSS --ui-zoom change immediately invalidates cached scale without waiting for a resize or next frame.
  moveTo({ left: 300, top: 100, width: 1000, height: 800 });
  uiZoom = '2';
  assert.deepEqual(boardPoint(root, { x: 340, y: 140 }), { x: 20, y: 20 });
  assert.equal(reads(), 8);
});

test('input overlay roots bypass metric caching so moved overlays never read stale origins', () => {
  const { root, reads, moveTo } = makeRoot(
    { left: 10, top: 10, width: 300, height: 200 },
    { width: 300, height: 200 },
    { overlay: true },
  );

  assert.deepEqual(boardPoint(root, { x: 35, y: 40 }), { x: 25, y: 30 });
  moveTo({ left: 110, top: 60, width: 300, height: 200 });
  assert.deepEqual(boardPoint(root, { x: 135, y: 90 }), { x: 25, y: 30 });
  assert.equal(reads(), 2);
});

test('zero-sized bounding boxes fall back to scale 1 without NaN or Infinity', () => {
  const { root } = makeRoot(
    { left: 15, top: 25, width: 0, height: 0 },
    { width: 400, height: 300 },
  );

  assert.deepEqual(boardPoint(root, { x: 25, y: 40 }), { x: 10, y: 15 });
  assert.deepEqual(
    boardWheelDelta(root, new FakeWheelEvent({ deltaX: 12, deltaY: -8 }) as unknown as WheelEvent),
    { x: 12, y: -8 },
  );
});
