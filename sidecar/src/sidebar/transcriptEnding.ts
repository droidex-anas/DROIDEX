import type { TranscriptEvent } from '@droidex/protocol';

/** The kinds a model produces while answering; the rest are the app talking. */
const GENERATED = new Set<TranscriptEvent['kind']>([
  'text',
  'tool_call',
  'tool_result',
  'thinking',
  'error',
]);

/** How a stored conversation ends: its last turn's final reply, and whether
    the newest message in it is that reply or a prompt. */
export interface TranscriptEnding {
  reply: string;
  last?: 'reply' | 'prompt';
}

/** The final reply is the text after the turn's last tool call; a pre-tool
    explanation is not the answer. */
export function transcriptEnding(events: readonly TranscriptEvent[]): TranscriptEnding {
  let reply = '';
  let last: TranscriptEnding['last'];
  for (const event of events) {
    if (event.role !== 'primary' || (event.author === 'user' && event.steered)) continue;
    if (event.author === 'user') {
      reply = '';
      last = 'prompt';
    } else if (GENERATED.has(event.kind)) {
      if (event.kind === 'tool_call') reply = '';
      if (event.kind === 'text') {
        reply += event.text ?? '';
        last = 'reply';
      }
    }
  }
  return { reply, ...(last ? { last } : {}) };
}
