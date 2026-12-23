import type { TranscriptEvent } from '@droidex/protocol';

/** The latest of these calls that has no answer yet, unless it was stopped. */
export function callInFlight(events: readonly TranscriptEvent[]): TranscriptEvent | undefined {
  // Read from the end, so a result with no id only answers a call before it.
  const answered = new Set<string | undefined>();
  for (const event of events.toReversed()) {
    if (event.kind === 'tool_result') answered.add(event.toolUseId);
    else if (!event.interrupted && !answered.has(event.toolUseId)) return event;
  }
  return undefined;
}
