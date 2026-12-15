import type { SessionSummary } from '@droidex/protocol';
import { showChat, showNewChat } from '../features/tabs/tabNavigation';
import { chatsOnScreen, isChatInView, newDraft, withoutChats } from '../features/tabs/tabStrip';
import { withoutVoiceSession } from '../features/voice/voiceSessions';
import { isChatHidden } from '../lib/chatMetadata';
import { isRemoteClient } from '../lib/desktop';
import { localSessionsAwaitingCatalog, sessionIsLive, sessionIsUnread } from '../lib/sessions';
import {
  enforceInactiveTranscriptCache,
  withInactiveTranscriptVisit,
} from '../lib/inactiveTranscriptCache';
import { withoutKey } from '../lib/records';
import { pruneRemovedSessionState } from '../lib/transcriptStoreMemory';
import { invalidateSelectedChildOpening, releaseInactiveSelectedChild } from './storeChildSession';
import { closeLiveChat, withTilesSeen } from './storeSessionNavigation';
import { reduceSessionCreated, reduceSessionForked } from './storeSessionArrivals';
import { withoutChatComposerDrafts } from './storeComposerDrafts';
import type { Action, AppState, UnreadMark } from './useStore';

export type SessionsAction = Extract<
  Action,
  {
    type:
      | 'SESSION_CREATED'
      | 'SESSION_FORKED'
      | 'SESSION_UPDATED'
      | 'SESSION_CLOSED'
      | 'SESSION_LIST'
      | 'SET_ACTIVE_SESSION'
      | 'START_CHAT'
      | 'SET_DRAFT_WORKSPACE';
  }
>;

function withMonotonicCompactions(
  previous: SessionSummary | undefined,
  incoming: SessionSummary,
): SessionSummary {
  // Compaction generations are monotonic. A delayed resume summary must not
  // put a restored session back on generation zero after history already
  // proved that compactions occurred.
  return previous && (previous.autoCompactions ?? 0) > (incoming.autoCompactions ?? 0)
    ? {
        ...incoming,
        autoCompactions: previous.autoCompactions,
        contextTokens: previous.contextTokens,
        contextRemainingTokens: previous.contextRemainingTokens,
        contextAccuracy: previous.contextAccuracy,
        contextUpdatedAt: previous.contextUpdatedAt,
      }
    : incoming;
}

function updatedContextStats(
  state: AppState,
  previous: SessionSummary | undefined,
  m: SessionSummary,
): AppState['contextStats'] {
  const previousCompactions =
    (previous?.compactedFromProviderSessionIds?.length ?? 0) + (previous?.autoCompactions ?? 0);
  const nextCompactions =
    (m.compactedFromProviderSessionIds?.length ?? 0) + (m.autoCompactions ?? 0);
  return nextCompactions > previousCompactions
    ? {
        ...state.contextStats,
        primary: Object.fromEntries(
          Object.entries(state.contextStats.primary).filter(
            ([appSessionId]) => appSessionId !== m.appSessionId,
          ),
        ),
      }
    : state.contextStats;
}

function reduceSessionUpdated(
  state: AppState,
  action: Extract<SessionsAction, { type: 'SESSION_UPDATED' }>,
): AppState {
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  const previous = sessionsById[action.session.appSessionId];
  const incoming = action.session;
  const m = withMonotonicCompactions(previous, incoming);
  const contextStats = updatedContextStats(state, previous, m);
  const inView = isChatInView(state, m.appSessionId);
  // The active chat is never unread; a tile beside it is read as it changes.
  const seenInTile =
    inView &&
    m.appSessionId !== state.activeAppSessionId &&
    m.updatedAt > (state.sessionLastSeen[m.appSessionId] ?? 0);
  const next = {
    ...state,
    sessions: { ...state.sessions, [m.appSessionId]: m },
    contextStats,
    sessionLastSeen: seenInTile
      ? { ...state.sessionLastSeen, [m.appSessionId]: m.updatedAt }
      : state.sessionLastSeen,
  };
  if (
    !previous ||
    !sessionIsLive(previous) ||
    sessionIsLive(m) ||
    m.updatedAt <= previous.updatedAt ||
    inView ||
    state.transcriptViewportPinned[m.appSessionId] === false
  )
    return next;
  return enforceInactiveTranscriptCache(next, (appSessionId) => isChatInView(next, appSessionId));
}

