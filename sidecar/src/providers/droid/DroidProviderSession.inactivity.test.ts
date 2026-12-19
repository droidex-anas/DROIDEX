import assert from 'node:assert/strict';
import test from 'node:test';
import { AutonomyLevel } from '@factory/droid-sdk/node';

import type { FactorySession } from '../../DroidRuntime.js';
import type { NormalizedEvent } from '../../normalize.js';
import { DroidProviderSession } from './DroidProviderSession.js';

function createExitHarness() {
  let exitListener: ((error: Error, cleanExit: boolean) => void) | undefined;
  let rejectStream: ((error: Error) => void) | undefined;
  const droid = {
    sessionId: 'droid-inactivity',
    initResult: { settings: { modelId: 'claude-opus-4-6', autonomyLevel: AutonomyLevel.Off } },
    onNotification: () => () => undefined,
    updateSettings: async () => ({}),
    interrupt: async () => undefined,
    close: async () => undefined,
    stream() {
      const wait = new Promise<void>((_resolve, reject) => {
        rejectStream = reject;
      });
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              await wait;
              return { done: true as const, value: undefined };
            },
          };
        },
      };
    },
  } as unknown as FactorySession;
  const runtime = {
    processIdOf: () => undefined,
    isProcessAlive: () => false,
    onProcessExit: (_session: FactorySession, cb: (error: Error, cleanExit: boolean) => void) => {
      exitListener = cb;
    },
    factoryApiKey: () => undefined,
    steer: () => Promise.resolve(false),
    withdrawSteer: () => Promise.resolve(false),
    streamTurn: (
      session: FactorySession,
      prompt: string,
      options: { includePartialMessages: true },
    ) => session.stream(prompt, options),
    observeNotification: () => undefined,
    interruptTurn: (session: FactorySession) => session.interrupt(),
    stopTurn: () => undefined,
  };
  return {
    session: new DroidProviderSession('app-inactivity', droid, runtime),
    exit(message: string, cleanExit: boolean) {
      const error = new Error(message);
      rejectStream?.(error);
      rejectStream = undefined;
      exitListener?.(error, cleanExit);
    },
  };
}

test('daemon inactivity cleanup closes an idle session without surfacing an error', async () => {
  const h = createExitHarness();
  h.exit('Session cleaned up after inactivity', true);
  assert.equal(await h.session.closed, undefined);
  assert.equal(h.session.isClosed, true);
});

test('a turn interrupted by daemon inactivity cleanup still fails while closed resolves cleanly', async () => {
  const h = createExitHarness();
  const collected: NormalizedEvent[] = [];
  const events = (async () => {
    for await (const event of h.session.stream('hello')) collected.push(event);
  })();
  await Promise.resolve();
  h.exit('Session cleaned up after inactivity', true);
  await assert.rejects(events, /Session cleaned up after inactivity/);
  assert.equal(await h.session.closed, undefined);
  assert.deepEqual(collected, []);
});
