import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotCommand, BotServerEvent } from './bot.js';
import type { ServerEvent } from './events.js';
import type { SessionSummary } from './sessions.js';
import type { TranscriptEvent } from './transcript.js';
import {
  botCommandSchema,
  botEventSchema,
  botServerEventTable,
  isServerEvent,
  serverWireMessage,
} from './wire.js';

const codex = { provider: 'codex' } as const;
const settings = { login: codex, modelId: 'gpt-6.2-sol', reasoningEffort: 'high' } as const;

function summary(patch: Partial<SessionSummary>): SessionSummary {
  return {
    appSessionId: 'chat-1',
    provider: 'codex',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'Fix the auth test',
    goal: '',
    cwd: '/repo',
    autonomy: 'medium',
    phase: 'running',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 2,
    ...patch,
  };
}

const child = summary({
  startedBy: { by: 'bot', botId: 'bot-1', commitmentId: 'c_1' },
  botTools: 'writer-3f9a1c2e',
});
const home = summary({ appSessionId: 'home-1', sessionPurpose: 'bot', botTools: 'home-0b1c2d3e' });

const decision = {
  id: 'd_1',
  revision: 2,
  commitmentId: 'c_1',
  subject: { kind: 'gate-request', chat: 'chat-1', toolCallId: 't1', action: 'Merge PR 904' },
  gate: 'merge-to-main',
  state: 'open',
  createdAt: 3,
} as const;

const row = {
  commitmentId: 'c_1',
  revision: 4,
  title: 'Fix the auth test',
  sourceMessageId: 'm_1',
  status: 'needs-user',
  preview: 'Waiting for your merge decision.',
  criteria: [
    {
      id: 'k1',
      text: 'Required checks pass',
      evidence: 'ci',
      state: 'verified',
      fact: { evidenceId: 'e1', boundTo: '4f2c1e0', summary: '6/6 green', readAt: 5 },
    },
  ],
  blocker: { kind: 'decision', text: 'Merge needs you.', decisionId: 'd_1' },
  changedAt: 6,
  actions: [
    { command: 'bot.commitment.cancel', commitmentId: 'c_1', revision: 4 },
    { command: 'bot.chat.stop', chat: 'chat-1', epoch: 1 },
    { command: 'bot.decision.settle', decisionId: 'd_1', revision: 2 },
  ],
  outputs: [{ kind: 'library', artifactId: 'a1', version: 2 }],
} as const;

const fileRow = {
  ref: { kind: 'workspace', path: '/repo/NOTES.md' },
  title: 'Release notes',
  commitmentId: 'c_1',
  createdAt: 7,
  availability: 'revoked',
} as const;

const delegation = {
  logins: [
    { login: codex, enabled: true },
    { login: { provider: 'droid', droidProfile: 'alt' }, enabled: true },
  ],
  pins: [{ kind: 'review', login: { provider: 'claude' } }],
  depthModels: [{ login: codex, depth: 'deep', modelId: 'gpt-6.2-sol' }],
  workspaces: ['/repo'],
  unmetered: false,
  extraUsage: false,
  claudeShell: false,
  quotaShare: 90,
} as const;

