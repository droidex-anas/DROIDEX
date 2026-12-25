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
  subject: {
    kind: 'gate-request',
    chat: 'chat-1',
    toolCallId: 't1',
    action: 'Merge PR 904',
    reason: 'It is green',
  },
  gate: 'merge-to-main',
  state: 'open',
  awaitsUser: true,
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
  blocker: { text: 'Merge needs you.', decisionId: 'd_1' },
  changedAt: 6,
  actions: [
    { command: 'bot.commitment.cancel', commitmentId: 'c_1', revision: 4 },
    { command: 'bot.chat.stop', chat: 'chat-1', epoch: 1 },
    { command: 'bot.decision.settle', decisionId: 'd_1', revision: 2 },
  ],
  outputs: [{ kind: 'library', artifactId: 'a1', version: 2 }],
} as const;

const fileRow = {
  ref: { kind: 'workspace', outputId: 'o_1', path: '/repo/NOTES.md' },
  type: 'file',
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
  quotaShare: 90,
} as const;

const transcriptRow = {
  id: 'e_1',
  appSessionId: 'chat-1',
  sourceSessionId: 'chat-1',
  role: 'primary',
  kind: 'text',
  ts: 5,
  text: 'Running the tests.',
} as const;

const snapshot = {
  botId: 'bot-1',
  seq: 9,
  paused: false,
  profile: { name: 'Scout', revision: 1 },
  instructions: { text: 'Prefer small PRs.', limit: 4_000, revision: 3 },
  memory: { items: [{ id: 'm_1', text: 'Reviews happen on Fridays.', at: 4 }], revision: 2 },
  reminders: [{ id: 'w_1', at: 9, repeat: 'weekdays', text: 'Morning summary' }],
  home: {
    generation: 2,
    activeAppSessionId: 'home-1',
    settings,
    settingsRevision: 5,
    request: {
      requestId: 'r1',
      changes: { modelId: 'gpt-6.2-sol', reasoningEffort: null },
      fields: { modelId: { state: 'applied' }, reasoningEffort: { state: 'pending' } },
    },
    busy: true,
    queued: [{ messageId: 'm_2', text: 'Also bump the version.', at: 8 }],
    waiting: { what: 'updates', reason: 'Codex is at 92% of its week.', until: 20 },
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
      logins: [{ login: codex, label: 'Codex', connected: false, reason: 'Not signed in.' }],
      roles: [{ role: 'writer', available: true, scope: 'Workspace write, no network' }],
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
  'bot.home.withdraw': { messageId: 'm_2' },
  'bot.home.stop': {},
  'bot.home.react': { messageId: 'm_4', reaction: '❤️' },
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
  'bot.memory.update': {
    expectedRevision: 2,
    items: [{ id: 'm_1', text: 'Fridays.' }, { text: 'x' }],
  },
  'bot.reminder.cancel': { reminderId: 'w_1' },
  'bot.delegation.update': {
    expectedRevision: 1,
    delegation,
  },
  'bot.rules.update': { expectedRevision: 1, rules: [{ gate: 'deploy', text: 'Staging only.' }] },
  'bot.pause': {},
  'bot.resume': {},
  'bot.restart': {},
  'bot.commitment.cancel': { commitmentId: 'c_1', revision: 4 },
  'bot.commitment.pause': { commitmentId: 'c_1', revision: 4 },
  'bot.commitment.resume': { commitmentId: 'c_1', revision: 4 },
  'bot.commitment.steer': { commitmentId: 'c_1', revision: 4, text: 'Skip the flaky test.' },
  'bot.chat.read': { chat: 'chat-1', before: 'v2:0:12:0' },
  'bot.chat.updateSettings': {
    expectedRevision: 1,
    chat: 'chat-1',
    epoch: 1,
    changes: { modelId: 'gpt-6-luna', autonomy: 'low' },
  },
  'bot.chat.stop': { chat: 'chat-1', epoch: 1 },
  'bot.decision.settle': { decisionId: 'd_1', revision: 2, choice: { kind: 'approve' } },
};

const replies: Record<BotServerEvent['type'], object> = {
  'bot.snapshot': { requestId: 'r1', snapshot },
  'bot.home.page': {
    requestId: 'r1',
    messages: [
      {
        kind: 'user',
        id: 'm_1',
        at: 1,
        text: 'Fix the auth test',
        delivery: 'delivered',
        reaction: '👍',
      },
      { kind: 'divider', id: 'm_3', at: 2, segment: 'home-1', settings },
      { kind: 'bot', id: 'm_4', at: 3, text: 'On it.', segment: 'home-1' },
      {
        kind: 'notice',
        id: 'm_6',
        at: 4,
        text: 'You have used your session limit.',
        segment: 'home-1',
        limit: { window: 'five_hour', resetsAt: 20 },
      },
    ],
    nextCursor: 'cursor-0',
  },
  'bot.home.queued': { requestId: 'r1', messageId: 'm_2' },
  'bot.home.settings': {
    requestId: 'r1',
    fields: { login: { state: 'pending' } },
    confirmed: settings,
  },
  'bot.activity.rows': { requestId: 'r1', seq: 9, rows: [row] },
  'bot.activity.detail': {
    requestId: 'r1',
    seq: 9,
    detail: {
      ...row,
      goal: 'The auth test passes on CI.',
      scope: 'The auth package',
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
          autonomy: 'medium',
          settingsRevision: 1,
          pending: { modelId: 'gpt-6-luna', autonomy: 'low' },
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
      chats: [{ chat: 'chat-2', handled: true }],
      decisions: [decision],
    },
  },
  'bot.files.rows': { requestId: 'r1', seq: 9, rows: [fileRow] },
  'bot.files.opened': {
    requestId: 'r1',
    ref: fileRow.ref,
    availability: 'available',
    path: '/repo/NOTES.md',
    root: '/repo',
    changedSince: true,
  },
  'bot.chat.page': {
    requestId: 'r1',
    chat: 'chat-1',
    rows: [transcriptRow],
    nextCursor: 'v2:0:4:0',
  },
  'bot.chat.settings': {
    requestId: 'r1',
    chat: 'chat-1',
    fields: {
      modelId: { state: 'pending' },
      autonomy: { state: 'rejected', reason: 'Autonomy only lowers.' },
    },
    settingsRevision: 2,
  },
  'bot.decision.settled': {
    requestId: 'r1',
    seq: 11,
    decision: {
      ...decision,
      revision: 3,
      state: 'approved',
      settlement: { by: 'user', choice: { kind: 'approve' }, at: 10 },
      result: 'callback-settled',
    },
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
  'bot.chat.live': { chat: 'chat-1', row: transcriptRow },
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
    ['bot.files.open', { ref: { kind: 'workspace', path: '/repo/NOTES.md' } }],
  ];
  for (const [type, fields] of refused)
    assert.equal(parseCommand(type, fields), false, `${type} ${JSON.stringify(fields)}`);
});

