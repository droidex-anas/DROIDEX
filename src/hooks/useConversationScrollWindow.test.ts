import assert from 'node:assert/strict';
import test from 'node:test';
import { firstRowNotAboveViewport } from './conversationViewportAnchor';
import { shouldReleaseConversationTranscript } from './conversationScrollWindow';

const settledPinned = {
  isConversationLive: false,
  isLoadingOlder: false,
  isPinned: true,
};

test('a conversation releases its transcript only when settled, bottom-pinned, and not paging', () => {
  assert.equal(shouldReleaseConversationTranscript(settledPinned), true);
  for (const blocker of [
    { isLoadingOlder: true },
    { isPinned: false },
    // Live primary and child conversations stay pinned in memory.
    { isConversationLive: true },
  ]) {
    assert.equal(
      shouldReleaseConversationTranscript({ ...settledPinned, ...blocker }),
      false,
      JSON.stringify(blocker),
    );
  }
});

test('anchor fallback locates a deep viewport row logarithmically', () => {
  let geometryReads = 0;
  const index = firstRowNotAboveViewport(
    10_000,
    (rowIndex) => {
      geometryReads += 1;
      return (rowIndex + 1) * 100;
    },
    543_210,
  );

  assert.equal(index, 5_432);
  assert.ok(geometryReads <= 14, `expected logarithmic reads, observed ${geometryReads}`);
});
