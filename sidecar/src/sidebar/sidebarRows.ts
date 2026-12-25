import {
  MAX_CHAT_TITLE_LENGTH,
  type ChatOrganization,
  type PermissionRequest,
  type SessionActivityStatus,
  type SessionQuestion,
  type SessionSummary,
} from '@droidex/protocol';
import { isHidden } from './chatOrganization.js';

/** What the sidecar knows about its chats, all of it without a window. */
export interface SidebarRowsHost {
  /** Every chat DROIDEX ran, most recently active first. */
  listChats(): SessionSummary[];
  /** The folders open in the window's sidebar, kept for when it is closed. */
  workspaces(): string[];
  summary(appSessionId: string): SessionSummary | undefined;
  organization(appSessionId: string): ChatOrganization | undefined;
  generation(appSessionId: string): object | undefined;
  onScreen(appSessionId: string): boolean;
  pendingApproval(appSessionId: string): PermissionRequest | undefined;
  pendingQuestion(appSessionId: string): SessionQuestion | undefined;
  /** Stopped on an approval, a question or a secret only the user can answer. */
  awaitingAnswer(appSessionId: string): boolean;
}

/** A chat as the session tools see it in the sidebar. */
export interface SidebarRow {
  appSessionId: string;
  title: string;
  status: SessionActivityStatus;
  label: string;
  onScreen?: true;
  pinned?: true;
  archived?: true;
  permission?: { title: string; detail: string };
  question?: { requestId: string; questions: SessionQuestion['questions'] };
}

// The statuses the sidecar works out itself. Unread, settled and the other
// view-only marks are the window's, so a chat without a stronger status is Recent.
const LABELS: Partial<Record<SessionActivityStatus, string>> = {
  working: 'Working',
  approval: 'Needs approval',
  input: 'Needs input',
  plan: 'Plan waiting',
  reports: 'Reports waiting',
  failed: 'Failed',
  interrupted: 'Interrupted',
  ready: 'Recent',
};

const PERMISSION_DETAIL_CHARS = 2_000;

/**
 * The chats the sidebar shows, or those of `appSessionIds` it shows, and those
 * of `appSessionIds` it knows but hides (archived, deleted or never listed).
 * `withArchived` counts the archived ones as shown.
 */
export function sidebarRows(host: SidebarRowsHost, appSessionIds?: string[], withArchived = false) {
  const rows: SidebarRow[] = [];
  const hidden: string[] = [];
  const wanted = appSessionIds && new Set(appSessionIds);
  const chats = host.listChats().filter((chat) => !wanted || wanted.has(chat.appSessionId));
  for (const chat of chats) {
    const organization = host.organization(chat.appSessionId);
    const isShown = withArchived ? organization?.deletedAt === undefined : !isHidden(organization);
    if (isListed(chat) && isShown) rows.push(row(host, chat, organization));
    else if (appSessionIds) hidden.push(chat.appSessionId);
  }
  return { rows, hidden };
}

/** The sidebar's folders and those its chats work in, as choices for session_start. */
export function workspaceFolders(host: SidebarRowsHost, rows: SidebarRow[]): string[] {
  const folders = rows.map((row) => host.summary(row.appSessionId)?.cwd.trim() ?? '');
  return [...new Set([...host.workspaces(), ...folders].filter(Boolean))];
}

// Side chats and Project chats live inside another view, not in the sidebar.
function isListed(chat: SessionSummary): boolean {
  return chat.lineage?.kind !== 'side' && !chat.projectTools && !chat.projectThread;
}

function row(
  host: SidebarRowsHost,
  chat: SessionSummary,
  organization: ChatOrganization | undefined,
): SidebarRow {
  const id = chat.appSessionId;
  const status = chatStatus(host, chat);
  const result: SidebarRow = {
    appSessionId: id,
    title: (organization?.displayTitle ?? chat.title).slice(0, MAX_CHAT_TITLE_LENGTH),
    status,
    label: LABELS[status] ?? 'Recent',
  };
  if (host.onScreen(id)) result.onScreen = true;
  if (organization?.pinnedAt !== undefined) result.pinned = true;
  if (organization?.archivedAt !== undefined) result.archived = true;
  const permission = host.pendingApproval(id);
  if (permission)
    result.permission = {
      title: permission.title,
      detail: permission.detail.slice(0, PERMISSION_DETAIL_CHARS),
    };
  const question = host.pendingQuestion(id);
  if (question) result.question = { requestId: question.requestId, questions: question.questions };
  return result;
}

// The first rule that matches wins: whatever waits on the user beats a live
// turn, and a live turn beats how the last one ended.
function chatStatus(host: SidebarRowsHost, chat: SessionSummary): SessionActivityStatus {
  const id = chat.appSessionId;
  if (host.pendingApproval(id)) return 'approval';
  if (host.awaitingAnswer(id)) return 'input';
  if (chat.streaming && host.generation(id)) return 'working';
  if (chat.phase === 'awaiting_plan_approval' || chat.phase === 'awaiting_run_start') return 'plan';
  if (chat.reportsHeld) return 'reports';
  if (chat.phase === 'failed') return 'failed';
  if (chat.interruptReason) return 'interrupted';
  return 'ready';
}