const overTheWire = (message: object): unknown => JSON.parse(JSON.stringify(message));

test('Bot replies reach the asking client directly, and the rest only on the ordered stream', () => {
  assert.deepEqual(Object.keys(replies).sort(), Object.keys(botServerEventTable).sort());
  const { events } = replies['bot.batch'] as { events: { kind: string }[] };
  assert.deepEqual(
    events.map((event) => event.kind).sort(),
    [...botEventSchema.optionsMap.keys()].sort(),
  );
  for (const [type, fields] of Object.entries(replies)) {
    const isReply = type !== 'bot.batch' && type !== 'bot.chat.live';
    assert.equal(serverWireMessage(overTheWire({ type, ...fields })) !== null, isReply, type);
  }

  const batch = { type: 'bot.batch', ...replies['bot.batch'] };
  const envelope = overTheWire({
    type: 'events.batch',
    generation: 'g1',
    firstSeq: 4,
    lastSeq: 6,
    events: [
      { seq: 4, event: batch },
      {
        seq: 5,
        event: { ...batch, seq: 11, events: [{ kind: 'activityRemoved', commitmentId: 'c_3' }] },
      },
      { seq: 6, event: { type: 'bot.chat.live', ...replies['bot.chat.live'] } },
    ],
  });
  const received = serverWireMessage(envelope);
  assert.equal(received?.type, 'events.batch');
  if (received?.type !== 'events.batch') return;
  assert.deepEqual(
    received.events.map(({ event }) => isServerEvent(event) && event.type),
    ['bot.batch', 'bot.batch', 'bot.chat.live'],
  );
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

test('Home settings reset effort alone and keep each field outcome after settling', () => {
  const update = (changes: object) =>
    parseCommand('bot.home.updateSettings', {
      expectedGeneration: 2,
      expectedRevision: 5,
      changes,
    });
  assert.equal(update({ reasoningEffort: null }), true);

  const settled = (request: object) =>
    isServerEvent({
      type: 'bot.batch',
      botId: 'bot-1',
      seq: 12,
      events: [{ kind: 'changed', changes: { home: { ...snapshot.home, request } } }],
    });
  const changes = { modelId: 'claude-opus-5-5', reasoningEffort: 'max' };
  assert.equal(
    settled({
      requestId: 'r1',
      changes,
      fields: {
        modelId: { state: 'applied' },
        reasoningEffort: { state: 'rejected', reason: 'Claude Opus 5.5 has no max effort.' },
      },
    }),
    true,
  );
  assert.equal(
    settled({ requestId: 'r1', changes, fields: { reasoningEffort: { state: 'rejected' } } }),
    false,
  );
  assert.equal(
    settled({ requestId: 'r1', changes, fields: { modelId: { state: 'applied' } } }),
    false,
  );

  const firstReceipt = (outcome: object) =>
    serverWireMessage(
      overTheWire({
        type: 'bot.home.settings',
        requestId: 'r1',
        fields: { login: outcome, modelId: outcome },
      }),
    );
  assert.notEqual(firstReceipt({ state: 'pending' }), null);
  assert.notEqual(firstReceipt({ state: 'rejected', reason: 'Codex is not signed in.' }), null);
  assert.equal(firstReceipt({ state: 'applied' }), null);
});

test('a settled reply names how the decision settled, and an open one is refused', () => {
  const settled = (patch: object) =>
    serverWireMessage(
      overTheWire({
        type: 'bot.decision.settled',
        requestId: 'r1',
        seq: 11,
        decision: { ...decision, revision: 3, ...patch },
      }),
    );
  const deferred = {
    state: 'deferred',
    settlement: { by: 'user', choice: { kind: 'later' }, at: 10 },
  };
  assert.notEqual(settled(deferred), null);
  assert.equal(settled({}), null);
  assert.equal(settled({ ...deferred, state: 'open' }), null);
  assert.equal(settled({ ...deferred, state: 'approved' }), null);
  const always = { by: 'user', choice: { kind: 'always' }, at: 10 };
  assert.notEqual(settled({ state: 'approved', settlement: always }), null);
});

test('a decision view never carries the durable record', () => {
  const durable = { ...decision, policyRevision: 1, bindingEpoch: 2 };
  const changed = (value: object) =>
    isServerEvent({
      type: 'bot.batch',
      botId: 'bot-1',
      seq: 12,
      events: [{ kind: 'decisionChanged', decision: value }],
    });
  assert.equal(changed(decision), true);
  assert.equal(changed(durable), false);
});

test('Home text keeps its indentation', () => {
  const text = '  keep\n    this indented\n';
  assert.deepEqual(botCommandSchema.parse({ type: 'bot.home.send', requestId: 'r1', text }), {
    type: 'bot.home.send',
    requestId: 'r1',
    text,
  });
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
      approvals: [],
      questions: [],
      secrets: [],
    },
  };
  assert.notEqual(serverWireMessage(snapshotMessage), null);
  const listed: ServerEvent = {
    type: 'sessions.list',
    sessions: [home, child],
  };
  assert.equal(isServerEvent(listed), true);
});

test('Bot ownership must be whole and match the session that holds it', () => {
  const mismatched = [
    summary({ botTools: 'reader-3f9a1c2e' }),
    { ...home, botTools: undefined },
    { ...child, botTools: undefined },
    { ...home, startedBy: { by: 'chat', appSessionId: 'chat-1', reportBack: true } },
    { ...child, sessionPurpose: 'bot' },
    { ...child, sessionPurpose: 'assistant' },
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
