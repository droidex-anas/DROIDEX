import type { TranscriptEvent } from '@droidex/protocol';
import { userPromptDisplay } from '../sessionTranscriptParser.js';
import { mayHoldSecret } from './tasks/taskSignals.js';

/** One prompt and the final reply to it. */
export interface Exchange {
  prompt: string;
  reply: string;
}

/** Enough stored events for a few turns of a chat whose agent uses many tools. */
export const EVENTS_READ = 400;

/** What the user asked and what came of it, oldest first, without any that may hold a secret. */
export function exchangesIn(events: readonly TranscriptEvent[]): Exchange[] {
  const exchanges: Exchange[] = [];
  for (const { role, author, steered, kind, text = '' } of events) {
    if (role !== 'primary' || steered) continue;
    if (author === 'user') exchanges.push({ prompt: userPromptDisplay(text).text, reply: '' });
    const current = exchanges.at(-1);
    if (!current || author === 'user') continue;
    // What an agent says between tool calls is not its answer.
    if (kind === 'tool_call') current.reply = '';
    if (kind === 'text') current.reply += text;
  }
  return exchanges.filter(({ prompt, reply }) => !mayHoldSecret(prompt) && !mayHoldSecret(reply));
}
