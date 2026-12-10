import assert from 'node:assert/strict';
import test from 'node:test';
import { startFocusedPoll } from './useDocumentVisible';

test('startFocusedPoll backs off when unfocused, skips while hidden, wakes on focus/visibility, and cleans up', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });

  let hidden = false;
  let focused = true;
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();

  const add = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(fn);
  };
  const remove = (map: Map<string, Set<() => void>>, type: string, fn: () => void) => {
    map.get(type)?.delete(fn);
  };
  const emit = (map: Map<string, Set<() => void>>, type: string) => {
    for (const fn of map.get(type) ?? []) fn();
  };

  const fakeDocument = {
    get hidden() {
      return hidden;
    },
    hasFocus: () => focused,
    addEventListener: (type: string, fn: () => void) => add(docListeners, type, fn),
    removeEventListener: (type: string, fn: () => void) => remove(docListeners, type, fn),
  };
  const fakeWindow = {
    setInterval: globalThis.setInterval,
    clearInterval: globalThis.clearInterval,
    addEventListener: (type: string, fn: () => void) => add(winListeners, type, fn),
    removeEventListener: (type: string, fn: () => void) => remove(winListeners, type, fn),
  };

  for (const [key, value] of Object.entries({ document: fakeDocument, window: fakeWindow })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  let polls = 0;
  const stop = startFocusedPoll(1_000, 3, () => {
    polls += 1;
  });

  // Focused + visible: polls every interval.
  t.mock.timers.tick(1_000);
  assert.equal(polls, 1);

  // Unfocused + visible: backs off to every 3rd interval.
  focused = false;
  t.mock.timers.tick(1_000);
  t.mock.timers.tick(1_000);
  assert.equal(polls, 1);
  t.mock.timers.tick(1_000);
  assert.equal(polls, 2);

  // Focus regained within intervalMs is throttled; after >= intervalMs while unfocused it wakes immediately.
  focused = true;
  t.mock.timers.tick(500);
  emit(winListeners, 'focus');
  assert.equal(polls, 2, 'focus within intervalMs must not double-poll');
  t.mock.timers.tick(500);
  assert.equal(polls, 3);
  focused = false;
  t.mock.timers.tick(1_000);
  assert.equal(polls, 3, 'unfocused first tick is skipped');
  focused = true;
  emit(winListeners, 'focus');
  assert.equal(polls, 4, 'focus after >= intervalMs must wake immediately');

  // Hidden skips interval polls; returning to visible polls immediately.
  hidden = true;
  t.mock.timers.tick(5_000);
  assert.equal(polls, 4);
  hidden = false;
  emit(docListeners, 'visibilitychange');
  assert.equal(polls, 5);

  // Cleanup stops future ticks and unregisters listeners.
  stop();
  assert.equal(docListeners.get('visibilitychange')?.size ?? 0, 0);
  assert.equal(winListeners.get('focus')?.size ?? 0, 0);
  t.mock.timers.tick(5_000);
  assert.equal(polls, 5);
});
