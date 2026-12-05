import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';
import { CornerDownLeft } from '@droidex/icons';
import type { ConversationAnchor } from './chatFeedTurns';
import type { ConversationViewportLayout } from '../hooks/conversationViewportAnchor';
import {
  activeTimelineAnchorId,
  anchorIndexForPointerY,
  buildTimelineSlots,
  MAX_TIMELINE_SLOTS,
  slotIndexForAnchor,
} from '../hooks/useConversationTimeline';
import { cn } from './ui/cn';
import { usePopoverPosition } from './ui/usePopoverPosition';
import { useTimelinePreview } from './useTimelinePreview';

type RailSize = 'roomy' | 'compact' | 'hidden';
const ROOMY_GUTTER_PX = 52;
const COMPACT_GUTTER_PX = 20;
const DENSE_THRESHOLD = 16;

function railSizeFor(gutterPx: number): RailSize {
  if (gutterPx >= ROOMY_GUTTER_PX) return 'roomy';
  if (gutterPx >= COMPACT_GUTTER_PX) return 'compact';
  return 'hidden';
}

function nextAnchorIndexForKey(key: string, current: number, count: number): number | null {
  const last = count - 1;
  switch (key) {
    case 'ArrowDown':
      return Math.min(last, current + 1);
    case 'ArrowUp':
      return Math.max(0, current - 1);
    case 'PageDown':
      return Math.min(last, current + 10);
    case 'PageUp':
      return Math.max(0, current - 10);
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

function useTranscriptViewport(scrollRef: RefObject<HTMLDivElement | null>): {
  gutter: number;
  heightRef: RefObject<number>;
} {
  const [gutter, setGutter] = useState(0);
  const heightRef = useRef(0);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      heightRef.current = root.clientHeight;
      const frame = root.firstElementChild;
      if (!(frame instanceof HTMLElement)) return;
      const inset = frame.getBoundingClientRect().left - root.getBoundingClientRect().left;
      setGutter(Math.round(inset + parseFloat(getComputedStyle(frame).paddingLeft)));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    measure();
    return () => {
      observer.disconnect();
    };
  }, [scrollRef]);
  return { gutter, heightRef };
}

/**
 * Compact navigation rail in the chat's left gutter. Short threads map 1:1;
 * long threads compress into at most MAX_TIMELINE_SLOTS proportional ticks so
 * the rail never overflows or scrolls. Hovering scrubs across every prompt and
 * dragging jumps live without scroll-sync layout work.
 */
