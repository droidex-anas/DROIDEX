import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Side } from '@floating-ui/react';
import { cn } from './cn';
import { useLayerPresence } from './useLayerPresence';
import { usePopoverPosition } from './usePopoverPosition';

// Hover intent (feel.md): the first tooltip waits, then moving between
// controls shows the next one at once until the pointer has rested away.
const SHOW_DELAY_MS = 500;
const HIDE_DELAY_MS = 100;
const WARM_WINDOW_MS = 300;

// At most one tooltip shows at a time; a new one replaces it instantly, even
// one that is still fading out.
let hideShown: (() => void) | null = null;
let lastHiddenAt = 0;

function isWarm(): boolean {
  return hideShown !== null || Date.now() - lastHiddenAt < WARM_WINDOW_MS;
}

interface TooltipProps {
  label: string;
  children: ReactNode;
  placement?: Side;
  /** Layout of the wrapper around `children` (shrink, min-width, flex). */
  className?: string;
  /** Shows nothing for now, keeping the wrapper so the control is not remounted when it shows again. */
  disabled?: boolean;
}

// Wraps one control and describes it on hover or keyboard focus.
export function Tooltip({
  label,
  children,
  placement = 'top',
  className = 'shrink-0',
  disabled = false,
}: TooltipProps) {
  const id = useId();
  const anchorRef = useRef<HTMLSpanElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const [wanted, setWanted] = useState(false);
  // Another tooltip took over, so this one leaves without its fade.
  const [replaced, setReplaced] = useState(false);
  const open = wanted && !disabled;
  const presence = useLayerPresence(open, layerRef, label, !replaced);
  const shown = presence.state !== 'closed';
  const { setFloating, floatingStyles, side, isPositioned } = usePopoverPosition({
    open: shown,
    anchorRef,
    placement,
    offsetPx: 8,
  });

  const clearTimer = () => {
    window.clearTimeout(timerRef.current);
  };
  const close = () => {
    clearTimer();
    setWanted(false);
  };
  const show = () => {
    clearTimer();
    setReplaced(false);
    setWanted(true);
  };
  const scheduleShow = () => {
    clearTimer();
    if (isWarm()) show();
    else timerRef.current = window.setTimeout(show, SHOW_DELAY_MS);
  };
  const scheduleHide = () => {
    clearTimer();
    timerRef.current = window.setTimeout(close, HIDE_DELAY_MS);
  };

  // Register as the one shown tooltip, replacing whichever showed before.
  useEffect(() => {
    if (!shown) return;
    hideShown?.();
    const hideThis = () => {
      window.clearTimeout(timerRef.current);
      setReplaced(true);
      setWanted(false);
    };
    hideShown = hideThis;
    return () => {
      if (hideShown === hideThis) hideShown = null;
      lastHiddenAt = Date.now();
    };
  }, [shown]);

  useEffect(() => clearTimer, []);

  // The wrapped control takes focus, so it carries the description, not the wrapper.
  useLayoutEffect(() => {
    if (!open) return;
    const described = anchorRef.current?.firstElementChild;
    described?.setAttribute('aria-describedby', id);
    return () => {
      described?.removeAttribute('aria-describedby');
    };
  }, [open, id]);

  return (
    <>
      <span
        ref={anchorRef}
        className={cn('inline-flex', className)}
        onMouseEnter={scheduleShow}
        onMouseLeave={scheduleHide}
        onPointerDownCapture={close}
        onFocusCapture={(event) => {
          // A click focuses too; only keyboard focus shows it, and at once.
          if (event.target.matches(':focus-visible')) show();
        }}
        onBlurCapture={close}
      >
        {children}
      </span>
      {shown &&
        createPortal(
          <div ref={setFloating} style={floatingStyles} className="pointer-events-none z-tooltip">
            <div
              ref={layerRef}
              id={id}
              role="tooltip"
              data-side={side}
              data-state={presence.state}
              className={cn(
                'floating-layer max-w-60 whitespace-pre-line break-words rounded-sm bg-raised px-2 py-1 text-center text-label text-primary shadow-sm',
                isPositioned ? 'floating-layer-enter' : 'opacity-0',
              )}
            >
              {presence.content}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
