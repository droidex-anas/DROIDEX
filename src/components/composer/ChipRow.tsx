import { useLayoutEffect, useRef, type ReactNode } from 'react';

/**
 * One row of the draft's chips. A row longer than the composer scrolls sideways
 * instead of stacking up over the chat, and a chip just added is brought into
 * view. The padding leaves room for what scrolling would clip: the remove badges
 * on the corners and the cards' shadows.
 */
export function ChipRow({ count, children }: { count: number; children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null);
  const shown = useRef<ReadonlySet<Element>>(new Set());
  useLayoutEffect(() => {
    const chips = [...(rowRef.current?.children ?? [])];
    const added = chips.find((chip) => !shown.current.has(chip));
    shown.current = new Set(chips);
    added?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [count]);
  return (
    <div
      ref={rowRef}
      className="no-scrollbar scroll-fade-x flex scroll-px-3 gap-2 overflow-x-auto overscroll-x-contain px-3 -mb-2 py-2"
    >
      {children}
    </div>
  );
}
