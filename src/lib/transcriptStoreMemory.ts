import type { AppState } from '../hooks/useStore';
import type {
  ChildHistoryState,
  ChildSessionStore,
  SessionRestore,
} from '../hooks/storeChildSession';
import type { TranscriptEvent } from '@droidex/protocol';
import { sessionIsLive } from './sessions';
import { ingestTranscriptEvents, normalizeTranscriptUpdate } from './transcriptIngestion';
import { nextTranscriptMutation, type TranscriptMutationChange } from './transcriptMutation';
import { loadedTurnRangesFromTranscript, sameTurnRanges } from './transcriptTurnOutline';
import {
  EMERGENCY_TRANSCRIPT_POLICY,
  INACTIVE_TRANSCRIPT_POLICY,
  estimateAppendedTranscriptCost,
  estimateTranscriptCost,
  releaseChildTranscriptWindow,
  releaseTranscriptWindow,
  shouldReleaseTranscriptWindow,
  type TranscriptWindow,
  type TranscriptWindowPolicy,
} from './transcriptWindow';

type TranscriptMemoryState = ChildSessionStore;

// Protocol mirrors of sidecar history paging. A one-shot recent repair must at
// least match the 120-event initial window while staying bounded on huge chats.
const MIN_RECENT_REHYDRATION_EVENTS = 120;
const MAX_RECENT_REHYDRATION_EVENTS = 1_600;

export function transcriptRehydrationLimit(
  restore: SessionRestore | undefined,
): number | undefined {
  if (restore?.status !== 'paged') return undefined;
  return Math.min(
    MAX_RECENT_REHYDRATION_EVENTS,
    Math.max(MIN_RECENT_REHYDRATION_EVENTS, restore.loadedCount),
  );
}

export function appendTranscriptEvent(state: AppState, event: TranscriptEvent): AppState {
  const previous = state.transcripts[event.appSessionId] ?? [];
  const previousCost =
    state.transcriptRetainedCost[event.appSessionId] ?? estimateTranscriptCost(previous);
  const ingested = ingestTranscriptEvents(previous, previousCost, [event]);
  if (!ingested.change) return state;
  return withUpdatedTranscript(state, event.appSessionId, ingested.events, ingested.estimatedCost, {
    ...(event.role === 'primary' ? {} : { childSessionId: event.sourceSessionId }),
    mutation: ingested.change,
  });
}

export function appendTranscriptEvents(
  state: AppState,
  events: readonly TranscriptEvent[],
): AppState {
  const eventsBySession = new Map<string, TranscriptEvent[]>();
  for (const event of events) {
    const sessionEvents = eventsBySession.get(event.appSessionId);
    if (sessionEvents) sessionEvents.push(event);
    else eventsBySession.set(event.appSessionId, [event]);
  }

  let next = state;
  let ownsMaps = false;
  for (const [appSessionId, sessionEvents] of eventsBySession) {
    const previous = next.transcripts[appSessionId] ?? [];
    const previousCost =
      next.transcriptRetainedCost[appSessionId] ?? estimateTranscriptCost(previous);
    if (couldReachEmergencyWindow(previous, previousCost, sessionEvents)) {
      next = sessionEvents.reduce(appendTranscriptEvent, next);
      ownsMaps = false;
      continue;
    }
    const ingested = ingestTranscriptEvents(previous, previousCost, sessionEvents);
    if (!ingested.change) continue;
    // Below the emergency ceiling, ingestion has already normalized the window.
    // These copies remain private until the entire contiguous run is returned.
    if (!ownsMaps) {
      next = {
        ...next,
        transcripts: { ...next.transcripts },
        transcriptMutations: { ...next.transcriptMutations },
        transcriptRetainedCost: { ...next.transcriptRetainedCost },
      };
      ownsMaps = true;
    }
    next.transcripts[appSessionId] = ingested.events;
    next.transcriptMutations[appSessionId] = nextTranscriptMutation(
      next.transcriptMutations[appSessionId],
      ingested.change,
    );
    next.transcriptRetainedCost[appSessionId] = ingested.estimatedCost;
  }
  return next;
}

