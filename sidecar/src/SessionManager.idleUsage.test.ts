import assert from 'node:assert/strict';
import test from 'node:test';

import {
  chatCommand,
  createSessionManagerTestContext,
  sessionUpdates,
} from './testing/sessionManagerTestContext.js';

test('a usage tally Droid reports after its turn ended still reaches the chat totals', async () => {
  const h = createSessionManagerTestContext();
  try {
    await h.create(chatCommand('idle-usage', { goal: 'initial' }));
    await h.provider.waitForPrompts('provider-1', 1);
    await h.waitForIdle();

    h.provider.session('provider-1').emitNotification({
      jsonrpc: '2.0',
      method: 'droid.session_notification',
      params: {
        notification: {
          type: 'session_token_usage_changed',
          sessionId: 'provider-1',
          tokenUsage: {
            inputTokens: 120,
            outputTokens: 30,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            thinkingTokens: 0,
          },
        },
      },
    });

    const summary = sessionUpdates(h.events).at(-1);
    assert.deepEqual([summary?.tokensIn, summary?.tokensOut], [120, 30]);
    // The tally is cumulative lifetime spend, not the context window: without
    // a lastCallTokenUsage it must not move the meter. The fake turn leaves the
    // meter at 0; the cumulative reading would invent 150.
    assert.equal(summary?.contextTokens, 0);
  } finally {
    await h.dispose();
  }
});

test('an idle usage tally with a last-call reading moves the meter by that call only', async () => {
  const h = createSessionManagerTestContext();
  try {
    await h.create(chatCommand('idle-usage-context', { goal: 'initial' }));
    await h.provider.waitForPrompts('provider-1', 1);
    await h.waitForIdle();

    const emit = (tokenUsage: Record<string, number>, lastCall?: Record<string, number>) =>
      h.provider.session('provider-1').emitNotification({
        jsonrpc: '2.0',
        method: 'droid.session_notification',
        params: {
          notification: {
            type: 'session_token_usage_changed',
            sessionId: 'provider-1',
            tokenUsage,
            ...(lastCall ? { lastCallTokenUsage: lastCall } : {}),
          },
        },
      });

    emit(
      {
        inputTokens: 100,
        outputTokens: 40,
        cacheReadTokens: 30,
        cacheCreationTokens: 20,
        thinkingTokens: 0,
      },
      { inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheCreationTokens: 2 },
    );
    const withCall = sessionUpdates(h.events).at(-1);
    // 10 + 4 + 3 like the daemon's compaction threshold, never the cumulative 150+.
    assert.equal(withCall?.contextTokens, 17);

    // A later cumulative-only tally updates the totals but leaves the meter alone.
    emit({
      inputTokens: 200,
      outputTokens: 80,
      cacheReadTokens: 60,
      cacheCreationTokens: 40,
      thinkingTokens: 0,
    });
    const after = sessionUpdates(h.events).at(-1);
    assert.deepEqual([after?.tokensIn, after?.tokensOut], [300, 80]);
    assert.equal(after?.contextTokens, 17);
  } finally {
    await h.dispose();
  }
});
