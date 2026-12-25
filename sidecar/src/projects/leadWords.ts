import type { TranscriptEvent } from '@droidex/protocol';
import { transcriptEnding } from '../sidebar/transcriptEnding.js';
import { objectValue } from '../values.js';

/** What a lead last told the user: how its turn ended, or the update it posted instead of saying it. */
export function leadWords(events: readonly TranscriptEvent[]): string {
  const { reply } = transcriptEnding(events);
  if (reply.trim()) return reply;
  const post = events.findLast(
    ({ kind, role, toolName }) =>
      kind === 'tool_call' && role === 'primary' && toolName?.endsWith('notify_user'),
  );
  const text = objectValue(post?.toolArgs)?.text;
  return typeof text === 'string' ? text : '';
}
