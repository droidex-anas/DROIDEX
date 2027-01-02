import {
  createContext,
  useContext,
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
import { motion } from 'framer-motion';
import { wrapTabFocus } from '../../lib/focusTrap';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { EASE_SMOOTH_OUT, prefersReducedMotion, TRANSITION } from '../../lib/motion';
import { cn } from './cn';
import { pushEscapeLayer } from './escapeStack';
import { FloatingLayerRoot } from './floatingLayerRoot';
import { openingFocusTarget } from './openingFocus';
import { LazySheet } from './LazySheet';

type DialogSize = 'confirm' | 'form' | 'content' | 'expanded' | 'full';

const SIZE: Record<DialogSize, string> = {
  confirm: 'max-w-dialog-confirm',
  form: 'max-w-dialog-form',
  content: 'max-w-dialog-content',
  expanded: 'max-w-dialog-expanded h-dialog-expanded',
  full: 'max-w-dialog-full h-full',
};

// feel.md: dialogs enter in 180ms smooth-out and leave in 120ms ease-in.
const ENTER = { duration: 0.18, ease: EASE_SMOOTH_OUT } as const;
const EXIT_MS = 120;
const GROW = { layout: TRANSITION.move } as const;

const TitleIdContext = createContext<string | undefined>(undefined);

// Motion owns the animation and drag handlers on the panel; <DialogTitle>
// names it, so it takes no `title`.
interface DialogProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'title' | 'role' | 'onAnimationStart' | 'onDrag' | 'onDragStart' | 'onDragEnd'
> {
  onClose: () => void;
  role?: 'dialog' | 'alertdialog';
  size?: DialogSize;
  /** False while work is in flight: Escape and a backdrop press then do nothing. */
  dismissible?: boolean;
  /** Takes focus on open; otherwise the first enabled control does, or on
   * touch the dialog itself. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  /** Where it stands in the document, if not at its end. */
  container?: HTMLElement | null;
  /** Names what it shows now, if it goes through steps: the panel grows into the next one. */
  step?: string;
  children: ReactNode;
}

// A centred modal over a `bg` 60% backdrop, or a bottom Sheet on a phone.
// Mounting it opens it: focus moves in, Tab stays inside, Escape closes
// through the shared stack, and focus goes back to the opener on unmount,
// unless it has moved on, while the dialog fades out. Name it with a <DialogTitle>.
export function Dialog({ size = 'confirm', step, ...props }: DialogProps) {
  const { phone } = useViewportLayout();
  // A sheet always spans the phone and stands on its bottom edge, so the centred
  // panel's size and its growing do not apply.
  return phone ? <DialogSheet {...props} /> : <CenteredDialog size={size} step={step} {...props} />;
}

function DialogSheet({
  className,
  children,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the sheet portals itself; kept off its DOM element
  container,
  ...rest
}: Omit<DialogProps, 'size' | 'step'>) {
  const titleId = useId();
  return (
    <LazySheet open labelledBy={titleId} {...rest} className={cn('px-6 pb-6', className)}>
      <TitleIdContext.Provider value={titleId}>{children}</TitleIdContext.Provider>
    </LazySheet>
  );
}

function CenteredDialog({
  onClose,
  role = 'dialog',
  size = 'confirm',
  dismissible = true,
  initialFocusRef,
  container,
  step,
  className,
  onKeyDown,
  children,
  ...rest
}: DialogProps) {
  const layerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [layerRoot, setLayerRoot] = useState<HTMLDivElement | null>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;
  const initialFocus = useRef(initialFocusRef);

  // Pushed in the layout phase, so layers the content opens later sit above
  // it. A busy dialog still takes Escape so the layer behind it stays open.
  useLayoutEffect(
    () =>
      pushEscapeLayer(() => {
        if (dismissibleRef.current) closeRef.current();
      }),
    [],
  );

  // Unmounting closes a dialog, and React removes it at once, so the exit
  // fades a copy of its last frame. Callers then need no AnimatePresence.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    return () => {
      if (prefersReducedMotion()) return;
      const copy = placeExitCopy(layer);
      queueMicrotask(() => {
        // Still in the document: StrictMode replaying the effect, or a
        // Suspense boundary hiding the dialog, rather than a close.
        if (layer.isConnected) {
          copy.remove();
          return;
        }
        const fade = copy.animate(
          { opacity: 0 },
          { duration: EXIT_MS, easing: 'ease-in', fill: 'forwards' },
        );
        fade.onfinish = () => {
          copy.remove();
        };
      });
    };
  }, []);

  useEffect(() => {
    const opener = document.activeElement;
    const panel = panelRef.current;
    if (panel) {
      (initialFocus.current?.current ?? openingFocusTarget(panel)).focus({ preventScroll: true });
    }
    return () => {
      // What it did may have put the focus somewhere of its own.
      if (document.activeElement !== document.body) return;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  // Removing the control that has the focus drops it on the page behind, where
  // the panel hears no keys, so the next Tab is brought back into the top one.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (document.activeElement !== document.body) return;
      const top = Array.from(document.querySelectorAll('[aria-modal="true"]')).at(-1);
      if (top === panelRef.current) wrapTabFocus(event, panelRef.current);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  // React bubbles keys from the popovers this dialog opens through the panel;
  // those portal outside it and trap their own Tab.
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    const panel = panelRef.current;
    const fromPanel = event.target instanceof Node && panel?.contains(event.target);
    if (!event.defaultPrevented && fromPanel) wrapTabFocus(event, panel);
  };

  const layer = (
    <motion.div
      ref={layerRef}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: ENTER }}
      className="fixed inset-0 z-dialog flex items-center justify-center bg-bg/60 p-8"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && dismissible) onClose();
      }}
    >
      <motion.div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        initial={{ opacity: 0, scale: 0.96, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0, transition: ENTER }}
        layout={step !== undefined}
        layoutDependency={step}
        transition={GROW}
        {...rest}
        onKeyDown={handleKeyDown}
        className={cn(
          'flex max-h-full w-full flex-col rounded-lg bg-surface p-6 shadow-lg outline-none',
          SIZE[size],
          className,
        )}
      >
        <TitleIdContext.Provider value={titleId}>
          <FloatingLayerRoot.Provider value={layerRoot}>
            {step === undefined ? (
              children
            ) : (
              // Its text moves with the panel, and never stretches with it.
              <motion.div
                layout="position"
                layoutDependency={step}
                transition={GROW}
                className="flex min-h-0 flex-col"
              >
                {children}
              </motion.div>
            )}
          </FloatingLayerRoot.Provider>
        </TitleIdContext.Provider>
      </motion.div>
    </motion.div>
  );
  // A static render (renderToStaticMarkup) has no <body> to portal into.
  if (typeof document === 'undefined') return layer;
  // The popover root sits after the scrim so floating layers layer above the
  // dialog without inheriting its overflow clipping or entrance transform.
  return createPortal(
    <>
      {layer}
      <div ref={setLayerRoot} className="relative z-dialog" />
    </>,
    container ?? document.body,
  );
}

