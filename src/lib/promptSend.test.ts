import assert from 'node:assert/strict';
import test from 'node:test';

import { commitPrimaryPromptAfterBaseline } from './promptSend';

test('primary send validates and pins before echoing, clearing, and sending', async () => {
  const effects: string[] = [];
  let releaseBaseline = (): void => undefined;
  const baseline = new Promise<void>((resolve) => {
    releaseBaseline = resolve;
  });

  const committed = commitPrimaryPromptAfterBaseline({
    waitForBaseline: () => {
      effects.push('baseline-start');
      return baseline.then(() => {
        effects.push('baseline-done');
      });
    },
    canCommit: () => true,
    pin: async () => {
      effects.push('pin');
      return true;
    },
    appendTranscript: () => {
      effects.push('echo');
    },
    resetComposer: () => {
      effects.push('clear');
    },
    sendCommand: () => {
      effects.push('send');
    },
  });

  await Promise.resolve();
  assert.deepEqual(effects, ['baseline-start']);
  releaseBaseline();
  assert.equal(await committed, true);
  assert.deepEqual(effects, ['baseline-start', 'baseline-done', 'pin', 'echo', 'clear', 'send']);
});

test('primary send never echoes when commit is aborted after the baseline', async () => {
  const effects: string[] = [];
  const committed = await commitPrimaryPromptAfterBaseline({
    waitForBaseline: async () => {
      effects.push('baseline');
    },
    canCommit: () => false,
    pin: async () => {
      effects.push('pin');
      return true;
    },
    appendTranscript: () => {
      effects.push('echo');
    },
    resetComposer: () => {
      effects.push('clear');
    },
    sendCommand: () => {
      effects.push('send');
    },
  });

  assert.equal(committed, false);
  assert.deepEqual(effects, ['baseline']);
});

test('primary send with no baseline work still echoes before the command', async () => {
  const effects: string[] = [];
  await commitPrimaryPromptAfterBaseline({
    waitForBaseline: async () => undefined,
    canCommit: () => true,
    pin: async () => {
      effects.push('pin');
      return true;
    },
    appendTranscript: () => {
      effects.push('echo');
    },
    resetComposer: () => {
      effects.push('clear');
    },
    sendCommand: () => {
      effects.push('send');
    },
  });
  assert.deepEqual(effects, ['pin', 'echo', 'clear', 'send']);
});

test('primary send keeps the composer quiet and intact when pinning fails', async () => {
  const effects: string[] = [];
  const committed = await commitPrimaryPromptAfterBaseline({
    waitForBaseline: async () => undefined,
    canCommit: () => true,
    pin: async () => false,
    appendTranscript: () => {
      effects.push('echo');
    },
    resetComposer: () => {
      effects.push('clear');
    },
    sendCommand: () => {
      effects.push('send');
    },
  });

  assert.equal(committed, false);
  assert.deepEqual(effects, []);
});
