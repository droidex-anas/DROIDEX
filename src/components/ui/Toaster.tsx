import { useEffect, useRef, useState, type ReactNode, type SVGProps } from 'react';
import { AnimatePresence, motion, type PanInfo } from 'framer-motion';
import { CircleCheckFilled, X } from '@droidex/icons';
import {
  dismissToast,
  pauseToast,
  resumeToast,
  subscribeToasts,
  type ToastItem,
  type ToastVariant,
} from '../../lib/toast';
import { cn } from './cn';
import { pushEscapeLayer } from './escapeStack';
import { SPRING } from '../../lib/motion';
import { useViewportLayout } from '../../hooks/useViewportLayout';

export const TOAST_WIDTH_PX = 356;
// A window narrower than a toast keeps the stack's 16px inset on both sides.
const TOAST_WIDTH = `min(${String(TOAST_WIDTH_PX)}px, 100vw - 32px)`;
// On a phone, a swipe up past this distance, or flicked faster, dismisses.
const DISMISS_DISTANCE_PX = 24;
const DISMISS_VELOCITY_PX_S = 300;

// The filled circle-alert the icon set does not have yet: CircleCheckFilled's
// grammar (9.25 radius, even-odd knockout).
function CircleAlertFilled(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path
        fill="currentColor"
        fillRule="evenodd"
        d="M12 2.75a9.25 9.25 0 1 1 0 18.5 9.25 9.25 0 0 1 0-18.5ZM12 7.25a.75.75 0 0 0-.75.75v4.75a.75.75 0 0 0 1.5 0V8a.75.75 0 0 0-.75-.75Zm0 8a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"
      />
    </svg>
  );
}

// Colour lives only in the 16px status glyph (components/Toast.md); info has none.
const GLYPH: Record<ToastVariant, ReactNode> = {
  success: <CircleCheckFilled className="size-icon-md text-success" aria-hidden="true" />,
  error: <CircleAlertFilled className="size-icon-md text-danger" />,
  info: null,
};

function pauseAll(toasts: ToastItem[]) {
  for (const t of toasts) pauseToast(t.id);
}

function resumeAll(toasts: ToastItem[]) {
  for (const t of toasts) resumeToast(t.id);
}

// Bottom-right, above the status bar or a pending Remote approval, or in a
// design board's own corner while one is on screen (.toast-stack), newest
// closest to the corner. On a phone, full width under the top bar, newest on
// top, and a swipe up dismisses. Hovering or focusing the stack, or leaving the
// window, pauses every countdown. Each toast is its own live region:
// role="status" on the container would imply aria-atomic and re-announce the
// whole stack whenever one arrives.
export default function Toaster() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const regionRef = useRef<HTMLElement>(null);
  const { phone } = useViewportLayout();

  useEffect(() => subscribeToasts(setToasts), []);

  // A focused toast is the topmost Escape layer, so Escape dismisses it and
  // nothing beneath it (an open popover, Settings).
  const escapeTargetId = toasts.some((t) => t.id === focusedId) ? focusedId : null;
  useEffect(() => {
    if (escapeTargetId === null) return;
    return pushEscapeLayer(() => {
      dismissToast(escapeTargetId);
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

  return (
    <section
      ref={regionRef}
      aria-label="Notifications"
      className="toast-stack pointer-events-none fixed z-toast flex flex-col items-end gap-2 phone:flex-col-reverse phone:items-stretch"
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
            layout
            data-toast
            tabIndex={-1}
            role={t.variant === 'error' ? 'alert' : 'status'}
            initial={{ opacity: 0, y: phone ? -8 : 16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.12, ease: 'easeIn' } }}
            transition={SPRING.press}
            drag={phone ? 'y' : false}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0.6, bottom: 0 }}
            onDragEnd={(_event: PointerEvent, info: PanInfo) => {
              if (
                info.offset.y < -DISMISS_DISTANCE_PX ||
                info.velocity.y < -DISMISS_VELOCITY_PX_S
              ) {
                dismissToast(t.id);
              }
            }}
            onFocus={() => {
              setFocusedId(t.id);
            }}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
            }}
            style={phone ? undefined : { width: TOAST_WIDTH }}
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
                className="-my-0.5 h-6 shrink-0 rounded-sm bg-text/[0.06] px-2 text-label text-primary transition-colors hover:bg-text/[0.11] active:scale-97"
              >
                {t.action.label}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => {
                dismissToast(t.id);
              }}
              className={cn(
                '-my-0.5 grid size-6 shrink-0 place-items-center rounded-md text-muted transition duration-150 ease-out hover:bg-text/5 hover:text-primary focus-visible:opacity-100',
                // Timed toasts stay clean until hovered, where hovering exists;
                // persistent ones, and every toast on touch, always offer the X.
                t.ttl > 0 && 'can-hover:opacity-0 group-hover:opacity-100',
              )}
            >
              <X className="size-icon-sm" aria-hidden="true" />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </section>
  );
}