const snapshot = {
  botId: 'bot-1',
  seq: 9,
  paused: false,
  profile: { name: 'Scout', revision: 1 },
  instructions: { text: 'Prefer small PRs.', revision: 3 },
  home: {
    generation: 2,
    activeAppSessionId: 'home-1',
    settings,
    settingsRevision: 5,
    pending: {
      requestId: 'r1',
      changes: { reasoningEffort: 'xhigh' },
      fields: { reasoningEffort: 'pending' },
    },
    busy: true,
    queued: [{ messageId: 'm_2', text: 'Also bump the version.', at: 8 }],
  },
  delegation: { ...delegation, revision: 1 },
  rules: {
    items: [{ id: 'rule-1', gate: 'deploy', workspace: '/repo', text: 'Staging only.' }],
    revision: 1,
  },
  quota: [
    {
      login: { provider: 'droid' },
      pool: 'standard',
      state: 'at-line',
      usedPercent: 92,
      observedAt: 8,
    },
  ],
  customize: [
    {
      provider: 'codex',
      logins: [{ login: codex, label: 'Codex', connected: true }],
      roles: [{ role: 'writer', proven: true, scope: 'Workspace write, no network' }],
      models: [{ id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', efforts: ['high', 'xhigh'] }],
    },
  ],
  decisions: [decision],
  activity: [row],
} as const;

const commands: Record<BotCommand['type'], object> = {
  'bot.open': {},
  'bot.snapshot': {},
  'bot.home.read': { before: 'cursor-1' },
  'bot.home.send': { text: 'Fix the auth test, review PR 904, draft release notes.' },
  'bot.home.stop': {},
  'bot.home.updateSettings': {
    expectedGeneration: 2,
    expectedRevision: 5,
    changes: { login: { provider: 'claude' }, modelId: 'claude-opus-5-5' },
    interrupt: true,
  },
  'bot.activity.list': { status: ['running', 'needs-user'] },
  'bot.activity.read': { commitmentId: 'c_1' },
  'bot.files.list': {},
  'bot.files.open': { ref: { kind: 'library', artifactId: 'a1', version: 2 } },
  'bot.profile.update': { expectedRevision: 1, changes: { name: 'Scout', personality: null } },
  'bot.instructions.update': { expectedRevision: 3, text: '' },
  'bot.delegation.update': {
    expectedRevision: 1,
    delegation,
  },
  'bot.rules.update': { expectedRevision: 1, rules: [{ gate: 'deploy', text: 'Staging only.' }] },
  'bot.pause': {},
  'bot.resume': {},
  'bot.commitment.cancel': { commitmentId: 'c_1', revision: 4 },
  'bot.commitment.pause': { commitmentId: 'c_1', revision: 4 },
  'bot.commitment.resume': { commitmentId: 'c_1', revision: 4 },
  'bot.commitment.steer': { commitmentId: 'c_1', revision: 4, text: 'Skip the flaky test.' },
  'bot.chat.stop': { chat: 'chat-1', epoch: 1 },
  'bot.decision.settle': { decisionId: 'd_1', revision: 2, choice: { kind: 'approve' } },
};

const replies: Record<BotServerEvent['type'], object> = {
  'bot.snapshot': { requestId: 'r1', snapshot },
  'bot.home.page': {
    requestId: 'r1',
    messages: [
      { kind: 'user', id: 'm_1', at: 1, text: 'Fix the auth test', delivery: 'delivered' },
      { kind: 'divider', id: 'm_3', at: 2, segment: 'home-1', settings },
      { kind: 'bot', id: 'm_4', at: 3, text: 'On it.', segment: 'home-1' },
    ],
    nextCursor: 'cursor-0',
  },
  'bot.home.queued': { requestId: 'r1', messageId: 'm_2' },
  'bot.home.settings': { requestId: 'r1', fields: { login: 'pending' }, confirmed: settings },
  'bot.activity.rows': { requestId: 'r1', seq: 9, rows: [row] },
  'bot.activity.detail': {
    requestId: 'r1',
    seq: 9,
    detail: {
      ...row,
      source: { text: 'Fix the auth test', at: 1 },
      timeline: [{ at: 2, kind: 'report', text: 'Done at 4f2c1e0', chat: 'chat-1' }],
      children: [
        {
          chat: 'chat-1',
          epoch: 1,
          role: 'writer',
          kind: 'implement',
          login: codex,
          modelId: 'gpt-6.2-sol',
          state: 'idle',
          title: 'Fix the auth test',
          branch: 'bot/fix-auth-test',
        },
      ],
      pullRequests: [
        {
          url: 'https://github.com/acme/app/pull/905',
          head: '4f2c1e0',
          state: 'open',
          ci: 'passed',
          owner: 'chat-1',
        },
      ],
      decisions: [decision],
    },
  },
  'bot.files.rows': { requestId: 'r1', seq: 9, rows: [fileRow] },
  'bot.files.opened': {
    requestId: 'r1',
    ref: fileRow.ref,
    availability: 'available',
    path: '/repo/NOTES.md',
    changedSince: true,
  },
  'bot.result': {
    requestId: 'r1',
    ok: false,
    code: 'stale',
    message: 'Changed.',
    current: { revision: 5 },
  },
  'bot.batch': {
    botId: 'bot-1',
    seq: 10,
    events: [
      { kind: 'changed', changes: { paused: true, profile: { revision: 2 } } },
      { kind: 'activityChanged', row },
      { kind: 'activityRemoved', commitmentId: 'c_2' },
      {
        kind: 'homeMessage',
        message: { kind: 'bot', id: 'm_5', at: 9, text: 'Done.', segment: 'home-1' },
      },
      {
        kind: 'decisionChanged',
        decision: { ...decision, state: 'approved', result: 'grant-issued' },
      },
      { kind: 'filesChanged', rows: [fileRow] },
    ],
  },
};

const parseCommand = (type: string, fields: object) =>
  botCommandSchema.safeParse({ type, requestId: 'r1', ...fields }).success;

test('every Bot command parses through the command codec', () => {
  assert.deepEqual(Object.keys(commands).sort(), [...botCommandSchema.optionsMap.keys()].sort());
  for (const [type, fields] of Object.entries(commands))
    assert.equal(parseCommand(type, fields), true, type);
});

test('Bot commands refuse titles as targets, unknown fields and empty changes', () => {
  const refused: [string, object][] = [
    ['bot.activity.read', { commitmentId: 'Fix the auth test' }],
    ['bot.decision.settle', { decisionId: 'd_1', revision: 2, choice: 'approve' }],
    ['bot.home.send', { text: '   ' }],
    ['bot.home.send', { text: 'hi', attachments: [] }],
    ['bot.home.updateSettings', { expectedGeneration: 2, expectedRevision: 5, changes: {} }],
    [
      'bot.home.updateSettings',
      {
        expectedGeneration: 2,
        expectedRevision: 5,
        changes: { login: { provider: 'codex', droidProfile: 'alt' } },
      },
    ],
    ['bot.profile.update', { expectedRevision: 1, changes: {} }],
    ['bot.chat.stop', { chat: 'chat-1' }],
  ];
  for (const [type, fields] of refused)
    assert.equal(parseCommand(type, fields), false, `${type} ${JSON.stringify(fields)}`);
});

test('every Bot reply and the Bot batch pass the bridge event codec', () => {
  assert.deepEqual(Object.keys(replies).sort(), Object.keys(botServerEventTable).sort());
  const kinds = replies['bot.batch'] as { events: { kind: string }[] };
  assert.deepEqual(
    kinds.events.map((event) => event.kind).sort(),
    [...botEventSchema.optionsMap.keys()].sort(),
  );
  for (const [type, fields] of Object.entries(replies))
    assert.equal(isServerEvent({ type, ...fields }), true, type);
});

test('a Bot batch must advance seq and carry known events', () => {
  const batch = {
    type: 'bot.batch',
    botId: 'bot-1',
    seq: 1,
    events: [{ kind: 'activityRemoved', commitmentId: 'c_1' }],
  };
  assert.equal(isServerEvent(batch), true);
  assert.equal(isServerEvent({ ...batch, seq: 0 }), false);
  assert.equal(isServerEvent({ ...batch, events: [] }), false);
  assert.equal(isServerEvent({ ...batch, events: [{ kind: 'progress' }] }), false);
});

test('Bot Home and Bot child summaries pass the session codecs', () => {
  const snapshotMessage = {
    type: 'bridge.snapshot',
    generation: 'g1',
    lastSeq: 0,
    reason: 'generation_changed',
    snapshot: {
      runtime: { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false },
      sessions: [home, child],
      children: [],
      processes: {},
      persistence: { durable: true, hadUnflushedWork: false },
      interrupted: [],
    },
  };
  assert.notEqual(serverWireMessage(snapshotMessage), null);
  const listed: ServerEvent = {
    type: 'sessions.list',
    sessions: [home, child],
    earlierSessionsByCwd: {},
  };
  assert.equal(isServerEvent(listed), true);
});

test('Bot tools must match the session that holds them', () => {
  const mismatched = [
    summary({ botTools: 'reader-3f9a1c2e' }),
    { ...child, botTools: 'home-3f9a1c2e' },
    { ...home, sessionPurpose: 'chat' },
    { ...child, botTools: 'writer-xyz' },
    { ...child, startedBy: { by: 'bot', botId: 'bot-1', commitmentId: 'Fix the auth test' } },
  ];
  for (const session of mismatched)
    assert.equal(
      isServerEvent({ type: 'session.updated', session }),
      false,
      JSON.stringify(session),
    );
});

test('delivery ids and Bot answers travel only on user rows', () => {
  const userRow: TranscriptEvent = {
    id: 'e1',
    appSessionId: 'chat-1',
    sourceSessionId: 'chat-1',
    role: 'primary',
    ts: 1,
    kind: 'text',
    text: 'Yes, keep the refresh race in scope.',
    author: 'user',
    deliveryId: 'dl_1',
    answeredBy: { kind: 'bot', homeGeneration: 2 },
  };
  assert.equal(isServerEvent({ type: 'event.appended', event: userRow }), true);
  const agentRow = { ...userRow, author: undefined };
  assert.equal(isServerEvent({ type: 'event.appended', event: agentRow }), false);
});
