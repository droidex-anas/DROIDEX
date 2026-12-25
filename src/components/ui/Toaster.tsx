import { memo, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AnimatePresence, motion, MotionConfig, type PanInfo } from 'framer-motion';
import { AlertTriangle, CircleAlertFilled, CircleCheckFilled, X } from '@droidex/icons';
import {
  closeToast,
  dismissToast,
  pauseToast,
  resumeToast,
  subscribeToasts,
  type ChatNotice,
  type ToastItem,
  type ToastVariant,
} from '../../lib/toast';
import { PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { ActivityStatusGlyph } from '../ActivityStatusGlyph';
import { ModelIcon } from '../ModelIcon';
import { cn } from './cn';
import { Spinner } from './Spinner';
import { pushEscapeLayer } from './escapeStack';
import { SPRING } from '../../lib/motion';
import { isAppInForeground, onAppFocusChange } from '../../lib/appFocus';
import { useViewportLayout } from '../../hooks/useViewportLayout';

export const TOAST_WIDTH_PX = 356;
// A window narrower than a toast keeps the stack's 16px inset on both sides.
const TOAST_WIDTH = `min(${String(TOAST_WIDTH_PX)}px, 100vw - 32px)`;
// On a phone, a swipe up past this distance, or flicked faster, dismisses.
const DISMISS_DISTANCE_PX = 24;
const DISMISS_VELOCITY_PX_S = 300;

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
// closest to the corner. On a phone, full width under the top bar, newest on
// top, and a swipe up dismisses. Hovering or focusing the stack, or leaving the
// window, pauses every countdown. Each toast is its own live region:
// role="status" on the container would imply aria-atomic and re-announce the
// whole stack whenever one arrives.
// Notices rest at the bottom right; cards about other chats arrive at the top
// right, newest first.
const Toaster = memo(function Toaster() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const { phone } = useViewportLayout();

  useEffect(() => subscribeToasts(setToasts), []);

  // ⌥T moves focus to the newest toast, so its buttons are reachable.
  const newestId = toasts.at(-1)?.id;
  useEffect(() => {
    if (newestId === undefined) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.code !== 'KeyT') return;
      event.preventDefault();
      document.querySelector<HTMLElement>(`[data-toast='${String(newestId)}']`)?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [newestId]);

  return (
    <MotionConfig reducedMotion="user">
      {phone ? (
        <ToastStack
          label="Notifications"
          toasts={toasts}
          className="toast-stack"
          enterFrom={{ y: -8 }}
        />
      ) : (
        <>
          <ToastStack
            label="Other chats"
            toasts={toasts.filter((t) => t.chat).reverse()}
            className="right-4 top-14"
            enterFrom={{ x: 24 }}
          />
          <ToastStack
            label="Notifications"
            toasts={toasts.filter((t) => !t.chat)}
            className="toast-stack"
            style={{ bottom: BOTTOM }}
            enterFrom={{ y: 16 }}
          />
        </>
      )}
    </MotionConfig>
  );
});

function ToastStack({
  label,
  toasts,
  className,
  style,
  enterFrom,
}: {
  label: string;
  toasts: ToastItem[];
  className: string;
  style?: CSSProperties;
  enterFrom: { x?: number; y?: number };
}) {
  const [focusedId, setFocusedId] = useState<number | null>(null);
  const regionRef = useRef<HTMLElement>(null);
  const { phone } = useViewportLayout();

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
    // One that is leaving still holds focus, but no longer holds the others.
    const occupied = escapeTargetId !== null || regionRef.current?.matches(':hover') === true;
    if (!isAppInForeground() || occupied) pauseAll(toasts);
    else resumeAll(toasts);
    return onAppFocusChange(() => {
      if (!isAppInForeground()) pauseAll(toasts);
      else if (!regionRef.current?.matches(':hover, :focus-within')) resumeAll(toasts);
    });
  }, [toasts, escapeTargetId]);

  const toastOrder = toasts.map((item) => item.id).join(',');

  return (
    <section
      ref={regionRef}
      aria-label={label}
      style={style}
      className={cn(
        'pointer-events-none fixed z-toast flex flex-col items-end gap-2 phone:flex-col-reverse phone:items-stretch',
        className,
      )}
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
            data-toast={t.id}
            tabIndex={-1}
            role={t.variant === 'error' ? 'alert' : 'status'}
            initial={{ opacity: 0, ...enterFrom }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.12, ease: 'easeIn' } }}
            transition={t.chat ? SPRING.panel : SPRING.press}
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
            className={cn(
              'group pointer-events-auto select-none rounded-lg shadow-lg',
              t.chat
                ? 'relative bg-raised/80 frosted-md'
                : 'flex items-start gap-2 bg-raised py-3 pl-3.5 pr-2.5',
            )}
          >
            {t.chat ? <ChatCard toast={t} chat={t.chat} /> : <Notice toast={t} />}
          </motion.div>
        ))}
      </AnimatePresence>
    </section>
  );
}

function Notice({ toast: t }: { toast: ToastItem }) {
  return (
    <>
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
      {/* Timed toasts stay clean until hovered; persistent ones always offer the X. */}
      <DismissButton id={t.id} className={cn('-my-1', t.ttl > 0 && REVEALED_ON_HOVER)} />
    </>
  );
}

function ChatCard({ toast: t, chat }: { toast: ToastItem; chat: ChatNotice }) {
  return (
    <>
      <button
        type="button"
        onClick={() => {
          dismissToast(t.id);
          chat.open();
        }}
        className="flex w-full items-start gap-2 rounded-lg py-3 pl-3.5 pr-11 text-left transition-colors hover:bg-text/5"
      >
        {'face' in chat.from ? (
          chat.from.face
        ) : (
          <span className="mt-px flex size-icon-md shrink-0 items-center justify-center">
            {chat.status ? (
              <ActivityStatusGlyph status={chat.status} />
            ) : (
              <ModelIcon provider={PROVIDER_MARKS[chat.from.provider]} size={16} />
            )}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body-strong text-primary">{t.message}</span>
          <span
            className={cn(
              'mt-0.5 break-words text-label text-secondary',
              'face' in chat.from ? 'line-clamp-3' : 'line-clamp-2',
            )}
          >
            {chat.body}
          </span>
        </span>
      </button>
      <DismissButton
        id={t.id}
        className={cn('absolute right-2 top-2', t.ttl > 0 && REVEALED_ON_HOVER)}
      />
    </>
  );
}

const REVEALED_ON_HOVER = 'can-hover:opacity-0 group-hover:opacity-100 focus-visible:opacity-100';

function DismissButton({ id, className }: { id: number; className: string }) {
  return (
    <button
      type="button"
      aria-label="Dismiss"
      onClick={() => {
        closeToast(id);
      }}
      className={cn(
        'grid size-control-sm shrink-0 place-items-center rounded-md text-muted transition duration-150 ease-out hover:bg-text/5 hover:text-primary',
        className,
      )}
    >
      <X className="size-icon-sm" aria-hidden="true" />
    </button>
  );
}

export default Toaster;
