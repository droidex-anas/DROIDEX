import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BotReceiptState } from '@droidex/protocol';
import { newBotRecord, type BotRecord } from './botStore.js';
import { homeCheckpoint } from './homeCheckpoint.js';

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

const child = (
  appSessionId: string,
  workspaceGrant: string,
  commitmentId = 'c_9',
): BotRecord['intents'][number] => ({
  actionId: appSessionId,
  fingerprint: appSessionId,
  state: 'delivered',
  child: {
    appSessionId,
    commitmentId,
    kind: 'investigate',
    depth: 'light',
    route: 'auto',
    brief: '',
    doneWhen: '',
    settings: { login: { provider: 'claude' }, modelId: 'opus' },
    autonomy: 'off',
    settingsRevision: 0,
    manifest: '',
    workspaceGrant,
    policyRevision: 0,
    epoch: 0,
    workspace: { root: workspaceGrant, cwd: workspaceGrant, branch: 'b', baseCommit: 'c' },
    base: { name: '', since: 'c' },
    title: '',
    prompt: '',
  },
});

test('a checkpoint is bounded and carries evidence', () => {
  const bot = newBotRecord();
  bot.delegation.workspaces = ['/granted'];
  bot.commitments = [commitment(9)];
  bot.intents = [child('kept', '/granted')];
  const text = homeCheckpoint(bot) ?? '';
  assert.match(text, /6\/6 green, read for 4f2c1e0/);
  assert.match(text, /The writer opened a pull request/);
  assert.match(text, /artifact a1 version 2/);
  assert.match(text, /kept for c_9.*\/granted/);

  bot.commitments = Array.from({ length: 40 }, (_, index) => commitment(index));
  const bounded = homeCheckpoint(bot) ?? '';
  assert.ok(bounded.length < 20_000, String(bounded.length));
  assert.match(bounded, /c_39 [\s\S]*more not shown/);
});

test('a checkpoint ends with what both sides said, as far as it fits', () => {
  const bot = newBotRecord();
  const user = (id: string, text: string, delivery: BotReceiptState) =>
    ({ kind: 'user', id, at: 1, text, delivery }) as const;
  bot.conversation = [
    user('m1', 'o'.repeat(8_000), 'delivered'),
    user('m2', 'Ship it on Friday', 'delivered'),
    { kind: 'bot', id: 'm3', at: 1, text: 'Friday it is.', segment: 'home-1' },
    user('m4', 'Tag it too', 'unknown'),
    user('m5', 'Still queued', 'queued'),
  ];
  const text = homeCheckpoint(bot) ?? '';
  assert.match(
    text,
    /User: Ship it on Friday\n\nYou: Friday it is\.\n\nUser \(you may never have read this\): Tag it too/,
  );
  assert.doesNotMatch(text, /ooo|Still queued/);

  // A long task that came with a message leaves the user's own words in.
  bot.handedTasks = [
    { messageId: 'm4', workspace: '/granted', key: 'k', brief: 'b'.repeat(8_000) },
  ];
  const handed = homeCheckpoint(bot) ?? '';
  assert.match(handed, /bbb\n\nUser \(you may never have read this\): Tag it too/);
  assert.match(handed, /You: Friday it is/);

  // Bot's words may tell of work in a workspace the user took back.
  bot.commitments = [commitment(9)];
  bot.intents = [child('cut-off', '/revoked')];
  const withheld = homeCheckpoint(bot) ?? '';
  assert.match(withheld, /Ship it on Friday/);
  assert.doesNotMatch(withheld, /Friday it is/);
});

test('work in a workspace no longer granted is named in a checkpoint without its details', () => {
  const secret = '/revoked/payroll.ts';
  const bot = newBotRecord();
  bot.delegation.workspaces = ['/granted'];
  const [criterion] = commitment(1).criteria;
  bot.commitments = [
    {
      ...commitment(1),
      goal: `Fix ${secret}`,
      scope: secret,
      preview: `Edited ${secret}`,
      blocker: { text: `Run ${secret}?`, decisionId: 'd_1' },
      criteria: [{ ...criterion, text: `${secret} passes` }],
    },
    commitment(2),
  ];
  bot.intents = [
    child('cut-off', '/revoked', 'c_1'),
    child('same-item', '/granted', 'c_1'),
    child('kept', '/granted', 'c_2'),
  ];
  bot.decisions = ['c_1', 'c_2'].map((commitmentId) => ({
    id: `d_${commitmentId}`,
    revision: 0,
    commitmentId,
    subject: {
      kind: 'user-choice',
      question: commitmentId === 'c_1' ? `Keep ${secret}?` : 'Ship today?',
      options: ['Yes', 'No'],
    },
    state: 'open',
    policyRevision: 0,
    createdAt: 1,
  }));
  bot.watches = ['c_1', 'c_2'].map((commitmentId) => ({
    watchId: `w_${commitmentId}`,
    kind: 'time',
    commitmentId,
    at: 1,
    until: 2,
    reason: commitmentId === 'c_1' ? `Check ${secret}` : 'Check the release',
    state: 'active',
    createdAt: 1,
  }));
  const text = homeCheckpoint(bot) ?? '';
  assert.doesNotMatch(text, /revoked/);
  assert.match(text, /c_1 \(revision 0, running\): Fix the auth test/);
  assert.match(text, /cut-off for c_1.*chat_stop/);
  assert.match(text, /d_c_1 for c_1/);
  assert.match(text, /w_c_1 for c_1: due/);
  // Other work keeps its details.
  assert.match(text, /kept for c_2.*\/granted/);
  assert.match(text, /Ship today\?/);
  assert.match(text, /Check the release/);

  // So it is for work that has not started yet.
  bot.intents = [child('kept', '/granted', 'c_2')];
  const input = {
    commitmentId: 'c_1',
    title: `Read ${secret}`,
    brief: '',
    doneWhen: '',
    kind: 'review',
    depth: 'light',
    route: 'auto',
    workspace: '/revoked',
  } as const;
  bot.lineup = [{ chat: 'next', input, after: ['kept'] }];
  const linedUp = homeCheckpoint(bot) ?? '';
  assert.doesNotMatch(linedUp, /revoked/);
  assert.match(linedUp, /next for c_1: review, after kept/);
});
