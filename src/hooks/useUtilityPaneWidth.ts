import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { UtilityPaneSize } from '../lib/utilityPanel';

const UTILITY_PANE_MAX = 980;
const UTILITY_PANE_CONTENT_RESERVE = 520;

/* The pane keeps a width for each size, so a plan read beside the chat does
   not open as wide as the browser the user last dragged out. */
const SIZES: Record<UtilityPaneSize, { min: number; initial: number; storageKey: string }> = {
  wide: { min: 420, initial: 560, storageKey: 'droid-utility-pane-width' },
  narrow: { min: 280, initial: 320, storageKey: 'droid-utility-pane-narrow-width' },
};

export function useUtilityPaneWidth(
  contentRowRef: RefObject<HTMLDivElement | null>,
  size: UtilityPaneSize,
) {
  const [widths, setWidths] = useState(() => ({
    wide: initialUtilityPaneWidth('wide'),
    narrow: initialUtilityPaneWidth('narrow'),
  }));
  const [contentRowWidth, setContentRowWidth] = useState(0);

  useEffect(() => {
    const node = contentRowRef.current;
    if (!node) return;
    const update = () => {
      const available = Math.round(node.getBoundingClientRect().width);
      setContentRowWidth(available);
      setWidths((current) => {
        const wide = clampUtilityPane('wide', current.wide, available);
        const narrow = clampUtilityPane('narrow', current.narrow, available);
        return wide === current.wide && narrow === current.narrow ? current : { wide, narrow };
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [contentRowRef]);

  const setWidth = useCallback(
    (nextWidth: number) => {
      setWidths((current) => ({ ...current, [size]: nextWidth }));
    },
    [size],
  );

  const persistWidth = useCallback(
    (nextWidth: number) => {
      const next = clampUtilityPane(size, nextWidth, contentRowWidth || undefined);
      setWidth(next);
      try {
        localStorage.setItem(SIZES[size].storageKey, String(next));
      } catch {
        /* ignore */
      }
    },
    [size, contentRowWidth, setWidth],
  );

  return {
    width: widths[size],
    minWidth: SIZES[size].min,
    maxWidth: utilityPaneMaxWidth(size, contentRowWidth || undefined),
    contentRowWidth,
    setWidth,
    persistWidth,
  };
}

function initialUtilityPaneWidth(size: UtilityPaneSize): number {
  const { initial, storageKey } = SIZES[size];
  if (typeof window === 'undefined') return initial;
  try {
    const stored = Number(
      localStorage.getItem(storageKey) ??
        (size === 'wide' ? localStorage.getItem('droid-browser-pane-width') : null),
    );
    if (Number.isFinite(stored) && stored > 0) return clampUtilityPane(size, stored);
  } catch {
    /* ignore */
  }
  return clampUtilityPane(size, Math.min(initial, Math.round(window.innerWidth * 0.42)));
}

function utilityPaneMaxWidth(size: UtilityPaneSize, availableWidth?: number): number {
  if (typeof window === 'undefined') return UTILITY_PANE_MAX;
  const available = availableWidth ?? window.innerWidth;
  return Math.max(
    SIZES[size].min,
    Math.min(UTILITY_PANE_MAX, Math.round(available - UTILITY_PANE_CONTENT_RESERVE)),
  );
}

function clampUtilityPane(size: UtilityPaneSize, width: number, availableWidth?: number): number {
  return Math.min(
    utilityPaneMaxWidth(size, availableWidth),
    Math.max(SIZES[size].min, Math.round(width)),
  );
}
