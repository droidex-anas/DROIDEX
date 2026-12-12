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
  } finally {
    await h.dispose();
  }
});
