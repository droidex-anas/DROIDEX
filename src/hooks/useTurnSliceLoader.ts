import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { TranscriptTurnOutline, TranscriptTurnRange } from '@droidex/protocol';
import type { FeedItem } from '../components/chatFeed';
import type { ConversationViewportLayout } from './conversationViewportAnchor';
import { loadSessionHistory, loadSessionTurnSlice } from '../lib/commands';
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

export type OlderSliceStatus = 'idle' | 'loading' | 'failed';

interface InFlightSlice {
  appSessionId: string;
  range: TranscriptTurnRange;
  startedAt: number;
}

interface DispatchSliceOptions {
  sessionId: string;
  history: SessionTurnHistory;
  target: TranscriptTurnRange;
  padBefore: number;
  padAfter: number;
  maxTurns?: number;
  allowExhaustedRetry?: boolean;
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
  olderSliceStatus: OlderSliceStatus;
  sliceLoadFailed: boolean;
  retryFailedSlices: () => void;
} {
  const inFlightRef = useRef<InFlightSlice[]>([]);
  const retryAttemptsRef = useRef(new Map<string, number>());
  const exhaustedRangesRef = useRef(new Map<string, TranscriptTurnRange>());
  const pendingOlderTargetRef = useRef<{
    appSessionId: string;
    range: TranscriptTurnRange;
  } | null>(null);
  const lastRefreshedOutlineRef = useRef<TranscriptTurnOutline[] | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const expiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const evaluateRef = useRef<(allowImmediateVisible: boolean, allowLookahead: boolean) => void>(
    () => undefined,
  );
  const retryWorkRef = useRef<() => void>(() => undefined);
  const [olderSliceStatus, setOlderSliceStatus] = useState<OlderSliceStatus>('idle');
  const olderSliceStatusRef = useRef<OlderSliceStatus>('idle');
  const [sliceLoadFailed, setSliceLoadFailed] = useState(false);
  const latestRef = useRef({ appSessionId, enabled, turnHistory, feedItems });

  const updateOlderSliceStatus = useCallback((next: OlderSliceStatus) => {
    olderSliceStatusRef.current = next;
    setOlderSliceStatus((prev) => (prev === next ? prev : next));
  }, []);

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

  const markSliceExhausted = useCallback(
    (sessionId: string, range: TranscriptTurnRange) => {
      exhaustedRangesRef.current.set(sliceKey(sessionId, range), range);
      setSliceLoadFailed(true);
      const pendingOlder = pendingOlderTargetRef.current;
      if (pendingOlder?.appSessionId === sessionId && rangesOverlap(pendingOlder.range, range)) {
        pendingOlderTargetRef.current = null;
        updateOlderSliceStatus('failed');
      }
    },
    [updateOlderSliceStatus],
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
          if (attempts <= MAX_SLICE_RETRIES) {
            canRetry = true;
          } else if (sessionId && entry.appSessionId === sessionId) {
            markSliceExhausted(sessionId, entry.range);
          }
        }
        if (inFlightRef.current.length > 0) scheduleExpiryRef.current();
        if (active && sessionId && history && canRetry) {
          retryWorkRef.current();
        }
      },
      Math.max(1, earliestRemaining),
    );
  }, [clearExpiry, markSliceExhausted, pruneInFlight]);

  useLayoutEffect(() => {
    scheduleExpiryRef.current = scheduleExpiryCheck;
  }, [scheduleExpiryCheck]);

  // Reset retry and failure state when switching sessions or receiving a new outline.
  useEffect(() => {
    retryAttemptsRef.current.clear();
    exhaustedRangesRef.current.clear();
    pendingOlderTargetRef.current = null;
    lastRefreshedOutlineRef.current = null;
    clearRetry();
    updateOlderSliceStatus('idle');
    setSliceLoadFailed(false);
    return clearRetry;
  }, [appSessionId, clearRetry, turnHistory?.outline, updateOlderSliceStatus]);

  // Reset pending timers and prune settled/stale in-flight entries on session
  // switch, hydration update, or unmount.
  useEffect(() => {
    clearDebounce();
    pruneInFlight(appSessionId, turnHistory);
    if (!appSessionId || !turnHistory) {
      exhaustedRangesRef.current.clear();
      setSliceLoadFailed(false);
    } else {
      for (const [key, range] of exhaustedRangesRef.current) {
        if (rangeCovered(turnHistory.loadedRanges, range)) {
          exhaustedRangesRef.current.delete(key);
          retryAttemptsRef.current.delete(key);
        }
      }
      setSliceLoadFailed(exhaustedRangesRef.current.size > 0);
    }
    const pendingOlder = pendingOlderTargetRef.current;
    if (
      !appSessionId ||
      !turnHistory ||
      isFullOutlineLoaded(turnHistory.outline.length, turnHistory.loadedRanges)
    ) {
      pendingOlderTargetRef.current = null;
      updateOlderSliceStatus('idle');
    } else if (
      pendingOlder?.appSessionId === appSessionId &&
      rangeCovered(turnHistory.loadedRanges, pendingOlder.range)
    ) {
      pendingOlderTargetRef.current = null;
      updateOlderSliceStatus('idle');
    }
    if (inFlightRef.current.length > 0) scheduleExpiryCheck();
    return () => {
      clearDebounce();
      clearExpiry();
    };
  }, [
    appSessionId,
    clearDebounce,
    clearExpiry,
    pruneInFlight,
    scheduleExpiryCheck,
    turnHistory?.hydrationVersion,
    updateOlderSliceStatus,
  ]);

  // Refresh the session outline once per stale outline reference when the store
  // rejects a slice whose prompt ids or seq bounds diverged from the outline.
  const staleOutlineSeq = turnHistory?.staleOutlineSeq;
  useEffect(() => {
    if (staleOutlineSeq === undefined) {
      lastRefreshedOutlineRef.current = null;
      return;
    }
    const history = latestRef.current.turnHistory;
    if (!enabled || !appSessionId || !history) return;
    if (lastRefreshedOutlineRef.current === history.outline) return;
    lastRefreshedOutlineRef.current = history.outline;
    inFlightRef.current = [];
    pendingOlderTargetRef.current = null;
    retryAttemptsRef.current.clear();
    exhaustedRangesRef.current.clear();
    clearDebounce();
    clearRetry();
    clearExpiry();
    updateOlderSliceStatus('idle');
    setSliceLoadFailed(false);
    loadSessionHistory(appSessionId);
  }, [
    appSessionId,
    clearDebounce,
    clearExpiry,
    clearRetry,
    enabled,
    staleOutlineSeq,
    updateOlderSliceStatus,
  ]);

  // Settle and schedule a bounded retry immediately when the sidecar reports
  // a slice error instead of waiting for IN_FLIGHT_TIMEOUT_MS.
  const failedSliceSeq = turnHistory?.lastFailedSlice?.seq;
  useEffect(() => {
    const failed = latestRef.current.turnHistory?.lastFailedSlice;
    if (!enabled || !appSessionId || !failed) return;
    inFlightRef.current = inFlightRef.current.filter(
      (entry) =>
        entry.appSessionId !== appSessionId || !rangesOverlap(entry.range, failed.turnRange),
    );
    if (inFlightRef.current.length === 0) clearExpiry();
    const key = sliceKey(appSessionId, failed.turnRange);
    const attempts = (retryAttemptsRef.current.get(key) ?? 0) + 1;
    retryAttemptsRef.current.set(key, attempts);
    if (attempts > MAX_SLICE_RETRIES) {
      markSliceExhausted(appSessionId, failed.turnRange);
      return;
    }
    clearRetry();
    const delayMs = SLICE_RETRY_BASE_DELAY_MS * 2 ** (attempts - 1);
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      retryWorkRef.current();
    }, delayMs);
    return clearRetry;
  }, [appSessionId, clearExpiry, clearRetry, enabled, failedSliceSeq, markSliceExhausted]);

  const dispatchSlice = useCallback(
    ({
      sessionId,
      history,
      target,
      padBefore,
      padAfter,
      maxTurns = SLICE_MAX_TURNS,
      allowExhaustedRetry = false,
    }: DispatchSliceOptions): TranscriptTurnRange | null => {
      pruneInFlight(sessionId, history);
      if (inFlightRef.current.length >= MAX_IN_FLIGHT_SLICES) return null;
      const slice = nextUnloadedTurnSlice({
        outlineLength: history.outline.length,
        loadedRanges: history.loadedRanges,
        inFlightRanges: inFlightRef.current.map((entry) => entry.range),
        target,
        padBefore,
        padAfter,
        maxTurns,
      });
      if (!slice) return null;
      const key = sliceKey(sessionId, slice);
      if (allowExhaustedRetry) {
        retryAttemptsRef.current.delete(key);
        if (exhaustedRangesRef.current.delete(key)) {
          setSliceLoadFailed(exhaustedRangesRef.current.size > 0);
        }
      } else if ((retryAttemptsRef.current.get(key) ?? 0) > MAX_SLICE_RETRIES) {
        return null;
      }
      inFlightRef.current.push({
        appSessionId: sessionId,
        range: slice,
        startedAt: Date.now(),
      });
      scheduleExpiryCheck();
      loadSessionTurnSlice(sessionId, slice);
      return slice;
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
          dispatchSlice({
            sessionId,
            history,
            target: visibleBand,
            padBefore: 2,
            padAfter: 2,
          });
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
        dispatchSlice({
          sessionId,
          history,
          target: lookaheadBand,
          padBefore: 2,
          padAfter: 2,
        });
      }
    },
    [clearDebounce, dispatchSlice, isPinnedRef, viewportLayoutRef],
  );

  const retryPendingWork = useCallback(() => {
    const { appSessionId: sessionId, enabled: active, turnHistory: history } = latestRef.current;
    if (!active || !sessionId || !history || history.outline.length === 0) return;
    const pendingOlder = pendingOlderTargetRef.current;
    if (pendingOlder?.appSessionId === sessionId) {
      if (rangeCovered(history.loadedRanges, pendingOlder.range)) {
        pendingOlderTargetRef.current = null;
        updateOlderSliceStatus('idle');
      } else {
        const span = pendingOlder.range.end - pendingOlder.range.start + 1;
        dispatchSlice({
          sessionId,
          history,
          target: pendingOlder.range,
          padBefore: 0,
          padAfter: 0,
          maxTurns: Math.max(24, span),
        });
      }
    }
    evaluateVisibleViewport(true, false);
  }, [dispatchSlice, evaluateVisibleViewport, updateOlderSliceStatus]);

  useLayoutEffect(() => {
    evaluateRef.current = evaluateVisibleViewport;
    retryWorkRef.current = retryPendingWork;
  }, [evaluateVisibleViewport, retryPendingWork]);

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
          dispatchSlice({
            sessionId: current.appSessionId,
            history: current.turnHistory,
            target,
            padBefore: 1,
            padAfter: 3,
            maxTurns: SLICE_MAX_TURNS,
            allowExhaustedRetry: true,
          });
        }, SCRUB_SLICE_DEBOUNCE_MS);
        return;
      }
      dispatchSlice({
        sessionId,
        history,
        target,
        padBefore: 1,
        padAfter: 3,
        maxTurns: SLICE_MAX_TURNS,
        allowExhaustedRetry: true,
      });
    },
    [clearDebounce, dispatchSlice],
  );

  const requestOlderSlice = useCallback((): boolean => {
    const { appSessionId: sessionId, enabled: active, turnHistory: history } = latestRef.current;
    if (!active || !sessionId || !history || history.outline.length === 0) return false;
    if (isFullOutlineLoaded(history.outline.length, history.loadedRanges)) return false;
    const dispatched = dispatchSlice({
      sessionId,
      history,
      target: { start: 0, end: history.outline.length - 1 },
      padBefore: 0,
      padAfter: 20,
      maxTurns: 24,
      allowExhaustedRetry: true,
    });
    if (!dispatched) return false;
    pendingOlderTargetRef.current = { appSessionId: sessionId, range: dispatched };
    updateOlderSliceStatus('loading');
    setSliceLoadFailed(exhaustedRangesRef.current.size > 0);
    return true;
  }, [dispatchSlice, updateOlderSliceStatus]);

  const retryFailedSlices = useCallback(() => {
    retryAttemptsRef.current.clear();
    exhaustedRangesRef.current.clear();
    setSliceLoadFailed(false);
    if (olderSliceStatusRef.current === 'failed') {
      requestOlderSlice();
    }
    evaluateVisibleViewport(true, false);
  }, [evaluateVisibleViewport, requestOlderSlice]);

  return {
    syncVisibleSlices,
    requestSliceForAnchor,
    requestOlderSlice,
    olderSliceStatus,
    sliceLoadFailed,
    retryFailedSlices,
  };
}
