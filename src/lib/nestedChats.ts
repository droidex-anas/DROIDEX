import type { SessionSummary } from '@droidex/protocol';
import type { ActivityStatus } from './sidebarActivity';

/** Seats every chat another chat started under it, wherever that one is listed.
    `standsAlone` keeps a chat from the row it would sit under. There is one
    level: what a nested chat started sits beside it. Both lists keep the order
    given. */
export function nestChats(
  sessions: readonly SessionSummary[],
  standsAlone: (chat: SessionSummary, row: SessionSummary) => boolean,
): { rows: SessionSummary[]; nested: ReadonlyMap<string, SessionSummary[]> } {
  const listed = new Map(sessions.map((session) => [session.appSessionId, session]));
  const rowOf = (chat: SessionSummary): SessionSummary => {
    const starter =
      chat.startedBy?.by === 'chat' ? listed.get(chat.startedBy.appSessionId) : undefined;
    const row = starter && rowOf(starter);
    return row && !standsAlone(chat, row) ? row : chat;
  };
  const rows: SessionSummary[] = [];
  const nested = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    const row = rowOf(session);
    if (row === session) {
      rows.push(session);
      continue;
    }
    const chats = nested.get(row.appSessionId);
    if (chats) chats.push(session);
    else nested.set(row.appSessionId, [session]);
  }
  return { rows, nested };
}

// What a folded row says for the chats under it, the most pressing first.
const PRESSING = [
  'approval',
  'input',
  'plan',
  'reply',
  'reports',
  'failed',
  'working',
  'review',
] as const satisfies readonly ActivityStatus[];

export type FoldedStatus = (typeof PRESSING)[number];

export function foldedStatus(statuses: readonly ActivityStatus[]): FoldedStatus | undefined {
  return PRESSING.find((status) => statuses.includes(status));
}
