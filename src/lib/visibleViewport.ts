import { PHONE_QUERY } from '../hooks/useViewportLayout';
import { prefersReducedMotion } from './motion';

// Browser bars collapsing move the visual viewport by less than this; an
// on-screen keyboard covers more.
const KEYBOARD_MIN_PX = 120;

// iOS moves its keyboard in about 250ms on a curve that starts fast and
// settles long; what rides with the keyboard moves the same way.
const KEYBOARD_MOTION = { duration: 250, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' } as const;
// Reports closer together than this come from a keyboard reporting every
// frame of its travel; following each in about two frames keeps up with it.
const STREAM_GAP_MS = 50;
const STREAM_STEP_MS = 34;

// What moves when the keyboard does (data-keyboard-motion):
// - `avoid`: rises just enough to stay above a rising keyboard (the composer,
//   a sheet, a gate's form), then settles into the new layout, scrolled into
//   view if that layout scrolls.
// - `settle`: stays put while the keyboard rises and slides from its old place
//   to its new one when the layout changes (a sheet still sliding in).
// - `pin`: a scroller inside a clipping parent. At its end it stays at its
//   end and rises with the keyboard; anywhere else it keeps the reader's place.
const MOVERS = '[data-keyboard-motion]';

let tracking = false;

/**
 * Sizes the app to the part of the screen the user can see, in the phone
 * layout, and moves with the on-screen keyboard.
 *
 * iOS Safari does not shrink the layout viewport for the keyboard: it lays the
 * keyboard over the page and scrolls the page to reveal the focused field,
 * which slides the whole fixed app up under the browser bar. Instead,
 * `--app-height` follows the visual viewport's height (html, body and #root
 * size to it, see index.css) and `--app-offset-top` moves body down by however
 * far Safari still pans. `data-visible-viewport` makes body a transformed
 * element, the containing block of every fixed layer, so sheets fit the
 * visible rectangle too instead of reaching under the keyboard. Android
 * resizes the layout viewport itself (`interactive-widget=resizes-content`),
 * so the same numbers hold there. `data-keyboard` on <html> marks an open
 * keyboard, which covers the home indicator, so safe-area padding steps aside.
 *
 * Relaying the app out on every frame of the keyboard's travel would be
 * heavy, and iOS may report the new height only once, at the start or the
 * end. So a keyboard coming up first slides the movers above it on the
 * compositor and changes the layout once, when it has arrived; a keyboard
 * going down changes the layout at once and slides the movers from where they
 * were. Either way nothing jumps, and a report arriving mid-way retargets the
 * slide from wherever it is.
 *
 * Only the phone layout is tracked: a transformed body contains every fixed
 * layer, which would misplace the anchored popovers of the desktop layout on a
 * touch tablet, while phone layers are sheets that fill the visible area.
 *
 * Called before the first render; calling it again is harmless. CSS variables
 * are written directly, at most once a frame, so a keyboard moving never
 * re-renders React.
 */
export function trackVisibleViewport(): void {
  const viewport = window.visualViewport;
  if (!viewport || tracking) return;
  tracking = true;
  const root = document.documentElement;
  const phoneLayout = window.matchMedia(PHONE_QUERY);
  let frame = 0;
  let laidOutHeight: number | null = null;
  // The height last reported, laid out yet or not: a pan alone reports the
  // same height again and moves nothing but body.
  let reportedHeight: number | null = null;
  let settleTimer = 0;
  let lastReportAt = 0;

  const layOut = (height: number) => {
    laidOutHeight = height;
    root.style.setProperty('--app-height', `${String(height)}px`);
    root.toggleAttribute('data-keyboard', window.innerHeight - height > KEYBOARD_MIN_PX);
  };
  const clear = () => {
    window.clearTimeout(settleTimer);
    laidOutHeight = null;
    reportedHeight = null;
    // Held slides are fill:forwards: without cancelling, a pinch zoom or the
    // end of tracking would leave every mover displaced forever.
    for (const element of document.querySelectorAll<HTMLElement>(MOVERS))
      slides.get(element)?.cancel();
    root.style.removeProperty('--app-height');
    root.style.removeProperty('--app-offset-top');
    root.removeAttribute('data-keyboard');
    root.removeAttribute('data-visible-viewport');
  };
  const settle = (height: number, duration: number) => {
    window.clearTimeout(settleTimer);
    slideMovers(
      () => {
        layOut(height);
      },
      () => 0,
      duration,
    );
  };
  const apply = () => {
    frame = 0;
    // A pinch zoom shrinks the visual viewport too; the layout keeps its size.
    if (viewport.scale > 1.01) {
      clear();
      return;
    }
    // The document never scrolls; undo the scroll Safari makes for a field.
    if (window.scrollY !== 0) window.scrollTo(0, 0);
    // Safari's pan is undone at once, or the whole app would drift with it.
    root.style.setProperty('--app-offset-top', `${String(viewport.offsetTop)}px`);
    root.setAttribute('data-visible-viewport', '');
    const height = viewport.height;
    if (height === reportedHeight) return;
    reportedHeight = height;
    if (laidOutHeight === null) {
      layOut(height);
      return;
    }
    if (prefersReducedMotion()) {
      settle(height, 0);
      return;
    }
    const now = performance.now();
    const duration = now - lastReportAt < STREAM_GAP_MS ? STREAM_STEP_MS : KEYBOARD_MOTION.duration;
    lastReportAt = now;
    const covered = laidOutHeight - height;
    if (covered < 1) {
      settle(height, duration);
      return;
    }
    const visibleBottom = viewport.offsetTop + height;
    window.clearTimeout(settleTimer);
    slideMovers(
      () => undefined,
      (kind, laidOut) =>
        kind === 'pinned' ? -covered : Math.min(0, visibleBottom - laidOut.bottom),
      duration,
    );
    settleTimer = window.setTimeout(() => {
      settle(height, KEYBOARD_MOTION.duration);
    }, KEYBOARD_MOTION.duration);
  };
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(apply);
  };

  const start = () => {
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('scroll', schedule);
    apply();
  };
  const stop = () => {
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', schedule);
    window.removeEventListener('scroll', schedule);
    cancelAnimationFrame(frame);
    frame = 0;
    clear();
  };

  phoneLayout.addEventListener('change', () => {
    if (phoneLayout.matches) start();
    else stop();
  });
  if (phoneLayout.matches) start();
}

