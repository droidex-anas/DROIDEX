import type {
  ChildSessionSummary,
  ContextStatsSnapshot,
  ProgressEntry,
  SessionSummary,
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
} from '@droidex/protocol';
import {
  isDisjointLatestPage,
  reconcilePrependedTranscript,
  reconcileRestoredTranscript,
  reconcileTranscriptSlice,
  reconcileTranscriptSourcePage,
} from '../lib/transcriptHistory';
import {
  isFullOutlineLoaded,
  isTurnLoaded,
  loadedTurnRangesFromTranscript,
  mergeTurnRanges,
  sameTurnRanges,
  type SessionTurnHistory,
} from '../lib/transcriptTurnOutline';
import { detectPureTranscriptPrepend } from '../lib/transcriptMutation';
import { withUpdatedTranscript } from '../lib/transcriptStoreMemory';
import { estimateTranscriptCost } from '../lib/transcriptWindow';
import {
  releaseInactiveChildTranscript,
  withChildHistory,
  type ChildSessionInfo,
  type ChildSessionStore,
} from './storeChildSession';
import { lookupChild } from './storeLookup';

interface SessionRestoreStore extends ChildSessionStore {
  progress: Record<string, ProgressEntry[]>;
  sessions: Record<string, SessionSummary>;
  contextStats: ChildSessionStore['contextStats'] & {
    primary: Record<string, ContextStatsSnapshot>;
  };
}

function sameTurnOutline(
  left: readonly TranscriptTurnOutline[],
  right: readonly TranscriptTurnOutline[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (
      a.turnIndex !== b.turnIndex ||
      a.promptEventId !== b.promptEventId ||
      a.label !== b.label ||
      a.reply !== b.reply ||
      a.startSeq !== b.startSeq ||
      a.endSeq !== b.endSeq ||
      a.estimatedHeightPx !== b.estimatedHeightPx ||
      a.promptLines !== b.promptLines ||
      a.replyLines !== b.replyLines ||
      Boolean(a.hasWorkFold) !== Boolean(b.hasWorkFold)
    ) {
      return false;
    }
  }
  return true;
}

function withHistorySettled<S extends SessionRestoreStore>(
  state: S,
  appSessionId: string,
  olderCursor: string | undefined,
  loadedCount: number,
  hasMore: boolean,
): S {
  return {
    ...state,
    historyCursor: { ...state.historyCursor, [appSessionId]: olderCursor },
    historyLoadingOlder: { ...state.historyLoadingOlder, [appSessionId]: false },
    sessionRestore: {
      ...state.sessionRestore,
      [appSessionId]: {
        status: hasMore ? 'paged' : 'loaded',
        loadedCount,
        hasMore,
      },
    },
  };
}

function withHistoricalCompactionGeneration<S extends SessionRestoreStore>(
  state: S,
  appSessionId: string,
  transcript: TranscriptEvent[],
): S {
  const sessions: Partial<SessionRestoreStore['sessions']> = state.sessions;
  const session = sessions[appSessionId];
  if (!session) return state;

  const compactionMarkers = transcript.filter(
    (event) => event.kind === 'compaction' && event.role === 'primary',
  );
  const restoredCompactions = Math.max(
    compactionMarkers.filter((event) => event.id.startsWith('compaction-')).length,
    compactionMarkers.filter((event) => !event.id.startsWith('compaction-')).length,
  );
  const currentCompactions = session.autoCompactions ?? 0;
  if (restoredCompactions <= currentCompactions) return state;

  const primaryContext = Object.fromEntries(
    Object.entries(state.contextStats.primary).filter(([id]) => id !== appSessionId),
  );
  return {
    ...state,
    sessions: {
      ...state.sessions,
      [appSessionId]: {
        ...session,
        autoCompactions: restoredCompactions,
        contextTokens: 0,
        contextRemainingTokens: undefined,
        contextAccuracy: undefined,
        contextUpdatedAt: undefined,
      },
    },
    contextStats: { ...state.contextStats, primary: primaryContext },
  };
}

export function reduceSessionHistoryLoadingOlder<S extends SessionRestoreStore>(
  state: S,
  action: { appSessionId: string },
): S {
  return {
    ...state,
    historyLoadingOlder: { ...state.historyLoadingOlder, [action.appSessionId]: true },
  };
}

export function reduceSessionRestoreStart<S extends SessionRestoreStore>(
  state: S,
  action: { appSessionId: string },
): S {
  const prev = state.sessionRestore[action.appSessionId];
  return {
    ...state,
    sessionRestore: {
      ...state.sessionRestore,
      [action.appSessionId]: {
        status: 'loading',
        loadedCount: prev?.loadedCount ?? 0,
        hasMore: prev?.hasMore ?? false,
      },
    },
  };
}