function couldReachEmergencyWindow(
  previous: readonly TranscriptEvent[],
  previousCost: number,
  incoming: readonly TranscriptEvent[],
): boolean {
  if (previous.length + incoming.length > EMERGENCY_TRANSCRIPT_POLICY.highWaterEvents) return true;
  let upperCost = previousCost;
  for (const event of incoming) {
    upperCost = estimateAppendedTranscriptCost(upperCost, event);
    if (upperCost > EMERGENCY_TRANSCRIPT_POLICY.highWaterCost) return true;
  }
  return false;
}

export function withTranscriptCostEstimate<S extends TranscriptMemoryState>(
  state: S,
  appSessionId: string,
  estimatedCost: number,
): S {
  if (Object.hasOwn(state.transcriptRetainedCost, appSessionId)) return state;
  return {
    ...state,
    transcriptRetainedCost: {
      ...state.transcriptRetainedCost,
      [appSessionId]: estimatedCost,
    },
  };
}

function withReleasedTranscriptWindow<S extends TranscriptMemoryState>(
  state: S,
  appSessionId: string,
  previousLength: number,
  window: TranscriptWindow,
): S {
  const next = replaceTranscript(
    state,
    appSessionId,
    window.events,
    window.estimatedCost,
    resetTranscript(previousLength),
  );
  const existingOutline = next.historyTurnOutline?.[appSessionId];
  const nextLoadedRanges = existingOutline
    ? loadedTurnRangesFromTranscript(existingOutline.outline, window.events)
    : null;
  const keepOutlineLoaded = Boolean(
    existingOutline && nextLoadedRanges && nextLoadedRanges.length > 0,
  );
  return {
    ...next,
    // A cursor describes the boundary before the exact in-memory page that
    // produced it. Releasing rows invalidates that boundary unless an outline
    // already owns random-access turn hydration for the retained tail.
    historyLoaded: { ...next.historyLoaded, [appSessionId]: keepOutlineLoaded },
    historyCursor: { ...next.historyCursor, [appSessionId]: undefined },
    historyLoadingOlder: { ...next.historyLoadingOlder, [appSessionId]: false },
    ...(existingOutline &&
    nextLoadedRanges &&
    !sameTurnRanges(existingOutline.loadedRanges, nextLoadedRanges)
      ? {
          historyTurnOutline: {
            ...next.historyTurnOutline,
            [appSessionId]: {
              outline: existingOutline.outline,
              loadedRanges: nextLoadedRanges,
              hydrationVersion: existingOutline.hydrationVersion + 1,
            },
          },
        }
      : {}),
    sessionRestore: {
      ...next.sessionRestore,
      [appSessionId]: {
        status: 'paged',
        loadedCount: window.events.length,
        hasMore: true,
      },
    },
  };
}

export function releaseSessionTranscriptWindow<S extends TranscriptMemoryState>(
  state: S,
  appSessionId: string,
  policy: TranscriptWindowPolicy,
): S {
  const transcript = state.transcripts[appSessionId] ?? [];
  if (transcript.length === 0) return state;
  const estimatedCost =
    state.transcriptRetainedCost[appSessionId] ?? estimateTranscriptCost(transcript);
  if (!shouldReleaseTranscriptWindow(transcript, estimatedCost, policy)) {
    return withTranscriptCostEstimate(state, appSessionId, estimatedCost);
  }
  const window = releasePrimaryTranscriptWindow(transcript, estimatedCost, policy);
  if (!window.released) return withTranscriptCostEstimate(state, appSessionId, estimatedCost);
  return withReleasedTranscriptWindow(state, appSessionId, transcript.length, window);
}

export function applyMemoryPressureRelease(state: AppState): AppState {
  let next = state;
  for (const [appSessionId, session] of Object.entries(state.sessions)) {
    if (sessionIsLive(session)) continue;
    if (state.transcriptViewportPinned[appSessionId] === false) continue;
    next = releaseSessionTranscriptWindow(next, appSessionId, INACTIVE_TRANSCRIPT_POLICY);
  }
  return next;
}