function reduceSessionClosed(
  state: AppState,
  action: Extract<SessionsAction, { type: 'SESSION_CLOSED' }>,
): AppState {
  const childAccess = withoutKey(state.childAccess, action.appSessionId);
  const childRuntime = withoutKey(state.childRuntime, action.appSessionId);
  const childContext = withoutKey(state.contextStats.child, action.appSessionId);
  return {
    ...state,
    childAccess,
    childRuntime,
    pendingPermissions: Object.fromEntries(
      Object.entries(state.pendingPermissions).filter(([id]) => id !== action.appSessionId),
    ),
    pendingQuestions: Object.fromEntries(
      Object.entries(state.pendingQuestions).filter(([id]) => id !== action.appSessionId),
    ),
    pendingSecrets: Object.fromEntries(
      Object.entries(state.pendingSecrets).filter(([id]) => id !== action.appSessionId),
    ),
    contextStats: { ...state.contextStats, child: childContext },
    pendingAutonomy: Object.fromEntries(
      Object.entries(state.pendingAutonomy).filter(([id]) => id !== action.appSessionId),
    ),
    pendingModelUpdates: Object.fromEntries(
      Object.entries(state.pendingModelUpdates).filter(([id]) => id !== action.appSessionId),
    ),
    agentProcesses: Object.fromEntries(
      Object.entries(state.agentProcesses).filter(([id]) => id !== action.appSessionId),
    ),
    voiceSessions: withoutVoiceSession(state.voiceSessions, action.appSessionId),
    selectedChild:
      state.selectedChild?.parentAppSessionId === action.appSessionId ? null : state.selectedChild,
  };
}

function reduceSessionList(
  state: AppState,
  action: Extract<SessionsAction, { type: 'SESSION_LIST' }>,
  reducer: (state: AppState, action: Action) => AppState,
): AppState {
  const incoming = new Set(action.sessions.map((m) => m.appSessionId));
  incoming.forEach((id) => localSessionsAwaitingCatalog.delete(id));
  // A complete catalog is both an ordinary session-list update and the
  // draft-pruning authority. Locally created chats survive catalogs that raced their create.
  const composerDrafts = action.catalogComplete
    ? withoutChatComposerDrafts(
        state.composerDrafts,
        (id) => !incoming.has(id) && !localSessionsAwaitingCatalog.has(id),
      )
    : state.composerDrafts;
  const confirmed = new Set(state.listConfirmedSessionIds);
  const isConfirmedGone = (id: string) => confirmed.has(id) && !incoming.has(id);
  const map: Record<string, SessionSummary> = {};
  for (const [id, summary] of Object.entries(state.sessions)) {
    if (isConfirmedGone(id)) continue;
    map[id] = summary;
  }
  for (const m of action.sessions) {
    map[m.appSessionId] = m;
  }
  const mapById: Partial<AppState['sessions']> = map;
  const order = [
    ...new Set([
      ...action.sessions.map((m) => m.appSessionId),
      ...state.sessionOrder,
      ...Object.keys(state.sessions),
    ]),
  ]
    .filter((id) => mapById[id])
    .sort((a, b) => map[b].updatedAt - map[a].updatedAt);
  const retainedSessionIds = new Set(Object.keys(map));
  const retainedState = pruneRemovedSessionState(state, retainedSessionIds);
  // Seed last-seen for sessions this client has never tracked so existing
  // history is not retroactively marked unread; only activity that arrives
  // after this point (a newer updatedAt) flips a row to unread.
  const seededLastSeen = { ...retainedState.sessionLastSeen };
  const lastSeenById: Partial<AppState['sessionLastSeen']> = seededLastSeen;
  for (const m of action.sessions) {
    if (lastSeenById[m.appSessionId] === undefined) {
      seededLastSeen[m.appSessionId] = m.updatedAt;
    }
  }
  // If the active session was pruned above (a hydrated snapshot row the
  // sidecar no longer reports), clear the dangling id so the UI does not
  // point at a session that no longer exists.
  const activeAppSessionId =
    state.activeAppSessionId !== null && mapById[state.activeAppSessionId] !== undefined
      ? state.activeAppSessionId
      : null;
  // Catalog omission cannot prove a hidden chat will never return.
  // Keep its renderer-only tombstone; prune only orphaned preferences.
  let chatMetadata = state.chatMetadata;
  const orphaned = Object.keys(chatMetadata).filter(
    (id) => isConfirmedGone(id) && !isChatHidden(chatMetadata[id]),
  );
  if (orphaned.length > 0) {
    const drop = new Set(orphaned);
    chatMetadata = Object.fromEntries(Object.entries(chatMetadata).filter(([id]) => !drop.has(id)));
  }
  const listed: AppState = {
    ...retainedState,
    composerDrafts,
    sessions: map,
    sessionOrder: order,
    sessionLastSeen: seededLastSeen,
    chatMetadata,
    listConfirmedSessionIds: action.sessions.map((m) => m.appSessionId),
    earlierSessionsByCwd: action.earlierSessionsByCwd,
    activeAppSessionId,
    // The list covers every folder in the sidebar, so a restored tab whose
    // chat neither it nor the snapshot knows has nothing to show.
    tabStrip: withoutChats(state.tabStrip, (id) => mapById[id] === undefined),
  };
  // A focused tile whose chat is gone closes like any other, so the tile
  // beside it comes forward instead of a second new chat.
  const goneTile =
    state.activeAppSessionId !== null && activeAppSessionId === null
      ? closeLiveChat(state, state.activeAppSessionId)
      : null;
  return goneTile?.type === 'CLOSE_TILE' ? reducer(listed, goneTile) : listed;
}

