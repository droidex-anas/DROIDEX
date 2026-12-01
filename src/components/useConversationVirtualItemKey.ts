import { useCallback, useRef } from 'react';

import type { FeedItem } from './chatFeed';
import { sameConversationItemKeys } from './conversationListState';

// TanStack Virtual memoizes measurements partly on getItemKey identity. Keep
// that identity stable through content-only streaming, but invalidate it when
// a same-length projection reorders or replaces row keys.
export function useConversationVirtualItemKey(items: readonly FeedItem[]) {
  const keyedItemsRef = useRef(items);
  if (!sameConversationItemKeys(keyedItemsRef.current, items)) {
    keyedItemsRef.current = items;
  }
  const keyedItems = keyedItemsRef.current;
  return useCallback((index: number) => keyedItems[index]?.key ?? index, [keyedItems]);
}
