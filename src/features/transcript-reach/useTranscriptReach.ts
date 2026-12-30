import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';

import type { FeedItem } from '../../components/chatFeed';
import {
  isTranscriptFindNextShortcut,
  isTranscriptFindPreviousShortcut,
  shouldOpenTranscriptFind,
} from '../../lib/keyboardShortcuts';
import { copyTextForFeedItemRange } from './transcriptCopy';
import {
  findTranscriptMatches,
  formatFindCount,
  projectTranscriptSearchIndex,
  TRANSCRIPT_FIND_DEBOUNCE_MS,
  transcriptFindScopeNotice,
  type TranscriptSearchIndex,
} from './transcriptFind';
import { transcriptReachReducer, INITIAL_TRANSCRIPT_REACH_STATE } from './transcriptReachState';

export interface UseTranscriptReachOptions {
  items: readonly FeedItem[];
  updateKind: 'full' | 'append' | 'prepend';
  rebuiltFromItemIndex: number;
  conversationKey: string | null;
  hasOlderHistory: boolean;
  isLoadingOlder: boolean;
  olderHistoryError?: boolean;
  onLoadOlder: () => void;
  onScrollToRow: (rowId: string) => void;
  enabled: boolean;
  // Beside other tiles, only the focused one answers the find keys.
  takesShortcuts: boolean;
}

export function useTranscriptReach({
  items,
  updateKind,
  rebuiltFromItemIndex,
  conversationKey,
  hasOlderHistory,
  isLoadingOlder,
  olderHistoryError = false,
  onScrollToRow,
  enabled,
  takesShortcuts,
}: UseTranscriptReachOptions) {
  const [state, dispatch] = useReducer(transcriptReachReducer, INITIAL_TRANSCRIPT_REACH_STATE);
  const indexRef = useRef<TranscriptSearchIndex | null>(null);

  useEffect(() => {
    dispatch({ type: 'close' });
  }, [conversationKey]);

  const identity = conversationKey ?? 'none';
  const index = useMemo(
    () =>
      state.open
        ? projectTranscriptSearchIndex(
            indexRef.current,
            identity,
            items,
            updateKind,
            rebuiltFromItemIndex,
          )
        : null,
    [identity, items, rebuiltFromItemIndex, state.open, updateKind],
  );
  indexRef.current = index;

  useEffect(() => {
    if (!enabled && state.open) dispatch({ type: 'close' });
  }, [enabled, state.open]);

  useEffect(() => {
    if (!index) return;
    const trimmed = state.query.trim();
    if (!trimmed) {
      dispatch({ type: 'setMatches', query: '', matches: [] });
      return;
    }
    const timer = globalThis.setTimeout(() => {
      dispatch({
        type: 'setMatches',
        query: trimmed,
        matches: findTranscriptMatches(index, trimmed),
      });
    }, TRANSCRIPT_FIND_DEBOUNCE_MS);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [index, state.query]);

  const activeMatch = state.matches.at(state.activeIndex);
  const activeRowId = activeMatch?.rowId ?? null;
  useEffect(() => {
    if (!state.open || !activeRowId) return;
    onScrollToRow(activeRowId);
  }, [activeRowId, onScrollToRow, state.jumps, state.open]);

  useEffect(() => {
    if (!takesShortcuts) return;
    const onKey = (event: KeyboardEvent) => {
      if (
        shouldOpenTranscriptFind(
          event,
          event.target,
          Boolean(document.querySelector('[data-spec-outline]')),
        )
      ) {
        if (!enabled) return;
        event.preventDefault();
        if (event.repeat) return;
        dispatch({ type: 'open' });
        return;
      }
      if (!state.open) return;
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        dispatch({ type: 'close' });
        return;
      }
      if (isTranscriptFindNextShortcut(event)) {
        event.preventDefault();
        dispatch({ type: 'next' });
        return;
      }
      if (isTranscriptFindPreviousShortcut(event)) {
        event.preventDefault();
        dispatch({ type: 'prev' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [enabled, state.open, takesShortcuts]);

  const copyRange = useCallback(async () => {
    if (!state.rangeStartKey || !state.rangeEndKey) return false;
    const text = copyTextForFeedItemRange(items, state.rangeStartKey, state.rangeEndKey);
    if (!text) return false;
    await navigator.clipboard.writeText(text);
    return true;
  }, [items, state.rangeEndKey, state.rangeStartKey]);

  const matchRowIds = useMemo(
    () => new Set(state.matches.map((match) => match.rowId)),
    [state.matches],
  );

  return {
    state,
    dispatch,
    activeRowId,
    matchRowIds,
    countLabel: formatFindCount({
      activeIndex: state.activeIndex,
      matchCount: state.matches.length,
      hasOlderHistory,
    }),
    scopeNotice: transcriptFindScopeNotice({
      hasQuery: state.committedQuery.length > 0,
      matchCount: state.matches.length,
      hasOlderHistory,
      isLoadingOlder,
      olderHistoryError,
    }),
    copyRange,
  };
}
