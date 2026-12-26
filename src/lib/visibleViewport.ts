import { isTextEntry } from '../components/ui/openingFocus';
import { PHONE_QUERY, TOUCH_QUERY } from '../hooks/useViewportLayout';
import { SHEET_SLIDE, prefersReducedMotion } from './motion';

// Browser bars collapsing move the visual viewport by less than this; an
// on-screen keyboard covers more.
const KEYBOARD_MIN_PX = 120;
// Before a keyboard has been seen at this width, one is assumed to cover this
// share of the screen; the browser's report corrects it mid-slide.
const KEYBOARD_SHARE = 0.4;
// A keyboard a focus change announced that the browser has not reported by
// then never came or went (a hardware keyboard); the browser's height wins.
const ANNOUNCED_MS = 500;
// A report short of the announced height that no other follows this soon is
// where the keyboard stopped, not a frame of its travel.
const STOPPED_MS = 100;

// iOS moves its keyboard in about 250ms on a curve that starts fast and
// settles long; what rides with the keyboard moves the same way.
const KEYBOARD_MOTION = { duration: 250, easing: SHEET_SLIDE.easeOpen } as const;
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
 * keyboard over the page and pans the page to reveal the focused field, which
 * slides the whole fixed app, header and all, up under the browser bar. So a
 * field taking focus is held far above the screen for that moment, which
 * leaves Safari nothing to reveal, and the layout brings it above the keyboard
 * instead: `--app-height` follows the visual viewport's height (html, body and
 * #root size to it, see index.css). Should Safari pan anyway,
 * `--app-offset-top` moves body back by as much. `data-visible-viewport` makes
 * body a transformed element, the containing block of every fixed layer, so
 * sheets fit the visible rectangle too instead of reaching under the keyboard.
 * Android resizes the layout viewport itself (`interactive-widget=resizes-
 * content`), so the same numbers hold there. `data-keyboard` on <html> marks
 * an open keyboard, which covers the home indicator, so safe-area padding
 * steps aside.
 *
 * Browsers report the keyboard late, sometimes only once it has arrived, so a
 * tap on a field and a field losing focus announce the keyboard's move at
 * once, sized as it last was, and the browser's reports correct the estimate.
 *
 * Relaying the app out on every frame of the keyboard's travel would be
 * heavy, and iOS may report the new height only once, at the start or the
 * end. So a keyboard coming up first slides the movers above it on the
 * compositor and changes the layout once, when it has arrived; a keyboard
 * going down changes the layout at once and slides the movers from where they
 * were. Either way nothing jumps, and a report arriving mid-way retargets the
 * slide from wherever it is. Once laid out above a keyboard, the focused field
 * scrolls into view in any scroller the smaller layout cuts it off in.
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
  const touch = window.matchMedia(TOUCH_QUERY);
  let frame = 0;
  let laidOutHeight: number | null = null;
  // The height last reported, laid out yet or not: a pan alone reports the
  // same height again and moves nothing but body.
  let reportedHeight: number | null = null;
  let settleTimer = 0;
  let lastReportAt = 0;
  // The tallest the visible area has been at this width, which is without a
  // keyboard, and how much of it the keyboard covered last time.
  let width = 0;
  let fullHeight = 0;
  let keyboardHeight = 0;
  // A move announced from focus that the browser has yet to report: its
  // reports on the way there are the keyboard still travelling.
  let announced: { from: number; to: number } | null = null;
  let announcedTimer = 0;
  let touched: EventTarget | null = null;

  const keyboardCovers = (height: number) => fullHeight - height > KEYBOARD_MIN_PX;
  const markKeyboard = (height: number) => {
    root.toggleAttribute('data-keyboard', keyboardCovers(height));
  };
  const layOut = (height: number) => {
    laidOutHeight = height;
    root.style.setProperty('--app-height', `${String(height)}px`);
    markKeyboard(height);
  };
  const clear = () => {
    window.clearTimeout(settleTimer);
    window.clearTimeout(announcedTimer);
    announced = null;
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
    revealFocused(Infinity);
  };
  const report = (height: number) => {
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
    // What steps aside for a keyboard does so as it starts to rise.
    slideMovers(
      () => {
        markKeyboard(height);
      },
      (kind, laidOut) =>
        kind === 'pinned' ? -covered : Math.min(0, visibleBottom - laidOut.bottom),
      duration,
    );
    revealFocused(visibleBottom);
    settleTimer = window.setTimeout(() => {
      settle(height, KEYBOARD_MOTION.duration);
    }, KEYBOARD_MOTION.duration);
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
    if (window.innerWidth !== width) {
      width = window.innerWidth;
      fullHeight = 0;
      keyboardHeight = 0;
    }
    fullHeight = Math.max(fullHeight, height);
    if (announced) {
      const { from, to } = announced;
      if (height === from) return;
      if ((height - to) * (from - to) > 0) {
        awaitBrowser(STOPPED_MS);
        return;
      }
      announced = null;
      window.clearTimeout(announcedTimer);
    }
    if (keyboardCovers(height)) keyboardHeight = fullHeight - height;
    report(height);
  };
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(apply);
  };
  const awaitBrowser = (ms: number) => {
    window.clearTimeout(announcedTimer);
    announcedTimer = window.setTimeout(() => {
      announced = null;
      schedule();
    }, ms);
  };
  const announce = (height: number) => {
    if (reportedHeight === null || height === reportedHeight) return;
    announced = { from: reportedHeight, to: height };
    awaitBrowser(ANNOUNCED_MS);
    report(height);
  };

  const keyboardOpen = () => reportedHeight !== null && keyboardCovers(reportedHeight);
  const keyboardTop = () =>
    fullHeight - (keyboardHeight || Math.round(fullHeight * KEYBOARD_SHARE));
  const onPointerDown = (event: PointerEvent) => {
    touched = event.pointerType === 'touch' ? event.target : null;
  };
  // Puts back the field held above the screen. Focus can move twice within a
  // frame, so a new field never starts from the last one's held place.
  let lower = (): void => undefined;
  // A tap on a field is sure to raise the keyboard, where focus moved by code
  // may not.
  const onFocusIn = (event: FocusEvent) => {
    const field = event.target;
    if (!touch.matches || !(field instanceof HTMLElement) || !isTextEntry(field)) return;
    const open = keyboardOpen();
    const tapped = touched instanceof Node && (field.contains(touched) || touched.contains(field));
    touched = null;
    if (!open && tapped) announce(keyboardTop());
    // Far above the screen as it takes focus, a field gives Safari nothing to
    // pan the page for. Hit tests move with it: the tap's click lands on its
    // parent.
    lower();
    const translate = field.style.translate;
    field.style.translate = '0 -200vh';
    lower = () => {
      field.style.translate = translate;
      lower = () => undefined;
    };
    requestAnimationFrame(() => {
      lower();
      if (open) revealFocused(Infinity);
    });
  };
  // A field focused by code without a keyboard raises one when tapped.
  const onClick = (event: MouseEvent) => {
    const field = document.activeElement;
    if (!touch.matches || !field || !isTextEntry(field) || keyboardOpen()) return;
    if (event.target instanceof Node && field.contains(event.target)) announce(keyboardTop());
  };
  const onFocusOut = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (!touch.matches || (next instanceof Element && isTextEntry(next))) return;
    if (keyboardOpen()) announce(fullHeight);
  };

  const start = () => {
    viewport.addEventListener('resize', schedule);
    viewport.addEventListener('scroll', schedule);
    window.addEventListener('scroll', schedule);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    apply();
  };
  const stop = () => {
    viewport.removeEventListener('resize', schedule);
    viewport.removeEventListener('scroll', schedule);
    window.removeEventListener('scroll', schedule);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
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
    if (kind === 'avoid') reveal(element, element.getBoundingClientRect(), Infinity, 'instant');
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

// The focused field, or the caret in a long one, glides into view in any
// scroller that cuts it off (a field low in a settings page), or that the
// keyboard will cover once its rise ends at `visibleBottom`. A field the
// keyboard carries up (`avoid`) only waits for the layout.
function revealFocused(visibleBottom: number): void {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !isTextEntry(field)) return;
  if (visibleBottom !== Infinity && field.closest('[data-keyboard-motion="avoid"]')) return;
  const selection = window.getSelection();
  const caret =
    field.isContentEditable && selection?.rangeCount
      ? selection.getRangeAt(0).getBoundingClientRect()
      : undefined;
  reveal(
    field,
    caret?.height ? caret : field.getBoundingClientRect(),
    visibleBottom,
    prefersReducedMotion() ? 'instant' : 'smooth',
  );
}

function reveal(
  element: HTMLElement,
  rect: DOMRect,
  visibleBottom: number,
  behavior: ScrollBehavior,
): void {
  let { top, bottom } = rect;
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    const box = node.getBoundingClientRect();
    const end = Math.min(box.bottom, visibleBottom);
    const by = bottom > end ? bottom - end : Math.min(0, top - box.top);
    const to = Math.max(0, Math.min(node.scrollTop + by, node.scrollHeight - node.clientHeight));
    const moved = to - node.scrollTop;
    if (Math.abs(moved) < 1) continue;
    node.scrollTo({ top: to, behavior });
    top -= moved;
    bottom -= moved;
  }
}
