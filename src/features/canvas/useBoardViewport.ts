// The board's viewport and everything that moves it: the measured board box,
// the canvas held in place on screen when the board's left edge moves, pan,
// pointer-anchored zoom, the one Fit it may take before the user has
// navigated, the eased programmatic focus, and the quiet window a wheel gesture
// needs because it has no end event.
//
// The board owns the pointer gesture machine and pans through `panByScreen`
// from it. Every move goes through the stage, and the viewport React renders
// takes it once the move settles. Nothing here knows about frames beyond the
// rects it is asked to fit.

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { boardPoint, boardWheelDelta } from './boardCoordinates';
import { BoardStage } from './boardStage';
import type { CanvasMotion } from './canvasMotion';
import {
  fitFrames,
  interpolateViewport,
  revealRect,
  wheelZoomScale,
  zoomAtPoint,
  zoomStep,
  type Point,
  type Viewport,
} from './canvasGeometry';
import type { FrameRect } from '@droidex/protocol';

/**
 * A wheel gesture has no end event — trackpad momentum keeps arriving after the
 * fingers lift — so going quiet is the only honest sign that one is over.
 */
const SCROLL_IDLE_MS = 140;

const IDENTITY: Viewport = { x: 0, y: 0, scale: 1 };

export interface BoardViewport {
  /** Where the view last settled; mid-gesture, the stage is ahead of it. */
  viewport: Viewport;
  /** The live view, which moves the world layer while a gesture lasts. */
  stage: BoardStage;
  /** Hands the live view to React, as a pointer gesture does once it is over. */
  settle: () => void;
  /** The board's whole box, in board-local pixels, Edit's panel included. */
  box: Point;
  /** The part of the board's box Edit's panel leaves, in board-local pixels. */
  size: Point;
  panByScreen: (screenDelta: Point) => void;
  /** Fit and focus are the same operation; focus just passes one rect. */
  fitTo: (rects: readonly FrameRect[]) => void;
  /** Eases to `scale` about the board's centre, as the zoom menu and keys ask. */
  zoomTo: (scale: number) => void;
  /** Eases to the next zoom stop in `direction`, as + and − ask. */
  stepZoom: (direction: 1 | -1) => void;
  /** Pans a frame the board does not wholly show into view, at the current zoom; one in view stays put. */
  reveal: (rect: FrameRect) => void;
  /**
   * The user's hand takes the viewport: a running focus animation ends, so the
   * gesture is never fought, and the board's one Fit retires.
   */
  takeOver: () => void;
  /** True while a wheel gesture is still arriving. */
  scrolling: boolean;
}

