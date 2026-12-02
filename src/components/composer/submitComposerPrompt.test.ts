import assert from 'node:assert/strict';
import test from 'node:test';

import type { ClientCommand, SkillInfo } from '@droidex/protocol';
import type { Action } from '../../hooks/useStore';
import { bridge } from '../../lib/bridge';
import { submitComposerPrompt } from './submitComposerPrompt';

const noop = () => undefined;

async function submitLiveCommand(
  input: string,
  options: {
    hasAppContext?: boolean;
    harnessCommands?: readonly Pick<SkillInfo, 'name' | 'aliases'>[];
  } = {},
): Promise<{ actions: Action[]; composedPrompt: string; commands: ClientCommand[] }> {
  const actions: Action[] = [];
  const commands: ClientCommand[] = [];
  let composedPrompt = '';
  const settled = {
    whenReady: async () => [],
    clearReady: noop,
  };
  const originalSend = bridge.send.bind(bridge);
  bridge.send = (command: ClientCommand): void => {
    commands.push(command);
  };
  try {
    await submitComposerPrompt({
      mode: 'queue',
      runtimeReady: true,
      hasAppContext: options.hasAppContext ?? false,
      provider: 'codex',
      harnessCommands: options.harnessCommands ?? [],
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
  } finally {
    bridge.send = originalSend;
  }
  return { actions, composedPrompt, commands };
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

test('a catalog harness command sends without App follow-up formatting', async () => {
  const { commands } = await submitLiveCommand('/team/review src', {
    hasAppContext: true,
    harnessCommands: [{ name: 'team/review' }],
  });

  const sent = commands.find((command) => command.type === 'session.send');
  assert.equal(sent?.type, 'session.send');
  if (sent?.type !== 'session.send') return;
  assert.equal(sent.text, '/team/review src');
  assert.equal(sent.responseFormat, undefined);
});
