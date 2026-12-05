import type { SessionSummary } from '@droidex/protocol';
import { releaseInactiveChildTranscript, type ChildSessionStore } from '../hooks/storeChildSession';
import { sessionIsLive } from './sessions';
import {
  releaseSessionTranscriptWindow,
  withTranscriptCostEstimate,
} from './transcriptStoreMemory';
import { estimateTranscriptCost, type TranscriptWindowPolicy } from './transcriptWindow';

const MAX_INACTIVE_TRANSCRIPT_ORDER = 32;

// Warm inactive transcripts are bounded both in count and in aggregate retained
// payload. The budget is large enough for the recent-switch working set to
// survive A→B→C→A navigation, and small enough to stay below emergency memory.
const INACTIVE_TRANSCRIPT_CACHE_MAX_SESSIONS = 8;
const INACTIVE_TRANSCRIPT_CACHE_MAX_EVENTS = 1_600;
export const INACTIVE_TRANSCRIPT_CACHE_MAX_COST = 24 * 1024 * 1024;

// Once the LRU itself evicts a session it is cold again. Keep only its newest
// primary event as a continuity marker; the authoritative history repaints it.
const EVICTED_TRANSCRIPT_POLICY: TranscriptWindowPolicy = {
  highWaterCost: 0,
  highWaterEvents: 0,
  targetCost: 0,
  targetEvents: 0,
  minimumEvents: 1,
  boundaryScanEvents: 0,
};

interface InactiveTranscriptCacheState extends ChildSessionStore {
  sessions: Record<string, SessionSummary>;
  transcriptViewportPinned: Partial<Record<string, boolean>>;
  inactiveTranscriptOrder: string[];
}

export function withInactiveTranscriptVisit<
  S extends Pick<InactiveTranscriptCacheState, 'inactiveTranscriptOrder'>,
>(
  state: S,
  outgoingAppSessionId: string | null,
  incomingAppSessionId: string | null,
  outgoingVisible: boolean,
): S {
  const withoutActive = state.inactiveTranscriptOrder.filter(
    (appSessionId) =>
      appSessionId !== outgoingAppSessionId && appSessionId !== incomingAppSessionId,
  );
  const inactiveTranscriptOrder =
    outgoingAppSessionId !== null &&
    outgoingAppSessionId !== incomingAppSessionId &&
    !outgoingVisible
      ? [outgoingAppSessionId, ...withoutActive]
      : withoutActive;
  if (inactiveTranscriptOrder.length > MAX_INACTIVE_TRANSCRIPT_ORDER) {
    inactiveTranscriptOrder.length = MAX_INACTIVE_TRANSCRIPT_ORDER;
  }
  if (
    inactiveTranscriptOrder.length === state.inactiveTranscriptOrder.length &&
    inactiveTranscriptOrder.every(
      (appSessionId, index) => appSessionId === state.inactiveTranscriptOrder[index],
    )
  ) {
    return state;
  }
  return { ...state, inactiveTranscriptOrder };
}

export function enforceInactiveTranscriptCache<S extends InactiveTranscriptCacheState>(
  state: S,
  isVisible: (appSessionId: string) => boolean,
): S {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const transcripts: Partial<InactiveTranscriptCacheState['transcripts']> = state.transcripts;
  const historyLoaded: Partial<InactiveTranscriptCacheState['historyLoaded']> = state.historyLoaded;
  const sessions: Partial<InactiveTranscriptCacheState['sessions']> = state.sessions;
  const addCandidate = (appSessionId: string) => {
    if (seen.has(appSessionId)) return;
    seen.add(appSessionId);
    const transcript = transcripts[appSessionId];
    if (!transcript || transcript.length === 0) return;
    if (appSessionId === state.activeAppSessionId || isVisible(appSessionId)) return;
    if (state.transcriptViewportPinned[appSessionId] === false) return;
    if (historyLoaded[appSessionId] === false) {
      const childWindows = Object.values(state.childHistory[appSessionId] ?? {});
      if (!childWindows.some((child) => child.isLoaded)) return;
    }
    const session = sessions[appSessionId];
    if (session && sessionIsLive(session)) return;
    candidates.push(appSessionId);
  };
  for (const appSessionId of state.inactiveTranscriptOrder) addCandidate(appSessionId);
  for (const appSessionId of Object.keys(state.transcripts)) addCandidate(appSessionId);
  if (candidates.length === 0) return state;

  let next = state;
  let retainedSessions = 0;
  let retainedEvents = 0;
  let retainedCost = 0;
  for (const appSessionId of candidates) {
    const transcript = next.transcripts[appSessionId] ?? [];
    const estimatedCost =
      next.transcriptRetainedCost[appSessionId] ?? estimateTranscriptCost(transcript);
    const fitsCache =
      retainedSessions < INACTIVE_TRANSCRIPT_CACHE_MAX_SESSIONS &&
      retainedEvents + transcript.length <= INACTIVE_TRANSCRIPT_CACHE_MAX_EVENTS &&
      retainedCost + estimatedCost <= INACTIVE_TRANSCRIPT_CACHE_MAX_COST;
    if (!fitsCache) {
      next = releaseEvictedTranscript(next, appSessionId);
      const remainingTranscript = next.transcripts[appSessionId] ?? [];
      if (remainingTranscript.length > 0) {
        retainedEvents += remainingTranscript.length;
        retainedCost +=
          next.transcriptRetainedCost[appSessionId] ?? estimateTranscriptCost(remainingTranscript);
      }
      continue;
    }
    retainedSessions += 1;
    retainedEvents += transcript.length;
    retainedCost += estimatedCost;
    next = withTranscriptCostEstimate(next, appSessionId, estimatedCost);
  }
  return next;
}

// Primary and child histories have separate cursors, but a cache eviction owns
// the whole cold surface: release every eligible child window through the child
// policy before applying the primary cursor to primary rows only.
function releaseEvictedTranscript<S extends InactiveTranscriptCacheState>(
  state: S,
  appSessionId: string,
): S {
  let next = state;
  const transcript = next.transcripts[appSessionId] ?? [];
  const childSessionIds = new Set(Object.keys(next.childSessions[appSessionId] ?? {}));
  for (const event of transcript) {
    if (event.role !== 'primary') childSessionIds.add(event.sourceSessionId);
  }
  for (const childSessionId of childSessionIds) {
    next = releaseInactiveChildTranscript(
      next,
      appSessionId,
      childSessionId,
      EVICTED_TRANSCRIPT_POLICY,
    );
  }
  const historyLoaded: Partial<InactiveTranscriptCacheState['historyLoaded']> = next.historyLoaded;
  if (historyLoaded[appSessionId] === false) return next;
  return releaseSessionTranscriptWindow(next, appSessionId, EVICTED_TRANSCRIPT_POLICY);
}