export const ConversationTimeline = memo(function ConversationTimeline({
  scrollRef,
  viewportLayoutRef,
  anchors,
  onJumpToAnchor,
  measureRefreshRef,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  viewportLayoutRef: RefObject<ConversationViewportLayout | null>;
  anchors: ConversationAnchor[];
  onJumpToAnchor: (id: string) => void;
  measureRefreshRef: RefObject<() => void>;
}) {
  const slots = useMemo(
    () => buildTimelineSlots(anchors.length, MAX_TIMELINE_SLOTS),
    [anchors.length],
  );
  const isBucketed = anchors.length > slots.length;
  const anchorIndexById = useMemo(
    () => new Map(anchors.map((anchor, index) => [anchor.id, index])),
    [anchors],
  );

  // Track the active prompt by stable ID alongside its visual slot: scrolling
  // only re-renders when the slot changes, while prepending older history
  // shifts the highlight in the same commit with zero 1-frame flicker to slot 0.
  const [activeAnchor, setActiveAnchor] = useState<{ id: string; slot: number } | null>(null);
  const activeAnchorIndexRef = useRef(Math.max(0, anchors.length - 1));
  const [focusedAnchorIndex, setFocusedAnchorIndex] = useState<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const { gutter, heightRef } = useTranscriptViewport(scrollRef);
  const railSize = railSizeFor(gutter);
  const railRef = useRef<HTMLDivElement | null>(null);
  const railRectRef = useRef<{ top: number; height: number } | null>(null);
  const slotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const jumpTargetRef = useRef<string | null>(null);
  const scrubRafRef = useRef(0);
  const pendingScrubIdRef = useRef<string | null>(null);
  const activePointerIdRef = useRef<number | null>(null);

  const anchorsRef = useRef(anchors);
  const indexByIdRef = useRef(anchorIndexById);
  const slotCountRef = useRef(slots.length);
  const scheduleRef = useRef<() => void>(() => undefined);

  const {
    closePreview,
    hidePreviewSoon,
    keepPreview,
    leavePreview,
    preview,
    previewIndex,
    previewTarget,
    showPreview,
  } = useTimelinePreview(anchors);

  useEffect(() => {
    measureRefreshRef.current = () => {
      scheduleRef.current();
    };
    return () => {
      measureRefreshRef.current = () => undefined;
    };
  }, [measureRefreshRef]);

  useEffect(() => {
    anchorsRef.current = anchors;
    indexByIdRef.current = anchorIndexById;
    slotCountRef.current = slots.length;
    scheduleRef.current();
  }, [anchors, anchorIndexById, slots.length]);

  useEffect(
    () => () => {
      if (scrubRafRef.current) cancelAnimationFrame(scrubRafRef.current);
    },
    [],
  );

  // One rAF-coalesced scroll binding for the life of the rail; scrollTop and
  // viewportHeight are sampled in passive scroll / ResizeObserver so the rAF
  // callback never reads DOM geometry after React mutations.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return undefined;
    let frame = 0;
    let scrollTop = root.scrollTop;
    const update = () => {
      frame = 0;
      const list = anchorsRef.current;
      const layout = viewportLayoutRef.current;
      if (!layout || list.length === 0) return;
      const viewportHeight = heightRef.current || root.clientHeight;
      const jumpTarget = jumpTargetRef.current;
      if (jumpTarget) {
        if (!indexByIdRef.current.has(jumpTarget)) {
          jumpTargetRef.current = null;
        } else {
          const targetOffset = layout.rowContentOffset(jumpTarget);
          if (targetOffset === undefined) return;
          const top = targetOffset - scrollTop;
          if (top < -1 || top > viewportHeight + 1) return;
          jumpTargetRef.current = null;
        }
      }
      const nextId = activeTimelineAnchorId({
        anchors: list,
        scrollTop,
        viewportHeight,
        rowContentOffset: (id) => layout.rowContentOffset(id),
      });
      const nextIdx = nextId ? indexByIdRef.current.get(nextId) : undefined;
      if (!nextId || nextIdx === undefined) return;
      activeAnchorIndexRef.current = nextIdx;
      const nextSlot = slotIndexForAnchor(nextIdx, list.length, slotCountRef.current);
      setActiveAnchor((cur) => {
        const curIdx = cur?.slot === nextSlot ? indexByIdRef.current.get(cur.id) : undefined;
        if (
          curIdx !== undefined &&
          slotIndexForAnchor(curIdx, list.length, slotCountRef.current) === nextSlot
        ) {
          return cur;
        }
        return { id: nextId, slot: nextSlot };
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onScroll = () => {
      scrollTop = root.scrollTop;
      schedule();
    };
    scheduleRef.current = schedule;
    const onUserScroll = () => {
      jumpTargetRef.current = null;
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    root.addEventListener('wheel', onUserScroll, { passive: true });
    root.addEventListener('pointerdown', onUserScroll);
    update();
    return () => {
      scheduleRef.current = () => undefined;
      root.removeEventListener('scroll', onScroll);
      root.removeEventListener('wheel', onUserScroll);
      root.removeEventListener('pointerdown', onUserScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [heightRef, scrollRef, viewportLayoutRef]);

  const previewTick = previewTarget?.tick ?? null;
  const previewAnchorRef = useMemo(() => ({ current: previewTick }), [previewTick]);
  const isRailVisible = anchors.length >= 2 && railSize !== 'hidden';
  useEffect(() => {
    if (!isRailVisible) closePreview();
  }, [closePreview, isRailVisible]);

  const jumpToIndex = useCallback(
    (anchorIndex: number, coalesce = false) => {
      const anchor = anchorsRef.current.at(anchorIndex);
      if (!anchor) return;
      jumpTargetRef.current = anchor.id;
      activeAnchorIndexRef.current = anchorIndex;
      const nextSlot = slotIndexForAnchor(
        anchorIndex,
        anchorsRef.current.length,
        slotCountRef.current,
      );
      setActiveAnchor((cur) =>
        cur?.id === anchor.id && cur.slot === nextSlot ? cur : { id: anchor.id, slot: nextSlot },
      );
      if (!coalesce) {
        onJumpToAnchor(anchor.id);
        return;
      }
      pendingScrubIdRef.current = anchor.id;
      if (scrubRafRef.current) return;
      scrubRafRef.current = requestAnimationFrame(() => {
        scrubRafRef.current = 0;
        const id = pendingScrubIdRef.current;
        pendingScrubIdRef.current = null;
        if (id) onJumpToAnchor(id);
      });
    },
    [onJumpToAnchor],
  );

  if (!isRailVisible) return null;

  const measureRailRect = () => {
    const rail = railRef.current;
    if (!rail) return null;
    const rect = rail.getBoundingClientRect();
    return (railRectRef.current = { top: rect.top, height: rect.height });
  };

  const previewAt = (anchorIndex: number) => {
    const anchor = anchors.at(anchorIndex);
    const tick = slotRefs.current[slotIndexForAnchor(anchorIndex, anchors.length, slots.length)];
    if (anchor && tick) showPreview(tick, anchor.id);
  };

  const resolveY = (clientY: number) => {
    const rect = railRectRef.current ?? measureRailRect();
    return rect && rect.height > 0
      ? anchorIndexForPointerY(clientY, rect.top, rect.height, anchors.length)
      : null;
  };

  const previewSlotIndex =
    previewIndex >= 0 ? slotIndexForAnchor(previewIndex, anchors.length, slots.length) : -1;
  const resolvedActiveIndex =
    activeAnchor !== null
      ? (anchorIndexById.get(activeAnchor.id) ?? Math.max(0, anchors.length - 1))
      : Math.max(0, anchors.length - 1);
  const clampedActiveSlot = slotIndexForAnchor(resolvedActiveIndex, anchors.length, slots.length);
  const tabStopSlotIndex =
    focusedAnchorIndex !== null && focusedAnchorIndex < anchors.length
      ? slotIndexForAnchor(focusedAnchorIndex, anchors.length, slots.length)
      : clampedActiveSlot;

  const onRailPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current === null && !isBucketed) return;
    const idx = resolveY(event.clientY);
    if (idx === null) return;
    previewAt(idx);
    if (activePointerIdRef.current !== null) jumpToIndex(idx, true);
  };

  const onRailPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !railRef.current) return;
    measureRailRect();
    const idx = isBucketed ? resolveY(event.clientY) : slotIndexFromTarget(event.target);
    if (idx === null) return;
    activePointerIdRef.current = event.pointerId;
    setIsScrubbing(true);
    railRef.current.setPointerCapture(event.pointerId);
    previewAt(idx);
    jumpToIndex(idx);
  };

  const endScrub = (event: PointerEvent<HTMLDivElement>) => {
    if (activePointerIdRef.current !== event.pointerId) return;
    activePointerIdRef.current = null;
    setIsScrubbing(false);
    if (railRef.current?.hasPointerCapture(event.pointerId)) {
      railRef.current.releasePointerCapture(event.pointerId);
    }
  };

  // Keyboard navigation steps prompt-by-prompt (PageUp/Down by 10), giving exact
  // access to every turn even when the visual rail is bucketed.
  const onRailKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const base =
      focusedAnchorIndex !== null && focusedAnchorIndex < anchors.length
        ? focusedAnchorIndex
        : Math.min(activeAnchorIndexRef.current, anchors.length - 1);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      jumpToIndex(base);
      return;
    }
    const next = nextAnchorIndexForKey(event.key, base, anchors.length);
    if (next === null) return;

    event.preventDefault();
    setFocusedAnchorIndex(next);
    const tick = slotRefs.current[slotIndexForAnchor(next, anchors.length, slots.length)];
    if (tick && document.activeElement !== tick) tick.focus({ preventScroll: true });
    const anchor = anchors.at(next);
    if (tick && anchor) showPreview(tick, anchor.id);
  };

  const dense = slots.length > DENSE_THRESHOLD;

  return (
    <div className="pointer-events-none absolute inset-y-0 left-1.5 z-10 flex items-center">
      <div
        ref={railRef}
        role="navigation"
        aria-label="Prompts in this chat"
        onKeyDown={onRailKeyDown}
        onPointerEnter={measureRailRect}
        onPointerMove={onRailPointerMove}
        onPointerDown={onRailPointerDown}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onPointerLeave={() => {
          railRectRef.current = null;
          if (activePointerIdRef.current === null) hidePreviewSoon();
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setFocusedAnchorIndex(null);
            hidePreviewSoon();
          }
        }}
        className="pointer-events-auto flex select-none flex-col py-1.5"
      >
        {slots.map((slot) => {
          const isActive = slot.slotIndex === clampedActiveSlot;
          const dist =
            previewSlotIndex >= 0 ? Math.abs(slot.slotIndex - previewSlotIndex) : Infinity;
          const presentation = tickPresentation(dist, isActive, railSize);
          const repIdx = isActive
            ? Math.min(slot.endIndex, Math.max(slot.startIndex, resolvedActiveIndex))
            : slot.startIndex;
          const repAnchor = anchors[repIdx];
          const label =
            slot.startIndex === slot.endIndex
              ? `Prompt ${String(slot.startIndex + 1)} of ${String(anchors.length)}: ${repAnchor.label}`
              : `Prompts ${String(slot.startIndex + 1)} to ${String(slot.endIndex + 1)} of ${String(anchors.length)}: ${repAnchor.label}`;
          return (
            <button
              key={slot.slotIndex}
              ref={(node) => {
                slotRefs.current[slot.slotIndex] = node;
              }}
              data-tick-id={repAnchor.id}
              data-slot-index={slot.slotIndex}
              data-active={isActive || undefined}
              type="button"
              tabIndex={slot.slotIndex === tabStopSlotIndex ? 0 : -1}
              aria-label={label}
              aria-current={isActive ? 'location' : undefined}
              onClick={(event) => {
                if (event.detail === 0) jumpToIndex(slotTarget(slot, repIdx, focusedAnchorIndex));
              }}
              onMouseEnter={(event) => {
                if (!isBucketed && activePointerIdRef.current === null) {
                  showPreview(event.currentTarget, repAnchor.id);
                }
              }}
              onFocus={(event) => {
                const target = slotTarget(slot, repIdx, focusedAnchorIndex);
                setFocusedAnchorIndex(target);
                if (event.currentTarget.matches(':focus-visible')) {
                  const focusedAnchor = anchors.at(target);
                  if (focusedAnchor) showPreview(event.currentTarget, focusedAnchor.id);
                }
              }}
              className={cn(
                'flex shrink-0 cursor-pointer items-center rounded-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring',
                dense ? 'h-1.5' : 'h-2',
                railSize === 'roomy' ? 'w-6 pl-1.5' : 'w-4 pl-1',
              )}
            >
              <span
                className={cn(
                  'h-0.5 origin-left rounded-full transition-transform duration-150 ease-smooth-out motion-reduce:transition-none',
                  presentation.width,
                  presentation.tone,
                )}
                style={{ transform: `scaleX(${String(presentation.scale)})` }}
              />
            </button>
          );
        })}
      </div>
      {preview && previewIndex >= 0 && (
        <PromptPreview
          anchorRef={previewAnchorRef}
          anchor={preview}
          position={previewIndex + 1}
          total={anchors.length}
          isScrubbing={isScrubbing}
          onKeep={keepPreview}
          onLeave={leavePreview}
          onAnchorHidden={closePreview}
          onJump={() => {
            jumpToIndex(previewIndex);
          }}
        />
      )}
    </div>
  );
});