export function releaseSessionChildTranscriptWindow<S extends TranscriptMemoryState>(
  state: S,
  parentAppSessionId: string,
  childSessionId: string,
  policy: TranscriptWindowPolicy,
): S {
  /* eslint-disable @typescript-eslint/no-unnecessary-condition -- sparse keyed renderer maps */
  const transcript = state.transcripts[parentAppSessionId] ?? [];
  if (transcript.length === 0) return state;
  const estimatedCost =
    state.transcriptRetainedCost[parentAppSessionId] ?? estimateTranscriptCost(transcript);
  if (!shouldReleaseTranscriptWindow(transcript, estimatedCost, policy)) return state;
  const window = releaseChildTranscriptWindow(transcript, childSessionId, policy);
  if (!window.released) return state;
  const previousHistory = state.childHistory[parentAppSessionId]?.[childSessionId];
  const childEventCount = window.events.filter(
    (event) => event.sourceSessionId === childSessionId,
  ).length;
  const next = replaceTranscript(
    state,
    parentAppSessionId,
    window.events,
    window.estimatedCost,
    resetTranscript(transcript.length),
  );
  return {
    ...next,
    childHistory: {
      ...next.childHistory,
      [parentAppSessionId]: {
        ...(next.childHistory[parentAppSessionId] ?? {}),
        [childSessionId]: {
          status: 'paged',
          loadedCount: childEventCount,
          hasMore: true,
          isLoaded: false,
          isLoadingOlder: false,
          isViewportPinned: previousHistory?.isViewportPinned ?? true,
        },
      },
    },
  };
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */
}

export function withUpdatedTranscript<S extends TranscriptMemoryState>(
  state: S,
  appSessionId: string,
  transcript: TranscriptEvent[],
  estimatedCost: number,
  options: {
    childSessionId?: string;
    mutation?: TranscriptMutationChange;
  } = {},
): S {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- sparse keyed renderer map
  const previousLength = state.transcripts[appSessionId]?.length ?? 0;
  let next = replaceTranscript(
    state,
    appSessionId,
    transcript,
    estimatedCost,
    options.mutation ?? resetTranscript(previousLength),
  );
  if (options.childSessionId) {
    next = releaseSessionChildTranscriptWindow(
      next,
      appSessionId,
      options.childSessionId,
      EMERGENCY_TRANSCRIPT_POLICY,
    );
  }
  next = releaseAggregateChildTranscriptWindows(next, appSessionId);
  return releaseSessionTranscriptWindow(next, appSessionId, EMERGENCY_TRANSCRIPT_POLICY);
}

function releaseAggregateChildTranscriptWindows<S extends TranscriptMemoryState>(
  state: S,
  appSessionId: string,
): S {
  /* eslint-disable @typescript-eslint/no-unnecessary-condition -- sparse keyed renderer maps */
  const transcript = state.transcripts[appSessionId] ?? [];
  const estimatedCost =
    state.transcriptRetainedCost[appSessionId] ?? estimateTranscriptCost(transcript);
  if (!shouldReleaseTranscriptWindow(transcript, estimatedCost, EMERGENCY_TRANSCRIPT_POLICY)) {
    return state;
  }

  const childSessionIds = Object.keys(state.childSessions[appSessionId] ?? {});
  if (childSessionIds.length === 0) return state;
  const sourcePolicy: TranscriptWindowPolicy = {
    ...EMERGENCY_TRANSCRIPT_POLICY,
    highWaterCost: Math.max(
      64 * 1024,
      Math.floor(EMERGENCY_TRANSCRIPT_POLICY.targetCost / childSessionIds.length),
    ),
    highWaterEvents: Math.max(
      15,
      Math.floor(EMERGENCY_TRANSCRIPT_POLICY.targetEvents / childSessionIds.length),
    ),
    targetCost: Math.max(
      32 * 1024,
      Math.floor(EMERGENCY_TRANSCRIPT_POLICY.targetCost / childSessionIds.length),
    ),
    targetEvents: Math.max(
      15,
      Math.floor(EMERGENCY_TRANSCRIPT_POLICY.targetEvents / childSessionIds.length),
    ),
    minimumEvents: 1,
    boundaryScanEvents: 24,
  };

  let events = transcript;
  let childHistory: Record<string, ChildHistoryState> = state.childHistory[appSessionId] ?? {};
  let released = false;
  for (const childSessionId of childSessionIds) {
    const window = releaseChildTranscriptWindow(events, childSessionId, sourcePolicy);
    if (!window.released) continue;
    released = true;
    events = window.events;
    const previousHistory = childHistory[childSessionId];
    const loadedCount = events.filter((event) => event.sourceSessionId === childSessionId).length;
    childHistory = {
      ...childHistory,
      [childSessionId]: {
        status: 'paged',
        loadedCount,
        hasMore: true,
        isLoaded: false,
        isLoadingOlder: false,
        isViewportPinned: previousHistory?.isViewportPinned ?? true,
      },
    };
  }
  if (!released) return state;
  const next = replaceTranscript(
    state,
    appSessionId,
    events,
    estimateTranscriptCost(events),
    resetTranscript(transcript.length),
  );
  return {
    ...next,
    childHistory: {
      ...next.childHistory,
      [appSessionId]: childHistory,
    },
  };
  /* eslint-enable @typescript-eslint/no-unnecessary-condition */
}