export function reduceSessionHistoryFailed<S extends SessionRestoreStore>(
  state: S,
  action: {
    appSessionId: string;
    childSessionId?: string;
    message: string;
    turnRange?: TranscriptTurnRange;
  },
): S {
  if (action.turnRange && !action.childSessionId) {
    const prevOutline = state.historyTurnOutline?.[action.appSessionId];
    if (!prevOutline) {
      return state.historyLoadingOlder[action.appSessionId]
        ? {
            ...state,
            historyLoadingOlder: { ...state.historyLoadingOlder, [action.appSessionId]: false },
          }
        : state;
    }
    return {
      ...state,
      historyLoadingOlder: { ...state.historyLoadingOlder, [action.appSessionId]: false },
      historyTurnOutline: {
        ...state.historyTurnOutline,
        [action.appSessionId]: {
          ...prevOutline,
          lastFailedSlice: {
            turnRange: action.turnRange,
            seq: (prevOutline.lastFailedSlice?.seq ?? 0) + 1,
          },
        },
      },
    };
  }
  if (action.childSessionId) {
    const prev = lookupChild(state.childHistory, action.appSessionId, action.childSessionId);
    const failed = withChildHistory(state, action.appSessionId, action.childSessionId, {
      status: 'failed',
      loadedCount: prev?.loadedCount ?? 0,
      hasMore: prev?.hasMore ?? false,
      error: action.message,
      isLoaded: prev?.isLoaded ?? false,
      isLoadingOlder: false,
      olderCursor: prev?.olderCursor,
      isViewportPinned: prev?.isViewportPinned ?? true,
    });
    const isSelected =
      failed.selectedChild?.parentAppSessionId === action.appSessionId &&
      failed.selectedChild.childSessionId === action.childSessionId;
    return isSelected
      ? failed
      : releaseInactiveChildTranscript(failed, action.appSessionId, action.childSessionId);
  }
  const prev = state.sessionRestore[action.appSessionId];
  return {
    ...state,
    historyLoadingOlder: { ...state.historyLoadingOlder, [action.appSessionId]: false },
    sessionRestore: {
      ...state.sessionRestore,
      [action.appSessionId]: {
        status: 'failed',
        loadedCount: prev?.loadedCount ?? 0,
        hasMore: prev?.hasMore ?? false,
        error: action.message,
      },
    },
  };
}

