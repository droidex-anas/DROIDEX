import { useCallback, useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/**
 * How wide a list is, and how far down its page's scroller it starts, for a
 * virtual list that scrolls with the page.
 */
export function usePlaceInScroller(
  listRef: RefObject<HTMLElement | null>,
  scrollRef: RefObject<HTMLElement | null>,
): { width: number; margin: number } {
  const [place, setPlace] = useState({ width: 0, margin: 0 });
  const measure = useCallback(() => {
    const list = listRef.current;
    const scroll = scrollRef.current;
    if (!list || !scroll) return;
    const { width, top } = list.getBoundingClientRect();
    const margin = top - scroll.getBoundingClientRect().top + scroll.scrollTop;
    setPlace((prev) => (prev.width === width && prev.margin === margin ? prev : { width, margin }));
  }, [listRef, scrollRef]);
  // The page's scroller is an ancestor, so its ref can still be empty here on
  // the first mount. The observer reports once more before paint, when it is set.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => {
      observer.disconnect();
    };
  }, [listRef, measure]);
  // What sits above the list can grow, such as a header that wraps, and moves it down.
  useEffect(() => {
    const page = scrollRef.current?.firstElementChild;
    if (!page) return;
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    return () => {
      observer.disconnect();
    };
  }, [measure, scrollRef]);
  return place;
}
