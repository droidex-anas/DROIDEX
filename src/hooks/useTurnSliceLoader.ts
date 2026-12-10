import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { TranscriptTurnRange } from '@droidex/protocol';
import type { FeedItem } from '../components/chatFeed';
import type { ConversationViewportLayout } from './conversationViewportAnchor';
import { loadSessionTurnSlice } from '../lib/commands';
import {
  isFullOutlineLoaded,
  isTurnLoaded,
  nextUnloadedTurnSlice,
  type SessionTurnHistory,
} from '../lib/transcriptTurnOutline';

// Number of rows ahead/behind the visible range to proactively hydrate while
// scrolling smoothly, so approaching turns hydrate before entering view.
const LOOKAHEAD_ROWS = 6;
// Keep each slice compact (~2-3 screens) so local disk loads complete in <30ms
// without flooding the store or causing multi-thousand-pixel rebuilds.
const SLICE_MAX_TURNS = 6;
// Short debounce while flinging past skeleton rows so intermediate turns are
// skipped and only the landing band is read from disk.
const VISIBLE_SLICE_DEBOUNCE_MS = 40;
// Longer debounce while dragging the piano rail; pointer release loads immediately.
const SCRUB_SLICE_DEBOUNCE_MS = 90;
// Cap concurrent slice requests so rapid gestures never queue redundant I/O.
const MAX_IN_FLIGHT_SLICES = 2;
// Safety expiry so a dropped or failed IPC call never strands a turn on a skeleton.
const IN_FLIGHT_TIMEOUT_MS = 8_000;
// Bounded automatic retries after a slice timeout or sidecar slice error.
const MAX_SLICE_RETRIES = 3;
const SLICE_RETRY_BASE_DELAY_MS = 400;

interface InFlightSlice {
  appSessionId: string;
  range: TranscriptTurnRange;
  startedAt: number;
}

function sliceKey(appSessionId: string, range: TranscriptTurnRange): string {
  return `${appSessionId}:${String(range.start)}:${String(range.end)}`;
}

function rangesOverlap(a: TranscriptTurnRange, b: TranscriptTurnRange): boolean {
  return a.start <= b.end && b.start <= a.end;
}

function skeletonTurnBounds(
  feedItems: readonly FeedItem[],
  startIndex: number,
  endIndex: number,
): TranscriptTurnRange | null {
  if (feedItems.length === 0) return null;
  const low = Math.max(0, Math.min(feedItems.length - 1, startIndex));
  const high = Math.max(low, Math.min(feedItems.length - 1, endIndex));
  let minTurn = Infinity;
  let maxTurn = -1;
  for (let i = low; i <= high; i += 1) {
    const item = feedItems.at(i);
    if (item?.type !== 'turn_skeleton') continue;
    const idx = item.outline.turnIndex;
    if (idx < minTurn) minTurn = idx;
    if (idx > maxTurn) maxTurn = idx;
  }
  return maxTurn >= minTurn ? { start: minTurn, end: maxTurn } : null;
}

function rangeCovered(
  loadedRanges: readonly TranscriptTurnRange[],
  range: TranscriptTurnRange,
): boolean {
  for (let t = range.start; t <= range.end; t += 1) {
    if (!isTurnLoaded(loadedRanges, t)) return false;
  }
  return true;
}

