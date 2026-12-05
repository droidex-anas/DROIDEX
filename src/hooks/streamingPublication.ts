import type { TranscriptEvent } from '@droidex/protocol';

// The high-frequency transcript rows that carry no lifecycle meaning of their
// own. Any following lifecycle, approval, error, selection, or other reducer
// action remains a barrier and forces these off-screen deltas to commit first.
function isStreamingTranscriptDelta(event: TranscriptEvent): boolean {
  if (event.author === 'user') return false;
  if (event.kind === 'text' || event.kind === 'thinking') return true;
  if (event.kind === 'tool_call') return true;
  return event.kind === 'tool_result' && event.isError !== true && event.interrupted !== true;
}

export function isDeferrableOffScreenTranscript(
  event: TranscriptEvent,
  sessions: Readonly<Record<string, unknown>>,
  isChatInView: (appSessionId: string) => boolean,
): boolean {
  const appSessionId = event.appSessionId;
  return (
    isStreamingTranscriptDelta(event) &&
    Boolean(sessions[appSessionId]) &&
    !isChatInView(appSessionId)
  );
}