// An inert copy of the layer placed beside it, scrolled where the layer is (a
// clone starts at the top) and without ids, which the document must not repeat.
// A drawing keeps its own, by which it finds its paints.
function placeExitCopy(layer: HTMLElement): HTMLElement {
  const copy = layer.cloneNode(true) as HTMLElement;
  copy.inert = true;
  layer.after(copy);
  const copies = copy.querySelectorAll('*');
  layer.querySelectorAll('*').forEach((original, index) => {
    const element = copies.item(index);
    if (original.scrollTop || original.scrollLeft) {
      element.scrollTo(original.scrollLeft, original.scrollTop);
    }
    if (!original.closest('svg')) element.removeAttribute('id');
  });
  return copy;
}

export function DialogTitle({ className, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  const id = useContext(TitleIdContext);
  return (
    <h2 id={id} {...rest} className={cn('text-balance text-heading text-primary', className)} />
  );
}

// The part that scrolls when the window is short; the title and actions stay
// put. It hangs into the dialog's padding so focus rings at its edges show.
export function DialogBody({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={cn('-mx-6 -mb-1 mt-2 min-h-0 overflow-y-auto px-6 py-1', className)}
    />
  );
}

// Bottom-right actions, the primary one last (engineering.md).
export function DialogActions({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cn('mt-6 flex items-center justify-end gap-2', className)} />;
}
