import type { StreamFidelity } from '@droidex/protocol';

const CHILD_TOKEN_STREAM_OPTIONS = { includePartialMessages: true } as const;

export function childTokenStream(): {
  options: typeof CHILD_TOKEN_STREAM_OPTIONS;
  fidelity: 'token';
} {
  return { options: CHILD_TOKEN_STREAM_OPTIONS, fidelity: 'token' };
}

function observedChildStreamFidelity(): StreamFidelity {
  return 'state';
}

export function publishedStreamFidelity(declared: StreamFidelity | undefined): StreamFidelity {
  return declared ?? observedChildStreamFidelity();
}
