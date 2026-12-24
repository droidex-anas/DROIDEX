import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import type { Placement } from '@floating-ui/react';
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

// A `label` is a line or two of text. A `card` carries richer content, such as
// a link's page preview, and lays out and pads it itself. A card keeps its full
// height, so it flips to the side with room instead of shrinking to fit below.
const PANEL_CLASS = {
  label:
    'max-w-60 whitespace-pre-line break-words rounded-md bg-raised px-2 py-1 text-center text-label text-primary shadow-sm',
  card: 'max-h-none max-w-80 overflow-hidden rounded-lg bg-raised shadow-lg',
};

// The timing, the drawing and the description of one hover tip. `Tooltip` runs it
// for the control it wraps, and `HoverTips` for whatever the pointer is over.
export function useTip({
  label,
  anchorRef,
  describedRef,
  placement,
  disabled = false,
  variant = 'label',
}: {
  label: ReactNode;
  anchorRef: RefObject<HTMLElement | null>;
  /** What the tip describes to a screen reader, when that is not the anchor's first child. */
  describedRef?: RefObject<HTMLElement | null>;
  placement: Placement;
  disabled?: boolean;
  variant?: keyof typeof PANEL_CLASS;
}) {
  const id = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const [wanted, setWanted] = useState(false);
  // Another tooltip took over, so this one leaves without its fade.
  const [replaced, setReplaced] = useState(false);
  const open = wanted && !disabled;
  const presence = useLayerPresence(open, layerRef, label, !replaced);
  const shown = presence.state !== 'closed';
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: shown,
    anchorRef,
    placement,
    offsetPx: 8,
    holdSide: variant === 'label',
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

  // A focused control that scrolls out of sight keeps its focus, so nothing
  // else would take away what describes it.
  useEffect(() => {
    if (!isPositioned || !anchorHidden) return;
    window.clearTimeout(timerRef.current);
    setWanted(false);
  }, [isPositioned, anchorHidden]);

  // Escape hides what hovering showed without moving the pointer. The key goes
  // on to a dialog or menu underneath, which still closes as it would.
  useEffect(() => {
    if (!open) return;
    const hideOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      window.clearTimeout(timerRef.current);
      setWanted(false);
    };
    window.addEventListener('keydown', hideOnEscape, true);
    return () => {
      window.removeEventListener('keydown', hideOnEscape, true);
    };
  }, [open]);

  // The wrapped control takes focus, so it carries the description, not the wrapper.
  useLayoutEffect(() => {
    if (!open) return;
    const described = describedRef ? describedRef.current : anchorRef.current?.firstElementChild;
    if (!described) return;
    // Added to a description the control already has, such as its keyboard help.
    const own = described.getAttribute('aria-describedby');
    described.setAttribute('aria-describedby', own ? `${own} ${id}` : id);
    return () => {
      if (own) described.setAttribute('aria-describedby', own);
      else described.removeAttribute('aria-describedby');
    };
  }, [open, id, anchorRef, describedRef]);

  const layer: ReactNode =
    shown &&
    createPortal(
      <div ref={setFloating} style={floatingStyles} className="pointer-events-none z-tooltip">
        <div
          ref={layerRef}
          id={id}
          role="tooltip"
          data-side={side}
          data-state={presence.state}
          className={cn(
            'floating-layer',
            PANEL_CLASS[variant],
            isPositioned ? 'floating-layer-enter' : 'opacity-0',
          )}
        >
          {presence.content}
        </div>
      </div>,
      document.body,
    );
  return { layer, show, scheduleShow, scheduleHide, close };
}
