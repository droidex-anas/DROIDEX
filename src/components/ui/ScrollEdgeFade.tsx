import { useEffect, useRef, type RefObject } from 'react';

const EDGE_THRESHOLD_PX = 4;
const BOTTOM_DEBOUNCE_MS = 140;

// Soft gradient overlays for the scrolling edges of an opaque container,
// replacing scroll-driven mask-image on hot scrollers.
export function ScrollEdgeFade({
  scrollRef,
  edges = 'both',
  color,
  size = '3rem',
}: {
  scrollRef: RefObject<HTMLElement | null>;
  edges?: 'both' | 'bottom';
  color: string;
  size?: string;
}) {
  const topRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let topVisible = false;
    let bottomVisible = false;
    let observedChild: Element | null = null;
    let cachedOverflow = 0;
    let overflowDirty = true;
    let lastScrollTop = el.scrollTop;
    let bottomTimer: ReturnType<typeof setTimeout> | null = null;

    const sync = (debounceBottom: boolean) => {
      const scrollTop = el.scrollTop;
      const scrolledUp = scrollTop < lastScrollTop - 1;
      lastScrollTop = scrollTop;
      if (overflowDirty || scrollTop > cachedOverflow) {
        cachedOverflow = Math.max(0, el.scrollHeight - el.clientHeight);
        overflowDirty = false;
      }
      if (edges === 'both' && topRef.current) {
        const nextTop = cachedOverflow > EDGE_THRESHOLD_PX && scrollTop > EDGE_THRESHOLD_PX;
        if (nextTop !== topVisible) {
          topVisible = nextTop;
          topRef.current.style.opacity = nextTop ? '1' : '0';
        }
      }
      if (!bottomRef.current) return;
      const nextBottom =
        cachedOverflow > EDGE_THRESHOLD_PX && cachedOverflow - scrollTop > EDGE_THRESHOLD_PX;
      // Reveal immediately when scrolling up; debounce content growth and
      // downward tail-following so live streaming does not strobe the fade.
      // Keep an existing timer running so continuous unpinned streaming does
      // not starve the bottom fade indefinitely.
      if (debounceBottom && nextBottom && !bottomVisible && !scrolledUp) {
        bottomTimer ??= setTimeout(() => {
          bottomTimer = null;
          sync(false);
        }, BOTTOM_DEBOUNCE_MS);
        return;
      }
      if (bottomTimer !== null) {
        clearTimeout(bottomTimer);
        bottomTimer = null;
      }
      if (nextBottom !== bottomVisible) {
        bottomVisible = nextBottom;
        bottomRef.current.style.opacity = nextBottom ? '1' : '0';
      }
    };

    const onScroll = () => {
      sync(true);
    };
    const onResize = () => {
      overflowDirty = true;
      sync(true);
    };

    const ro = new ResizeObserver(onResize);
    ro.observe(el);

    const syncObservedChild = (initial: boolean) => {
      const nextChild = el.firstElementChild;
      if (nextChild === observedChild) return;
      if (observedChild) ro.unobserve(observedChild);
      observedChild = nextChild;
      if (observedChild) ro.observe(observedChild);
      overflowDirty = true;
      sync(!initial);
    };

    syncObservedChild(true);
    el.addEventListener('scroll', onScroll, { passive: true });
    // Direct child list only so empty/loading/list swaps rebind the observer.
    const mo = new MutationObserver(() => {
      syncObservedChild(false);
    });
    mo.observe(el, { childList: true });

    return () => {
      if (bottomTimer !== null) clearTimeout(bottomTimer);
      el.removeEventListener('scroll', onScroll);
      mo.disconnect();
      ro.disconnect();
    };
  }, [scrollRef, edges]);

  return (
    <>
      {edges === 'both' && (
        <div
          ref={topRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 transition-opacity duration-150 ease-out motion-reduce:transition-none"
          style={{
            height: size,
            opacity: 0,
            contain: 'strict',
            background: `linear-gradient(to bottom, ${color}, transparent)`,
          }}
        />
      )}
      <div
        ref={bottomRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 transition-opacity duration-150 ease-out motion-reduce:transition-none"
        style={{
          height: size,
          opacity: 0,
          contain: 'strict',
          background: `linear-gradient(to top, ${color}, transparent)`,
        }}
      />
    </>
  );
}
