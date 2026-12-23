import assert from 'node:assert/strict';
import test from 'node:test';

import type { ArtifactRecord, ClientCommand, ServerEvent, SkillInfo } from '@droidex/protocol';
import type { Action, AppState } from '../../hooks/useStore';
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
        pastedTexts: [],
        visualizeSelected: false,
        activeSkills: [],
        invocableSkills: [],
        revision: () => 1,
        clearTextAndHistory: noop,
        clearPastedTexts: noop,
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

const SAMPLE_ARTIFACT: ArtifactRecord = {
  id: 'art-lib-1',
  title: 'Architecture notes',
  kind: 'doc',
  mimeType: 'text/markdown',
  sizeBytes: 64,
  previewText: 'Key architecture decisions',
  currentVersion: 3,
  tags: [],
  archived: false,
  createdAt: 1000,
  updatedAt: 2000,
};

test('missing Library attachment aborts send, marks chip error, and preserves the draft', async () => {
  const actions: Action[] = [];
  const commands: ClientCommand[] = [];
  let cleared = false;
  let resetCalled = false;
  let markedErrors: ReadonlyMap<string, string> | null = null;
  const settled = { whenReady: async () => [], clearReady: noop };
  const listeners = new Set<(event: ServerEvent) => void>();

  const originalSend = bridge.send.bind(bridge);
  const originalSubscribe = bridge.subscribe.bind(bridge);
  bridge.subscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  bridge.send = (command: ClientCommand): void => {
    commands.push(command);
    if (command.type === 'library.artifact.resolve') {
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({
            type: 'library.artifact.resolve.result',
            requestId: command.requestId,
            results: [
              {
                artifactId: SAMPLE_ARTIFACT.id,
                version: 2,
                ok: false,
                reason: 'file_missing',
                message: 'The file for "Architecture notes" (v2) is missing from Library storage.',
              },
            ],
          });
        }
      });
    }
  };
  try {
    await submitComposerPrompt({
      mode: 'queue',
      runtimeReady: true,
      hasAppContext: false,
      provider: 'droid',
      harnessCommands: [],
      draft: {
        input: 'Keep my draft text intact',
        pastedTexts: [],
        visualizeSelected: false,
        activeSkills: [],
        invocableSkills: [],
        revision: () => 1,
        clearTextAndHistory: noop,
        clearPastedTexts: noop,
        resetHistory: noop,
        reset: () => {
          resetCalled = true;
        },
      },
      attachments: {
        intakeSequence: () => 0,
        stagedFiles: () => [],
        images: settled,
        documents: settled,
        canvasImages: { assetIdsFor: async () => [], remove: noop },
        libraryArtifacts: {
          items: [{ artifact: SAMPLE_ARTIFACT, version: 2 }],
          clearSent: () => {
            cleared = true;
          },
          markMissing: (errors) => {
            markedErrors = errors;
          },
        },
        closeViewers: noop,
      },
      references: {
        sideChatReplies: [],
        canvasKey: null,
        canvasContext: () => undefined,
        compose: (prompt) => prompt,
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
      turnStarting: { start: noop, stop: noop, armTimeout: noop, trackPending: noop },
      commands: {
        openUsage: noop,
        runFastCommand: () => false,
        openFeedback: noop,
        openSideChat: () => false,
      },
      dispatch: (action) => actions.push(action),
      getState: () => ({ draftChat: null, activeAppSessionId: 'session-1', promptQueue: {} }),
    });
  } finally {
    bridge.send = originalSend;
    bridge.subscribe = originalSubscribe;
  }

  assert.equal(
    commands.some((c) => c.type === 'session.send'),
    false,
  );
  assert.equal(actions.length, 0);
  assert.equal(cleared, false);
  assert.equal(resetCalled, false);
  assert.equal(markedErrors?.get(SAMPLE_ARTIFACT.id)?.includes('missing'), true);
});

