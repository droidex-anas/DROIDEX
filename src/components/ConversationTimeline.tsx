import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent, RefObject } from 'react';
import { CornerDownLeft } from '@droidex/icons';
import type { ConversationAnchor } from './chatFeedTurns';
import type { ConversationViewportLayout } from '../hooks/conversationViewportAnchor';
import { activeTimelineAnchorId } from '../hooks/useConversationTimeline';
import { cn } from './ui/cn';
import { pushEscapeLayer } from './ui/escapeStack';
import { usePopoverPosition } from './ui/usePopoverPosition';

// Moving from a tick onto its preview card crosses a small gap.
const PREVIEW_HIDE_DELAY_MS = 100;

// The rail lives in the space left of the transcript text. A roomy gutter gets
// the full rail; a tight one gets shorter ticks that never reach the text, even
// magnified; a gutter too narrow for that hides the rail.
type RailSize = 'roomy' | 'compact' | 'hidden';
const ROOMY_GUTTER_PX = 64;
const COMPACT_GUTTER_PX = 20;

function railSizeFor(gutterPx: number): RailSize {
  if (gutterPx >= ROOMY_GUTTER_PX) return 'roomy';
  if (gutterPx >= COMPACT_GUTTER_PX) return 'compact';
  return 'hidden';
}

// Distance from the scroller's left edge to where transcript content starts:
// the feed's outer frame plus its own padding. The frame is centred, so its
// inset changes only with the scroller's width; the frame element itself is
// replaced on every conversation switch and is read fresh each time.
function useTranscriptGutter(scrollRef: RefObject<HTMLDivElement | null>): number {
  const [gutter, setGutter] = useState(0);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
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
  return gutter;
}

/**
 * A quiet navigation rail in the chat's left gutter: one short tick per user
 * prompt. The tick list is derived from transcript data (so it always matches
 * the feed), while scrolling and the "you are here" highlight resolve prompt
 * rows through the virtualizer's offsets, including rows outside the mounted
 * window. Hovering or keyboard focus previews the prompt and its reply;
 * clicking or Enter scrolls the prompt to the top. Long threads scroll the
 * rail itself rather than growing past the viewport.
 */
