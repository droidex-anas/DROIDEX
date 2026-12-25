import {
  useContext,
  type CSSProperties,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AnimatePresence,
  motion,
  useDragControls,
  useIsPresent,
  type PanInfo,
} from 'framer-motion';
import { wrapTabFocus } from '../../lib/focusTrap';
import { prefersReducedMotion, SHEET_SLIDE, SPRING, TRANSITION } from '../../lib/motion';
import { cn } from './cn';
import { pushEscapeLayer } from './escapeStack';
import { FloatingLayerRoot } from './floatingLayerRoot';
import { focusOpenedLayer } from './openingFocus';

// A drag down the handle past this distance, or flicked faster, dismisses.
const DISMISS_DISTANCE_PX = 80;
const DISMISS_VELOCITY_PX_S = 500;

// Motion owns the animation and drag handlers on the panel.
export interface SheetProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'title' | 'role' | 'onAnimationStart' | 'onDrag' | 'onDragStart' | 'onDragEnd'
> {
  open: boolean;
  onClose: () => void;
  /** A `heading` under the grab handle that names the sheet. */
  title?: ReactNode;
  /** Names the sheet by an element inside it, when it has no `title`. */
  labelledBy?: string;
  role?: 'dialog' | 'alertdialog';
  /** False while work is in flight: Escape, the backdrop and a drag then do nothing. */
  dismissible?: boolean;
  /**
   * `fit` (the default) grows with its content up to `max-h-sheet`; `tall`
   * holds that height, for a tool whose content changes and must not move the
   * sheet's top as it does.
   */
  size?: 'fit' | 'tall';
  /** Takes focus on open; otherwise the first enabled control does, or on
   * touch the sheet itself, so no keyboard rises unasked. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Layout for the body under the handle and title, which scrolls. */
  className?: string;
  children: ReactNode;
}

// A bottom sheet over the `scrim` backdrop, the phone's dialog, menu and
// picker (docs/design-system/components/Sheet.md). Open, it takes focus, keeps
// Tab inside and closes on Escape, a backdrop tap or a drag down the handle.
// When `open` turns false, focus returns to the opener and the sheet itself
// fades out, inert; unmounting the Sheet removes it at once.
export function Sheet({ open, ...props }: SheetProps) {
  return <AnimatePresence>{open && <SheetLayer key="sheet" {...props} />}</AnimatePresence>;
}

