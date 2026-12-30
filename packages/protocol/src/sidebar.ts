import type { QuestionAnswer, SessionQuestion } from './transcript.js';

// How the user organizes a chat: a name of their own, a pin, its place under
// another chat, archived or deleted. The sidecar keeps it, so session tools read it with no window open;
// a window shows it and sends the user's changes.
export interface ChatOrganization {
  displayTitle?: string;
  pinnedAt?: number;
  archivedAt?: number;
  deletedAt?: number;
  /** The chat the user nested it under, or null for the main list. Unset leaves it under its starter. */
  nestedUnder?: string | null;
}

export type ChatOrganizationMap = Record<string, ChatOrganization>;

export type ChatOrganizationChange =
  | { kind: 'rename'; title: string }
  | { kind: 'nest'; under: string | null }
  | { kind: 'pin' | 'unpin' | 'archive' | 'restore' | 'delete' };

export const MAX_CHAT_TITLE_LENGTH = 200;

/**
 * An approval or question a chat started by another chat waits on. Its
 * starter's Needs You list shows it; only the user settles it, and the answer
 * goes to the asking chat.
 */
export interface NeedsYouItem {
  id: number;
  parentAppSessionId: string;
  sourceAppSessionId: string;
  createdAt: number;
  /**
   * The asking turn still waits on it. After a restart it no longer does, and
   * the user's answer reaches the asking chat as a message instead.
   */
  live: boolean;
  ask: NeedsYouAsk;
}

export type NeedsYouAsk =
  | {
      kind: 'approval';
      title: string;
      detail: string;
      /** The change an edit or patch asks to make, as its own chat shows it. */
      diff?: string;
    }
  | { kind: 'question'; questions: SessionQuestion['questions'] };

/** Dismissed lets go of a question asked before a restart without answering it. */
export type NeedsYouAnswer =
  | { decision: 'approve' | 'deny' }
  | { answers: QuestionAnswer[] }
  | { dismissed: true };

export const SESSION_ACTIVITY_STATUSES = [
  'working',
  'approval',
  'input',
  'reports',
  'failed',
  'interrupted',
  'review',
  'ready',
  'settled',
] as const;

export type SessionActivityStatus = (typeof SESSION_ACTIVITY_STATUSES)[number];
