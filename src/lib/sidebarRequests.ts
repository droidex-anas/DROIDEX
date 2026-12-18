import type { AppState } from '../hooks/useStore';
import { SIDEBAR_ROW_LIMITS } from '@droidex/protocol';
import type { SessionSummary, SidebarRequest, SidebarResult, SidebarRow } from '@droidex/protocol';

import { isChatInView } from '../features/tabs/tabStrip';

import { chatDisplayTitle, isChatHidden, isChatPinned, type ChatMetadataMap } from './chatMetadata';

import { isListedChat } from './listedChats';
import {
  ACTIVITY_LABELS,
  chatActivitySignals,
  sessionActivityStatus,
  type SidebarActivityPreferences,
} from './sidebarActivity';
import { sidebarPreferences } from './sidebarPreferences';
import { uniqueRepositoryWorkspaceCwds } from './workspaces';

/* The window's answers to the sidecar's questions about the sidebar. Each
   answer comes from one read of the store and the saved preferences, so it
   works whether or not the Sidebar is mounted, and costs nothing between
   requests. */

const EXPIRY_MARGIN_MS = 1_000;

type SidebarState = Pick<
  AppState,
  | 'sessions'
  | 'sessionOrder'
  | 'workspaceCwds'
  | 'chatMetadata'
  | 'pendingPermissions'
  | 'pendingQuestions'
  | 'pendingSecrets'
  | 'activeAppSessionId'
  | 'mainView'
  | 'projectFeeds'
  | 'sessionLastSeen'
  | 'tabStrip'
>;

/** Null when the request is too close to expiring to answer. */
export function answerSidebarRequest(
  request: SidebarRequest,
  state: SidebarState,
): SidebarResult | null {
  if (Date.now() > request.expiresAt - EXPIRY_MARGIN_MS) return null;
  const { requestId, query } = request;
  return {
    requestId,
    kind: 'rows',
    workspaceFolders: query.appSessionIds
      ? []
      : uniqueRepositoryWorkspaceCwds(state.workspaceCwds).slice(0, SIDEBAR_ROW_LIMITS.rows),
    ...sidebarRows(state, query.appSessionIds),
  };
}

function sidebarRows(state: SidebarState, appSessionIds?: string[]) {
  const preferences = sidebarPreferences();
  const rows: SidebarRow[] = [];
  const hidden: string[] = [];
  for (const id of appSessionIds ? new Set(appSessionIds) : state.sessionOrder) {
    if (rows.length + hidden.length === SIDEBAR_ROW_LIMITS.rows) break;
    const session = sidebarChat(state, id);
    if (session) rows.push(sidebarRow(state, session, preferences));
    else if (appSessionIds && Object.hasOwn(state.sessions, id)) hidden.push(id);
  }
  return { rows, hidden };
}

function sidebarRow(
  state: SidebarState,
  session: SessionSummary,
  preferences: Pick<SidebarActivityPreferences, 'settled' | 'reopened'>,
): SidebarRow {
  const id = session.appSessionId;
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const signals = chatActivitySignals(session, state, preferences);
  const status = sessionActivityStatus(session, signals);
  const row: SidebarRow = {
    appSessionId: id,
    title: chatDisplayTitle(session, metadata[id]).slice(0, SIDEBAR_ROW_LIMITS.title),
    status,
    label: ACTIVITY_LABELS[status],
    unread: signals.unread,
  };
  if (isChatInView(state, id)) row.onScreen = true;
  if (isChatPinned(metadata[id])) row.pinned = true;
  if (signals.settledAt !== undefined) row.settledAt = signals.settledAt;
  if (signals.prDone) row.prDone = true;
  // The requests the window shows first, as the sidebar's own status reads them.
  const permission = Object.hasOwn(state.pendingPermissions, id)
    ? state.pendingPermissions[id]?.[0]
    : undefined;
  if (permission)
    row.permission = {
      title: permission.title.slice(0, SIDEBAR_ROW_LIMITS.title),
      detail: permission.detail.slice(0, SIDEBAR_ROW_LIMITS.permissionDetail),
    };
  const question = Object.hasOwn(state.pendingQuestions, id)
    ? state.pendingQuestions[id]?.[0]
    : undefined;
  if (question)
    row.question = {
      requestId: question.requestId,
      questions: question.questions.slice(0, SIDEBAR_ROW_LIMITS.questions).map((item) => ({
        index: item.index,
        question: item.question.slice(0, SIDEBAR_ROW_LIMITS.questionText),
        options: item.options
          .slice(0, SIDEBAR_ROW_LIMITS.options)
          .map((option) => ({ label: option.label.slice(0, SIDEBAR_ROW_LIMITS.optionText) })),
      })),
    };
  return row;
}

// A chat the sidebar shows: known, listed, and not archived or deleted.
function sidebarChat(state: SidebarState, appSessionId: string): SessionSummary | undefined {
  if (!Object.hasOwn(state.sessions, appSessionId)) return undefined;
  if (!isListedChat(state.sessions[appSessionId])) return undefined;
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  return isChatHidden(metadata[appSessionId]) ? undefined : state.sessions[appSessionId];
}
