import type { TranscriptEvent } from '@droidex/protocol';

/** A primary text delta; tests override only the identity and fields they depend on. */
export function transcriptDelta(
  id: string,
  overrides: Partial<TranscriptEvent> = {},
): TranscriptEvent {
  return {
    id,
    appSessionId: 'app-1',
    sourceSessionId: 'source-1',
    role: 'primary',
    ts: 1,
    kind: 'text',
    text: id,
    ...overrides,
  };
}