const slides = new WeakMap<Element, Animation>();

type MoverKind = 'avoid' | 'settle' | 'pinned' | 'still';

interface Mover {
  kind: MoverKind;
  /** What slides. */
  element: HTMLElement;
  /** Where the reader looks: the element, or a scroller's content. */
  measured: Element;
}

/**
 * Runs `change`, then slides every mover from where it was on screen to
 * `target` pixels from where the change laid it out (0: its new place).
 *
 * A scroller slides as a whole, its content measured: moving the content
 * itself would change how far the scroller can scroll.
 */
function slideMovers(
  change: () => void,
  target: (kind: MoverKind, laidOut: DOMRect) => number,
  duration: number,
): void {
  const movers: Mover[] = [];
  for (const element of document.querySelectorAll<HTMLElement>(MOVERS)) {
    const motion = element.dataset.keyboardMotion;
    if (motion === 'avoid' || motion === 'settle') {
      movers.push({ kind: motion, element, measured: element });
      continue;
    }
    const content = element.firstElementChild;
    if (!content) continue;
    const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight < 2;
    movers.push({ kind: atEnd ? 'pinned' : 'still', element, measured: content });
  }
  const before = movers.map(({ measured }) => measured.getBoundingClientRect().top);
  for (const { element } of movers) slides.get(element)?.cancel();
  change();
  for (const { kind, element } of movers) {
    if (kind === 'pinned') element.scrollTop = element.scrollHeight - element.clientHeight;
    if (kind === 'avoid') revealInScroller(element);
  }
  movers.forEach(({ kind, element, measured }, index) => {
    const laidOut = measured.getBoundingClientRect();
    const from = before[index] - laidOut.top;
    const to = kind === 'still' || kind === 'settle' ? 0 : target(kind, laidOut);
    if (duration === 0 || (Math.abs(from - to) < 1 && Math.abs(to) < 1)) return;
    const slide = element.animate(
      [
        { transform: `translateY(${String(from)}px)` },
        { transform: `translateY(${String(to)}px)` },
      ],
      // Added to the element's own transform (a sheet's entrance), and held
      // at a raised target until the layout catches up.
      { duration, easing: KEYBOARD_MOTION.easing, fill: 'forwards', composite: 'add' },
    );
    if (to === 0) {
      slide.onfinish = () => {
        slide.cancel();
      };
    }
    slides.set(element, slide);
  });
}

// A form in a scrolling screen (a gate) that the smaller layout cuts off
// scrolls up into view, so it settles where the keyboard leaves it seen.
function revealInScroller(element: HTMLElement): void {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    const cutOff = element.getBoundingClientRect().bottom - node.getBoundingClientRect().bottom;
    if (cutOff > 0) node.scrollTop += cutOff;
    return;
  }
}
