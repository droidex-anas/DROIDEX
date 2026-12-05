import assert from 'node:assert/strict';
import test from 'node:test';
import { initialState } from '../../hooks/useStore';
import type { QueuedPrompt } from '../../lib/promptQueue';
import { restoreQueuedPromptAttachments } from './restoreQueuedPromptAttachments';

const image = `/home/u/chat-attachments/objects/${'a'.repeat(64)}.png`;
const file = `/home/u/chat-attachments/objects/${'b'.repeat(64)}.pdf`;

function prompt(): QueuedPrompt {
  return { id: 'q1', text: 'edit me', skills: [], files: [image, file] };
}

function harness(stateOverrides: Partial<typeof initialState> = {}) {
  const operations: string[] = [];
  const state = {
    ...initialState,
    activeAppSessionId: 'chat',
    promptQueue: { chat: [prompt()] },
    transcripts: { chat: [] },
    ...stateOverrides,
  };
  return {
    operations,
    state,
    api: {
      restoreAttachments: async () => {
        operations.push('restore');
      },
      commitAttachments: async () => {
        operations.push('commit');
      },
    },
  };
}

test('a queued edit is ready only after attachment restore settles', async () => {
  const h = harness();
  let openRestore!: () => void;
  const gate = new Promise<void>((resolve) => {
    openRestore = resolve;
  });
  h.api.restoreAttachments = async () => {
    h.operations.push('restore');
    await gate;
  };
  let settled = false;
  const pending = restoreQueuedPromptAttachments({
    appSessionId: 'chat',
    prompt: prompt(),
    api: h.api,
    readState: () => h.state,
  }).then((result) => {
    settled = true;
    return result;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(settled, false);

  openRestore();
  assert.equal(await pending, 'ready');
  assert.deepEqual(h.operations, ['restore']);
});

test('a failed restore transfers nothing and never reaches rollback or commit', async () => {
  const h = harness();
  h.api.restoreAttachments = async () => {
    h.operations.push('restore');
    throw new Error('laptop unavailable');
  };
  await assert.rejects(
    restoreQueuedPromptAttachments({
      appSessionId: 'chat',
      prompt: prompt(),
      api: h.api,
      readState: () => h.state,
    }),
    /laptop unavailable/,
  );
  assert.deepEqual(h.operations, ['restore']);
});

test('a queue removal winning during restore is inverted with a pin-restoring commit', async () => {
  const h = harness({ promptQueue: { chat: [] } });
  const result = await restoreQueuedPromptAttachments({
    appSessionId: 'chat',
    prompt: prompt(),
    api: h.api,
    readState: () => h.state,
  });
  assert.equal(result, 'unavailable');
  assert.deepEqual(h.operations, ['restore', 'commit']);
});

test('a delivery winning during restore pins the transcript attachment again', async () => {
  const h = harness({
    promptQueue: { chat: [] },
    transcripts: {
      chat: [
        {
          id: 'sent',
          appSessionId: 'chat',
          sourceSessionId: 'user',
          role: 'primary',
          ts: 1,
          kind: 'text',
          text: 'edit me',
          files: [image],
        },
      ],
    },
  });
  const result = await restoreQueuedPromptAttachments({
    appSessionId: 'chat',
    prompt: prompt(),
    api: h.api,
    readState: () => h.state,
  });
  assert.equal(result, 'unavailable');
  assert.deepEqual(h.operations, ['restore', 'commit']);
});

test('leaving the chat during restore keeps the untouched queue pinned', async () => {
  const h = harness({ activeAppSessionId: 'other' });
  const result = await restoreQueuedPromptAttachments({
    appSessionId: 'chat',
    prompt: prompt(),
    api: h.api,
    readState: () => h.state,
  });
  assert.equal(result, 'unavailable');
  assert.deepEqual(h.operations, ['restore', 'commit']);
});