export function useBoardViewport(
  board: RefObject<HTMLElement | null>,
  /** The frames the board's single opening Fit should frame. */
  frames: readonly { rect: FrameRect }[],
  /** Spec §11's timings; a zero `focusMs` is reduced motion asking for none. */
  motion: CanvasMotion,
  /** Where a board returning from a document was left; it opens there instead of fitting. */
  restored: Viewport | undefined,
  /** Screen pixels along the board's right edge that Edit's panel covers. */
  rightInset: number,
): BoardViewport {
  const [stage] = useState(() => new BoardStage(restored ?? IDENTITY));
  const [viewport, setViewport] = useState(stage.viewport);
  const [scrolling, setScrolling] = useState(false);
  const [box, setBox] = useState<Point>({ x: 0, y: 0 });

  const animation = useRef<number | null>(null);
  // Where a running animation is headed. A zoom command starts from there, so
  // pressing + twice lands two stops in, not one stop past wherever it had got.
  const heading = useRef<Viewport | null>(null);
  const scroll = useRef<ScrollGesture>({ active: false, suppressed: false, idle: null });
  const measured = useRef<Point>({ x: 0, y: 0 });
  // The board's left edge in client pixels when it was last measured.
  const leftEdge = useRef<number | null>(null);
  const opening = useRef({ fitted: restored !== undefined, navigated: false });
  // What the listeners below need from the current render. They are registered
  // once, or run from an animation frame, so they cannot close over it. The
  // frames are also how a resize finds something to fit.
  const latest = useRef({ frames, rightInset });
  latest.current = { frames, rightInset };
  const visibleBox = useCallback(
    () => visiblePart(measured.current, latest.current.rightInset),
    [],
  );

  const stopAnimating = useCallback(() => {
    if (animation.current !== null) cancelAnimationFrame(animation.current);
    animation.current = null;
    heading.current = null;
  }, []);

  const navigate = useCallback(() => {
    stopAnimating();
    opening.current.navigated = true;
  }, [stopAnimating]);

  const settle = useCallback(() => {
    stage.flush();
    setViewport(stage.viewport);
  }, [stage]);

  /** Ends the wheel gesture in flight, if any, giving the chrome back its scale. */
  const endScroll = useCallback(() => {
    if (scroll.current.idle !== null) clearTimeout(scroll.current.idle);
    if (scroll.current.active) setScrolling(false);
    scroll.current = { active: false, suppressed: false, idle: null };
    stage.releaseChrome();
  }, [stage]);

  // The hand ends a wheel gesture still in its quiet window, so that wheel's
  // idle cannot settle the hand's pan halfway through.
  const takeOver = useCallback(() => {
    navigate();
    endScroll();
  }, [endScroll, navigate]);

  /** A move that is over once made, so React takes it at once. */
  const jumpTo = useCallback(
    (target: Viewport) => {
      stage.moveTo(target);
      settle();
    },
    [settle, stage],
  );

  const panByScreen = useCallback(
    (screenDelta: Point) => {
      const current = stage.viewport;
      stage.moveTo({ ...current, x: current.x + screenDelta.x, y: current.y + screenDelta.y });
    },
    [stage],
  );

  /** Every programmatic move: fit, focus and the zoom commands. */
  const animateTo = useCallback(
    (target: Viewport) => {
      // A programmatic move owns the rest of an arriving wheel gesture, whether
      // or not it animates, so trailing momentum cannot undo what was asked for.
      if (scroll.current.active) scroll.current.suppressed = true;
      stopAnimating();
      opening.current.navigated = true;
      if (motion.focusMs === 0) {
        jumpTo(target);
        return;
      }
      const from = stage.viewport;
      const started = performance.now();
      heading.current = target;
      const step = () => {
        const progress = Math.min(1, (performance.now() - started) / motion.focusMs);
        stage.moveTo(interpolateViewport(from, target, easeProgress(progress, motion.ease)));
        animation.current = progress < 1 ? requestAnimationFrame(step) : null;
        if (progress === 1) {
          heading.current = null;
          settle();
        }
      };
      animation.current = requestAnimationFrame(step);
    },
    [jumpTo, motion, settle, stage, stopAnimating],
  );

  const fitTo = useCallback(
    (rects: readonly FrameRect[]) => {
      if (rects.length > 0) animateTo(fitFrames(rects, visibleBox()));
    },
    [animateTo, visibleBox],
  );

  const zoomTo = useCallback(
    (scale: number) => {
      const visible = visibleBox();
      const centre = { x: visible.x / 2, y: visible.y / 2 };
      animateTo(zoomAtPoint(heading.current ?? stage.viewport, centre, scale));
    },
    [animateTo, stage, visibleBox],
  );

  const reveal = useCallback(
    (rect: FrameRect) => {
      const target = revealRect(heading.current ?? stage.viewport, rect, visibleBox());
      if (target) animateTo(target);
    },
    [animateTo, stage, visibleBox],
  );

  const stepZoom = useCallback(
    (direction: 1 | -1) => {
      zoomTo(zoomStep((heading.current ?? stage.viewport).scale, direction));
    },
    [stage, zoomTo],
  );

  /** Spec §4: the board may fit once, before the user has navigated. */
  const fitOnce = useCallback(() => {
    const held = latest.current.frames;
    const visible = visibleBox();
    if (opening.current.fitted || opening.current.navigated) return;
    if (held.length === 0 || visible.x === 0) return;
    opening.current.fitted = true;
    jumpTo(
      fitFrames(
        held.map((frame) => frame.rect),
        visible,
      ),
    );
  }, [jumpTo, visibleBox]);

  useEffect(() => {
    fitOnce();
  }, [fitOnce, frames]);

  /**
   * A column opening or closing at the board's left, or the chat column giving
   * it room, moves the board's edge but not the canvas: the view pans by as much
   * in the same frame, so no frame moves on screen, as in a design tool.
   */
  const holdCanvasInPlace = useCallback(
    (root: HTMLElement) => {
      const box = root.getBoundingClientRect();
      const previous = leftEdge.current;
      leftEdge.current = box.left;
      if (previous === null || previous === box.left || box.width === 0) return;
      const shift = ((box.left - previous) * root.offsetWidth) / box.width;
      const current = stage.viewport;
      stage.moveTo({ ...current, x: current.x - shift });
      // Before the next paint, or the chrome drawn over the board would show one frame in the old place.
      flushSync(settle);
    },
    [settle, stage],
  );

  useEffect(() => {
    const root = board.current;
    if (!root) return undefined;
    const observer = new ResizeObserver(() => {
      measured.current = { x: root.clientWidth, y: root.clientHeight };
      setBox(measured.current);
      holdCanvasInPlace(root);
      fitOnce();
    });
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, [board, fitOnce, holdCanvasInPlace]);

  /**
   * Extends the wheel gesture in flight. `scroll.current` is what the wheel
   * handler reads synchronously while one is running; `scrolling` mirrors it for
   * the callers that have to wait until it is over.
   */
  const markScrolling = useCallback(() => {
    if (scroll.current.idle !== null) clearTimeout(scroll.current.idle);
    if (!scroll.current.active) {
      scroll.current.active = true;
      setScrolling(true);
    }
    scroll.current.idle = setTimeout(() => {
      endScroll();
      settle();
    }, SCROLL_IDLE_MS);
  }, [endScroll, settle]);

  // Wheel has to be a non-passive listener of its own: React's root listener is
  // passive, so the default Electron page zoom could not be prevented there.
  useEffect(() => {
    const root = board.current;
    if (!root) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      markScrolling();
      // Fit owns the rest of this wheel gesture, even after its animation ends.
      if (scroll.current.suppressed) return;
      navigate();
      const pointer = boardPoint(root, { x: event.clientX, y: event.clientY });
      const delta = boardWheelDelta(root, event);
      const current = stage.viewport;
      // A plain wheel or two-finger scroll pans. A pinch arrives as a wheel
      // with `ctrlKey` set, and cmd held is the mouse's way of asking for the
      // same thing; both zoom under the pointer.
      if (event.ctrlKey || event.metaKey) {
        stage.holdChrome();
        stage.moveSoon(
          zoomAtPoint(current, pointer, wheelZoomScale(current.scale, delta.y, event.ctrlKey)),
        );
      } else stage.moveSoon({ ...current, x: current.x - delta.x, y: current.y - delta.y });
    };
    root.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      root.removeEventListener('wheel', onWheel);
    };
  }, [board, markScrolling, navigate, stage]);

  useEffect(
    () => () => {
      if (animation.current !== null) cancelAnimationFrame(animation.current);
      if (scroll.current.idle !== null) clearTimeout(scroll.current.idle);
    },
    [],
  );

  const size = useMemo(() => visiblePart(box, rightInset), [box, rightInset]);

  return {
    viewport,
    stage,
    settle,
    box,
    size,
    panByScreen,
    fitTo,
    zoomTo,
    stepZoom,
    reveal,
    takeOver,
    scrolling,
  };
}

