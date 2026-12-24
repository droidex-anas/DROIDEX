import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
const ROOMY_GUTTER_PX = 64;
const COMPACT_GUTTER_PX = 24;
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

// The transcript frame is a centred max-w-4xl column with px-10 padding.
// ResizeObserver reports the scroller's content width and height after its
// right inset and scrollbar are applied, so both gutter and viewport height
// derive without forcing layout.
const TRANSCRIPT_FRAME_MAX_WIDTH_PX = 896;
const TRANSCRIPT_FRAME_PADDING_LEFT_PX = 40;

function transcriptGutterForWidth(widthPx: number): number {
  if (widthPx <= 0) return 0;
  const frameInset = Math.max(0, (widthPx - TRANSCRIPT_FRAME_MAX_WIDTH_PX) / 2);
  return Math.round(frameInset + TRANSCRIPT_FRAME_PADDING_LEFT_PX);
}

function useTranscriptViewport(scrollRef: RefObject<HTMLDivElement | null>): {
  gutter: number;
  heightRef: RefObject<number>;
} {
  const [gutter, setGutter] = useState(0);
  const heightRef = useRef(0);
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return undefined;
    heightRef.current = root.clientHeight;
    const initial = transcriptGutterForWidth(root.clientWidth);
    setGutter((prev) => (prev === initial ? prev : initial));
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const box = entry.contentBoxSize[0];
      heightRef.current = box.blockSize;
      const next = transcriptGutterForWidth(box.inlineSize);
      setGutter((prev) => (prev === next ? prev : next));
    });
    observer.observe(root);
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
  isPinnedRef,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  viewportLayoutRef: RefObject<ConversationViewportLayout | null>;
  anchors: ConversationAnchor[];
  onJumpToAnchor: (id: string, options?: { scrubbing?: boolean }) => void;
  measureRefreshRef: RefObject<() => void>;
  isPinnedRef?: RefObject<boolean>;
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
  const focusedIndexRef = useRef<number | null>(null);
  const updateFocusedIndex = useCallback((next: number | null) => {
    focusedIndexRef.current = next;
    setFocusedIndex(next);
  }, []);
  const [isScrubbing, setIsScrubbing] = useState(false);

  const { gutter, heightRef } = useTranscriptViewport(scrollRef);
  const railSize = railSizeFor(gutter);
  const railRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const jumpTargetRef = useRef<string | null>(null);
  const dragRef = useRef<{
    id: number | null;
    y: number | null;
    wheel: number | null;
    rect: { top: number; height: number } | null;
    raf: number;
    pending: string | null;
    didMove: boolean;
    lastScrubId: string | null;
  }>({
    id: null,
    y: null,
    wheel: null,
    rect: null,
    raf: 0,
    pending: null,
    didMove: false,
    lastScrubId: null,
  });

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

  const anchorSyncRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    anchorSyncRef.current();
  }, [anchors, slots.length]);

  useEffect(
    () => () => {
      if (dragRef.current.raf) cancelAnimationFrame(dragRef.current.raf);
    },
    [],
  );

  // One scroll binding for the life of the rail; runs in useLayoutEffect so
  // the initial active slot resolves before the first paint.
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      const { anchors: list, indexById: byId, slotCount } = latestRef.current;
      const layout = viewportLayoutRef.current;
      if (!layout || list.length === 0) return;
      const scrollTop = root.scrollTop;
      const viewportHeight = heightRef.current || root.clientHeight;
      const jumpTarget = jumpTargetRef.current;
      if (jumpTarget) {
        if (!byId.has(jumpTarget)) {
          jumpTargetRef.current = null;
        } else {
          const targetOffset = layout.rowContentOffset(jumpTarget);
          if (targetOffset === undefined) return;
          const top = targetOffset - scrollTop;
          if (top < -24 || top > viewportHeight + 1) return;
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
      if (frame || latestRef.current.anchors.length <= 1) return;
      frame = requestAnimationFrame(update);
    };
    // Passive scroll events already fire once per frame before paint; updating
    // directly avoids scheduling an extra trailing rAF during streaming.
    const onScrollUpdate = () => {
      if (latestRef.current.anchors.length <= 1) return;
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      update();
    };
    // During pinned streaming at the latest turn, row growth cannot move the
    // active anchor away from the final turn, so skip trailing rAFs.
    const onMeasureRefresh = () => {
      const list = latestRef.current.anchors;
      if (list.length <= 1) return;
      if (
        jumpTargetRef.current === null &&
        isPinnedRef?.current === true &&
        activeIdxRef.current === list.length - 1
      ) {
        return;
      }
      schedule();
    };
    anchorSyncRef.current = () => {
      if (latestRef.current.anchors.length <= 1) {
        update();
        return;
      }
      schedule();
    };
    measureRefreshRef.current = onMeasureRefresh;
    const onUserScroll = () => {
      jumpTargetRef.current = null;
    };
    const onUserKeyDown = (event: globalThis.KeyboardEvent) => {
      if (KEY_DELTA[event.key] !== undefined || event.key === ' ') {
        jumpTargetRef.current = null;
      }
    };
    root.addEventListener('scroll', onScrollUpdate, { passive: true });
    root.addEventListener('wheel', onUserScroll, { passive: true });
    root.addEventListener('pointerdown', onUserScroll);
    root.addEventListener('touchstart', onUserScroll, { passive: true });
    root.addEventListener('keydown', onUserKeyDown);
    update();
    return () => {
      anchorSyncRef.current = () => undefined;
      measureRefreshRef.current = () => undefined;
      root.removeEventListener('scroll', onScrollUpdate);
      root.removeEventListener('wheel', onUserScroll);
      root.removeEventListener('pointerdown', onUserScroll);
      root.removeEventListener('touchstart', onUserScroll);
      root.removeEventListener('keydown', onUserKeyDown);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [heightRef, isPinnedRef, measureRefreshRef, scrollRef, viewportLayoutRef]);

  const isRailVisible = anchors.length >= 2 && railSize !== 'hidden';

  const previewTick = previewTarget?.tick ?? null;
  const previewAnchorRef = useMemo(() => ({ current: previewTick }), [previewTick]);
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
    (anchorIndex: number, coalesce = false, scrubbing = false) => {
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
        onJumpToAnchor(anchor.id, { scrubbing });
        return;
      }
      const drag = dragRef.current;
      drag.pending = anchor.id;
      drag.lastScrubId = anchor.id;
      if (drag.raf) return;
      drag.raf = requestAnimationFrame(() => {
        drag.raf = 0;
        const id = drag.pending;
        drag.pending = null;
        if (id) onJumpToAnchor(id, { scrubbing: true });
      });
    },
    [onJumpToAnchor],
  );

  if (!isRailVisible) return null;

  const measureRailRect = () => {
    const first = slotRefs.current[0];
    const last = slotRefs.current[slots.length - 1];
    if (first && last && first !== last) {
      const firstRect = first.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      const top = firstRect.top + firstRect.height / 2;
      const height = lastRect.top + lastRect.height / 2 - top;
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
    if (drag.id === null && drag.y === event.clientY) return;
    drag.y = event.clientY;
    drag.wheel = null;
    const idx =
      drag.id === null && !isBucketed
        ? (slotIndexFromTarget(event.target) ?? resolveY(event.clientY))
        : resolveY(event.clientY);
    if (idx === null) return;
    previewAt(idx);
    if (drag.id !== null) {
      if (!drag.didMove) {
        drag.didMove = true;
        setIsScrubbing(true);
      }
      jumpToIndex(idx, true, true);
    }
  };

  const onRailPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !railRef.current) return;
    measureRailRect();
    const drag = dragRef.current;
    let idx: number | null;
    if (!isBucketed) {
      idx = slotIndexFromTarget(event.target) ?? resolveY(event.clientY);
    } else if (drag.wheel !== null && drag.y === event.clientY) {
      idx = drag.wheel;
    } else {
      idx = resolveY(event.clientY);
    }
    if (idx === null) return;
    drag.id = event.pointerId;
    drag.didMove = false;
    drag.lastScrubId = anchors.at(idx)?.id ?? null;
    try {
      railRef.current.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or detached pointer events may not support capture.
    }
    previewAt(idx);
    // Scroll immediately on pointerdown, but defer disk slice hydration until
    // pointer release (or scrub pause) so drags never trigger wasted loads.
    jumpToIndex(idx, false, true);
  };

  const endScrub = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (drag.id !== event.pointerId) return;
    drag.id = null;
    setIsScrubbing(false);
    if (railRef.current?.hasPointerCapture(event.pointerId)) {
      try {
        railRef.current.releasePointerCapture(event.pointerId);
      } catch {
        // Capture may already have been released before lostpointercapture.
      }
    }
    if (drag.raf) {
      cancelAnimationFrame(drag.raf);
      drag.raf = 0;
    }
    drag.pending = null;
    const finalId = drag.lastScrubId;
    drag.didMove = false;
    drag.lastScrubId = null;
    if (finalId) {
      onJumpToAnchor(finalId, { scrubbing: false });
    }
    const rect = railRef.current?.getBoundingClientRect();
    const releasedInsideRail =
      event.type === 'pointerup' &&
      rect !== undefined &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!releasedInsideRail) {
      drag.rect = null;
      drag.y = null;
      drag.wheel = null;
      closePreview();
    }
  };

  const onRailKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const currentFocused = focusedIndexRef.current;
    const base =
      currentFocused !== null && currentFocused < anchors.length
        ? currentFocused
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
    updateFocusedIndex(next);
    const tick = slotRefs.current[slotIndexForAnchor(next, anchors.length, slots.length)];
    if (tick && document.activeElement !== tick) tick.focus({ preventScroll: true });
    const anchor = anchors.at(next);
    if (tick && anchor) showPreview(tick, anchor.id);
  };

  const dense = slots.length > DENSE_THRESHOLD;

  return (
    <div className="pointer-events-none absolute inset-y-0 left-0 z-10 flex items-center">
      <div
        ref={railRef}
        data-timeline-rail="true"
        data-tooltip=""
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
        onLostPointerCapture={endScrub}
        onPointerLeave={() => {
          dragRef.current.rect = null;
          dragRef.current.y = null;
          dragRef.current.wheel = null;
          if (dragRef.current.id === null) hidePreviewSoon();
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            updateFocusedIndex(null);
            hidePreviewSoon();
          }
        }}
        className="pointer-events-auto flex touch-none select-none flex-col py-4"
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
                if (event.detail === 0)
                  jumpToIndex(slotTarget(slot, repIdx, focusedIndexRef.current));
              }}
              onFocus={(event) => {
                const target = slotTarget(slot, repIdx, focusedIndexRef.current);
                updateFocusedIndex(target);
                if (event.currentTarget.matches(':focus-visible')) {
                  const focusedAnchor = anchors.at(target);
                  if (focusedAnchor) showPreview(event.currentTarget, focusedAnchor.id);
                }
              }}
              className={cn(
                'flex shrink-0 cursor-pointer items-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring',
                dense ? 'h-2' : 'h-2.5',
                railSize === 'roomy' ? 'w-10 pl-3' : 'w-8 pl-2',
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
  roomy: { width: 'w-5', mag: [1, 0.74, 0.52, 0.38], active: 0.68, rest: 0.3 },
  compact: { width: 'w-3', mag: [1, 0.78, 0.58, 0.44], active: 0.72, rest: 0.35 },
} as const;

function tickPresentation(
  distanceFromPreview: number,
  isActive: boolean,
  size: Exclude<RailSize, 'hidden'>,
): { width: string; scale: number; tone: string } {
  const cfg = RAIL_SCALES[size];
  const magScale = cfg.mag.at(distanceFromPreview);
  if (magScale !== undefined) {
    return {
      width: cfg.width,
      scale: isActive ? Math.max(magScale, cfg.active) : magScale,
      tone: isActive && distanceFromPreview > 0 ? 'bg-primary' : MAG_TONES[distanceFromPreview],
    };
  }
  return {
    width: cfg.width,
    scale: isActive ? cfg.active : cfg.rest,
    tone: isActive ? 'bg-primary' : 'bg-muted/40',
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
          <div className="flex shrink-0 items-center gap-1 text-caption tabular-nums text-muted">
            {onStep && (
              <button
                type="button"
                aria-label="Previous prompt"
                disabled={position <= 1}
                onClick={(e) => {
                  e.stopPropagation();
                  onStep(-1);
                }}
                className="flex size-control-sm items-center justify-center rounded-md text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring disabled:opacity-30"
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
                className="flex size-control-sm items-center justify-center rounded-md text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring disabled:opacity-30"
              >
                <ChevronDown className="size-icon-sm" />
              </button>
            )}
          </div>
        </div>
        {anchor.reply && (
          <div className="mt-1 line-clamp-2 text-body text-muted">{anchor.reply}</div>
        )}
        <div className="mt-2 flex items-center gap-2 text-caption text-muted">
          <CornerDownLeft className="size-icon-sm shrink-0" />
          {isScrubbing ? 'Scrubbing prompts' : 'Jump to prompt'}
        </div>
      </div>
    </div>,
    document.body,
  );
}
