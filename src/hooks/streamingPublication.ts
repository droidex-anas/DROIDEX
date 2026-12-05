import type { TranscriptEvent } from '@droidex/protocol';

// The high-frequency transcript rows that carry no lifecycle meaning of their
// own. Any following lifecycle, approval, error, selection, or other reducer
// action remains a barrier and forces these off-screen deltas to commit first.
export function isStreamingTranscriptDelta(event: TranscriptEvent): boolean {
  if (event.author === 'user') return false;
  if (event.kind === 'text' || event.kind === 'thinking') return true;
  if (event.kind === 'tool_call') return true;
  return event.kind === 'tool_result' && event.isError !== true && event.interrupted !== true;
}