export function withInactiveTranscriptTileVisits(
  state: AppState,
  previous: AppState,
  enteredView: Pick<AppState, 'mainView' | 'activeAppSessionId' | 'tabStrip'>,
  incomingAppSessionId: string | null,
): AppState {
  let next = state;
  for (const appSessionId of [...chatsOnScreen(previous)].reverse()) {
    next = withInactiveTranscriptVisit(
      next,
      appSessionId,
      incomingAppSessionId,
      isChatInView(enteredView, appSessionId),
    );
  }
  return next;
}

// Opening a chat with unread replies keeps when its reader last saw it, before
// the opening stamps it seen.
function unreadMarkOnOpen(
  state: AppState,
  session: SessionSummary | undefined,
  openedAt: number,
): UnreadMark | null {
  if (!session) return null;
  const lastSeenAt = state.sessionLastSeen[session.appSessionId];
  if (!sessionIsUnread(session, state.activeAppSessionId, lastSeenAt)) return null;
  return { appSessionId: session.appSessionId, lastSeenAt, openedAt };
}

function reduceSetActiveSession(
  state: AppState,
  action: Extract<SessionsAction, { type: 'SET_ACTIVE_SESSION' }>,
): AppState {
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  // Stamp "seen now" on both the session being left (so responses received
  // while it was open count as read) and the one being opened (clears its
  // unread state immediately).
  const now = Date.now();
  const sessionLastSeen = { ...state.sessionLastSeen };
  if (state.activeAppSessionId && sessionsById[state.activeAppSessionId]) {
    sessionLastSeen[state.activeAppSessionId] = now;
  }
  if (action.id) sessionLastSeen[action.id] = now;
  const tabStrip = action.id ? showChat(state, action.id) : showNewChat(state, null);
  let next = invalidateSelectedChildOpening(releaseInactiveSelectedChild(state));
  const enteredView = { mainView: 'session' as const, activeAppSessionId: action.id, tabStrip };
  // Chats left in other tiles stay on screen; the ones the navigation hides
  // keep their recency rather than falling behind unrelated cold sessions.
  next = withInactiveTranscriptTileVisits(next, state, enteredView, action.id);
  const switched = {
    ...next,
    activeAppSessionId: action.id,
    sessionLastSeen,
    // Coming back to the same chat from Projects or Automations is a new
    // visit: what was new last time has been read.
    unreadMark:
      action.id === state.activeAppSessionId && state.mainView === 'session'
        ? state.unreadMark
        : unreadMarkOnOpen(state, action.id ? sessionsById[action.id] : undefined, now),
    draftChat: null,
    draftAutonomy: null,
    draftFastMode: false,
    draftContextWindowTokens: null,
    selectedChild: null,
    // A pending review-focus request belongs to the session that issued
    // it; never let it fire in another session's panel after a switch.
    reviewFocusPath: action.id === state.activeAppSessionId ? state.reviewFocusPath : null,
    reviewFocusChange: action.id === state.activeAppSessionId ? state.reviewFocusChange : null,
    mainView: 'session' as const,
    automationEditorRequest: null,
    tabStrip,
  };
  return withTilesSeen(
    enforceInactiveTranscriptCache(switched, (appSessionId) =>
      isChatInView(switched, appSessionId),
    ),
    now,
  );
}

