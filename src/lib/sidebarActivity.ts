import type { AppState } from '../hooks/useStore';
import type { SessionSummary, SessionActivityStatus } from '@droidex/protocol';

import {
  chatDisplayTitle,
  isChatHidden,
  linkedPrsDone,
  type ChatMetadataMap,
} from './chatMetadata';
import { sessionAttention, type SessionAttentionKind } from './sessionAttention';
import { prNewsAt } from './prWatches';
import { sessionIsLive, sessionIsUnread } from './sessions';

// Reply and ship read the chat's transcript and worktree, which only this
// window looks at, so the sidecar's statuses leave them out.
export type ActivityStatus = SessionActivityStatus | 'plan' | 'reply' | 'ship';

export const ACTIVITY_LABELS: Record<ActivityStatus, string> = {
  working: 'Working',
  approval: 'Needs approval',
  input: 'Needs input',
  plan: 'Plan waiting',
  reports: 'Reports waiting',
  failed: 'Failed',
  interrupted: 'Interrupted',
  reply: 'Awaiting your reply',
  review: 'Ready to review',
  ship: 'Uncommitted changes',
  ready: 'Recent',
  settled: 'Settled',
};

export interface ActivitySignals {
  attention: SessionAttentionKind | null;
  // The approval it waits on is a plan to review.
  planReview?: boolean;
  unread: boolean;
  settledAt?: number;
  // The model's last turn ended on a question to the user.
  awaitingReply?: boolean;
  // This chat owns a worktree with uncommitted changes.
  uncommitted?: boolean;
  // Every linked pull request is merged or closed.
  prDone?: boolean;
  // The user reopened the chat after its pull requests closed.
  reopened?: boolean;
}

/** The signals behind a chat's sidebar status that the store and the saved
    settle markers hold. The Activity view adds awaitingReply and uncommitted,
    which only it works out while it is on screen. */
export function chatActivitySignals(
  session: SessionSummary,
  state: Pick<
    AppState,
    | 'pendingPermissions'
    | 'pendingQuestions'
    | 'pendingSecrets'
    | 'activeAppSessionId'
    | 'sessionLastSeen'
    | 'chatMetadata'
    | 'prWatches'
  >,
  preferences: Pick<SidebarActivityPreferences, 'settled' | 'reopened'>,
): ActivitySignals {
  const id = session.appSessionId;
  const metadata: Partial<ChatMetadataMap> = state.chatMetadata;
  const permissionKind = state.pendingPermissions[id]?.[0]?.kind;
  return {
    attention: sessionAttention(
      id,
      state.pendingPermissions,
      state.pendingQuestions,
      state.pendingSecrets,
      sessionIsLive(session),
    ),
    planReview: permissionKind === 'spec',
    unread: sessionIsUnread(
      session,
      state.activeAppSessionId,
      state.sessionLastSeen[id],
      prNewsAt(state.prWatches, id),
    ),
    settledAt: preferences.settled[id],
    prDone: linkedPrsDone(metadata[id]),
    reopened: preferences.reopened.includes(id),
  };
}

// Ordered from "blocked on the user" down to "nothing to do": the first rule
// that matches wins, so a live turn beats a stale unread marker and a manual
// settle beats every idle signal.
export function sessionActivityStatus(
  session: SessionSummary,
  signals: ActivitySignals,
): ActivityStatus {
  if (signals.planReview) return 'plan';
  if (signals.attention === 'approval') return 'approval';
  if (signals.attention === 'question') return 'input';
  if (sessionIsLive(session)) return 'working';
  // Reports from the chats it started wait for the user's next message here.
  if (session.reportsHeld) return 'reports';
  if (signals.settledAt !== undefined && session.updatedAt <= signals.settledAt) return 'settled';
  if (session.phase === 'failed') return 'failed';
  if (session.interruptReason) return 'interrupted';
  if (signals.awaitingReply) return 'reply';
  if (signals.unread) return 'review';
  if (signals.prDone && !signals.reopened) return 'settled';
  if (signals.uncommitted) return 'ship';
  return 'ready';
}

export type ActivitySection = 'attention' | 'review' | 'working' | 'ready' | 'settled';

// The Activity view's sections, top to bottom. Recent and settled chats are
// not shown there; the other views can still filter to them.
export const ACTIVITY_SECTIONS: readonly { key: ActivitySection; label: string }[] = [
  { key: 'attention', label: 'Needs you' },
  { key: 'review', label: 'Ready to review' },
  { key: 'working', label: 'Working' },
];

// Only what blocks on the user, a failure, a question to answer, and finished
// work they have not looked at or not committed rise above Working; an
// interruption is recent.
export function activitySection(status: ActivityStatus): ActivitySection {
  switch (status) {
    case 'approval':
    case 'input':
    case 'plan':
    case 'reports':
    case 'failed':
    case 'reply':
      return 'attention';
    case 'review':
    case 'working':
    case 'settled':
      return status;
    case 'ship':
      return 'review';
    case 'interrupted':
    case 'ready':
      return 'ready';
  }
}

const DAY = 86_400_000;

// How long an idle chat stays in the Activity view. Live and blocked chats
// always show; everything else ages out so thousands of old sessions never
// flood the inbox (they remain reachable from the Workspaces view).
export function inActivityScope(
  status: ActivityStatus,
  session: Pick<SessionSummary, 'updatedAt'>,
  now: number,
): boolean {
  const age = now - session.updatedAt;
  switch (status) {
    case 'working':
    case 'approval':
    case 'input':
    case 'plan':
    case 'reports':
      return true;
    case 'failed':
    case 'reply':
      return age <= 30 * DAY;
    case 'ship':
      return age <= 14 * DAY;
    default:
      return age <= 7 * DAY;
  }
}