export function reduceSessionHistory<S extends SessionRestoreStore>(
  state: S,
  action: {
    appSessionId: string;
    childSessionId?: string;
    progress: ProgressEntry[];
    transcripts: TranscriptEvent[];
    childSessions?: ChildSessionSummary[];
    mode?: 'replace' | 'prepend' | 'refresh' | 'slice';
    olderCursor?: string;
    turnOutline?: TranscriptTurnOutline[];
    turnRange?: TranscriptTurnRange;
    loadedCount?: number;
    hasMore?: boolean;
  },
): S {
  const existing = state.transcripts[action.appSessionId] ?? [];
  const hasMore = Boolean(action.olderCursor);

  if (action.childSessionId) {
    const { childSessionId } = action;
    const restartsHistory =
      action.mode === 'refresh' &&
      isDisjointLatestPage(existing, childSessionId, action.transcripts, hasMore);
    const reconciled = reconcileTranscriptSourcePage(
      restartsHistory
        ? existing.filter((event) => event.sourceSessionId !== childSessionId)
        : existing,
      childSessionId,
      action.transcripts,
      action.mode === 'prepend' ? 'prepend' : 'replace',
      hasMore,
    );
    const transcriptChanged = reconciled.transcript !== existing;
    const previousHistory = lookupChild(state.childHistory, action.appSessionId, childSessionId);
    const preservesPagination =
      action.mode === 'refresh' && !restartsHistory && previousHistory?.isLoaded;
    const olderCursor = preservesPagination ? previousHistory.olderCursor : action.olderCursor;
    const childHasMore = Boolean(olderCursor);
    const historyState = withChildHistory(state, action.appSessionId, action.childSessionId, {
      status: childHasMore ? 'paged' : 'loaded',
      loadedCount: reconciled.sourceEvents.length,
      hasMore: childHasMore,
      isLoaded: true,
      isLoadingOlder: preservesPagination ? previousHistory.isLoadingOlder : false,
      olderCursor,
      isViewportPinned: previousHistory?.isViewportPinned ?? true,
    });
    const next = transcriptChanged
      ? withUpdatedTranscript(
          historyState,
          action.appSessionId,
          reconciled.transcript,
          estimateTranscriptCost(reconciled.transcript),
          {
            childSessionId: action.childSessionId,
            mutation:
              action.mode === 'prepend'
                ? detectPureTranscriptPrepend(existing, reconciled.transcript)
                : undefined,
          },
        )
      : historyState;
    const isSelected =
      next.selectedChild?.parentAppSessionId === action.appSessionId &&
      next.selectedChild.childSessionId === action.childSessionId;
    return isSelected
      ? next
      : releaseInactiveChildTranscript(next, action.appSessionId, action.childSessionId);
  }

  if (action.mode === 'slice') {
    const prevOutline = state.historyTurnOutline?.[action.appSessionId];
    if (!prevOutline) return state;
    const range = action.turnRange;
    const markOutlineStale = (): S => ({
      ...state,
      historyTurnOutline: {
        ...state.historyTurnOutline,
        [action.appSessionId]: {
          ...prevOutline,
          staleOutlineSeq: (prevOutline.staleOutlineSeq ?? 0) + 1,
        },
      },
    });
    if (
      !range ||
      !Number.isInteger(range.start) ||
      !Number.isInteger(range.end) ||
      range.start < 0 ||
      range.end < range.start ||
      range.end >= prevOutline.outline.length
    ) {
      return markOutlineStale();
    }
    const minStartSeq = range.start > 0 ? prevOutline.outline[range.start].startSeq : -Infinity;
    const maxEndSeq = prevOutline.outline[range.end].endSeq;
    const incomingPromptSeqById = new Map<string, number>();
    for (const event of action.transcripts) {
      if (event.seq === undefined || event.seq < minStartSeq || event.seq > maxEndSeq) {
        return markOutlineStale();
      }
      if (event.author === 'user') incomingPromptSeqById.set(event.id, event.seq);
    }
    for (let turnIndex = range.start; turnIndex <= range.end; turnIndex += 1) {
      const turn = prevOutline.outline[turnIndex];
      const promptSeq = incomingPromptSeqById.get(turn.promptEventId);
      if (promptSeq === undefined || promptSeq < turn.startSeq || promptSeq > turn.endSeq) {
        return markOutlineStale();
      }
    }
    const mergedTranscript = reconcileTranscriptSlice(existing, action.transcripts);
    const transcriptChanged = mergedTranscript !== existing;
    const loadedRanges = mergeTurnRanges(prevOutline.loadedRanges, range);
    const rangesChanged = !sameTurnRanges(prevOutline.loadedRanges, loadedRanges);
    const prevFailed = prevOutline.lastFailedSlice;
    const remainingFailedSlice =
      prevFailed &&
      !Array.from(
        { length: prevFailed.turnRange.end - prevFailed.turnRange.start + 1 },
        (_, offset) => prevFailed.turnRange.start + offset,
      ).every((turnIndex) => isTurnLoaded(loadedRanges, turnIndex))
        ? prevFailed
        : undefined;
    const failedSliceChanged = remainingFailedSlice !== prevOutline.lastFailedSlice;
    const nextTurnHistory: SessionTurnHistory =
      transcriptChanged ||
      rangesChanged ||
      failedSliceChanged ||
      prevOutline.staleOutlineSeq !== undefined
        ? {
            outline: prevOutline.outline,
            loadedRanges,
            hydrationVersion: prevOutline.hydrationVersion + 1,
            ...(remainingFailedSlice ? { lastFailedSlice: remainingFailedSlice } : {}),
          }
        : prevOutline;
    const stillHasMore = !isFullOutlineLoaded(
      nextTurnHistory.outline.length,
      nextTurnHistory.loadedRanges,
    );
    const nextCursor = stillHasMore ? state.historyCursor[action.appSessionId] : undefined;
    const historyState: S = {
      ...withHistorySettled(
        state,
        action.appSessionId,
        nextCursor,
        mergedTranscript.length,
        stillHasMore,
      ),
      ...(nextTurnHistory !== prevOutline
        ? {
            historyTurnOutline: {
              ...state.historyTurnOutline,
              [action.appSessionId]: nextTurnHistory,
            },
          }
        : {}),
    };
    const next = transcriptChanged
      ? withUpdatedTranscript(
          historyState,
          action.appSessionId,
          mergedTranscript,
          estimateTranscriptCost(mergedTranscript),
        )
      : historyState;
    return withHistoricalCompactionGeneration(next, action.appSessionId, mergedTranscript);
  }

  if (action.mode === 'prepend') {
    const mergedTranscript = reconcilePrependedTranscript(existing, action.transcripts);
    const transcriptChanged = mergedTranscript !== existing;
    const prevOutline = state.historyTurnOutline?.[action.appSessionId];
    let nextTurnHistory = prevOutline;
    if (prevOutline) {
      const nextLoadedRanges = loadedTurnRangesFromTranscript(
        prevOutline.outline,
        mergedTranscript,
      );
      if (transcriptChanged || !sameTurnRanges(prevOutline.loadedRanges, nextLoadedRanges)) {
        nextTurnHistory = {
          outline: prevOutline.outline,
          loadedRanges: nextLoadedRanges,
          hydrationVersion: prevOutline.hydrationVersion + 1,
        };
      }
    }
    const historyState: S = {
      ...withHistorySettled(
        state,
        action.appSessionId,
        action.olderCursor,
        mergedTranscript.length,
        hasMore,
      ),
      ...(nextTurnHistory !== prevOutline
        ? {
            historyTurnOutline: {
              ...state.historyTurnOutline,
              [action.appSessionId]: nextTurnHistory,
            },
          }
        : {}),
    };
    const next = transcriptChanged
      ? withUpdatedTranscript(
          historyState,
          action.appSessionId,
          mergedTranscript,
          estimateTranscriptCost(mergedTranscript),
          { mutation: detectPureTranscriptPrepend(existing, mergedTranscript) },
        )
      : historyState;
    return withHistoricalCompactionGeneration(next, action.appSessionId, mergedTranscript);
  }

  const mergedTranscript = reconcileRestoredTranscript(existing, action.transcripts, !hasMore);
  const transcriptChanged = mergedTranscript !== existing;
  const historicalChildren = action.childSessions ?? [];
  const existingChildSessions = state.childSessions[action.appSessionId] ?? {};
  let childSessions: Record<string, Record<string, ChildSessionInfo>> = state.childSessions;
  if (historicalChildren.length > 0) {
    const byChild = { ...existingChildSessions };
    for (const child of historicalChildren)
      byChild[child.childSessionId] = byChild[child.childSessionId] ?? child;
    childSessions = {
      ...state.childSessions,
      [action.appSessionId]: byChild,
    };
  }
  const prevOutline = state.historyTurnOutline?.[action.appSessionId];
  let nextTurnHistory: SessionTurnHistory | undefined = undefined;
  if (action.turnOutline && action.turnOutline.length >= 2) {
    const reuseOutline =
      prevOutline !== undefined && sameTurnOutline(prevOutline.outline, action.turnOutline);
    const outline = reuseOutline ? prevOutline.outline : action.turnOutline;
    const loadedRanges = loadedTurnRangesFromTranscript(outline, mergedTranscript);
    nextTurnHistory =
      reuseOutline &&
      sameTurnRanges(prevOutline.loadedRanges, loadedRanges) &&
      prevOutline.lastFailedSlice === undefined &&
      prevOutline.staleOutlineSeq === undefined
        ? prevOutline
        : {
            outline,
            loadedRanges,
            hydrationVersion: (prevOutline?.hydrationVersion ?? 0) + 1,
          };
  } else if (action.transcripts.length === 0 && prevOutline !== undefined) {
    // Live-session error fallback emits an empty replace page; preserve the
    // existing turn outline rather than discarding hydrated turn state.
    nextTurnHistory = prevOutline;
  }
  // An empty restore (e.g. a live session with no persisted history yet)
  // must not wipe progress already delivered by live events; only adopt the
  // replayed progress when it actually carries entries.
  const existingProgress = state.progress[action.appSessionId] ?? [];
  const mergedProgress = action.progress.length > 0 ? action.progress : existingProgress;
  const historyState: S = {
    ...withHistorySettled(
      state,
      action.appSessionId,
      action.olderCursor,
      mergedTranscript.length,
      hasMore,
    ),
    progress: { ...state.progress, [action.appSessionId]: mergedProgress },
    childSessions,
    historyLoaded: { ...state.historyLoaded, [action.appSessionId]: true },
    ...(nextTurnHistory !== prevOutline
      ? {
          historyTurnOutline: {
            ...state.historyTurnOutline,
            [action.appSessionId]: nextTurnHistory,
          },
        }
      : {}),
  };
  const next = transcriptChanged
    ? withUpdatedTranscript(
        historyState,
        action.appSessionId,
        mergedTranscript,
        estimateTranscriptCost(mergedTranscript),
      )
    : historyState;
  return withHistoricalCompactionGeneration(next, action.appSessionId, mergedTranscript);
}