/** Edit's panel, floating over the board's right edge, hides that strip of it. */
const MIN_VISIBLE_PX = 160;

function visiblePart(box: Point, rightInset: number): Point {
  // A board too narrow to keep a useful part beside the panel fits under it.
  const beside = box.x - rightInset;
  return { x: beside < MIN_VISIBLE_PX ? box.x : beside, y: box.y };
}

interface ScrollGesture {
  active: boolean;
  suppressed: boolean;
  idle: ReturnType<typeof setTimeout> | null;
}

function bezier(a: number, b: number, t: number): number {
  return ((1 - 3 * b + 3 * a) * t + (3 * b - 6 * a)) * t * t + 3 * a * t;
}

function bezierSlope(a: number, b: number, t: number): number {
  return 3 * (1 - 3 * b + 3 * a) * t * t + 2 * (3 * b - 6 * a) * t + 3 * a;
}

/**
 * The motion token's CSS easing curve, evaluated at `progress`. The curve is
 * given as x and y control points, so finding y means solving the x polynomial
 * for the parameter first; six Newton steps land well inside a pixel.
 */
function easeProgress(progress: number, [x1, y1, x2, y2]: CanvasMotion['ease']): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  let t = progress;
  for (let step = 0; step < 6; step += 1) {
    const error = bezier(x1, x2, t) - progress;
    const slope = bezierSlope(x1, x2, t);
    if (Math.abs(error) < 1e-5 || slope === 0) break;
    t -= error / slope;
  }
  return bezier(y1, y2, t);
}
