import type { BotActivityDetail, BotHomeMessage, TranscriptEvent } from '@droidex/protocol';
import { reconcilePrependedTranscript } from '../../lib/transcriptHistory';
import { ingestTranscriptEvents } from '../../lib/transcriptIngestion';

/** A chat Bot runs, as its transcript was read and has grown since, the newest row last. */
export interface BotChat {
  rows: TranscriptEvent[];
  loaded: boolean;
  /** Set while older rows remain to be read. */
  nextCursor?: string;
}

export type BotChatPage = Omit<BotChat, 'loaded'>;

export const UNREAD_CHAT: BotChat = { rows: [], loaded: false };

export function appendRow(rows: TranscriptEvent[], row: TranscriptEvent): TranscriptEvent[] {
  return ingestTranscriptEvents(rows, 0, [row]).events;
}

/** Puts an older page before what is shown, unless it no longer continues it. */
export function prependChatPage(chat: BotChat, page: BotChatPage, before: string): BotChat {
  if (chat.nextCursor !== before) return chat;
  return { ...page, rows: reconcilePrependedTranscript(chat.rows, page.rows), loaded: true };
}

/** What Home did in the turn under way, from the newest page of its chat. */
export function turnUnderWay(page: TranscriptEvent[]): TranscriptEvent[] {
  return page.slice(page.findLastIndex(({ author }) => author === 'user') + 1);
}

/**
 * What Home still does after a message of its own is finished, which the
 * conversation shows from then on. Rows seen from the middle of a message hold
 * only its end.
 */
export function rowsAfter(rows: TranscriptEvent[], message: BotHomeMessage): TranscriptEvent[] {
  if (message.kind !== 'bot') return rows;
  const index = rows.findIndex(({ kind, text, ts }) => {
    const said = kind === 'text' && ts <= message.at ? text?.trim() : undefined;
    return said && message.text.endsWith(said);
  });
  return index === -1 ? rows : rows.slice(index + 1);
}

/** Shows a child as running or idle as its turns begin and end, between reads of its detail. */
export function applyChildTurn(
  details: Readonly<Record<string, BotActivityDetail>>,
  chat: string,
  streaming: boolean,
): Readonly<Record<string, BotActivityDetail>> {
  const [from, to] = streaming ? (['idle', 'running'] as const) : (['running', 'idle'] as const);
  const changed = Object.values(details).find(({ children }) =>
    children.some((child) => child.chat === chat && child.state === from),
  );
  if (!changed) return details;
  const children = changed.children.map((child) =>
    child.chat === chat ? { ...child, state: to } : child,
  );
  return { ...details, [changed.commitmentId]: { ...changed, children } };
}
