import {
  useCallback,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import type { Virtualizer } from '@tanstack/react-virtual';
import { rememberScrollMarginPx, scrollMarginBetween } from './conversationListState';

export function useConversationListLayout(
  listRef: RefObject<HTMLElement | null>,
  virtualizer: Virtualizer<HTMLElement, Element>,
  setScrollMargin: Dispatch<SetStateAction<number>>,
): () => void {
  const getScrollElement = virtualizer.options.getScrollElement;
  const measureMargin = useCallback(() => {
    const list = listRef.current;
    const scroll = getScrollElement();
    if (!list || !scroll) return;
    const next = scrollMarginBetween(list, scroll);
    rememberScrollMarginPx(scroll, next);
    if (Math.abs(next - virtualizer.options.scrollMargin) <= 0.5) return;
    // Restoration reads offsets synchronously before React can commit a margin
    // state update, so both the virtualizer's inputs and measurementsCache must
    // reflect the new scrollMargin immediately.
    virtualizer.setOptions({ ...virtualizer.options, scrollMargin: next });
    virtualizer.getTotalSize();
    setScrollMargin(next);
  }, [getScrollElement, listRef, setScrollMargin, virtualizer]);
  const bindingRef = useRef<{
    chrome: Element[];
    observer: ResizeObserver;
    measureMargin: () => void;
  } | null>(null);

  useLayoutEffect(() => {
    const list = listRef.current;
    const scroll = getScrollElement();
    if (!list || !scroll) return;
    measureMargin();
    if (typeof ResizeObserver === 'undefined') return;
    // Entrance transforms and layout classes move the origin without resizing
    // chrome. Ignore the list itself, whose height changes on every delta.
    const observer = new ResizeObserver(() => {
      measureMargin();
    });
    const styles = new MutationObserver(measureMargin);
    for (let node = list.parentElement; node && node !== scroll; node = node.parentElement) {
      styles.observe(node, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    bindingRef.current = { chrome: [], observer, measureMargin };
    return () => {
      observer.disconnect();
      styles.disconnect();
      bindingRef.current = null;
    };
  }, [getScrollElement, listRef, measureMargin]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const binding = bindingRef.current;
    if (!list || !binding) return;
    // Observe preceding chrome, not ancestor heights that grow on every delta.
    const chrome: Element[] = [];
    const scroll = getScrollElement();
    for (let node: Element | null = list; node && node !== scroll; node = node.parentElement) {
      for (
        let sibling = node.previousElementSibling;
        sibling;
        sibling = sibling.previousElementSibling
      ) {
        chrome.push(sibling);
      }
    }
    if (
      chrome.length === binding.chrome.length &&
      chrome.every((node, index) => node === binding.chrome[index])
    )
      return;
    for (const node of binding.chrome) binding.observer.unobserve(node);
    for (const node of chrome) binding.observer.observe(node);
    binding.chrome = chrome;
    binding.measureMargin();
  });
  return measureMargin;
}
