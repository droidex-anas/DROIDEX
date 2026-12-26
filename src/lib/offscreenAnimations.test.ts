import assert from 'node:assert/strict';
import test from 'node:test';
import { pauseAnimationsWhenOffscreen } from './offscreenAnimations';

interface FakeEntry {
  target: Element;
  isIntersecting: boolean;
}

class FakeObserver {
  static created: FakeObserver[] = [];
  readonly observed = new Set<Element>();
  private readonly callback: (entries: FakeEntry[]) => void;

  constructor(callback: (entries: FakeEntry[]) => void) {
    this.callback = callback;
    FakeObserver.created.push(this);
  }

  observe(element: Element) {
    this.observed.add(element);
  }

  unobserve(element: Element) {
    this.observed.delete(element);
  }

  fire(element: Element, isIntersecting: boolean) {
    this.callback([{ target: element, isIntersecting }]);
  }
}

interface FakeElement {
  element: HTMLElement;
  hasPauseAttribute: () => boolean;
}

function fakeElement(): FakeElement {
  const attributes = new Set<string>();
  const element = {
    setAttribute(name: string) {
      attributes.add(name);
    },
    removeAttribute(name: string) {
      attributes.delete(name);
    },
  };
  return {
    element: element as unknown as HTMLElement,
    hasPauseAttribute: () => attributes.has('data-pause-animations'),
  };
}

function installFakeObserver(): void {
  const globalRef = globalThis as { IntersectionObserver?: unknown };
  globalRef.IntersectionObserver = FakeObserver;
}

installFakeObserver();

test('the cleanup unobserves the element and clears the pause attribute', () => {
  const { element, hasPauseAttribute } = fakeElement();
  const cleanup = pauseAnimationsWhenOffscreen(element);
  const observer = FakeObserver.created.at(-1);
  assert.ok(observer !== undefined);
  assert.ok(observer.observed.has(element));

  observer.fire(element, false);
  assert.equal(hasPauseAttribute(), true);

  cleanup?.();
  assert.equal(observer.observed.has(element), false);
  assert.equal(hasPauseAttribute(), false);
});