function slotTarget(
  slot: { startIndex: number; endIndex: number },
  fallback: number,
  focused: number | null,
): number {
  return focused !== null && focused >= slot.startIndex && focused <= slot.endIndex
    ? focused
    : fallback;
}

function slotIndexFromTarget(target: EventTarget | null): number | null {
  if (!(target instanceof Element)) return null;
  const parsed = Number(target.closest<HTMLElement>('[data-slot-index]')?.dataset.slotIndex);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

const MAG_TONES = ['bg-primary', 'bg-secondary', 'bg-muted', 'bg-muted/70'] as const;
const RAIL_SCALES = {
  roomy: { width: 'w-4', mag: [1, 0.72, 0.5, 0.34], active: 0.56, rest: 0.25 },
  compact: { width: 'w-2.5', mag: [1, 0.8, 0.6, 0.45], active: 0.65, rest: 0.3 },
} as const;

function tickPresentation(
  distanceFromPreview: number,
  isActive: boolean,
  size: Exclude<RailSize, 'hidden'>,
): { width: string; scale: number; tone: string } {
  const cfg = RAIL_SCALES[size];
  const magScale = cfg.mag.at(distanceFromPreview);
  if (magScale !== undefined) {
    return { width: cfg.width, scale: magScale, tone: MAG_TONES[distanceFromPreview] };
  }
  return {
    width: cfg.width,
    scale: isActive ? cfg.active : cfg.rest,
    tone: isActive ? 'bg-secondary' : 'bg-muted/40',
  };
}

function PromptPreview({
  anchorRef,
  anchor,
  position,
  total,
  isScrubbing,
  onKeep,
  onLeave,
  onAnchorHidden,
  onJump,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  anchor: ConversationAnchor;
  position: number;
  total: number;
  isScrubbing: boolean;
  onKeep: () => void;
  onLeave: () => void;
  onAnchorHidden: () => void;
  onJump: () => void;
}) {
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: true,
    anchorRef,
    placement: 'right',
    offsetPx: 8,
  });
  const settledRef = useRef(false);
  useEffect(() => {
    if (isPositioned) settledRef.current = true;
    if (isPositioned && anchorHidden) onAnchorHidden();
  }, [isPositioned, anchorHidden, onAnchorHidden]);
  return createPortal(
    <div
      ref={setFloating}
      style={{ ...floatingStyles, visibility: isPositioned ? 'visible' : 'hidden' }}
      className={cn(
        'z-tooltip',
        isScrubbing && 'pointer-events-none',
        settledRef.current &&
          !isScrubbing &&
          'transition-transform duration-fast ease-smooth-out motion-reduce:transition-none',
      )}
    >
      <div
        aria-hidden
        data-side={side}
        onPointerEnter={onKeep}
        onPointerLeave={onLeave}
        onClick={onJump}
        className={cn(
          'floating-layer w-64 cursor-pointer rounded-lg bg-raised px-3 py-2 shadow-lg',
          isPositioned && 'floating-layer-enter',
        )}
      >
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0 truncate text-body-strong text-primary">{anchor.label}</div>
          <span className="shrink-0 text-caption tabular-nums text-muted">
            {position} / {total}
          </span>
        </div>
        {anchor.reply && (
          <div className="mt-1 line-clamp-2 text-body text-muted">{anchor.reply}</div>
        )}
        <div className="mt-2 flex items-center gap-1.5 text-caption text-muted">
          <CornerDownLeft className="size-icon-sm shrink-0" />
          {isScrubbing ? 'Scrubbing prompts' : 'Jump to prompt'}
        </div>
      </div>
    </div>,
    document.body,
  );
}
