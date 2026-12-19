import type { TranscriptEvent } from '@droidex/protocol';
import type { AppState } from '../../hooks/useStore';

/** What a Project feed knows about one chat's history. */
export interface ChatHistory {
  /** The chat's first page of history has arrived. */
  loaded: boolean;
  olderCursor: string | undefined;
  /** The chat opened while the feed showed it, so it has no history from before. */
  opened?: boolean;
}

/* Whether a chat's history is loaded back to its first message. A chat whose
   first page has not arrived yet, or failed, has no cursor either, but is not
   read to its start unless the feed saw it open. */
export function readToStart(chat: ChatHistory): boolean {
  return (chat.loaded || chat.opened === true) && chat.olderCursor === undefined;
}

/** The oldest chat a Project feed shows: each earlier one joins once the one after it is read to its start. */
export function firstShownChat(chats: readonly ChatHistory[]): number {
  let first = chats.length - 1;
  while (first > 0 && readToStart(chats[first])) first -= 1;
  return Math.max(first, 0);
}

/** The transcripts of the chats a Project feed shows now, by chat, oldest first. */
export function shownTranscripts(
  state: Pick<AppState, 'transcripts' | 'historyLoaded' | 'historyCursor'>,
  chats: readonly { appSessionId: string; opened?: boolean }[],
): Record<string, readonly TranscriptEvent[] | undefined> {
  const transcripts: Partial<AppState['transcripts']> = state.transcripts;
  const loaded: Partial<AppState['historyLoaded']> = state.historyLoaded;
  const cursors: Partial<AppState['historyCursor']> = state.historyCursor;
  const first = firstShownChat(
    chats.map(({ appSessionId: id, opened }) => ({
      loaded: loaded[id] ?? false,
      olderCursor: cursors[id],
      opened,
    })),
  );
  return Object.fromEntries(
    chats.slice(first).map(({ appSessionId: id }) => [id, transcripts[id]]),
  );
}
