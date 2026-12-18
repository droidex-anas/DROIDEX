import { useEffect, useRef, useState } from 'react';

const LONG_PRESS_MS = 450;
// A finger drifts a little while it holds; more than this is a scroll or drag.
const MOVE_TOLERANCE_PX = 8;
// The click that follows the finger's release arrives within this of it:
// browsers send it at once or after the ~300ms double-tap wait, plus margin.
const RELEASE_CLICK_MS = 400;

/** Where the press or right-click landed, in viewport pixels. */
export interface PressPoint {
  clientX: number;
  clientY: number;
}

interface PointerInput extends PressPoint {
  pointerType: string;
  isPrimary: boolean;
}

interface Cancellable {
  preventDefault: () => void;
}

export interface LongPressHandlers {
  onPointerDown: (event: PointerInput) => void;
  onPointerMove: (event: PressPoint) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onContextMenu: (event: PressPoint & Cancellable) => void;
}

/**
 * Swallows the next click anywhere in the window. The menu a long press opens
 * can land under the finger, so the release would otherwise click whatever
 * row of it is there. It stands down shortly after the finger lifts, or at
 * the next press, so the next real tap clicks as usual. Returns the way to stand it down early,
 * for a second long press that arms its own.
 */
function swallowReleaseClick(view: Window): () => void {
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    standDown();
  };
  const released = () => {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(standDown, RELEASE_CLICK_MS);
  };
  const capture = { capture: true };
  function standDown() {
    clearTimeout(releaseTimer);
    view.removeEventListener('click', swallow, capture);
    view.removeEventListener('pointerup', released, capture);
    view.removeEventListener('pointercancel', released, capture);
    view.removeEventListener('pointerdown', standDown, capture);
  }
  view.addEventListener('click', swallow, capture);
  view.addEventListener('pointerup', released, capture);
  view.addEventListener('pointercancel', released, capture);
  view.addEventListener('pointerdown', standDown, capture);
  return standDown;
}

/**
 * Opens a context menu from a right-click or, on touch, a 450ms press that
 * holds still. A press that moves, lifts or turns into a scroll (the browser
 * cancels the pointer) opens nothing. The release after a long press clicks
 * nothing, neither the pressed element nor the menu that opened under the
 * finger, and a native long-press contextmenu (Android) does not open the
 * menu twice.
 */
export function createLongPress(openMenu: (point: PressPoint) => void): {
  handlers: LongPressHandlers;
  cancel: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let start: PressPoint | null = null;
  let opened = false;
  let standDownShield: (() => void) | undefined;

  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    start = null;
  };

  const handlers: LongPressHandlers = {
    onPointerDown: (event) => {
      cancel();
      opened = false;
      if (event.pointerType === 'mouse' || !event.isPrimary) return;
      const point = { clientX: event.clientX, clientY: event.clientY };
      start = point;
      timer = setTimeout(() => {
        cancel();
        opened = true;
        // Outlives this element on purpose: the menu may replace it.
        standDownShield?.();
        standDownShield = swallowReleaseClick(window);
        openMenu(point);
      }, LONG_PRESS_MS);
    },
    onPointerMove: (event) => {
      if (!start) return;
      const distance = Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY);
      if (distance > MOVE_TOLERANCE_PX) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event) => {
      event.preventDefault();
      if (opened) return;
      cancel();
      openMenu({ clientX: event.clientX, clientY: event.clientY });
    },
  };
  return { handlers, cancel };
}

/**
 * Spread on an element in place of its `onContextMenu`: the same menu opens
 * from a right-click and from a long press on touch (rules.md "Phone").
 */
export function useLongPress(openMenu: (point: PressPoint) => void): LongPressHandlers {
  const openMenuRef = useRef(openMenu);
  openMenuRef.current = openMenu;
  const [press] = useState(() =>
    createLongPress((point) => {
      openMenuRef.current(point);
    }),
  );
  useEffect(() => press.cancel, [press]);
  return press.handlers;
}
