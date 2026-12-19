// How the user organizes a chat: a name of their own, a pin, archived or
// deleted. The sidecar keeps it, so session tools read it with no window open;
// a window shows it and sends the user's changes.
export interface ChatOrganization {
  displayTitle?: string;
  pinnedAt?: number;
  archivedAt?: number;
  deletedAt?: number;
}

export type ChatOrganizationMap = Record<string, ChatOrganization>;

export type ChatOrganizationChange =
  | { kind: 'rename'; title: string }
  | { kind: 'pin' | 'unpin' | 'archive' | 'restore' | 'delete' };

export const MAX_CHAT_TITLE_LENGTH = 200;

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
