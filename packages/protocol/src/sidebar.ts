import type { SessionQuestion } from './transcript.js';

export const SIDEBAR_ROW_LIMITS = {
  rows: 5_000,
  title: 200,
  permissionDetail: 2_000,
  questions: 16,
  questionText: 2_000,
  options: 16,
  optionText: 500,
} as const;

// What the sidecar asks the window about the chats in its sidebar: only the
// window knows which chats it shows and how.
export interface SidebarRequest {
  requestId: string;
  expiresAt: number;
  query: { kind: 'rows'; appSessionIds?: string[] };
}

export interface SidebarResult {
  requestId: string;
  kind: 'rows';
  rows: SidebarRow[];
  workspaceFolders: string[];
  // Asked-for chats the window knows but does not show: archived, deleted or
  // never listed. A chat it has not loaded is in neither list.
  hidden?: string[];
}

// A chat as the sidebar shows it, with text cut to the sidebar's row limits.
export interface SidebarRow {
  appSessionId: string;
  title: string;
  status: SessionActivityStatus;
  // The words the sidebar shows for the status.
  label: string;
  unread: boolean;
  onScreen?: true;
  pinned?: true;
  settledAt?: number;
  // Every pull request linked to the chat is merged or closed.
  prDone?: true;
  permission?: { title: string; detail: string };
  question?: { requestId: string; questions: SessionQuestion['questions'] };
}

export const SESSION_ACTIVITY_STATUSES = [
  'working',
  'approval',
  'input',
  'plan',
  'reports',
  'failed',
  'interrupted',
  'reply',
  'review',
  'ship',
  'ready',
  'settled',
] as const;

export type SessionActivityStatus = (typeof SESSION_ACTIVITY_STATUSES)[number];
