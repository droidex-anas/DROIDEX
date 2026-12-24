import { useEffect, useRef, useState } from 'react';

import { bridge } from '../lib/bridge';
import { searchSessions } from '../lib/commands';
import { useHistoryHealth } from './useHistoryHealth';
import { SIDEBAR_CONTENT_SEARCH_MIN_QUERY } from '../lib/sidebarSearchStatus';
import type { SessionSearchMatch } from '@droidex/protocol';

const DEBOUNCE_MS = 250;
const EMPTY_RESULTS: ReadonlyMap<string, SessionSearchMatch[]> = new Map();

export function useSidebarContentSearch(
  query: string,
  minTs?: number,
): {
  pending: boolean;
  contentResults: ReadonlyMap<string, SessionSearchMatch[]>;
  searchUnavailable: boolean;
  indexingIncomplete: boolean;
} {
  const historyHealth = useHistoryHealth();
  const trimmed = query.trim();
  const [acceptedResults, setAcceptedResults] = useState<{
    query: string;
    minTs: number | undefined;
    results: ReadonlyMap<string, SessionSearchMatch[]>;
  } | null>(null);
  const [searchPending, setSearchPending] = useState(false);
  const [indexingIncomplete, setIndexingIncomplete] = useState(false);
  const [requestUnavailable, setRequestUnavailable] = useState(false);
  const requestSeq = useRef(0);
  const latestRequestId = useRef<string | null>(null);
  const lastRequestedQuery = useRef<string | null>(null);
  const instanceId = useRef(Math.random().toString(36).slice(2));
  const searchUnavailable = historyHealth.search === 'unavailable' || requestUnavailable;

  useEffect(() => {
    if (trimmed.length < SIDEBAR_CONTENT_SEARCH_MIN_QUERY) {
      latestRequestId.current = null;
      lastRequestedQuery.current = null;
      setSearchPending(false);
      setAcceptedResults(null);
      setIndexingIncomplete(false);
      setRequestUnavailable(false);
      return;
    }
    if (historyHealth.search === 'unavailable') {
      latestRequestId.current = null;
      lastRequestedQuery.current = null;
      setSearchPending(false);
      setAcceptedResults(null);
      setIndexingIncomplete(false);
      return;
    }
    const requestId = `sidebar-search-${instanceId.current}-${String(++requestSeq.current)}`;
    latestRequestId.current = requestId;
    const isFilterChangeOnly = lastRequestedQuery.current === trimmed;
    lastRequestedQuery.current = trimmed;
    setSearchPending(true);
    setRequestUnavailable(false);
    setIndexingIncomplete(false);
    const timer = setTimeout(
      () => {
        searchSessions(requestId, trimmed, minTs);
      },
      isFilterChangeOnly ? 0 : DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [historyHealth.search, trimmed, minTs]);

  useEffect(() => {
    return bridge.subscribe((ev) => {
      if (ev.type === 'sessions.searchResults') {
        if (ev.requestId !== latestRequestId.current) return;
        setSearchPending(false);
        setRequestUnavailable(false);
        setIndexingIncomplete(ev.indexingIncomplete);
        setAcceptedResults({
          query: trimmed,
          minTs,
          results: new Map(ev.results.map((r) => [r.appSessionId, r.matches])),
        });
        return;
      }
      if (ev.type !== 'error' || ev.code !== 'history.search_unavailable') return;
      if (ev.requestId !== latestRequestId.current) return;
      setSearchPending(false);
      setRequestUnavailable(true);
      setIndexingIncomplete(false);
      setAcceptedResults(null);
    });
  }, [trimmed, minTs]);

  return {
    pending: searchPending,
    contentResults:
      acceptedResults?.query === trimmed &&
      acceptedResults.minTs === minTs &&
      trimmed.length >= SIDEBAR_CONTENT_SEARCH_MIN_QUERY &&
      !searchUnavailable
        ? acceptedResults.results
        : EMPTY_RESULTS,
    searchUnavailable,
    indexingIncomplete,
  };
}
