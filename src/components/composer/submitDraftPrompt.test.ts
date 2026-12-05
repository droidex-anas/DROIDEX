import assert from 'node:assert/strict';
import test from 'node:test';

import type { Action } from '../../hooks/useStore';
import { submitDraftPrompt } from './submitDraftPrompt';

function installCommitAttachments(
  t: test.TestContext,
  commitAttachments: (paths: string[]) => Promise<void>,
) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { droidex: { commitAttachments } },
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'window', descriptor);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

test('an interruption while first-turn attachments pin prevents the pending turn registration', async (t) => {
  let startPin = (): void => undefined;
  const pinStarted = new Promise<void>((resolve) => {
    startPin = resolve;
  });
  let releasePin = (): void => undefined;
  const pin = new Promise<void>((resolve) => {
    releasePin = resolve;
  });
  const effects: string[] = [];
  installCommitAttachments(t, async () => {
    effects.push('pin');
    startPin();
    await pin;
  });

  let interrupted = false;
  const dispatched: Action['type'][] = [];
  const submitted = submitDraftPrompt({
    prompt: {
      displayText: 'start a chat',
      skillNames: [],
      allFiles: [],
      composed: 'start a chat',
      mentions: [],
      responseFormat: undefined,
      canvasContext: undefined,
      canvasKey: null,
    },
    ownedAttachmentPaths: ['/objects/pasted.png'],
    target: {
      cwd: '',
      mode: { kind: 'chat', interactionMode: 'auto' },
      compactionModel: 'current-model',
      compactionSettingsInput: { compactionTokenLimitPerModel: {} },
      draftAutonomy: 'high',
      draftProvider: 'droid',
      draftModelSettings: {},
      prepareDraftCwd: async () => ({ ok: true, path: '' }),
    },
    turnStarting: {
      start: () => effects.push('start'),
      stop: () => effects.push('stop'),
      armTimeout: () => effects.push('arm'),
      isWaitingFor: () => false,
      trackPending: () => effects.push('track'),
    },
    originHoldId: null,
    dispatch: (action) => {
      dispatched.push(action.type);
    },
    getDraftState: () => ({ draftChat: null, activeAppSessionId: null }),
    updateInterruptedSubmit: () => interrupted,
    clearAfterSubmit: () => effects.push('clear'),
    composerRevision: 1,
    readDraftRevision: () => 1,
  });
  await pinStarted;
  interrupted = true;
  releasePin();
  await submitted;

  assert.deepEqual(effects, ['start', 'pin', 'stop']);
  assert.deepEqual(dispatched, []);
});
