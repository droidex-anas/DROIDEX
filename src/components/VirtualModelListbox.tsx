import { useEffect, useRef, type ReactNode } from 'react';
import type { ModelInfo } from '@droidex/protocol';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useStoreSelector } from '../hooks/useStore';
import { uiSizePx } from '../lib/theme';
import { useViewportLayout } from '../hooks/useViewportLayout';

// The height holds whatever the list shows, so a search or another
// harness's catalog never resizes the picker under the pointer.
const VISIBLE_ROWS = 6;

export default function VirtualModelListbox({
  models,
  unlistedReason,
  selectedModelId,
  query,
  renderRow,
}: {
  models: ModelInfo[];
  /** Why the harness has no models to list, when it has none. */
  unlistedReason: string | undefined;
  selectedModelId: string | undefined;
  query: string;
  renderRow: (model: ModelInfo, selected: boolean) => ReactNode;
}) {
  // -1 when the active model is filtered out: nothing is highlighted then.
  const selectedIndex = models.findIndex((model) => model.id === selectedModelId);
  const rowHeight = useStoreSelector((state) => uiSizePx('control-md', state.theme.spacing));
  const { scrollRef, virtualizer } = useModelListVirtualizer(
    models.length,
    selectedIndex,
    rowHeight,
  );
  const { phone } = useViewportLayout();

  return (
    // A phone sheet asks for its full height and shrinks the list to what is
    // left, so the sheet stands as tall as it may and holds still as well.
    <div
      ref={scrollRef}
      // The scrollbar stands in the popover's own padding, so the rows end as far
      // from its edge as they start.
      className="scroll-fade-y -mr-1.5 [--fade-depth:theme(spacing.3)] min-h-0 overflow-y-auto overscroll-contain phone:h-sheet"
      style={phone ? undefined : { height: VISIBLE_ROWS * rowHeight }}
    >
      <div
        role="listbox"
        aria-label="Models"
        className="relative"
        style={{ height: `${String(virtualizer.getTotalSize())}px` }}
      >
        <SelectionHighlight index={selectedIndex} rowHeight={rowHeight} />
        {virtualizer.getVirtualItems().map((item) => {
          const model = models[item.index];
          return (
            <div
              key={model.id}
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${String(item.start)}px)` }}
            >
              {renderRow(model, item.index === selectedIndex)}
            </div>
          );
        })}
      </div>
      {models.length === 0 && (
        <div className="px-2 py-3 text-center text-caption text-pretty text-muted">
          {unlistedReason ?? `No matches for “${query}”`}
        </div>
      )}
    </div>
  );
}

/** Opens with the selected row in view and follows it; -1 returns to the top. */
function useModelListVirtualizer(count: number, selectedIndex: number, rowHeight: number) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const listHeight = VISIBLE_ROWS * rowHeight;
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 4,
    // The arrows keep a row in view past the selected one, clear of the edge fade.
    scrollPaddingStart: rowHeight,
    scrollPaddingEnd: rowHeight,
    initialRect: { width: 0, height: listHeight },
    // Whole rows above the selected one, so the list never opens on a cut row.
    initialOffset: Math.max(0, selectedIndex - VISIBLE_ROWS / 2 + 1) * rowHeight,
  });

  useEffect(() => {
    if (selectedIndex < 0) virtualizer.scrollToOffset(0);
    else virtualizer.scrollToIndex(selectedIndex, { align: 'auto' });
  }, [selectedIndex, virtualizer]);

  return { scrollRef, virtualizer };
}

/** The filled row behind the selection, sliding between rows as it changes. */
function SelectionHighlight({ index, rowHeight }: { index: number; rowHeight: number }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute inset-x-0 top-0 h-control-md py-px ${
        index < 0 ? 'opacity-0' : ''
      }`}
      style={{
        transform: `translateY(${String(Math.max(0, index) * rowHeight)}px)`,
        transition: 'transform .22s cubic-bezier(.16,1,.3,1), opacity .15s',
      }}
    >
      <div className="h-full rounded-md bg-raised-pressed" />
    </div>
  );
}
