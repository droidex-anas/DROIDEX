import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newBotRecord, type BotRecord } from './botStore.js';
import { homeCheckpoint } from './homeCheckpoint.js';

test('a checkpoint is bounded, carries evidence, and leaves out workspaces no longer granted', () => {
  const bot = newBotRecord();
  bot.delegation.workspaces = ['/granted'];
  const commitment = (index: number): BotRecord['commitments'][number] => ({
    commitmentId: `c_${String(index)}`,
    title: 'Fix the auth test',
    goal: 'x'.repeat(3_000),
    scope: 'droidex',
    status: 'running',
    revision: 0,
    sourceMessageId: 'm1',
    preview: 'The writer opened a pull request.',
    criteria: [
      {
        id: 'k1',
        text: 'CI is green',
        evidence: 'ci',
        state: 'verified',
        fact: { evidenceId: 'e1', boundTo: '4f2c1e0', summary: '6/6 green', readAt: 1 },
      },
    ],
    changedAt: index,
    createdAt: 1,
    outputs: [{ kind: 'library', artifactId: 'a1', version: 2 }],
  });
  const child = (appSessionId: string, workspaceGrant: string): BotRecord['intents'][number] => ({
    actionId: appSessionId,
    fingerprint: appSessionId,
    state: 'delivered',
    child: {
      appSessionId,
      commitmentId: 'c_9',
      kind: 'investigate',
      depth: 'light',
      route: 'auto',
      brief: '',
      doneWhen: '',
      settings: { login: { provider: 'claude' }, modelId: 'opus' },
      manifest: '',
      workspaceGrant,
      policyRevision: 0,
      epoch: 0,
      workspace: { root: workspaceGrant, cwd: workspaceGrant, branch: 'b', baseCommit: 'c' },
      title: '',
      prompt: '',
    },
  });
  bot.commitments = [commitment(9)];
  bot.intents = [child('kept', '/granted'), child('cut-off', '/revoked')];
  const text = homeCheckpoint(bot) ?? '';
  assert.match(text, /6\/6 green, read for 4f2c1e0/);
  assert.match(text, /The writer opened a pull request/);
  assert.match(text, /artifact a1 version 2/);
  assert.match(text, /kept for c_9.*\/granted/);
  assert.match(text, /cut-off for c_9.*chat_stop/);
  assert.doesNotMatch(text, /\/revoked/);

  bot.commitments = Array.from({ length: 40 }, (_, index) => commitment(index));
  const bounded = homeCheckpoint(bot) ?? '';
  assert.ok(bounded.length < 20_000, String(bounded.length));
  assert.match(bounded, /c_39 [\s\S]*more not shown/);
});
