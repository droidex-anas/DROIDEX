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
  const [customized, setCustomized] = useState(() => ({
    wide: storedUtilityPaneWidth('wide') !== null,
    narrow: storedUtilityPaneWidth('narrow') !== null,
  }));
  const [contentRowWidth, setContentRowWidth] = useState(0);

  useEffect(() => {
    const node = contentRowRef.current;
    if (!node) return;
    const update = () => {
      const available = Math.round(node.getBoundingClientRect().width);
      setContentRowWidth(available);
      setWidths((current) => {
        const wide = customized.wide ? current.wide : defaultUtilityPaneWidth('wide', available);
        const narrow = customized.narrow
          ? current.narrow
          : defaultUtilityPaneWidth('narrow', available);
        return wide === current.wide && narrow === current.narrow ? current : { wide, narrow };
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [contentRowRef, customized.wide, customized.narrow]);

  const setWidth = useCallback(
    (nextWidth: number) => {
      setCustomized((current) => (current[size] ? current : { ...current, [size]: true }));
      setWidths((current) => ({ ...current, [size]: nextWidth }));
    },
    [size],
  );

  const persistWidth = useCallback(
    (nextWidth: number) => {
      const next = clampUtilityPane(size, nextWidth);
      setWidth(next);
      try {
        localStorage.setItem(SIZES[size].storageKey, String(next));
      } catch {
        /* ignore */
      }
    },
    [size, setWidth],
  );

  return {
    // `widths` is the desired width. Clamp only the rendered width, so
    // shrinking the window does not erase it when the window grows again.
    width: clampUtilityPane(size, widths[size], contentRowWidth || undefined),
    minWidth: SIZES[size].min,
    maxWidth: utilityPaneMaxWidth(size, contentRowWidth || undefined),
    contentRowWidth,
    setWidth,
    persistWidth,
  };
}

function initialUtilityPaneWidth(size: UtilityPaneSize): number {
  const stored = storedUtilityPaneWidth(size);
  if (stored !== null) return clampUtilityPane(size, stored);
  return defaultUtilityPaneWidth(size);
}

function storedUtilityPaneWidth(size: UtilityPaneSize): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const stored = Number(
      localStorage.getItem(SIZES[size].storageKey) ??
        (size === 'wide' ? localStorage.getItem('droid-browser-pane-width') : null),
    );
    return Number.isFinite(stored) && stored > 0 ? stored : null;
  } catch {
    return null;
  }
}

function defaultUtilityPaneWidth(size: UtilityPaneSize, availableWidth?: number): number {
  if (typeof window === 'undefined') return SIZES[size].initial;
  const available = availableWidth ?? window.innerWidth;
  // A working pane shares the row proportionally. The narrow plan reader keeps
  // its smaller initial width; both still clamp to the room actually available.
  const proportional = size === 'wide' ? Math.round(available * 0.42) : SIZES[size].initial;
  return clampUtilityPane(size, proportional);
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
