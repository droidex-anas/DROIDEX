import type { TranscriptEvent } from '@droidex/protocol';

/** How a stored conversation ends: its last turn's final reply, and whether
    its newest message is a prompt still without one. */
export interface TranscriptEnding {
  reply: string;
  noReplyYet?: true;
}

/** Quiet teammate answers are stored as user-authored text notices, not prompts from the user. */
export function isReportEvent(event: { readonly id?: string }): boolean {
  return event.id?.startsWith('report-') === true;
}

/** The final reply is the text after the turn's last tool call; a pre-tool
    explanation is not the answer. */
export function transcriptEnding(events: readonly TranscriptEvent[]): TranscriptEnding {
  let reply = '';
  let noReplyYet = false;
  for (const event of events) {
    if (event.role !== 'primary' || isReportEvent(event)) continue;
    if (event.author === 'user' && event.steered) {
      if (reply) reply += '\n\n';
    } else if (event.author === 'user') {
      reply = '';
      noReplyYet = true;
    } else if (event.kind === 'tool_call') {
      reply = '';
    } else if (event.kind === 'text') {
      reply += event.text ?? '';
      noReplyYet = false;
    }
  }
  return { reply, ...(noReplyYet ? { noReplyYet } : {}) };
}
