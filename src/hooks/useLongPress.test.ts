import assert from 'node:assert/strict';
import test from 'node:test';
import { createLongPress, type PressPoint } from './useLongPress';

function touch(clientX: number, clientY: number) {
  return { pointerType: 'touch', isPrimary: true, clientX, clientY };
}

function cancellable(point: PressPoint = { clientX: 0, clientY: 0 }) {
  const event = {
    ...point,
    prevented: false,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
}

// The window the hook listens on: a bare EventTarget stands in for it here.
function fakeWindow(t: { after: (fn: () => void) => void }): EventTarget {
  const view = new EventTarget();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: view, configurable: true });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return view;
}

// Dispatches a click on the window, as one aimed at whatever lies under the
// finger would pass through it first, and reports whether it was swallowed.
function clickSwallowed(view: EventTarget): boolean {
  const click = new Event('click', { cancelable: true });
  view.dispatchEvent(click);
  return click.defaultPrevented;
}

test('a touch press held still for 450ms opens the menu at the press', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = fakeWindow(t);
  const opened: PressPoint[] = [];
  const { handlers } = createLongPress((point) => opened.push(point));

  handlers.onPointerDown(touch(10, 20));
  handlers.onPointerMove({ clientX: 14, clientY: 24 });
  t.mock.timers.tick(449);
  assert.equal(opened.length, 0);
  t.mock.timers.tick(1);
  assert.deepEqual(opened, [{ clientX: 10, clientY: 20 }]);

  // Android's own long-press contextmenu does not open the menu a second
  // time, and the release does not also click.
  const nativeMenu = cancellable({ clientX: 10, clientY: 20 });
  handlers.onContextMenu(nativeMenu);
  assert.equal(nativeMenu.prevented, true);
  assert.equal(opened.length, 1);
  view.dispatchEvent(new Event('pointerup'));
  handlers.onPointerUp();
  assert.equal(clickSwallowed(view), true);

  // The next tap clicks as usual.
  handlers.onPointerDown(touch(10, 20));
  handlers.onPointerUp();
  assert.equal(clickSwallowed(view), false);
});

test('a menu that opens under the finger does not take the release click', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = fakeWindow(t);
  const { handlers } = createLongPress(() => undefined);

  // The menu's row, not the pressed element, is under the finger when it lifts;
  // its click still passes through the window and is swallowed there.
  handlers.onPointerDown(touch(0, 0));
  t.mock.timers.tick(450);
  view.dispatchEvent(new Event('pointerup'));
  assert.equal(clickSwallowed(view), true);
  assert.equal(clickSwallowed(view), false);

  // A release with no click after it stands down shortly, so the next tap on
  // the menu chooses its row.
  handlers.onPointerDown(touch(0, 0));
  t.mock.timers.tick(450);
  view.dispatchEvent(new Event('pointercancel'));
  t.mock.timers.tick(400);
  assert.equal(clickSwallowed(view), false);

  // Nor does a quick next tap lose its click when the release sent none.
  handlers.onPointerDown(touch(0, 0));
  t.mock.timers.tick(450);
  view.dispatchEvent(new Event('pointerup'));
  t.mock.timers.tick(100);
  view.dispatchEvent(new Event('pointerdown'));
  assert.equal(clickSwallowed(view), false);
});

test('a press that moves, lifts or scrolls before 450ms opens nothing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = fakeWindow(t);
  let opened = 0;
  const { handlers } = createLongPress(() => (opened += 1));

  handlers.onPointerDown(touch(0, 0));
  handlers.onPointerMove({ clientX: 0, clientY: 9 });
  handlers.onPointerDown(touch(0, 0));
  t.mock.timers.tick(200);
  handlers.onPointerUp();
  handlers.onPointerDown(touch(0, 0));
  handlers.onPointerCancel();
  t.mock.timers.tick(1000);
  assert.equal(opened, 0);
  assert.equal(clickSwallowed(view), false);
});

test('a mouse opens the menu by right-click only', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const view = fakeWindow(t);
  const opened: PressPoint[] = [];
  const { handlers } = createLongPress((point) => opened.push(point));

  handlers.onPointerDown({ pointerType: 'mouse', isPrimary: true, clientX: 5, clientY: 5 });
  t.mock.timers.tick(1000);
  assert.equal(opened.length, 0);
  handlers.onContextMenu(cancellable({ clientX: 5, clientY: 5 }));
  assert.deepEqual(opened, [{ clientX: 5, clientY: 5 }]);
  // A keyboard click that follows is not swallowed.
  assert.equal(clickSwallowed(view), false);
});