function reduceSetDraftWorkspace(
  state: AppState,
  action: Extract<SessionsAction, { type: 'SET_DRAFT_WORKSPACE' }>,
): AppState {
  const draft = state.draftChat;
  if (!draft) return state;
  if (
    draft.cwd === action.cwd &&
    draft.executionMode === action.executionMode &&
    draft.branch === action.branch
  )
    return state;
  return {
    ...state,
    draftChat: {
      ...draft,
      cwd: action.cwd,
      executionMode: action.executionMode,
      branch: action.branch,
    },
  };
}

function reduceStartChat(
  state: AppState,
  action: Extract<SessionsAction, { type: 'START_CHAT' }>,
  reducer: (state: AppState, action: Action) => AppState,
): AppState {
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  // Design previews run in the laptop's own window, so a Remote browser
  // starts a chat wherever a design would start.
  if (action.canvas && isRemoteClient()) {
    return reducer(state, { type: 'START_CHAT', ...newDraft(state, 'chat') });
  }
  // Stamp the session being left so model output produced while it was
  // open doesn't surface as an unread badge after starting a new chat.
  const sessionLastSeen = { ...state.sessionLastSeen };
  if (state.activeAppSessionId && sessionsById[state.activeAppSessionId]) {
    sessionLastSeen[state.activeAppSessionId] = Date.now();
  }
  const next = invalidateSelectedChildOpening(state);
  const draftChat = {
    cwd: action.cwd,
    executionMode: action.executionMode,
    branch: action.branch,
    ...(action.project ? { project: action.project } : {}),
    ...(action.canvas ? { canvas: action.canvas } : {}),
  };
  const tabStrip = showNewChat(state, draftChat);
  const enteredView = { mainView: 'session' as const, activeAppSessionId: null, tabStrip };
  const withVisit = withInactiveTranscriptTileVisits(next, state, enteredView, null);
  const started = {
    ...withVisit,
    draftChat,
    draftAutonomy: null,
    draftFastMode: false,
    draftContextWindowTokens: null,
    activeAppSessionId: null,
    missionControlMode: false,
    selectedChild: null,
    // Leaving for a fresh draft orphans any pending review-focus request.
    reviewFocusPath: null,
    reviewFocusChange: null,
    sessionLastSeen,
    unreadMark: null,
    mainView: 'session' as const,
    automationEditorRequest: null,
    tabStrip,
  };
  return enforceInactiveTranscriptCache(started, (appSessionId) =>
    isChatInView(started, appSessionId),
  );
}

export function reduceSessions(
  state: AppState,
  action: Action,
  reducer: (state: AppState, action: Action) => AppState,
): AppState | undefined {
  switch (action.type) {
    case 'SESSION_CREATED':
      return reduceSessionCreated(state, action);
    case 'SESSION_FORKED':
      return reduceSessionForked(state, action, reducer);
    case 'SESSION_UPDATED':
      return reduceSessionUpdated(state, action);
    case 'SESSION_CLOSED':
      return reduceSessionClosed(state, action);
    case 'SESSION_LIST':
      return reduceSessionList(state, action, reducer);
    case 'SET_ACTIVE_SESSION':
      return reduceSetActiveSession(state, action);
    case 'START_CHAT':
      return reduceStartChat(state, action, reducer);
    case 'SET_DRAFT_WORKSPACE':
      return reduceSetDraftWorkspace(state, action);
    default:
      return undefined;
  }
}
