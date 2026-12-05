import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent, PointerEvent, RefObject } from 'react';
import { ChevronDown, CornerDownLeft } from '@droidex/icons';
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

const KEY_DELTA: Partial<Record<string, number>> = {
  ArrowDown: 1,
  ArrowUp: -1,
  PageDown: 10,
  PageUp: -10,
  Home: -Infinity,
  End: Infinity,
};

function useWheelStep(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  onStep?: (delta: number) => void,
) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled || !onStep) return undefined;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      onStep(event.deltaY > 0 ? 1 : -1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
    };
  }, [enabled, onStep, ref]);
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
 * the rail never overflows or scrolls. Every loaded prompt remains reachable
 * via pointer scrub + wheel/preview stepping and keyboard arrow navigation.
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
  const indexById = useMemo(() => new Map(anchors.map((a, i) => [a.id, i])), [anchors]);

  // Track the active prompt by stable ID alongside its visual slot: scrolling
  // only re-renders when the slot changes, while prepending older history
  // shifts the highlight in the same commit with zero 1-frame flicker to slot 0.
  const [activeAnchor, setActiveAnchor] = useState<{ id: string; slot: number } | null>(null);
  const activeIdxRef = useRef(Math.max(0, anchors.length - 1));
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const { gutter, heightRef } = useTranscriptViewport(scrollRef);
  const railSize = railSizeFor(gutter);
  const railRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const jumpTargetRef = useRef<string | null>(null);
  const scheduleRef = useRef<() => void>(() => undefined);
  const dragRef = useRef<{
    id: number | null;
    y: number | null;
    wheel: number | null;
    rect: { top: number; height: number } | null;
    raf: number;
    pending: string | null;
  }>({ id: null, y: null, wheel: null, rect: null, raf: 0, pending: null });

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

  const latestRef = useRef({ anchors, indexById, slotCount: slots.length, previewIndex });
  latestRef.current = { anchors, indexById, slotCount: slots.length, previewIndex };

  useEffect(() => {
    measureRefreshRef.current = () => {
      scheduleRef.current();
    };
    return () => {
      measureRefreshRef.current = () => undefined;
    };
  }, [measureRefreshRef]);

  useEffect(() => {
    scheduleRef.current();
  }, [anchors, slots.length]);

  useEffect(
    () => () => {
      if (dragRef.current.raf) cancelAnimationFrame(dragRef.current.raf);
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
      const { anchors: list, indexById: byId, slotCount } = latestRef.current;
      const layout = viewportLayoutRef.current;
      if (!layout || list.length === 0) return;
      const viewportHeight = heightRef.current || root.clientHeight;
      const jumpTarget = jumpTargetRef.current;
      if (jumpTarget) {
        if (!byId.has(jumpTarget)) {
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
      const nextIdx = nextId ? byId.get(nextId) : undefined;
      if (!nextId || nextIdx === undefined) return;
      activeIdxRef.current = nextIdx;
      const nextSlot = slotIndexForAnchor(nextIdx, list.length, slotCount);
      setActiveAnchor((cur) => {
        const curIdx = cur?.slot === nextSlot ? byId.get(cur.id) : undefined;
        return curIdx !== undefined &&
          slotIndexForAnchor(curIdx, list.length, slotCount) === nextSlot
          ? cur
          : { id: nextId, slot: nextSlot };
      });
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onScroll = () => {
      scrollTop = root.scrollTop;
      schedule();
    };
    const onUserScroll = () => {
      jumpTargetRef.current = null;
    };
    scheduleRef.current = schedule;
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
  useEffect(() => {
    if (previewIndex < 0) dragRef.current.wheel = null;
  }, [previewIndex]);

  const stepPreview = useCallback(
    (delta: number) => {
      const { anchors: list, slotCount, previewIndex: curPreview } = latestRef.current;
      if (list.length === 0) return;
      const base = dragRef.current.wheel ?? (curPreview >= 0 ? curPreview : activeIdxRef.current);
      const next = Math.max(0, Math.min(list.length - 1, base + delta));
      dragRef.current.wheel = next;
      const tick = slotRefs.current[slotIndexForAnchor(next, list.length, slotCount)];
      const anchor = list.at(next);
      if (tick && anchor) showPreview(tick, anchor.id);
    },
    [showPreview],
  );

  useWheelStep(railRef, isRailVisible && isBucketed, stepPreview);

  const jumpToIndex = useCallback(
    (anchorIndex: number, coalesce = false) => {
      const { anchors: list, slotCount } = latestRef.current;
      const anchor = list.at(anchorIndex);
      if (!anchor) return;
      jumpTargetRef.current = anchor.id;
      activeIdxRef.current = anchorIndex;
      const nextSlot = slotIndexForAnchor(anchorIndex, list.length, slotCount);
      setActiveAnchor((cur) =>
        cur?.id === anchor.id && cur.slot === nextSlot ? cur : { id: anchor.id, slot: nextSlot },
      );
      if (!coalesce) {
        onJumpToAnchor(anchor.id);
        return;
      }
      const drag = dragRef.current;
      drag.pending = anchor.id;
      if (drag.raf) return;
      drag.raf = requestAnimationFrame(() => {
        drag.raf = 0;
        const id = drag.pending;
        drag.pending = null;
        if (id) onJumpToAnchor(id);
      });
    },
    [onJumpToAnchor],
  );

  if (!isRailVisible) return null;

  const measureRailRect = () => {
    const first = slotRefs.current[0];
    const last = slotRefs.current[slots.length - 1];
    if (first && last) {
      const top = first.getBoundingClientRect().top;
      const height = last.getBoundingClientRect().bottom - top;
      if (height > 0) return (dragRef.current.rect = { top, height });
    }
    const rail = railRef.current;
    if (!rail) return null;
    const rect = rail.getBoundingClientRect();
    return (dragRef.current.rect = { top: rect.top, height: rect.height });
  };

  const previewAt = (idx: number) => {
    const anchor = anchors.at(idx);
    const tick = slotRefs.current[slotIndexForAnchor(idx, anchors.length, slots.length)];
    if (anchor && tick) showPreview(tick, anchor.id);
  };

  const resolveY = (clientY: number) => {
    const rect = dragRef.current.rect ?? measureRailRect();
    return rect && rect.height > 0
      ? anchorIndexForPointerY(clientY, rect.top, rect.height, anchors.length)
      : null;
  };

  const previewSlotIndex =
    previewIndex >= 0 ? slotIndexForAnchor(previewIndex, anchors.length, slots.length) : -1;
  const resolvedActiveIndex =
    activeAnchor !== null
      ? (indexById.get(activeAnchor.id) ?? Math.max(0, anchors.length - 1))
      : Math.max(0, anchors.length - 1);
  const clampedActiveSlot = slotIndexForAnchor(resolvedActiveIndex, anchors.length, slots.length);
  const tabStopSlotIndex =
    focusedIndex !== null && focusedIndex < anchors.length
      ? slotIndexForAnchor(focusedIndex, anchors.length, slots.length)
      : clampedActiveSlot;

  const onRailPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag.id === null && !isBucketed) return;
    if (drag.id === null && drag.y === event.clientY) return;
    drag.y = event.clientY;
    drag.wheel = null;
    const idx = resolveY(event.clientY);
    if (idx === null) return;
    previewAt(idx);
    if (drag.id !== null) jumpToIndex(idx, true);
  };

  const onRailPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !railRef.current) return;
    measureRailRect();
    const drag = dragRef.current;
    let idx: number | null;
    if (!isBucketed) {
      idx = slotIndexFromTarget(event.target);
    } else if (drag.wheel !== null && drag.y === event.clientY) {
      idx = drag.wheel;
    } else {
      idx = resolveY(event.clientY);
    }
    if (idx === null) return;
    drag.id = event.pointerId;
    setIsScrubbing(true);
    railRef.current.setPointerCapture(event.pointerId);
    previewAt(idx);
    jumpToIndex(idx);
  };

  const endScrub = (event: PointerEvent<HTMLDivElement>) => {
    if (dragRef.current.id !== event.pointerId) return;
    dragRef.current.id = null;
    setIsScrubbing(false);
    if (railRef.current?.hasPointerCapture(event.pointerId)) {
      railRef.current.releasePointerCapture(event.pointerId);
    }
  };

  const onRailKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const base =
      focusedIndex !== null && focusedIndex < anchors.length
        ? focusedIndex
        : Math.min(activeIdxRef.current, anchors.length - 1);
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      jumpToIndex(base);
      return;
    }
    const delta = KEY_DELTA[event.key];
    if (delta === undefined) return;
    const next = Math.max(0, Math.min(anchors.length - 1, base + delta));
    event.preventDefault();
    dragRef.current.wheel = null;
    setFocusedIndex(next);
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
        onPointerEnter={() => {
          dragRef.current.y = null;
          dragRef.current.wheel = null;
          measureRailRect();
        }}
        onPointerMove={onRailPointerMove}
        onPointerDown={onRailPointerDown}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onPointerLeave={() => {
          dragRef.current.rect = null;
          dragRef.current.y = null;
          dragRef.current.wheel = null;
          if (dragRef.current.id === null) hidePreviewSoon();
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setFocusedIndex(null);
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
                if (event.detail === 0) jumpToIndex(slotTarget(slot, repIdx, focusedIndex));
              }}
              onMouseEnter={(event) => {
                if (!isBucketed && dragRef.current.id === null) {
                  showPreview(event.currentTarget, repAnchor.id);
                }
              }}
              onFocus={(event) => {
                const target = slotTarget(slot, repIdx, focusedIndex);
                setFocusedIndex(target);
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
          onStep={isBucketed ? stepPreview : undefined}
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
  onStep,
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
  onStep?: (delta: number) => void;
  onJump: () => void;
}) {
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: true,
    anchorRef,
    placement: 'right',
    offsetPx: 8,
  });
  const cardRef = useRef<HTMLDivElement | null>(null);
  const settledRef = useRef(false);
  useEffect(() => {
    if (isPositioned) settledRef.current = true;
    if (isPositioned && anchorHidden) onAnchorHidden();
  }, [isPositioned, anchorHidden, onAnchorHidden]);
  useWheelStep(cardRef, Boolean(onStep), onStep);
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
        ref={cardRef}
        data-side={side}
        onPointerEnter={onKeep}
        onPointerLeave={onLeave}
        onClick={onJump}
        className={cn(
          'floating-layer w-64 cursor-pointer rounded-lg bg-raised px-3 py-2 shadow-lg',
          isPositioned && 'floating-layer-enter',
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 truncate text-body-strong text-primary">{anchor.label}</div>
          <div className="flex shrink-0 items-center gap-0.5 text-caption tabular-nums text-muted">
            {onStep && (
              <button
                type="button"
                aria-label="Previous prompt"
                disabled={position <= 1}
                onClick={(e) => {
                  e.stopPropagation();
                  onStep(-1);
                }}
                className="rounded p-0.5 text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring disabled:opacity-30"
              >
                <ChevronDown className="size-icon-sm rotate-180" />
              </button>
            )}
            <span>
              {position} / {total}
            </span>
            {onStep && (
              <button
                type="button"
                aria-label="Next prompt"
                disabled={position >= total}
                onClick={(e) => {
                  e.stopPropagation();
                  onStep(1);
                }}
                className="rounded p-0.5 text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring disabled:opacity-30"
              >
                <ChevronDown className="size-icon-sm" />
              </button>
            )}
          </div>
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
