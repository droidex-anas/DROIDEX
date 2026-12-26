import { useEffect, useEffectEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X } from '@droidex/icons';

/* Floating controls shared by the full-window viewers. They float on the
   backdrop instead of sitting in a title bar, so nothing collides with the
   window's traffic lights, and they punch a no-drag hole so the title-bar drag
   region underneath cannot swallow their clicks. */

// Clear of a phone's status bar, corners and home indicator.
const CLOSE_PLACE = {
  top: 'max(1rem, var(--safe-top, env(safe-area-inset-top)))',
  right: 'max(1rem, var(--safe-right, env(safe-area-inset-right)))',
};
const TOOLBAR_PLACE = {
  bottom: 'max(1.5rem, var(--safe-bottom, env(safe-area-inset-bottom)))',
};

const stopBackdropClose = (event: { stopPropagation: () => void }) => {
  event.stopPropagation();
};

export function ViewerCloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        onClose();
      }}
      aria-label="Close"
      title="Close (Esc)"
      style={CLOSE_PLACE}
      className="no-drag fixed flex size-control-md items-center justify-center rounded-lg bg-raised/90 text-secondary shadow-sm frosted-md transition-colors duration-150 hover:bg-active hover:text-primary focus-visible:bg-active focus-visible:text-primary focus-visible:outline-none"
    >
      <X className="size-icon-md" />
    </button>
  );
}

export function ViewerToolbar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      onClick={stopBackdropClose}
      onDoubleClick={stopBackdropClose}
      style={TOOLBAR_PLACE}
      className="no-drag fixed left-1/2 flex h-11 -translate-x-1/2 items-center gap-1 rounded-lg bg-raised/90 px-1.5 shadow-lg frosted-md"
    >
      {children}
    </div>
  );
}

export function ViewerToolbarButton({
  label,
  onClick,
  disabled = false,
  primary = false,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={`flex h-control-md min-w-control-md items-center justify-center gap-2 rounded-md px-2 text-label transition-colors duration-150 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40 ${
        primary
          ? 'bg-accent text-bg hover:opacity-90 focus-visible:opacity-90'
          : 'text-secondary hover:bg-active hover:text-primary focus-visible:bg-active focus-visible:text-primary'
      }`}
    >
      {children}
    </button>
  );
}

export function ViewerToolbarDivider() {
  return <div aria-hidden className="mx-1 h-5 w-px bg-divider" />;
}

/** Which of the pictures opened together is on screen. */
export interface ViewerPages {
  srcs: readonly string[];
  index: number;
  onShow: (index: number) => void;
}

/** Loads the pictures either side ahead, so a step swaps pictures instead of blinking. */
export function usePreloadedNeighbours(pages: ViewerPages | undefined) {
  const previous = pages?.srcs[pages.index - 1];
  const next = pages?.srcs[pages.index + 1];
  useEffect(() => {
    for (const src of [previous, next]) if (src) new Image().src = src;
  }, [next, previous]);
}

/** Steps through pictures opened together, as the left and right arrow keys do. */
export function ViewerPager(pages: ViewerPages) {
  const { srcs, index, onShow } = pages;
  usePreloadedNeighbours(pages);
  const step = useEffectEvent((by: 1 | -1) => {
    const target = index + by;
    if (target >= 0 && target < srcs.length) onShow(target);
  });
  // Captured, so the page behind the viewer never sees the key.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      event.stopPropagation();
      step(event.key === 'ArrowRight' ? 1 : -1);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, []);

  return (
    <>
      <ViewerToolbarButton
        label="Previous image (←)"
        disabled={index === 0}
        onClick={() => {
          onShow(index - 1);
        }}
      >
        <ChevronLeft className="size-icon-md" />
      </ViewerToolbarButton>
      <span
        aria-live="polite"
        className="min-w-12 text-center text-label tabular-nums text-secondary"
      >
        {index + 1} of {srcs.length}
      </span>
      <ViewerToolbarButton
        label="Next image (→)"
        disabled={index === srcs.length - 1}
        onClick={() => {
          onShow(index + 1);
        }}
      >
        <ChevronRight className="size-icon-md" />
      </ViewerToolbarButton>
    </>
  );
}
