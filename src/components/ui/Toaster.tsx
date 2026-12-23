import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CircleAlertFilled, CircleCheckFilled, X } from '@droidex/icons';
import {
  closeToast,
  dismissToast,
  pauseToast,
  resumeToast,
  subscribeToasts,
  type ToastItem,
  type ToastVariant,
} from '../../lib/toast';
import { cn } from './cn';
import { Spinner } from './Spinner';
import { pushEscapeLayer } from './escapeStack';
import { SPRING } from '../../lib/motion';

export const TOAST_WIDTH_PX = 356;

// Colour lives only in the 16px status glyph (components/Toast.md); info has none.
const GLYPH: Record<ToastVariant, ReactNode> = {
  success: <CircleCheckFilled className="size-icon-md text-success" aria-hidden="true" />,
  error: <CircleAlertFilled className="size-icon-md text-danger" />,
  warning: <AlertTriangle className="size-icon-md text-warning" aria-hidden="true" />,
  loading: <Spinner className="size-icon-md animate-spin text-muted" aria-hidden />,
  info: null,
};

// Over a design board, the board places the stack. Elsewhere it rests just above
// the docked composer (PromptInput), so a notice that stays never covers the
// send button. A pending Remote approval lifts it either way.
const BOTTOM =
  'max(var(--board-toasts-bottom, max(2.75rem, calc(anchor(--docked-composer top, 0px) + 0.5rem))), calc(var(--approval-panel-offset, 0px) + 1rem))';

function pauseAll(toasts: ToastItem[]) {
  for (const t of toasts) pauseToast(t.id);
}

function resumeAll(toasts: ToastItem[]) {
  for (const t of toasts) resumeToast(t.id);
}

// Bottom-right, above the composer or a pending Remote approval, or in a
// design board's own corner while one is on screen (.toast-stack), newest
// closest to the corner. Hovering or focusing the stack, or leaving the
// window, pauses every countdown. Each toast is its own live region:
// role="status" on the container would imply aria-atomic and re-announce the
// whole stack whenever one arrives.
const Toaster = memo(function Toaster() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const regionRef = useRef<HTMLElement>(null);

  useEffect(() => subscribeToasts(setToasts), []);

  // A focused toast is the topmost Escape layer, so Escape dismisses it and
  // nothing beneath it (an open popover, Settings).
  const escapeTargetId = toasts.some((t) => t.id === focusedId) ? focusedId : null;
  useEffect(() => {
    if (escapeTargetId === null) return;
    return pushEscapeLayer(() => {
      closeToast(escapeTargetId);
    });
  }, [escapeTargetId]);

  useEffect(() => {
    // A toast raised while the window is in the background, or while the
    // stack is hovered or focused, waits like the ones already there.
    const occupied = regionRef.current?.matches(':hover, :focus-within') === true;
    if (!document.hasFocus() || occupied) pauseAll(toasts);
    const onBlur = () => {
      pauseAll(toasts);
    };
    const onFocus = () => {
      if (!regionRef.current?.matches(':hover, :focus-within')) resumeAll(toasts);
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
    };
  }, [toasts]);

  // ⌥T moves focus to the newest toast, so its close button is reachable.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.code !== 'KeyT') return;
      const newest = regionRef.current?.querySelector<HTMLElement>('[data-toast]:last-of-type');
      if (!newest) return;
      event.preventDefault();
      newest.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const toastOrder = toasts.map((item) => item.id).join(',');

  return (
    <section
      ref={regionRef}
      aria-label="Notifications"
      style={{ bottom: BOTTOM }}
      className="toast-stack pointer-events-none fixed z-toast flex flex-col items-end gap-2"
      onMouseEnter={() => {
        pauseAll(toasts);
      }}
      onMouseLeave={(event) => {
        if (!event.currentTarget.contains(document.activeElement)) resumeAll(toasts);
      }}
      onFocus={() => {
        pauseAll(toasts);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) resumeAll(toasts);
      }}
    >
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout="position"
            layoutDependency={toastOrder}
            data-toast
            tabIndex={-1}
            role={t.variant === 'error' ? 'alert' : 'status'}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.12, ease: 'easeIn' } }}
            transition={SPRING.press}
            onFocus={() => {
              setFocusedId(t.id);
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
            }}
            style={{ width: TOAST_WIDTH_PX }}
            className="group pointer-events-auto flex select-none items-start gap-2.5 rounded-lg bg-raised py-3 pl-3.5 pr-2.5 shadow-lg"
          >
            {GLYPH[t.variant] && (
              <span className="mt-px flex size-icon-md shrink-0">{GLYPH[t.variant]}</span>
            )}
            <p className="min-w-0 flex-1 break-words text-body-strong text-primary">{t.message}</p>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  t.action?.run();
                  dismissToast(t.id);
                }}
                className="-my-1 h-control-sm shrink-0 rounded-md bg-text/[0.06] px-2 text-label text-primary transition-colors hover:bg-text/[0.11] active:scale-97"
              >
                {t.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => {
                closeToast(t.id);
              }}
              className={cn(
                '-my-1 grid size-control-sm shrink-0 place-items-center rounded-md text-muted transition duration-150 ease-out hover:bg-text/5 hover:text-primary focus-visible:opacity-100',
                // Timed toasts stay clean until hovered; persistent ones always offer the X.
                t.ttl > 0 && 'opacity-0 group-hover:opacity-100',
              )}
            >
              <X className="size-icon-sm" aria-hidden="true" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </section>
  );
});

export default Toaster;
