import type { SessionSummary } from './sessions.js';
import type { ChatOrganization } from './sidebar.js';

type NestableChat = Pick<SessionSummary, 'appSessionId' | 'startedBy' | 'cwd'>;

/** What places a chat besides who started it. */
export interface ChatPlaces<Chat> {
  organization: (appSessionId: string) => ChatOrganization | undefined;
  isFolderOpen: (chat: Chat) => boolean;
  /** Keeps a chat from the row it would sit under. */
  standsAlone?: (chat: Chat, row: Chat) => boolean;
}

export function chatStarter(chat: Pick<NestableChat, 'startedBy'> | undefined): string | undefined {
  return chat?.startedBy?.by === 'chat' ? chat.startedBy.appSessionId : undefined;
}

type ParentOf = (appSessionId: string) => string | null | undefined;

function leadsTo(from: string, to: string, parentOf: ParentOf): boolean {
  const passed = new Set<string>();
  let at: string | null | undefined = from;
  while (at && !passed.has(at)) {
    if (at === to) return true;
    passed.add(at);
    at = parentOf(at);
  }
  return false;
}

/** Whether nesting a chat under `under` would put it under itself. */
export function nestingLoops(
  appSessionId: string,
  under: string,
  organization: (appSessionId: string) => ChatOrganization | undefined,
  starterOf: (appSessionId: string) => string | undefined,
): boolean {
  return leadsTo(under, appSessionId, (id) => {
    const chosen = organization(id)?.nestedUnder;
    return chosen === undefined ? starterOf(id) : chosen;
  });
}

/** Whether a chat can have a row of its own: one whose folder is not open has none, unless pinned. */
export function canStandAlone<Chat extends NestableChat>(
  chat: Chat,
  { organization, isFolderOpen }: ChatPlaces<Chat>,
): boolean {
  return !chat.cwd || organization(chat.appSessionId)?.pinnedAt !== undefined || isFolderOpen(chat);
}

/**
 * Seats every chat under the one the user nested it under, or else the one that
 * started it, wherever that is listed. The sidebar draws by this and the session
 * tools report it. There is one level: what sits under a nested chat sits beside
 * it. Both lists keep the order given. Chats that lead back to themselves are
 * ordinary rows.
 */
export function nestChats<Chat extends NestableChat>(
  chats: readonly Chat[],
  places: ChatPlaces<Chat>,
): { rows: Chat[]; nested: ReadonlyMap<string, Chat[]> } {
  const listed = new Map(chats.map((chat) => [chat.appSessionId, chat]));
  const parentOf = (id: string): string | undefined => {
    const chat = listed.get(id);
    if (!chat) return undefined;
    const chosen = places.organization(id)?.nestedUnder;
    // The starter's row takes back a chat moved out of it that would have none.
    if (chosen === null && canStandAlone(chat, places)) return undefined;
    return [chosen, chatStarter(chat)].find((parent) => parent && listed.has(parent)) ?? undefined;
  };
  const rowOf = (chat: Chat): Chat => {
    const id = chat.appSessionId;
    const parentId = parentOf(id);
    const parent = parentId === undefined ? undefined : listed.get(parentId);
    if (!parent || leadsTo(parent.appSessionId, id, parentOf)) return chat;
    const row = rowOf(parent);
    const isAlone =
      places.organization(id)?.pinnedAt !== undefined ||
      !canStandAlone(row, places) ||
      places.standsAlone?.(chat, row);
    return isAlone ? chat : row;
  };
  const rows: Chat[] = [];
  const nested = new Map<string, Chat[]>();
  for (const chat of chats) {
    const row = rowOf(chat);
    if (row === chat) {
      rows.push(chat);
      continue;
    }
    const under = nested.get(row.appSessionId);
    if (under) under.push(chat);
    else nested.set(row.appSessionId, [chat]);
  }
  return { rows, nested };
}