function SheetLayer({
  onClose,
  title,
  labelledBy,
  role = 'dialog',
  dismissible = true,
  size = 'fit',
  initialFocusRef,
  className,
  onKeyDown,
  children,
  ...rest
}: Omit<SheetProps, 'open'>) {
  const panelRef = useRef<HTMLDivElement>(null);
  const slideRef = useRef<HTMLDivElement>(null);
  // The slide is a CSS transition on a plain div: a tween composites while the
  // sheet's content still mounts, where a spring's per-frame JavaScript would
  // stall with it. It starts off-screen and is shown on the next frame.
  const [slidIn, setSlidIn] = useState(false);
  const [layerRoot, setLayerRoot] = useState<HTMLDivElement | null>(null);
  const parentLayerRoot = useContext(FloatingLayerRoot);
  const titleId = useId();
  const dragControls = useDragControls();
  const [reducedMotion] = useState(prefersReducedMotion);
  const [entered, setEntered] = useState(reducedMotion);
  // A tap closes only when it also started on the backdrop, so a text
  // selection or drag released over it does not.
  const pressedBackdropRef = useRef(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;
  const initialFocus = useRef(initialFocusRef);
  // False while the sheet fades out: it stops taking Escape and presses, and
  // focus goes back at once rather than after the fade.
  const present = useIsPresent();

  useEffect(() => {
    if (reducedMotion) return;
    const frame = requestAnimationFrame(() => {
      setSlidIn(true);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, [reducedMotion]);

  // Pushed in the layout phase, so layers the content opens later sit above
  // it. A busy sheet still takes Escape so the layer behind it stays open.
  useLayoutEffect(() => {
    if (!present) return;
    return pushEscapeLayer(() => {
      if (dismissibleRef.current) closeRef.current();
    });
  }, [present]);

  // The opener is who focus returns to, so it is captured at first render:
  // read in the effect, a child that focuses itself on mount (an autoFocus
  // input) would already sit inside the panel and be mistaken for it.
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const panel = panelRef.current;
    if (!present || !panel) return;
    focusOpenedLayer(panel, initialFocus.current?.current);
    // Unless the content already handed focus back (a Popover to its anchor).
    return () => {
      const active = document.activeElement;
      const lost = active === null || active === document.body || panel.contains(active);
      if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [present]);

  // Keys from layers this sheet opens bubble through the panel in React; those
  // portal outside it and trap their own Tab.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    const panel = panelRef.current;
    const fromPanel = event.target instanceof Node && panel?.contains(event.target);
    if (!event.defaultPrevented && fromPanel) wrapTabFocus(event, panel);
  };

  const handleDragEnd = (_event: PointerEvent, info: PanInfo) => {
    if (info.offset.y > DISMISS_DISTANCE_PX || info.velocity.y > DISMISS_VELOCITY_PX_S) onClose();
  };

  // The slide is a transform string, so the browser runs it off the main
  // thread and it cannot stall while the content mounts; the drag moves the
  // panel inside it.
  const layer = (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: TRANSITION.move }}
      exit={{ opacity: 0, transition: { duration: SHEET_SLIDE.closeMs / 1000, ease: 'easeIn' } }}
      inert={!present}
      className="fixed inset-0 z-dialog flex flex-col justify-end bg-scrim pt-8"
      onPointerDown={(event) => {
        pressedBackdropRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (pressedBackdropRef.current && event.target === event.currentTarget && dismissible) {
          onClose();
        }
      }}
    >
      <div
        ref={slideRef}
        // Once in place it rides above the phone's keyboard; while it slides
        // in, a keyboard going away for it only lets it settle lower.
        data-keyboard-motion={entered ? 'avoid' : 'settle'}
        onTransitionEnd={(event) => {
          if (event.propertyName === 'transform' && present) setEntered(true);
        }}
        style={slideStyle(reducedMotion, present, slidIn, entered)}
        className={cn('flex min-h-0 max-h-sheet flex-col', size === 'tall' && 'h-sheet')}
      >
        <motion.div
          ref={panelRef}
          role={role}
          aria-modal="true"
          aria-labelledby={title ? titleId : labelledBy}
          tabIndex={-1}
          drag={dismissible ? 'y' : false}
          dragControls={dragControls}
          dragListener={false}
          dragConstraints={{ top: 0, bottom: 0 }}
          dragElastic={{ top: 0, bottom: 1 }}
          dragTransition={{
            bounceStiffness: SPRING.panel.stiffness,
            bounceDamping: SPRING.panel.damping,
          }}
          onDragEnd={handleDragEnd}
          {...rest}
          onKeyDown={handleKeyDown}
          className="flex min-h-0 w-full flex-1 flex-col rounded-t-lg bg-surface pl-safe pr-safe shadow-lg outline-none [padding-bottom:max(0.5rem,var(--safe-bottom,env(safe-area-inset-bottom)))]"
        >
          <div
            className="shrink-0 touch-none select-none pb-2 pt-2"
            onPointerDown={(event) => {
              if (dismissible) dragControls.start(event);
            }}
          >
            <span aria-hidden="true" className="mx-auto block h-1 w-9 rounded-full bg-active" />
            {title && (
              <h2 id={titleId} className="text-balance px-4 pt-3 text-heading text-primary">
                {title}
              </h2>
            )}
          </div>
          <div
            className={cn(
              'flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain',
              className,
            )}
          >
            <FloatingLayerRoot.Provider value={layerRoot}>{children}</FloatingLayerRoot.Provider>
          </div>
        </motion.div>
      </div>
    </motion.div>
  );
  // A static render (renderToStaticMarkup) has no <body> to portal into.
  if (typeof document === 'undefined') return layer;
  // Layers the sheet opens portal after it, so they stack above its scrim.
  return createPortal(
    <>
      {layer}
      <div ref={setLayerRoot} inert={!present} className="relative z-dialog" />
    </>,
    parentLayerRoot ?? document.body,
  );
}

/** The slide's inline motion: parked off-screen until its first frame, in
   place while open, sliding back down as the layer leaves. */
function slideStyle(
  reducedMotion: boolean,
  present: boolean,
  slidIn: boolean,
  entered: boolean,
): CSSProperties | undefined {
  if (reducedMotion) return undefined;
  if (!present) {
    return {
      transform: 'translateY(100%)',
      transition: `transform ${String(SHEET_SLIDE.closeMs)}ms ${SHEET_SLIDE.easeClose}`,
      willChange: 'transform',
    };
  }
  return {
    transform: slidIn ? 'translateY(0%)' : 'translateY(100%)',
    transition: `transform ${String(SHEET_SLIDE.openMs)}ms ${SHEET_SLIDE.easeOpen}`,
    // Composited only while moving; a permanent will-change costs a layer for
    // every resting sheet.
    willChange: entered ? 'auto' : 'transform',
  };
}