export interface SidebarActivityPreferences {
  view: 'activity' | 'workspaces' | 'pull-requests';
  settled: Record<string, number>;
  // Chats reopened after every linked PR closed, so PR completion no longer
  // settles them. See pruneReopenedSessions for when the override ends.
  reopened: string[];
  // Chats whose nested chats are unfolded.
  unfolded: string[];
  // Nested chats that v1.8.4 moved to the main list, until the sidecar is told
  // (see lib/legacyTakenOut). Delete this two releases after it ships.
  takenOut: string[];
  order: 'recent' | 'oldest' | 'title';
  // Narrows the Workspace and Pull request views; Activity shows every section.
  filter: 'all' | ActivitySection;
  limit: number;
}

export const DEFAULT_SIDEBAR_PREFERENCES: SidebarActivityPreferences = {
  view: 'workspaces',
  settled: {},
  reopened: [],
  unfolded: [],
  takenOut: [],
  order: 'recent',
  filter: 'all',
  limit: 5,
};

const STORAGE_KEY = 'droid-sidebar-activity';

function isSidebarOrder(value: unknown): value is SidebarActivityPreferences['order'] {
  return value === 'recent' || value === 'oldest' || value === 'title';
}

function isSidebarFilter(value: unknown): value is SidebarActivityPreferences['filter'] {
  return (
    value === 'all' ||
    value === 'attention' ||
    value === 'review' ||
    value === 'working' ||
    value === 'ready' ||
    value === 'settled'
  );
}

// Preferences saved before a list existed have none.
function savedIds(value: object, key: 'reopened' | 'unfolded' | 'takenOut'): string[] {
  const ids: unknown = key in value ? (value as Record<string, unknown>)[key] : [];
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string')) {
    throw new Error(`Invalid ${key} session list.`);
  }
  return ids;
}

export function loadSidebarActivity(storage: Pick<Storage, 'getItem'>): SidebarActivityPreferences {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return { ...DEFAULT_SIDEBAR_PREFERENCES, settled: {} };
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== 'object' ||
    !('view' in value) ||
    (value.view !== 'activity' && value.view !== 'workspaces' && value.view !== 'pull-requests') ||
    !('settled' in value) ||
    !value.settled ||
    typeof value.settled !== 'object' ||
    Array.isArray(value.settled)
  ) {
    throw new Error('Invalid sidebar activity preferences.');
  }
  // The retired "To ship" filter reads as no filter, so it cannot fail the
  // whole load and take the settle markers with it. Delete this two releases
  // after Activity dropped To ship.
  const savedFilter = 'filter' in value ? value.filter : undefined;
  const filter = savedFilter === 'ship' ? 'all' : savedFilter;
  if (
    !('order' in value) ||
    !isSidebarOrder(value.order) ||
    !isSidebarFilter(filter) ||
    !('limit' in value) ||
    typeof value.limit !== 'number' ||
    ![5, 10, 0].includes(value.limit)
  ) {
    throw new Error('Invalid sidebar display preferences.');
  }
  const settled: Record<string, number> = {};
  for (const [id, timestamp] of Object.entries(value.settled)) {
    if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
      throw new Error('Invalid settled session timestamp.');
    }
    settled[id] = timestamp;
  }
  return {
    view: value.view,
    settled: pruneSettledSessions(settled, {}, {}),
    reopened: savedIds(value, 'reopened'),
    unfolded: savedIds(value, 'unfolded'),
    takenOut: savedIds(value, 'takenOut'),
    order: value.order,
    filter,
    limit: value.limit,
  };
}

export function saveSidebarActivity(
  storage: Pick<Storage, 'setItem'>,
  value: SidebarActivityPreferences,
): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(value));
}

export function compareSidebarSessions(
  a: SessionSummary,
  b: SessionSummary,
  order: SidebarActivityPreferences['order'],
  metadata?: ChatMetadataMap,
): number {
  if (order === 'title')
    return (
      chatDisplayTitle(a, metadata?.[a.appSessionId]).localeCompare(
        chatDisplayTitle(b, metadata?.[b.appSessionId]),
      ) || a.appSessionId.localeCompare(b.appSessionId)
    );
  return (
    (order === 'oldest' ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) ||
    a.appSessionId.localeCompare(b.appSessionId)
  );
}

export function canSettleSession(status: ActivityStatus): boolean {
  return !['working', 'approval', 'input', 'plan', 'reports'].includes(status);
}

// Keep unloaded history markers, but discard known hidden or superseded entries.
// Retain the newest 1,000 markers so paging through history cannot grow storage forever.
export function pruneSettledSessions(
  settled: Record<string, number>,
  sessions: Partial<Record<string, SessionSummary>>,
  metadata: ChatMetadataMap,
): Record<string, number> {
  const entries = Object.entries(settled).filter(
    ([id, at]) => !isChatHidden(metadata[id]) && (sessions[id]?.updatedAt ?? at) <= at,
  );
  if (entries.length === Object.keys(settled).length && entries.length <= 1000) return settled;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, 1000));
}

// A reopen only overrides the pull requests that had closed when it was made:
// once a linked PR is open again (or the chat is hidden) the override ends, so
// the next merge settles the chat as usual.
export function pruneReopenedSessions(reopened: string[], metadata: ChatMetadataMap): string[] {
  const kept = reopened.filter((id) => !isChatHidden(metadata[id]) && linkedPrsDone(metadata[id]));
  return kept.length === reopened.length ? reopened : kept;
}