export function pruneRemovedSessionState(
  state: AppState,
  retainedSessionIds: ReadonlySet<string>,
): AppState {
  const specWikiAppSessionId =
    state.specWikiAppSessionId && retainedSessionIds.has(state.specWikiAppSessionId)
      ? state.specWikiAppSessionId
      : null;
  const reviewOpenAppSessionId =
    state.reviewOpenAppSessionId && retainedSessionIds.has(state.reviewOpenAppSessionId)
      ? state.reviewOpenAppSessionId
      : null;
  // An attachment on its way to a chat the list no longer reports has nowhere
  // to land; one still waiting for its chat to exist is not addressed to any.
  const canvasChatRequests = Object.fromEntries(
    Object.entries(state.canvasChatRequests).filter(
      ([, request]) =>
        request.appSessionId === null || retainedSessionIds.has(request.appSessionId),
    ),
  );
  const chatModeAppSessionId =
    state.chatModeAppSessionId && retainedSessionIds.has(state.chatModeAppSessionId)
      ? state.chatModeAppSessionId
      : null;
  const inactiveTranscriptOrder = state.inactiveTranscriptOrder.filter((appSessionId) =>
    retainedSessionIds.has(appSessionId),
  );
  return {
    ...state,
    sessionLastSeen: pruneSessionRecord(state.sessionLastSeen, retainedSessionIds),
    pullRequestUpdates: pruneSessionRecord(state.pullRequestUpdates, retainedSessionIds),
    inactiveTranscriptOrder:
      inactiveTranscriptOrder.length === state.inactiveTranscriptOrder.length
        ? state.inactiveTranscriptOrder
        : inactiveTranscriptOrder,
    transcripts: pruneSessionRecord(state.transcripts, retainedSessionIds),
    transcriptMutations: pruneSessionRecord(state.transcriptMutations, retainedSessionIds),
    transcriptRetainedCost: pruneSessionRecord(state.transcriptRetainedCost, retainedSessionIds),
    transcriptViewportPinned: pruneSessionRecord(
      state.transcriptViewportPinned,
      retainedSessionIds,
    ),
    progress: pruneSessionRecord(state.progress, retainedSessionIds),
    childSessions: pruneSessionRecord(state.childSessions, retainedSessionIds),
    agentsWorkingByParent: pruneSessionRecord(state.agentsWorkingByParent, retainedSessionIds),
    historyLoaded: pruneSessionRecord(state.historyLoaded, retainedSessionIds),
    historyCursor: pruneSessionRecord(state.historyCursor, retainedSessionIds),
    historyLoadingOlder: pruneSessionRecord(state.historyLoadingOlder, retainedSessionIds),
    historyTurnOutline: pruneSessionRecord(state.historyTurnOutline, retainedSessionIds),
    sessionRestore: pruneSessionRecord(state.sessionRestore, retainedSessionIds),
    childHistory: pruneSessionRecord(state.childHistory, retainedSessionIds),
    childAccess: pruneSessionRecord(state.childAccess, retainedSessionIds),
    childRuntime: pruneSessionRecord(state.childRuntime, retainedSessionIds),
    contextStats: {
      primary: pruneSessionRecord(state.contextStats.primary, retainedSessionIds),
      child: pruneSessionRecord(state.contextStats.child, retainedSessionIds),
    },
    specPlans: pruneSessionRecord(state.specPlans, retainedSessionIds),
    sessionSpecs: pruneSessionRecord(state.sessionSpecs, retainedSessionIds),
    specWikiAppSessionId,
    promptQueue: pruneSessionRecord(state.promptQueue, retainedSessionIds),
    utilityPanels: pruneSessionRecord(state.utilityPanels, retainedSessionIds),
    canvasAttachments: pruneSessionRecord(state.canvasAttachments, retainedSessionIds),
    canvasChatRequests,
    chatModeAppSessionId,
    reviewOpenAppSessionId,
    pendingAutonomy: pruneSessionRecord(state.pendingAutonomy, retainedSessionIds),
    pendingModelUpdates: pruneSessionRecord(state.pendingModelUpdates, retainedSessionIds),
    browsers: pruneSessionRecord(state.browsers, retainedSessionIds),
    browserErrors: pruneSessionRecord(state.browserErrors, retainedSessionIds),
    designModes: pruneSessionRecord(state.designModes, retainedSessionIds),
    pendingPermissions: pruneSessionRecord(state.pendingPermissions, retainedSessionIds),
    pendingQuestions: pruneSessionRecord(state.pendingQuestions, retainedSessionIds),
    pendingSecrets: pruneSessionRecord(state.pendingSecrets, retainedSessionIds),
  };
}