export const ConversationTimeline = memo(function ConversationTimeline({
  scrollRef,
  viewportLayoutRef,
  anchors,
  onJumpToAnchor,
}: {
  scrollRef: RefObject<HTMLDivElement | null>;
  viewportLayoutRef: RefObject<ConversationViewportLayout | null>;
  anchors: ConversationAnchor[];
  onJumpToAnchor: (id: string) => void;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{
    id: string;
    tick: HTMLElement;
  } | null>(null);
  const [isRailHovered, setIsRailHovered] = useState(false);
  // The focused tick, which holds the rail's tab stop while focus is inside it.
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const railSize = railSizeFor(useTranscriptGutter(scrollRef));
  const railRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<number | undefined>(undefined);
  // Hover truth for the preview card, kept outside state because the close
  // timer reads it after the crossing events have all settled.
  const previewCardHoveredRef = useRef(false);
  // The prompt a jump is scrolling to, until its virtual row reaches the viewport.
  const jumpTargetRef = useRef<string | null>(null);
  const anchorsRef = useRef(anchors);
  const updateActiveRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    anchorsRef.current = anchors;
    updateActiveRef.current();
  }, [anchors]);

  // One scroll binding for the life of the rail. Anchor arrays and the virtual
  // layout arrive through refs, so a history prepend never tears down listeners
  // or strands an in-flight jump.
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return undefined;
    let frame = 0;
    const update = () => {
      frame = 0;
      const currentAnchors = anchorsRef.current;
      const layout = viewportLayoutRef.current;
      if (!layout || currentAnchors.length === 0) return;
      const jumpTarget = jumpTargetRef.current;
      if (jumpTarget) {
        if (!currentAnchors.some((anchor) => anchor.id === jumpTarget)) {
          jumpTargetRef.current = null;
        } else {
          const targetOffset = layout.rowContentOffset(jumpTarget);
          if (targetOffset === undefined) return;
          const targetViewportTop = targetOffset - root.scrollTop;
          if (targetViewportTop < -1 || targetViewportTop > root.clientHeight + 1) return;
          jumpTargetRef.current = null;
        }
      }
      const nextActiveId = activeTimelineAnchorId({
        anchors: currentAnchors,
        scrollTop: root.scrollTop,
        viewportHeight: root.clientHeight,
        rowContentOffset: (anchorId) => layout.rowContentOffset(anchorId),
      });
      if (nextActiveId) {
        setActiveId((current) => (current === nextActiveId ? current : nextActiveId));
      }
    };
    updateActiveRef.current = update;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(update);
    };
    const onUserScroll = () => {
      jumpTargetRef.current = null;
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    root.addEventListener('wheel', onUserScroll, { passive: true });
    root.addEventListener('pointerdown', onUserScroll);
    update();
    return () => {
      updateActiveRef.current = () => undefined;
      root.removeEventListener('scroll', onScroll);
      root.removeEventListener('wheel', onUserScroll);
      root.removeEventListener('pointerdown', onUserScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scrollRef, viewportLayoutRef]);

  // Keep the "you are here" tick inside the rail's own scroller, except while
  // the pointer is inside the rail or its preview card is open: auto-revealing
  // then would move ticks out from under the cursor and scroll the hovered
  // tick — and its card — away. Once both close, the current prompt reveals.
  const isPreviewHeld = previewTarget !== null;
  useEffect(() => {
    if (!activeId || isRailHovered || isPreviewHeld) return;
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    revealTick(railRef.current, activeId, prefersReducedMotion ? 'auto' : 'smooth');
  }, [activeId, anchors, isRailHovered, isPreviewHeld]);

  useEffect(
    () => () => {
      window.clearTimeout(hideTimerRef.current);
    },
    [],
  );

  const previewIndex = previewTarget
    ? anchors.findIndex((anchor) => anchor.id === previewTarget.id)
    : -1;
  const preview = previewIndex >= 0 ? anchors[previewIndex] : undefined;
  const previewTick = previewTarget?.tick ?? null;
  const previewAnchorRef = useMemo(() => ({ current: previewTick }), [previewTick]);
  const isPreviewOpen = preview !== undefined;
  useEffect(() => {
    if (!isPreviewOpen) return undefined;
    return pushEscapeLayer(() => {
      setPreviewTarget(null);
    });
  }, [isPreviewOpen]);

  if (anchors.length < 2 || railSize === 'hidden') return null;

  const jump = (id: string) => {
    jumpTargetRef.current = id;
    setActiveId(id);
    onJumpToAnchor(id);
  };
  const showPreview = (tick: HTMLElement, id: string) => {
    window.clearTimeout(hideTimerRef.current);
    setPreviewTarget((current) =>
      current?.id === id && current.tick === tick ? current : { id, tick },
    );
  };
  const hidePreviewSoon = () => {
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      // Crossing onto the card interleaves leave and enter across the pointer
      // and mouse streams, so the timer can outlive the entering handler; only
      // close when the pointer truly left both surfaces.
      if (previewCardHoveredRef.current) return;
      setPreviewTarget(null);
    }, PREVIEW_HIDE_DELAY_MS);
  };
  const keepPreview = () => {
    previewCardHoveredRef.current = true;
    window.clearTimeout(hideTimerRef.current);
  };
  const leavePreview = () => {
    previewCardHoveredRef.current = false;
    hidePreviewSoon();
  };

  // Roving focus: one tick is in the tab order, the arrows walk the rest. The
  // rail is entered at the current prompt and keeps the browsed tick while
  // focus stays inside it.
  const focusedIndex = anchors.findIndex((a) => a.id === focusedId);
  const tabStopIndex =
    focusedIndex >= 0
      ? focusedIndex
      : Math.max(
          0,
          anchors.findIndex((a) => a.id === activeId),
        );
  const onRailKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const ticks = Array.from(
      railRef.current?.querySelectorAll<HTMLButtonElement>('[data-tick-id]') ?? [],
    );
    const current = ticks.findIndex((tick) => tick === document.activeElement);
    if (current < 0) return;
    let next: number;
    if (event.key === 'ArrowDown') next = Math.min(current + 1, ticks.length - 1);
    else if (event.key === 'ArrowUp') next = Math.max(current - 1, 0);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = ticks.length - 1;
    else return;
    event.preventDefault();
    const tick = ticks[next];
    // Reveal at once, so the card opens beside a tick that is already in view.
    revealTick(railRef.current, tick.dataset.tickId ?? '', 'auto');
    tick.focus({ preventScroll: true });
  };

  return (
    <div className="pointer-events-none absolute inset-y-24 left-1 z-10 flex items-center">
      <div
        ref={railRef}
        role="navigation"
        aria-label="Prompts in this chat"
        onKeyDown={onRailKeyDown}
        onPointerEnter={() => {
          setIsRailHovered(true);
        }}
        onPointerLeave={() => {
          setIsRailHovered(false);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocusedId(null);
        }}
        className="no-scrollbar pointer-events-auto flex max-h-full flex-col overflow-y-auto py-1"
      >
        {anchors.map((a, index) => {
          const isActive = a.id === activeId;
          const distance = previewIndex >= 0 ? Math.abs(index - previewIndex) : Infinity;
          const presentation = tickPresentation(distance, isActive, railSize);
          return (
            <button
              key={a.id}
              data-tick-id={a.id}
              data-active={isActive || undefined}
              type="button"
              tabIndex={index === tabStopIndex ? 0 : -1}
              aria-label={`Prompt ${String(index + 1)} of ${String(anchors.length)}: ${a.label}`}
              aria-current={isActive ? 'location' : undefined}
              onClick={() => {
                jump(a.id);
              }}
              onMouseEnter={(event) => {
                showPreview(event.currentTarget, a.id);
              }}
              onMouseLeave={hidePreviewSoon}
              onFocus={(event) => {
                setFocusedId(a.id);
                if (event.currentTarget.matches(':focus-visible')) {
                  showPreview(event.currentTarget, a.id);
                }
              }}
              onBlur={hidePreviewSoon}
              className={cn(
                'flex h-2.5 shrink-0 cursor-pointer items-center rounded-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring',
                railSize === 'roomy' ? 'w-8 pl-2' : 'w-5 pl-1',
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
      {preview && (
        <PromptPreview
          anchorRef={previewAnchorRef}
          anchor={preview}
          onPointerEnter={keepPreview}
          onPointerLeave={leavePreview}
          onMouseEnter={keepPreview}
          onMouseLeave={leavePreview}
          onAnchorHidden={() => {
            setPreviewTarget(null);
          }}
          onJump={() => {
            jump(preview.id);
          }}
        />
      )}
    </div>
  );
});

// Dock-style magnification: the previewed tick grows longest and brightest and
// its neighbours less, falling off over three ticks. Widths stay fixed and the
// wave is a left-anchored scale transform, so hover never triggers layout.
const TICK_PRESENTATIONS: Record<
  Exclude<RailSize, 'hidden'>,
  {
    width: string;
    magnified: { scale: number; tone: string }[];
    active: { scale: number; tone: string };
    rest: { scale: number; tone: string };
  }
> = {
  roomy: {
    width: 'w-6',
    magnified: [
      { scale: 1, tone: 'bg-primary' },
      { scale: 0.67, tone: 'bg-secondary' },
      { scale: 0.5, tone: 'bg-muted' },
      { scale: 0.33, tone: 'bg-muted/70' },
    ],
    active: { scale: 0.42, tone: 'bg-secondary' },
    rest: { scale: 0.17, tone: 'bg-muted/40' },
  },
  compact: {
    width: 'w-3',
    magnified: [
      { scale: 1, tone: 'bg-primary' },
      { scale: 0.83, tone: 'bg-secondary' },
      { scale: 0.67, tone: 'bg-muted' },
      { scale: 0.5, tone: 'bg-muted/70' },
    ],
    active: { scale: 0.67, tone: 'bg-secondary' },
    rest: { scale: 0.33, tone: 'bg-muted/40' },
  },
};

function tickPresentation(
  distanceFromPreview: number,
  isActive: boolean,
  size: Exclude<RailSize, 'hidden'>,
): { width: string; scale: number; tone: string } {
  const presentation = TICK_PRESENTATIONS[size];
  const magnified = presentation.magnified.at(distanceFromPreview);
  const state = magnified ?? (isActive ? presentation.active : presentation.rest);
  return { width: presentation.width, scale: state.scale, tone: state.tone };
}

// Scroll only the rail: scrollIntoView could also move ancestor scrollers,
// including the feed.
function revealTick(rail: HTMLElement | null, id: string, behavior: ScrollBehavior) {
  const tick = rail?.querySelector<HTMLElement>(`[data-tick-id="${CSS.escape(id)}"]`);
  if (!rail || !tick) return;
  const railRect = rail.getBoundingClientRect();
  const tickRect = tick.getBoundingClientRect();
  if (tickRect.top < railRect.top) {
    rail.scrollTo({ top: rail.scrollTop + (tickRect.top - railRect.top) - 8, behavior });
  } else if (tickRect.bottom > railRect.bottom) {
    rail.scrollTo({ top: rail.scrollTop + (tickRect.bottom - railRect.bottom) + 8, behavior });
  }
}

// The hover card beside a tick. One persistent portal follows the hovered
// tick, so scrubbing the rail updates its content and transform instead of
// tearing down and reopening the layer. The tick's own label already names the
// prompt for screen readers.
function PromptPreview({
  anchorRef,
  anchor,
  onPointerEnter,
  onPointerLeave,
  onMouseEnter,
  onMouseLeave,
  onAnchorHidden,
  onJump,
}: {
  anchorRef: RefObject<HTMLElement | null>;
  anchor: ConversationAnchor;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onAnchorHidden: () => void;
  onJump: () => void;
}) {
  const { setFloating, floatingStyles, side, isPositioned, anchorHidden } = usePopoverPosition({
    open: true,
    anchorRef,
    placement: 'right',
    offsetPx: 8,
  });
  const positionSettledRef = useRef(false);
  // A tick scrolled out of the rail takes its card with it.
  useEffect(() => {
    if (isPositioned) positionSettledRef.current = true;
    if (isPositioned && anchorHidden) onAnchorHidden();
  }, [isPositioned, anchorHidden, onAnchorHidden]);
  return createPortal(
    <div
      ref={setFloating}
      style={{ ...floatingStyles, visibility: isPositioned ? 'visible' : 'hidden' }}
      className={cn(
        'z-tooltip',
        positionSettledRef.current
          ? 'transition-transform duration-fast ease-smooth-out motion-reduce:transition-none'
          : '',
      )}
    >
      <div
        aria-hidden
        data-side={side}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onClick={onJump}
        className={cn(
          'floating-layer w-64 cursor-pointer rounded-lg bg-raised px-3 py-2 shadow-lg',
          isPositioned ? 'floating-layer-enter' : '',
        )}
      >
        <div className="truncate text-body-strong text-primary">{anchor.label}</div>
        {anchor.reply && (
          <div className="mt-1 line-clamp-2 text-body text-muted">{anchor.reply}</div>
        )}
        <div className="mt-2 flex items-center gap-1.5 text-caption text-muted">
          <CornerDownLeft className="size-icon-sm shrink-0" />
          Jump to prompt
        </div>
      </div>
    </div>,
    document.body,
  );
}