test('valid Library attachment forwards exact pinned version on session.send', async () => {
  const clearedIds: string[] = [];
  const commands: ClientCommand[] = [];
  const settled = { whenReady: async () => [], clearReady: noop };
  const listeners = new Set<(event: ServerEvent) => void>();

  const originalSend = bridge.send.bind(bridge);
  const originalSubscribe = bridge.subscribe.bind(bridge);
  bridge.subscribe = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  bridge.send = (command: ClientCommand): void => {
    commands.push(command);
    if (command.type === 'library.artifact.resolve') {
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({
            type: 'library.artifact.resolve.result',
            requestId: command.requestId,
            results: [
              {
                artifactId: SAMPLE_ARTIFACT.id,
                version: 2,
                title: SAMPLE_ARTIFACT.title,
                filename: 'Architecture notes.md',
                mimeType: 'text/markdown',
                sizeBytes: 64,
                kind: 'doc',
                ok: true,
              },
            ],
          });
        }
      });
    }
  };
  try {
    await submitComposerPrompt({
      mode: 'queue',
      runtimeReady: true,
      hasAppContext: false,
      provider: 'claude',
      harnessCommands: [],
      draft: {
        input: 'Summarize this file',
        pastedTexts: [],
        visualizeSelected: false,
        activeSkills: [],
        invocableSkills: [],
        revision: () => 1,
        clearTextAndHistory: noop,
        clearPastedTexts: noop,
        resetHistory: noop,
        reset: noop,
      },
      attachments: {
        intakeSequence: () => 0,
        stagedFiles: () => [],
        images: settled,
        documents: settled,
        canvasImages: { assetIdsFor: async () => [], remove: noop },
        libraryArtifacts: {
          items: [{ artifact: SAMPLE_ARTIFACT, version: 2 }],
          clearSent: (sent) => {
            clearedIds.push(...sent.map(({ artifact }) => artifact.id));
          },
          markMissing: noop,
        },
        closeViewers: noop,
      },
      references: {
        sideChatReplies: [],
        canvasKey: null,
        canvasContext: () => undefined,
        compose: (prompt) => prompt,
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
      turnStarting: { start: noop, stop: noop, armTimeout: noop, trackPending: noop },
      commands: {
        openUsage: noop,
        runFastCommand: () => false,
        openFeedback: noop,
        openSideChat: () => false,
      },
      dispatch: noop,
      getState: () => ({ draftChat: null, activeAppSessionId: 'session-1', promptQueue: {} }),
    });
  } finally {
    bridge.send = originalSend;
    bridge.subscribe = originalSubscribe;
  }

  const sent = commands.find((c) => c.type === 'session.send');
  assert.equal(sent?.type, 'session.send');
  if (sent?.type !== 'session.send') return;
  assert.deepEqual(sent.libraryAttachments, [
    {
      artifactId: 'art-lib-1',
      version: 2,
      title: 'Architecture notes',
      kind: 'doc',
      mimeType: 'text/markdown',
    },
  ]);
  assert.ok(sent.text.includes('Summarize this file'));
  assert.ok(sent.text.includes('version="v2"'));
  assert.deepEqual(clearedIds, ['art-lib-1']);
});

test('a first message keeps the Canvas its draft was on when it was sent', async (t) => {
  t.mock.method(bridge, 'send', noop);
  let draftChat: AppState['draftChat'] = { cwd: null, canvas: { canvasId: 'canvas-sent' } };
  const actions: Action[] = [];
  const settled = { whenReady: async () => [], clearReady: noop };
  await submitComposerPrompt({
    mode: 'queue',
    runtimeReady: true,
    hasAppContext: false,
    provider: 'droid',
    harnessCommands: [],
    draft: {
      input: 'Make it calmer',
      pastedTexts: [],
      visualizeSelected: false,
      activeSkills: [],
      invocableSkills: [],
      revision: () => 1,
      clearTextAndHistory: noop,
      clearPastedTexts: noop,
      resetHistory: noop,
      reset: noop,
    },
    attachments: {
      intakeSequence: () => 0,
      stagedFiles: () => [],
      images: settled,
      documents: settled,
      canvasImages: {
        // The user opens another draft while this one settles.
        assetIdsFor: async () => {
          draftChat = { cwd: null, canvas: { canvasId: 'canvas-opened-later' } };
          return [];
        },
        remove: noop,
      },
      closeViewers: noop,
    },
    references: {
      sideChatReplies: [],
      canvasKey: null,
      canvasContext: () => undefined,
      compose: (prompt) => prompt,
      queued: {},
      transcript: {},
      detach: noop,
    },
    destination: {
      appSessionId: null,
      originHoldId: null,
      options: {
        cwd: '',
        mode: { kind: 'chat', interactionMode: 'auto' },
        compactionModel: 'current-model',
        compactionSettingsInput: { compactionTokenLimitPerModel: {} },
        draftAutonomy: 'high',
        draftProvider: 'droid',
        draftModelSettings: {},
        prepareDraftCwd: async () => ({ ok: true, path: '' }),
      },
    },
    turnStarting: { start: noop, stop: noop, armTimeout: noop, trackPending: noop },
    commands: {
      openUsage: noop,
      runFastCommand: () => false,
      openFeedback: noop,
      openSideChat: () => false,
    },
    dispatch: (action) => actions.push(action),
    getState: () => ({ draftChat, activeAppSessionId: null, promptQueue: {} }),
  });
  const pending = actions.find((action) => action.type === 'SET_PENDING_COMPOSE');
  assert.equal(pending?.canvas?.canvasId, 'canvas-sent');
});
