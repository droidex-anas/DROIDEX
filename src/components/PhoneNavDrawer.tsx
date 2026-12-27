import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { animate, motion, type PanInfo } from 'framer-motion';
import { wrapTabFocus } from '../lib/focusTrap';
import { prefersReducedMotion, SPRING, TRANSITION } from '../lib/motion';
import { pushEscapeLayer } from './ui/escapeStack';
import { openingFocusTarget } from './ui/openingFocus';

// A swipe left past this distance, or flicked faster, closes the drawer; a
// swipe in from the edge past a third of its width, or flicked, opens it.
const DISMISS_DISTANCE_PX = 80;
const FLICK_VELOCITY_PX_S = 500;
// Where a finger can start pulling the drawer in from. Safari's own back
// swipe starts at the very edge; when it takes the gesture the pull cancels.
const EDGE_ZONE_PX = 16;
// Travel before a pull from the edge decides between the drawer and a scroll.
const DIRECTION_SLOP_PX = 8;

// The drawer is the sidebar's surface, opaque over the page.
const DRAWER_TONE = { backgroundColor: 'var(--sidebar-solid)' };
const CLOSED_LAYER = { opacity: 0 };
const CLOSED_SLIDE = { transform: 'translateX(-100%)' };

/**
 * The phone's navigation: the sidebar slid over the page from the left edge,
 * above the `scrim` (rules.md "Phone"). A swipe in from the screen's left edge
 * pulls it in under the finger; a tap on the scrim, Escape or a swipe left
 * closes it. Open, it takes focus and keeps Tab inside; closed, focus returns
 * to the button that opened it while the drawer fades out.
 *
 * The sidebar stays mounted while closed (transparent, off screen and inert),
 * so opening only moves it: mounting a long session list on every open held
 * up the slide's first frames. The slide runs as a browser animation of a
 * transform, off the main thread, from wherever a finger left it.
 */
