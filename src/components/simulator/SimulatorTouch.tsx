import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from 'react';
import type { SimulatorInput } from '@droidex/protocol';
import { simulatorApi } from '../../lib/simulator';
import { cn } from '../ui/cn';

interface Point {
  x: number;
  y: number;
}

// USB usages of the keys that type nothing a text field would hold.
const KEY_USAGES: Record<string, number> = {
  Enter: 0x28,
  Backspace: 0x2a,
  Delete: 0x4c,
  ArrowRight: 0x4f,
  ArrowLeft: 0x50,
  ArrowDown: 0x51,
  ArrowUp: 0x52,
};
const SHIFT = 0xe1;
const OPTION = 0xe2;

// Shorter than this a drag counts as a tap on iOS, so a scroll waits until it is longer.
const MIN_SCROLL_PX = 12;
const SCROLL_END_MS = 100;

const clamp = (value: number) => Math.min(1, Math.max(0, value));

/**
 * Turns the pointer into one finger on the simulator, scrolling into a drag, and
 * typing into text. Escape gives the keyboard back to DROIDEX.
 */
export function SimulatorTouch({
  appSessionId,
  deviceName,
  turn,
}: {
  appSessionId: string;
  deviceName: string;
  turn: number | undefined;
}) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [showsFocus, setShowsFocus] = useState(false);
  const finger = useFinger(appSessionId, turn);

  const typeText = (field: HTMLTextAreaElement) => {
    const text = field.value;
    field.value = '';
    if (text) send(appSessionId, { type: 'text', text });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Shortcuts are DROIDEX's, and pasting reaches the field as text.
    if (event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.blur();
      return;
    }
    if (!Object.hasOwn(KEY_USAGES, event.key)) return;
    event.preventDefault();
    // Shift selects and Option goes by words, as they do in any iOS text.
    const usages = [event.shiftKey && SHIFT, event.altKey && OPTION, KEY_USAGES[event.key]].filter(
      (usage) => usage !== false,
    );
    for (const usage of usages) send(appSessionId, { type: 'key', phase: 'down', usage });
    for (const usage of usages.reverse()) send(appSessionId, { type: 'key', phase: 'up', usage });
  };

  return (
    <div
      className="absolute inset-0 touch-none"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // Keeps the press from taking the keyboard away from the field.
        event.preventDefault();
        fieldRef.current?.focus({ preventScroll: true });
        setShowsFocus(false);
        event.currentTarget.setPointerCapture(event.pointerId);
        finger.press(pointOf(event));
      }}
      onPointerMove={(event) => {
        finger.move(pointOf(event));
      }}
      onPointerUp={finger.lift}
      onPointerCancel={finger.lift}
      onWheel={(event) => {
        finger.scrollBy(event);
      }}
    >
      <textarea
        ref={fieldRef}
        aria-label={`Type on ${deviceName}`}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className={cn(
          'pointer-events-none absolute inset-0 h-full w-full resize-none bg-transparent text-transparent caret-transparent',
          // Browsers show focus on a text field even when it came from a click.
          !showsFocus && 'outline-none',
        )}
        onFocus={() => {
          setShowsFocus(true);
        }}
        onKeyDown={onKeyDown}
        onInput={(event) => {
          // An accent or a character being composed is sent once it is whole.
          if (!event.nativeEvent.isComposing) typeText(event.currentTarget);
        }}
        onCompositionEnd={(event) => {
          typeText(event.currentTarget);
        }}
      />
    </div>
  );
}

function pointOf(event: PointerEvent<HTMLElement> | WheelEvent<HTMLElement>): Point {
  const box = event.currentTarget.getBoundingClientRect();
  return {
    x: clamp((event.clientX - box.left) / box.width),
    y: clamp((event.clientY - box.top) / box.height),
  };
}

function send(appSessionId: string, event: SimulatorInput): void {
  // A refusal comes with a new state, and the pane says what that means.
  void simulatorApi()
    ?.input(appSessionId, event)
    .catch(() => undefined);
}

// The one finger the pane has on the simulator: held by the pointer, or by a scroll.
function useFinger(appSessionId: string, turn: number | undefined) {
  const finger = useMemo(
    () =>
      createFinger((event) => {
        send(appSessionId, event);
      }),
    [appSessionId],
  );
  // A finger left on the glass when the pane goes would hold the app's last drag,
  // and one that is down while the screen turns would jump.
  useEffect(() => finger.lift, [finger, turn]);
  return finger;
}

function createFinger(put: (event: SimulatorInput) => void) {
  let at: Point | null = null;
  let due: Point | null = null;
  let frame = 0;
  let scroll: { from: Point; dx: number; dy: number } | null = null;
  let scrollEnd: ReturnType<typeof setTimeout> | undefined;

  const touch = (phase: 'begin' | 'move' | 'end', point: Point) => {
    put({ type: 'touch', phase, ...point });
  };
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (at && due) touch('move', (at = due));
    due = null;
  };
  const follow = (point: Point) => {
    due = point;
    frame ||= requestAnimationFrame(flush);
  };
  const lift = () => {
    clearTimeout(scrollEnd);
    scroll = null;
    flush();
    if (at) touch('end', at);
    at = null;
  };
  const press = (point: Point) => {
    lift();
    at = point;
    touch('begin', point);
  };
  const move = (point: Point) => {
    if (at && !scroll) follow(point);
  };
  const scrollBy = (event: WheelEvent<HTMLElement>) => {
    if (at && !scroll) return;
    const box = event.currentTarget.getBoundingClientRect();
    scroll ??= { from: pointOf(event), dx: 0, dy: 0 };
    scroll.dx += event.deltaX;
    scroll.dy += event.deltaY;
    clearTimeout(scrollEnd);
    scrollEnd = setTimeout(lift, SCROLL_END_MS);
    const { from } = scroll;
    const to = {
      x: clamp(from.x - scroll.dx / box.width),
      y: clamp(from.y - scroll.dy / box.height),
    };
    if (!at) {
      const length = Math.hypot((to.x - from.x) * box.width, (to.y - from.y) * box.height);
      if (length < MIN_SCROLL_PX) return;
      at = from;
      touch('begin', at);
    }
    follow(to);
    // At the edge the finger has no room left: it lifts, and the next scroll puts it down again.
    if (to.y === 0 || to.y === 1 || to.x === 0 || to.x === 1) lift();
  };
  return { press, move, lift, scrollBy };
}
