import assert from 'node:assert/strict';
import test from 'node:test';

import type { Action } from '../../hooks/useStore';
import { submitComposerPrompt } from './submitComposerPrompt';

const noop = () => undefined;

async function submitLiveCommand(
  input: string,
): Promise<{ actions: Action[]; composedPrompt: string }> {
  const actions: Action[] = [];
  let composedPrompt = '';
  const settled = {
    whenReady: async () => [],
    clearReady: noop,
  };
  await submitComposerPrompt({
    mode: 'queue',
    runtimeReady: true,
    hasAppContext: false,
    provider: 'codex',
    draft: {
      input,
      visualizeSelected: false,
      activeSkills: [],
      invocableSkills: [],
      revision: () => 1,
      clearTextAndHistory: noop,
      resetHistory: noop,
      reset: noop,
    },
    attachments: {
      intakeSequence: () => 0,
      stagedFiles: () => [],
      images: settled,
      documents: settled,
      canvasImages: {
        assetIdsFor: async () => [],
        remove: noop,
      },
      closeViewers: noop,
    },
    references: {
      sideChatReplies: [],
      canvasKey: null,
      canvasContext: () => undefined,
      compose: (prompt) => {
        composedPrompt = prompt;
        return prompt;
      },
      queued: {},
      transcript: {},
      detach: noop,
    },
    destination: {
      appSessionId: 'session-1',
      visibleTarget: { kind: 'primary' },
      readVisibleTarget: () => ({ kind: 'primary' }),
      workingDirectory: null,
      isLive: false,
    },
    turnStarting: {
      start: noop,
      stop: noop,
      armTimeout: noop,
      isWaitingFor: () => false,
      trackPending: noop,
    },
    commands: {
      openUsage: noop,
      runFastCommand: () => false,
      openFeedback: noop,
      openSideChat: () => false,
    },
    dispatch: (action) => {
      actions.push(action);
    },
    getState: () => ({ draftChat: null, activeAppSessionId: 'session-1', promptQueue: {} }),
  });
  return { actions, composedPrompt };
}

test('compact commands on another harness are not intercepted locally', async () => {
  for (const input of ['/compact', '/compaction', '/compression']) {
    const { actions, composedPrompt } = await submitLiveCommand(input);

    assert.deepEqual(
      actions.map((action) => action.type),
      ['SESSION_TRANSCRIPT'],
      input,
    );
    assert.equal(composedPrompt, input, input);
  }
});
