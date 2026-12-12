import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import type { SecretDecision } from '@droidex/protocol';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import type { SecretsChannel, SecretsOp } from './secretsChannel.js';
import { secretTools } from './secretTools.js';

const CANARY = 'canary_7f3a9c1e5b';
const project = realpathSync(mkdtempSync(path.join(tmpdir(), 'secret-tools-')));

function setup(decide: (signal: AbortSignal) => Promise<SecretDecision>) {
  const harness = createInteractionsHarness();
  harness.addLiveSession('app-1');
  const ops: SecretsOp[] = [];
  const channel: SecretsChannel = {
    request: (op) => {
      ops.push(op);
      const result = op.kind === 'take-values' ? { values: { GH_TOKEN: CANARY } } : {};
      return Promise.resolve(result as never);
    },
    waitForDecision: (_id, _ms, signal) => decide(signal),
  };
  const tools = secretTools(() => 'app-1', {
    channel,
    interactions: harness.interactions,
    projectFolder: () => project,
    emit: (event) => harness.emitted.push(event),
  });
  const run = tools.find((entry) => entry.name === 'secret_run');
  assert.ok(run);
  return { harness, ops, run: (input: Record<string, unknown>) => run.handler(input) };
}

test('an approved run never shows the secret to the agent or the bridge', async () => {
  const { harness, run } = setup(() => Promise.resolve({ kind: 'approved' }));

  const result = await run({ argv: ['env'], secrets: ['GH_TOKEN'] });

  const text = JSON.stringify(result);
  assert.match(text, /GH_TOKEN=\[secret GH_TOKEN\]/);
  assert.doesNotMatch(text, new RegExp(CANARY));
  assert.doesNotMatch(JSON.stringify(harness.emitted), new RegExp(CANARY));
  assert.deepEqual(
    harness.emitted.map((event) => event.type),
    ['secret.run_requested', 'interaction.cancelled'],
  );
  assert.equal(harness.interactions.hasPending('app-1'), false);
});

test('stopping the turn ends a run card and tells main to drop it', async () => {
  let waiting = (): void => undefined;
  const reached = new Promise<void>((resolve) => (waiting = resolve));
  const { harness, ops, run } = setup(
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason as Error));
        waiting();
      }),
  );

  const pending = run({ argv: ['env'], secrets: ['GH_TOKEN'] });
  await reached;
  assert.equal(harness.interactions.isAwaitingAnswer('app-1'), true);

  harness.interactions.cancelSecrets('app-1');

  assert.match(JSON.stringify(await pending), /turn was stopped/);
  assert.equal(harness.interactions.hasPending('app-1'), false);
  assert.ok(ops.some((op) => op.kind === 'cancel'));
  assert.ok(!ops.some((op) => op.kind === 'take-values'));
});