export default function PhoneNavDrawer({
  open,
  onOpen,
  onClose,
  children,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const slideRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [reducedMotion] = useState(prefersReducedMotion);
  // A tap closes only when it also started on the scrim, so a swipe or text
  // selection released over it does not.
  const pressedScrimRef = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const shownRef = useRef(false);

  useLayoutEffect(() => {
    if (shownRef.current === open) return;
    shownRef.current = open;
    const layer = layerRef.current;
    const slide = slideRef.current;
    if (layer && slide) settleDrawer(layer, slide, open ? 'open' : 'fade-out', reducedMotion);
  }, [open, reducedMotion]);

  useLayoutEffect(() => {
    if (!open) return;
    return pushEscapeLayer(() => {
      closeRef.current();
    });
  }, [open]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!open || !panel) return;
    const opener = document.activeElement;
    openingFocusTarget(panel).focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      const lost = active === null || active === document.body || panel.contains(active);
      if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [open]);

  // Pulling the drawer in from the left edge, while it is closed. Listeners
  // stay passive: a vertical drag is left to scroll, and Safari's back swipe
  // cancels the touch.
  useEffect(() => {
    const layer = layerRef.current;
    const slide = slideRef.current;
    if (open || !layer || !slide) return;
    let pull: { startX: number; startY: number; width: number; following: boolean } | null = null;
    let last = { x: 0, t: 0 };
    let velocity = 0;
    const follow = (x: number) => {
      if (!pull) return;
      const offset = Math.min(Math.max(x - pull.startX, 0), pull.width);
      slide.style.transform = `translateX(${String(offset - pull.width)}px)`;
      layer.style.opacity = String(offset / pull.width);
    };
    const onStart = (event: TouchEvent) => {
      const touch = event.touches.item(0);
      if (event.touches.length !== 1 || !touch || touch.clientX > EDGE_ZONE_PX) return;
      pull = {
        startX: touch.clientX,
        startY: touch.clientY,
        width: slide.offsetWidth,
        following: false,
      };
      last = { x: touch.clientX, t: event.timeStamp };
      velocity = 0;
    };
    const onMove = (event: TouchEvent) => {
      const touch = event.touches.item(0);
      if (!pull || !touch) return;
      const dx = touch.clientX - pull.startX;
      const dy = touch.clientY - pull.startY;
      if (!pull.following) {
        if (Math.hypot(dx, dy) < DIRECTION_SLOP_PX) return;
        if (dx <= 0 || Math.abs(dy) > Math.abs(dx)) {
          pull = null;
          return;
        }
        pull.following = true;
        for (const animation of [...slide.getAnimations(), ...layer.getAnimations()]) {
          animation.cancel();
        }
      }
      const elapsed = event.timeStamp - last.t;
      if (elapsed > 0) velocity = ((touch.clientX - last.x) / elapsed) * 1000;
      last = { x: touch.clientX, t: event.timeStamp };
      follow(touch.clientX);
    };
    const onEnd = (event: TouchEvent) => {
      if (!pull?.following) {
        pull = null;
        return;
      }
      const travelled = last.x - pull.startX;
      const opens =
        event.type === 'touchend' &&
        (travelled > pull.width / 3 || velocity > FLICK_VELOCITY_PX_S) &&
        velocity > -FLICK_VELOCITY_PX_S;
      pull = null;
      if (opens) openRef.current();
      else settleDrawer(layer, slide, 'slide-out', reducedMotion);
    };
    document.addEventListener('touchstart', onStart, { passive: true });
    document.addEventListener('touchmove', onMove, { passive: true });
    document.addEventListener('touchend', onEnd, { passive: true });
    document.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      document.removeEventListener('touchstart', onStart);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onEnd);
      document.removeEventListener('touchcancel', onEnd);
    };
  }, [open, reducedMotion]);

  const handleDragEnd = (_event: PointerEvent, info: PanInfo) => {
    if (info.offset.x < -DISMISS_DISTANCE_PX || info.velocity.x < -FLICK_VELOCITY_PX_S) {
      onClose();
    }
  };

  return (
    <div
      ref={layerRef}
      inert={!open}
      // Mounted closed; from then on settleDrawer and a pull own both styles.
      style={CLOSED_LAYER}
      className="no-drag fixed inset-0 z-dialog touch-none bg-scrim"
      onPointerDown={(event) => {
        pressedScrimRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedScrimRef.current && event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={slideRef} style={CLOSED_SLIDE} className="h-full w-drawer">
        <motion.div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Navigation"
          tabIndex={-1}
          drag="x"
          dragDirectionLock
          dragConstraints={{ left: 0, right: 0 }}
          dragElastic={{ left: 1, right: 0 }}
          dragTransition={{
            bounceStiffness: SPRING.panel.stiffness,
            bounceDamping: SPRING.panel.damping,
          }}
          onDragEnd={handleDragEnd}
          onKeyDown={(event) => {
            const panel = panelRef.current;
            const fromPanel = event.target instanceof Node && panel?.contains(event.target);
            if (!event.defaultPrevented && fromPanel) wrapTabFocus(event, panel);
          }}
          style={DRAWER_TONE}
          className="flex h-full flex-col pb-safe pl-safe pt-safe shadow-lg outline-none"
        >
          {children}
        </motion.div>
      </div>
    </div>
  );
}

/**
 * Moves the drawer from wherever it is now. Opening slides it in on
 * `SPRING.panel`; a close fades it and then parks it off screen for the next
 * opening; a pull let go too early slides it back out.
 */
function settleDrawer(
  layer: HTMLElement,
  slide: HTMLElement,
  move: 'open' | 'fade-out' | 'slide-out',
  reducedMotion: boolean,
): void {
  const offset = new DOMMatrix(getComputedStyle(slide).transform).m41;
  const opacity = Number(getComputedStyle(layer).opacity);
  for (const animation of [...slide.getAnimations(), ...layer.getAnimations()]) animation.cancel();
  const from = `translateX(${String(offset)}px)`;
  const hidden = `translateX(${String(-slide.offsetWidth)}px)`;
  if (move === 'open') {
    void animate(
      slide,
      { transform: [from, 'translateX(0px)'] },
      reducedMotion ? { duration: 0 } : SPRING.panel,
    );
    void animate(layer, { opacity: [opacity, 1] }, TRANSITION.move);
  } else if (move === 'fade-out') {
    void animate(layer, { opacity: [opacity, 0] }, TRANSITION.close);
    void animate(
      slide,
      { transform: [from, hidden] },
      { duration: 0, delay: TRANSITION.close.duration },
    );
  } else {
    void animate(
      slide,
      { transform: [from, hidden] },
      reducedMotion ? { duration: 0 } : SPRING.panel,
    );
    void animate(layer, { opacity: [opacity, 0] }, TRANSITION.close);
  }
}