export function useTurnSliceLoader({
  appSessionId,
  enabled,
  turnHistory,
  feedItems,
  viewportLayoutRef,
  isPinnedRef,
}: {
  appSessionId: string | undefined;
  enabled: boolean;
  turnHistory: SessionTurnHistory | undefined;
  feedItems: readonly FeedItem[];
  viewportLayoutRef: RefObject<ConversationViewportLayout | null>;
  isPinnedRef: RefObject<boolean>;
}): {
  syncVisibleSlices: () => void;
  requestSliceForAnchor: (anchorId: string, options?: { scrubbing?: boolean }) => void;
  requestOlderSlice: () => boolean;
} {
  const inFlightRef = useRef<InFlightSlice[]>([]);
  const retryAttemptsRef = useRef(new Map<string, number>());
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const evaluateRef = useRef<(allowImmediateVisible: boolean, allowLookahead: boolean) => void>(
    () => undefined,
  );
  const latestRef = useRef({ appSessionId, enabled, turnHistory, feedItems });

  useLayoutEffect(() => {
    latestRef.current = { appSessionId, enabled, turnHistory, feedItems };
  });

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const clearRetry = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
  }, []);

  const clearExpiry = useCallback(() => {
    if (expiryTimerRef.current !== null) {
      clearTimeout(expiryTimerRef.current);
      expiryTimerRef.current = null;
    }
  }, []);

  const scheduleExpiryRef = useRef<() => void>(() => undefined);

  const pruneInFlight = useCallback(
    (sessionId: string | undefined, history: SessionTurnHistory | undefined): InFlightSlice[] => {
      const now = Date.now();
      const expired: InFlightSlice[] = [];
      const kept: InFlightSlice[] = [];
      for (const entry of inFlightRef.current) {
        if (!sessionId || entry.appSessionId !== sessionId) continue;
        if (history && rangeCovered(history.loadedRanges, entry.range)) {
          retryAttemptsRef.current.delete(sliceKey(entry.appSessionId, entry.range));
          continue;
        }
        if (now - entry.startedAt >= IN_FLIGHT_TIMEOUT_MS) {
          expired.push(entry);
          continue;
        }
        kept.push(entry);
      }
      inFlightRef.current = kept;
      if (kept.length === 0) clearExpiry();
      return expired;
    },
    [clearExpiry],
  );

  const scheduleExpiryCheck = useCallback(() => {
    clearExpiry();
    if (inFlightRef.current.length === 0) return;
    const now = Date.now();
    let earliestRemaining = IN_FLIGHT_TIMEOUT_MS;
    for (const entry of inFlightRef.current) {
      const remaining = IN_FLIGHT_TIMEOUT_MS - (now - entry.startedAt);
      if (remaining < earliestRemaining) earliestRemaining = remaining;
    }
    expiryTimerRef.current = setTimeout(
      () => {
        expiryTimerRef.current = null;
        const {
          appSessionId: sessionId,
          enabled: active,
          turnHistory: history,
        } = latestRef.current;
        const expired = pruneInFlight(sessionId, history);
        let canRetry = false;
        for (const entry of expired) {
          const key = sliceKey(entry.appSessionId, entry.range);
          const attempts = (retryAttemptsRef.current.get(key) ?? 0) + 1;
          retryAttemptsRef.current.set(key, attempts);
          if (attempts <= MAX_SLICE_RETRIES) canRetry = true;
        }
        if (inFlightRef.current.length > 0) scheduleExpiryRef.current();
        if (active && sessionId && history && canRetry) {
          evaluateRef.current(true, false);
        }
      },
      Math.max(1, earliestRemaining),
    );
  }, [clearExpiry, pruneInFlight]);

  useLayoutEffect(() => {
    scheduleExpiryRef.current = scheduleExpiryCheck;
  }, [scheduleExpiryCheck]);

  // Reset retry state when switching sessions or receiving a new outline.
  useEffect(() => {
    retryAttemptsRef.current.clear();
  }, [appSessionId, turnHistory?.outline]);

  // Reset pending timers and prune settled/stale in-flight entries on session
  // switch, hydration update, or unmount.
  useEffect(() => {
    clearDebounce();
    pruneInFlight(appSessionId, turnHistory);
    if (inFlightRef.current.length > 0) scheduleExpiryCheck();
    return () => {
      clearDebounce();
      clearRetry();
      clearExpiry();
    };
  }, [
    appSessionId,
    clearDebounce,
    clearExpiry,
    clearRetry,
    pruneInFlight,
    scheduleExpiryCheck,
    turnHistory?.hydrationVersion,
  ]);

  // Settle and schedule a bounded retry immediately when the sidecar reports
  // a slice error instead of waiting for IN_FLIGHT_TIMEOUT_MS.
  const failedSliceSeq = turnHistory?.lastFailedSlice?.seq;
  useEffect(() => {
    const failed = turnHistory?.lastFailedSlice;
    if (!enabled || !appSessionId || !failed) return;
    inFlightRef.current = inFlightRef.current.filter(
      (entry) =>
        entry.appSessionId !== appSessionId || !rangesOverlap(entry.range, failed.turnRange),
    );
    if (inFlightRef.current.length === 0) clearExpiry();
    const key = sliceKey(appSessionId, failed.turnRange);
    const attempts = (retryAttemptsRef.current.get(key) ?? 0) + 1;
    retryAttemptsRef.current.set(key, attempts);
    if (attempts > MAX_SLICE_RETRIES) return;
    clearRetry();
    const delayMs = SLICE_RETRY_BASE_DELAY_MS * 2 ** (attempts - 1);
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      evaluateRef.current(true, false);
    }, delayMs);
    return clearRetry;
  }, [appSessionId, clearExpiry, clearRetry, enabled, failedSliceSeq]);

  const dispatchSlice = useCallback(
    (
      sessionId: string,
      history: SessionTurnHistory,
      target: TranscriptTurnRange,
      padBefore: number,
      padAfter: number,
      maxTurns: number = SLICE_MAX_TURNS,
      allowExhaustedRetry = false,
    ): boolean => {
      pruneInFlight(sessionId, history);
      if (inFlightRef.current.length >= MAX_IN_FLIGHT_SLICES) return false;
      const slice = nextUnloadedTurnSlice({
        outlineLength: history.outline.length,
        loadedRanges: history.loadedRanges,
        inFlightRanges: inFlightRef.current.map((entry) => entry.range),
        target,
        padBefore,
        padAfter,
        maxTurns,
      });
      if (!slice) return false;
      const key = sliceKey(sessionId, slice);
      if (allowExhaustedRetry) {
        retryAttemptsRef.current.delete(key);
      } else if ((retryAttemptsRef.current.get(key) ?? 0) > MAX_SLICE_RETRIES) {
        return false;
      }
      inFlightRef.current.push({
        appSessionId: sessionId,
        range: slice,
        startedAt: Date.now(),
      });
      scheduleExpiryCheck();
      loadSessionTurnSlice(sessionId, slice);
      return true;
    },
    [pruneInFlight, scheduleExpiryCheck],
  );

  const evaluateVisibleViewport = useCallback(
    (allowImmediateVisible: boolean, allowLookahead: boolean) => {
      const {
        appSessionId: sessionId,
        enabled: active,
        turnHistory: history,
        feedItems: items,
      } = latestRef.current;
      if (!active || !sessionId || !history || history.outline.length === 0) return;
      if (isFullOutlineLoaded(history.outline.length, history.loadedRanges)) return;
      const visible = viewportLayoutRef.current?.visibleItemRange?.();
      if (!visible) return;

      const visibleBand = skeletonTurnBounds(items, visible.startIndex, visible.endIndex);
      if (visibleBand) {
        if (allowImmediateVisible) {
          clearDebounce();
          dispatchSlice(sessionId, history, visibleBand, 2, 2);
        } else {
          clearDebounce();
          debounceTimerRef.current = setTimeout(() => {
            debounceTimerRef.current = null;
            evaluateRef.current(true, false);
          }, VISIBLE_SLICE_DEBOUNCE_MS);
        }
        return;
      }

      // Only prefetch approaching turns while the user is actively reading
      // above the tail; never trigger a background slice fetch on cold chat open.
      if (!allowLookahead || isPinnedRef.current) return;
      const lookaheadBand = skeletonTurnBounds(
        items,
        visible.startIndex - LOOKAHEAD_ROWS,
        visible.endIndex + LOOKAHEAD_ROWS,
      );
      if (lookaheadBand) {
        dispatchSlice(sessionId, history, lookaheadBand, 2, 2);
      }
    },
    [clearDebounce, dispatchSlice, isPinnedRef, viewportLayoutRef],
  );

  useLayoutEffect(() => {
    evaluateRef.current = evaluateVisibleViewport;
  }, [evaluateVisibleViewport]);

  const syncVisibleSlices = useCallback(() => {
    evaluateVisibleViewport(false, true);
  }, [evaluateVisibleViewport]);

  // After initial mount or slice hydration, fill any skeleton rows that are
  // actually visible in the viewport (e.g. a very short initial tail or a tall
  // jump target), without triggering unrequested lookahead fetches at the tail.
  useEffect(() => {
    if (!enabled || !appSessionId || !turnHistory) return;
    evaluateVisibleViewport(true, false);
  }, [appSessionId, enabled, evaluateVisibleViewport, turnHistory?.hydrationVersion]);

  const requestSliceForAnchor = useCallback(
    (anchorId: string, options?: { scrubbing?: boolean }) => {
      const { appSessionId: sessionId, enabled: active, turnHistory: history } = latestRef.current;
      if (!active || !sessionId || !history || history.outline.length === 0) return;
      const entry = history.outline.find((turn) => turn.promptEventId === anchorId);
      if (!entry) return;
      if (isTurnLoaded(history.loadedRanges, entry.turnIndex)) return;

      const target: TranscriptTurnRange = { start: entry.turnIndex, end: entry.turnIndex };
      clearDebounce();
      if (options?.scrubbing) {
        debounceTimerRef.current = setTimeout(() => {
          debounceTimerRef.current = null;
          const current = latestRef.current;
          if (!current.enabled || !current.appSessionId || !current.turnHistory) return;
          dispatchSlice(
            current.appSessionId,
            current.turnHistory,
            target,
            1,
            3,
            SLICE_MAX_TURNS,
            true,
          );
        }, SCRUB_SLICE_DEBOUNCE_MS);
        return;
      }
      dispatchSlice(sessionId, history, target, 1, 3, SLICE_MAX_TURNS, true);
    },
    [clearDebounce, dispatchSlice],
  );

  const requestOlderSlice = useCallback((): boolean => {
    const { appSessionId: sessionId, enabled: active, turnHistory: history } = latestRef.current;
    if (!active || !sessionId || !history || history.outline.length === 0) return false;
    if (isFullOutlineLoaded(history.outline.length, history.loadedRanges)) return false;
    return dispatchSlice(
      sessionId,
      history,
      { start: 0, end: history.outline.length - 1 },
      0,
      20,
      24,
      true,
    );
  }, [dispatchSlice]);

  return { syncVisibleSlices, requestSliceForAnchor, requestOlderSlice };
}
