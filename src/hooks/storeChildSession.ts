import type { ChildSessionSummary, ContextStatsSnapshot, TranscriptEvent } from '@droidex/protocol';
import type { SessionTurnHistory } from '../lib/transcriptTurnOutline';
import { releaseSessionChildTranscriptWindow } from '../lib/transcriptStoreMemory';
import type { TranscriptMutation } from '../lib/transcriptMutation';
import { INACTIVE_TRANSCRIPT_POLICY, type TranscriptWindowPolicy } from '../lib/transcriptWindow';
import type { UtilityPanelState } from '../lib/utilityPanel';
import { lookupChild, lookupRecord } from './storeLookup';

export type ChildSessionInfo = ChildSessionSummary;

export interface ChildRuntimeState {
  available: boolean;
  runtimeGeneration: number;
}

export type SessionRestoreStatus = 'loading' | 'paged' | 'loaded' | 'failed';

export interface SessionRestore {
  status: SessionRestoreStatus;
  loadedCount: number;
  hasMore: boolean;
  error?: string;
}

export interface ChildHistoryState extends SessionRestore {
  isLoaded: boolean;
  isLoadingOlder: boolean;
  olderCursor?: string;
}

export type ChildSessionAction =
  | {
      type: 'CHILD_ERROR';
      parentAppSessionId: string;
      childSessionId: string;
      requestId: string | null;
      operation: 'open' | 'loadHistory' | 'send' | 'interrupt' | 'settings';
      message: string;
    }
  | { type: 'CHILD_HISTORY_LOADING'; parentAppSessionId: string; childSessionId: string }
  | { type: 'CHILD_HISTORY_LOADING_OLDER'; parentAppSessionId: string; childSessionId: string };

type ChildSessionActionOf<T extends ChildSessionAction['type']> = Extract<
  ChildSessionAction,
  { type: T }
>;

export interface ChildSessionStore {
  childRuntime: Record<string, Record<string, ChildRuntimeState>>;
  childHistory: Record<string, Record<string, ChildHistoryState>>;
  childSessions: Record<string, Record<string, ChildSessionInfo>>;
  // Chats with at least one agent working right now. Its own map so the sidebar
  // can read a chat's agent state without selecting the child sessions
  // themselves, whose entries are replaced on every activity preview and token
  // tick; only a crossing into or out of `running` rewrites this one.
  agentsWorkingByParent: Partial<Record<string, true>>;
  activeAppSessionId: string | null;
  utilityPanels: Record<string, UtilityPanelState>;
  contextStats: {
    primary: Record<string, ContextStatsSnapshot>;
    child: Record<string, Record<string, ContextStatsSnapshot>>;
  };
  transcripts: Record<string, TranscriptEvent[]>;
  transcriptMutations: Record<string, TranscriptMutation>;
  transcriptRetainedCost: Record<string, number>;
  historyLoaded: Record<string, boolean>;
  historyCursor: Record<string, string | undefined>;
  historyLoadingOlder: Record<string, boolean>;
  historyTurnOutline?: Partial<Record<string, SessionTurnHistory>>;
  sessionRestore: Partial<Record<string, SessionRestore>>;
}

export function withChildHistory<S extends ChildSessionStore>(
  state: S,
  parentAppSessionId: string,
  childSessionId: string,
  history: ChildHistoryState,
): S {
  return {
    ...state,
    childHistory: {
      ...state.childHistory,
      [parentAppSessionId]: {
        ...state.childHistory[parentAppSessionId],
        [childSessionId]: history,
      },
    },
  };
}

function isChildLiveRunning(
  state: ChildSessionStore,
  parentAppSessionId: string,
  childSessionId: string,
): boolean {
  const child = lookupChild(state.childSessions, parentAppSessionId, childSessionId);
  const runtime = lookupChild(state.childRuntime, parentAppSessionId, childSessionId);
  return child?.status === 'running' && runtime?.available === true;
}

function isReadingChildInPane(
  state: ChildSessionStore,
  parentAppSessionId: string,
  childSessionId: string,
): boolean {
  if (state.activeAppSessionId !== parentAppSessionId) return false;
  const panel = lookupRecord(state.utilityPanels, parentAppSessionId);
  if (!panel?.open) return false;
  return panel.tabs.some(
    (tab) =>
      tab.id === panel.activeTabId && tab.tool === 'agents' && tab.agentId === childSessionId,
  );
}

export function releaseInactiveChildTranscript<S extends ChildSessionStore>(
  state: S,
  parentAppSessionId: string,
  childSessionId: string,
  policy: TranscriptWindowPolicy = INACTIVE_TRANSCRIPT_POLICY,
): S {
  if (isReadingChildInPane(state, parentAppSessionId, childSessionId)) return state;
  const history = lookupChild(state.childHistory, parentAppSessionId, childSessionId);
  if (history && (!history.isLoaded || history.isLoadingOlder)) return state;
  if (isChildLiveRunning(state, parentAppSessionId, childSessionId)) return state;
  return releaseSessionChildTranscriptWindow(state, parentAppSessionId, childSessionId, policy);
}

export function reduceChildSession<S extends ChildSessionStore>(
  state: S,
  action: ChildSessionAction,
): S {
  switch (action.type) {
    case 'CHILD_ERROR':
      return reduceChildError(state, action);
    case 'CHILD_HISTORY_LOADING':
      return reduceChildHistoryLoading(state, action);
    case 'CHILD_HISTORY_LOADING_OLDER':
      return reduceChildHistoryLoadingOlder(state, action);
  }
}

export function withFailedChildHistory<S extends ChildSessionStore>(
  state: S,
  parentAppSessionId: string,
  childSessionId: string,
  message: string,
): S {
  const previous = lookupChild(state.childHistory, parentAppSessionId, childSessionId);
  return withChildHistory(state, parentAppSessionId, childSessionId, {
    status: 'failed',
    loadedCount: previous?.loadedCount ?? 0,
    hasMore: previous?.hasMore ?? false,
    error: message,
    isLoaded: previous?.isLoaded ?? false,
    isLoadingOlder: false,
    olderCursor: previous?.olderCursor,
  });
}

function reduceChildError<S extends ChildSessionStore>(
  state: S,
  action: ChildSessionActionOf<'CHILD_ERROR'>,
): S {
  if (action.operation !== 'loadHistory') return state;
  return withFailedChildHistory(
    state,
    action.parentAppSessionId,
    action.childSessionId,
    action.message,
  );
}

function reduceChildHistoryLoading<S extends ChildSessionStore>(
  state: S,
  action: ChildSessionActionOf<'CHILD_HISTORY_LOADING'>,
): S {
  const previous = lookupChild(
    state.childHistory,
    action.parentAppSessionId,
    action.childSessionId,
  );
  return withChildHistory(state, action.parentAppSessionId, action.childSessionId, {
    status: 'loading',
    loadedCount: previous?.loadedCount ?? 0,
    hasMore: previous?.hasMore ?? false,
    isLoaded: false,
    isLoadingOlder: false,
    olderCursor: undefined,
  });
}

function reduceChildHistoryLoadingOlder<S extends ChildSessionStore>(
  state: S,
  action: ChildSessionActionOf<'CHILD_HISTORY_LOADING_OLDER'>,
): S {
  const previous = lookupChild(
    state.childHistory,
    action.parentAppSessionId,
    action.childSessionId,
  );
  if (!previous || previous.isLoadingOlder) return state;
  return withChildHistory(state, action.parentAppSessionId, action.childSessionId, {
    ...previous,
    isLoadingOlder: true,
  });
}
