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

function makeRoot(box: Box, offset: { width: number; height: number }) {
  let rectReads = 0;
  const root = Object.assign(new EventTarget(), {
    hasAttribute: (): boolean => false,
    getBoundingClientRect(): DOMRect {
      rectReads += 1;
      return {
        x: box.left,
        y: box.top,
        ...box,
        right: box.left + box.width,
        bottom: box.top + box.height,
        toJSON: () => ({}),
      };
    },
    offsetWidth: offset.width,
    offsetHeight: offset.height,
  });

  return { root: root as unknown as HTMLElement, reads: () => rectReads };
}

const fakeDocument = {
  documentElement: {
    style: {
      getPropertyValue(name: string): string {
        return name === '--ui-zoom' ? '1' : '';
      },
    },
  },
};
const fakeWindow = Object.assign(new EventTarget(), {
  devicePixelRatio: 1,
});
// Never runs a frame, so nothing but the cache decides when the root is read again.
const fakeRequestAnimationFrame = (): number => 1;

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
