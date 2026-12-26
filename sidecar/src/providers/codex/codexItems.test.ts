import assert from 'node:assert/strict';
import test from 'node:test';

import { collabChildSignals, threadItem } from './codexItems.js';

const spawn = {
  type: 'collabAgentToolCall',
  id: 'item-1',
  tool: 'spawnAgent',
  status: 'inProgress',
  senderThreadId: 'thread-parent',
  receiverThreadIds: ['thread-child'],
  prompt: 'Read every file in the diff and report what is wrong.',
  model: 'gpt-5-codex',
  reasoningEffort: 'low',
  agentsStates: {},
};

test('a failed spawn without a receiver still settles its child placeholder', () => {
  const item = threadItem({
    item: {
      ...spawn,
      status: 'failed',
      receiverThreadIds: [],
    },
  });

  assert.deepEqual(collabChildSignals(item, {}), [
    {
      toolUseId: 'item-1',
      status: 'failed',
      prompt: spawn.prompt,
      modelId: spawn.model,
      reasoningEffort: 'low',
      transcriptAvailable: false,
    },
  ]);
});