function replaceTranscript<S extends TranscriptMemoryState>(
  state: S,
  appSessionId: string,
  transcript: TranscriptEvent[],
  estimatedCost: number,
  mutation: TranscriptMutationChange,
): S {
  const previous = state.transcripts[appSessionId] ?? [];
  const normalized = normalizeTranscriptUpdate(previous, transcript, mutation);
  return {
    ...state,
    transcripts: { ...state.transcripts, [appSessionId]: normalized },
    transcriptMutations: {
      ...state.transcriptMutations,
      [appSessionId]: nextTranscriptMutation(state.transcriptMutations[appSessionId], mutation),
    },
    transcriptRetainedCost: {
      ...state.transcriptRetainedCost,
      [appSessionId]: estimatedCost,
    },
  };
}

function resetTranscript(previousLength: number): TranscriptMutationChange {
  return { kind: 'reset', previousLength, firstChangedIndex: 0 };
}

function pruneSessionRecord<T>(
  record: Record<string, T>,
  retainedSessionIds: ReadonlySet<string>,
): Record<string, T> {
  let changed = false;
  const retained: Record<string, T> = {};
  for (const [appSessionId, value] of Object.entries(record)) {
    if (retainedSessionIds.has(appSessionId)) retained[appSessionId] = value;
    else changed = true;
  }
  return changed ? retained : record;
}

function releasePrimaryTranscriptWindow(
  transcript: TranscriptEvent[],
  estimatedCost: number,
  policy: TranscriptWindowPolicy,
): TranscriptWindow {
  const primaryEvents = transcript.filter(isPrimarySessionEvent);
  if (primaryEvents.length === transcript.length) {
    return releaseTranscriptWindow(transcript, estimatedCost, policy);
  }
  if (primaryEvents.length === 0) {
    return { events: transcript, estimatedCost, released: false };
  }

  // Primary history can be rehydrated through session.loadHistory. Child
  // transcripts use separate provider sessions and cannot share that cursor,
  // so never evict them under a primary-session release policy.
  const childEvents = transcript.filter((event) => !isPrimarySessionEvent(event));
  const primaryCost = Math.max(0, estimatedCost - estimateTranscriptCost(childEvents));
  const primaryWindow = releaseTranscriptWindow(primaryEvents, primaryCost, policy);
  if (!primaryWindow.released) {
    return { events: transcript, estimatedCost, released: false };
  }

  const retainedPrimaryIds = new Set(primaryWindow.events.map((event) => event.id));
  const events = transcript.filter(
    (event) => !isPrimarySessionEvent(event) || retainedPrimaryIds.has(event.id),
  );
  return {
    events,
    estimatedCost: estimateTranscriptCost(events),
    released: events.length < transcript.length,
  };
}

function isPrimarySessionEvent(event: TranscriptEvent): boolean {
  return event.role === 'primary' || (event.author === 'user' && event.sourceSessionId === 'user');
}
