import type { TranscriptEvent } from '@droidex/protocol';
import { userPromptDisplay } from '../sessionTranscriptParser.js';
import { isReportEvent } from '../sidebar/transcriptEnding.js';
import { appWrote } from './tasks/readChatTasks.js';
import { mayHoldSecret } from './tasks/taskSignals.js';

/** One prompt and the final reply to it. */
export interface Exchange {
  prompt: string;
  reply: string;
}

/** What a guess is made from. */
export interface Conversation {
  last: Exchange;
  earlier: readonly Exchange[];
  /** What Bot has in hand and finished lately, a line each. */
  work?: readonly string[];
}

/** Enough stored events for a few turns of a chat whose agent uses many tools. */
export const EVENTS_READ = 400;

// What an agent says between tool calls is not its answer.
const withRow = (reply: string, { kind, text = '' }: TranscriptEvent): string => {
  if (kind === 'tool_call') return '';
  return kind === 'text' ? reply + text : reply;
};

/** What the user asked and what came of it, oldest first, without any that may hold a secret. */
export function exchangesIn(events: readonly TranscriptEvent[]): Exchange[] {
  const exchanges: Exchange[] = [];
  for (const event of events) {
    if (event.role !== 'primary' || event.steered || isReportEvent(event)) continue;
    if (event.author === 'user')
      exchanges.push({ prompt: userPromptDisplay(event.text ?? '').text, reply: '' });
    const current = exchanges.at(-1);
    if (current && event.author !== 'user') current.reply = withRow(current.reply, event);
  }
  return withoutSecrets(exchanges);
}

export const withoutSecrets = (exchanges: readonly Exchange[]): Exchange[] =>
  exchanges.filter(({ prompt, reply }) => !mayHoldSecret(prompt) && !mayHoldSecret(reply));

/** The newest one, unless DROIDEX or another chat asked for it. */
export function lastExchangeIn(events: readonly TranscriptEvent[]): Exchange | undefined {
  const rows = events.filter(
    (event) => event.role === 'primary' && !event.steered && !isReportEvent(event),
  );
  const asked = rows.findLastIndex(({ author }) => author === 'user');
  // After a long turn the prompt is further back than was read, and the reply has to do.
  const text = rows[asked]?.text ?? '';
  if (appWrote({ author: 'user', text })) return undefined;
  return { prompt: userPromptDisplay(text).text, reply: rows.slice(asked + 1).reduce(withRow, '') };
}
