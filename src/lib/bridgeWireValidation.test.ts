import assert from 'node:assert/strict';
import test from 'node:test';

import { isServerEvent, serverWireMessage } from './bridgeWireValidation';

function assertAccepted(event: unknown): void {
  assert.equal(isServerEvent(event), true, JSON.stringify(event));
}

function assertRejected(event: unknown): void {
  assert.equal(isServerEvent(event), false, JSON.stringify(event));
}

test('catalog updates accept supported catalogs and reject unknown catalogs', () => {
  for (const catalog of ['models', 'skills']) {
    assertAccepted({ type: 'catalog.updated', catalog, items: [] });
    assertRejected({ type: 'catalog.updated', catalog, items: [{}] });
    assertRejected({ type: 'catalog.updated', catalog, items: null });
  }
  for (const catalog of ['tools', 'unknown', undefined]) {
    assertRejected({ type: 'catalog.updated', catalog, items: [] });
  }
});

test('canvas asset replies accept owned images and reject malformed metadata', () => {
  const asset = {
    assetId: 'a'.repeat(64),
    mediaType: 'image/png',
    byteLength: 512,
    width: 32,
    height: 16,
  };
  const result = { type: 'canvas.result', requestId: 'assets-1', ok: true };
  assertAccepted({ ...result, reply: { kind: 'assets', assets: [asset] } });
  assertAccepted({
    ...result,
    reply: { kind: 'assets', assets: [{ ...asset, mediaType: 'image/svg+xml' }] },
  });
  assertAccepted({ ...result, reply: { kind: 'assets', assets: [] } });
  for (const malformed of [
    { ...asset, assetId: 'not-an-image-digest' },
    { ...asset, mediaType: 'image/gif' },
    { ...asset, byteLength: 0 },
    { ...asset, width: 1.5 },
    { ...asset, height: 8193 },
  ]) {
    assertRejected({ ...result, reply: { kind: 'assets', assets: [malformed] } });
  }
});

test('interaction wire validation preserves rich questions and approval eligibility', () => {
  const request = {
    appSessionId: 'app',
    requestId: 'approval',
    kind: 'edit',
    title: 'Update file',
    detail: '/a.ts',
    diff: '-old\n+new',
    canAlwaysAllow: false,
    raw: {},
  };
  assertAccepted({ type: 'approval.requested', request });
  assertRejected({
    type: 'approval.requested',
    request: { ...request, canAlwaysAllow: undefined },
  });
  assertRejected({
    type: 'approval.requested',
    request: { ...request, kind: 'unknown-permission' },
  });
  const question = {
    appSessionId: 'app',
    requestId: 'question',
    questions: [
      {
        index: 0,
        question: 'Choose',
        header: 'Features',
        multiSelect: true,
        options: [{ label: 'Search', description: 'Find records' }],
      },
    ],
  };
  assertAccepted({ type: 'question.requested', question });
  assertRejected({
    type: 'question.requested',
    question: { ...question, questions: [{ ...question.questions[0], options: ['Search'] }] },
  });
  const settled = { type: 'interaction.cancelled', appSessionId: 'app', requestId: 'approval' };
  assertAccepted(settled);
  assertAccepted({ ...settled, answeredByUser: true });
  assertRejected({ ...settled, answeredByUser: 'true' });
});

test('accepts provider statuses and rejects unknown providers or readiness', () => {
  const model = {
    id: 'droid-core',
    displayName: 'Droid Core',
    isCustom: false,
    supportedReasoningEfforts: ['low', 'high'],
  };
  const status = { provider: 'droid', readiness: 'ready', message: 'ok', models: [model] };
  const providerStatus = (statuses: unknown) => ({ type: 'provider.status', statuses });
  assertAccepted(providerStatus([status]));
  assertAccepted(providerStatus([{ ...status, provider: 'devin' }]));
  assertAccepted(providerStatus([{ ...status, defaultModelId: 'droid-core' }]));
  assertAccepted(
    providerStatus([
      {
        ...status,
        models: [{ ...model, costTier: 'premium', costSummary: 'Billed at the highest tier.' }],
      },
    ]),
  );
  for (const malformed of [
    { ...status, provider: 'aider' },
    { ...status, readiness: 'busy' },
    { ...status, models: [{ ...model, id: '' }] },
    { ...status, models: [{ ...model, supportedReasoningEfforts: [7] }] },
    { ...status, models: [{ ...model, costTier: '' }] },
    { ...status, models: [{ ...model, costTier: 7 }] },
    { ...status, models: [{ ...model, costSummary: 7 }] },
    { ...status, message: 7 },
    { ...status, defaultModelId: 7 },
  ]) {
    assertRejected(providerStatus([malformed]));
  }
  assertRejected(providerStatus({}));
});

test('Harness CLI reports and install and update outcomes pass the bridge boundary', () => {
  assertAccepted({ type: 'harness.cli.report', clis: [{ provider: 'devin', installed: false }] });
  assertAccepted({
    type: 'harness.cli.report',
    clis: [{ provider: 'opencode', installed: false }],
  });
  assertAccepted({
    type: 'harness.cli.install.progress',
    provider: 'devin',
    stream: 'stdout',
    line: 'Installing',
  });
  assertAccepted({ type: 'harness.cli.install.done', provider: 'devin', ok: true, exitCode: 0 });
  assertAccepted({ type: 'harness.cli.update.done', provider: 'devin', ok: false });
  assertRejected({ type: 'harness.cli.report', clis: [{ provider: 'unknown', installed: false }] });
});

test('search results require the indexing flag and object rows; object payloads reject arrays', () => {
  const search = { type: 'sessions.searchResults', requestId: 'req-1', results: [] };
  assertRejected(search);
  assertAccepted({ ...search, indexingIncomplete: false });
  assertRejected({ ...search, results: [[]], indexingIncomplete: false });
  assertRejected({ type: 'settings.defaults', defaults: [] });
  assertAccepted({ type: 'settings.defaults', defaults: {} });
});

test('session lists accept either catalog completion boolean', () => {
  const session = {
    appSessionId: 'app-1',
    provider: 'droid',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'Chat',
    goal: '',
    cwd: '/repo',
    autonomy: 'low',
    phase: 'paused',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  for (const catalogComplete of [undefined, true, false]) {
    assertAccepted({
      type: 'sessions.list',
      sessions: [session],
      earlierSessionsByCwd: {},
      ...(catalogComplete === undefined ? {} : { catalogComplete }),
    });
  }
  assertRejected({
    type: 'sessions.list',
    sessions: [session],
    earlierSessionsByCwd: {},
    catalogComplete: 'true',
  });
});

test('rejects malformed features in session summaries and mission updates', () => {
  const malformedFeature = { status: 'pending' };
  const session = {
    appSessionId: 'app-1',
    sessionPurpose: 'mission-control',
    interactionMode: 'agi',
    role: 'primary',
    title: 'Mission',
    goal: 'Ship safely',
    cwd: '/repo',
    autonomy: 'high',
    phase: 'running',
    features: [malformedFeature],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 1,
  };

  assertRejected({ type: 'session.updated', session });
  assertRejected({ type: 'mission.features', appSessionId: 'app-1', features: [malformedFeature] });
});

test('validates complete automation snapshot records', () => {
  const draft = {
    title: 'Morning summary',
    prompt: 'Summarize the repository.',
    target: { kind: 'new-session' },
    files: [],
    workspaceCwd: '/repo',
    executionMode: 'worktree',
    enabled: true,
    schedule: { kind: 'daily', time: '09:00' },
    timezone: 'UTC',
    modelId: 'model-a',
    reasoningEffort: 'high',
    autonomy: 'low',
  };
  const automation = {
    id: 'automation-1',
    ...draft,
    nextRunAt: 2,
    lastRunAt: 1,
    lastRunStatus: 'completed',
    lastRunError: null,
    lastRunDurationMs: 100,
    lastAppSessionId: 'session-1',
    completedAt: null,
    createdAt: 1,
    updatedAt: 2,
  };
  const run = {
    id: 'run-1',
    automationId: automation.id,
    automation: {
      id: automation.id,
      title: automation.title,
      prompt: automation.prompt,
      target: automation.target,
      files: automation.files,
      workspaceCwd: automation.workspaceCwd,
      executionMode: automation.executionMode,
      timezone: automation.timezone,
      modelId: automation.modelId,
      reasoningEffort: automation.reasoningEffort,
      autonomy: automation.autonomy,
    },
    scheduledAt: 1,
    requestedAt: 1,
    trigger: 'manual',
    status: 'completed',
    startedAt: 1,
    finishedAt: 2,
    clientRef: 'automation:run-1',
    appSessionId: 'session-1',
    resolvedCwd: '/repo/.worktrees/run-1',
    error: null,
    effectiveModelId: 'model-a',
    effectiveReasoningEffort: 'high',
    selectionVerified: true,
  };
  const proposal = {
    id: 'proposal-1',
    sourceAppSessionId: 'source-1',
    draft,
    status: 'confirmed',
    missingFields: [],
    automationId: automation.id,
    createdAt: 1,
    updatedAt: 2,
    confirmedAt: 2,
  };
  const snapshot = {
    automations: [automation],
    runs: [run],
    proposals: [proposal],
    sessionOrigins: {
      'session-1': {
        automationId: automation.id,
        automationTitle: automation.title,
        runId: run.id,
        trigger: 'manual',
      },
    },
    queuedRunCount: 0,
    activeRunCount: 0,
    scheduler: { ready: true, nextWakeAt: null, activeRunId: null },
  };
  assertAccepted({ type: 'automations.snapshot', snapshot });

  const malformed = [
    { ...snapshot, automations: [{ id: automation.id }] },
    { ...snapshot, runs: [{ id: run.id }] },
    { ...snapshot, proposals: [{ id: proposal.id }] },
    {
      ...snapshot,
      automations: [{ ...automation, schedule: { kind: 'hourly', minute: 60 } }],
    },
    {
      ...snapshot,
      runs: [{ ...run, automation: { ...run.automation, reasoningEffort: 'turbo' } }],
    },
    {
      ...snapshot,
      proposals: [{ ...proposal, draft: { ...draft, executionMode: 'remote' } }],
    },
    {
      ...snapshot,
      automations: [{ ...automation, timezone: 'Not/A_Timezone' }],
    },
    {
      ...snapshot,
      automations: [{ ...automation, schedule: { kind: 'daily', time: '9:00' } }],
    },
    {
      ...snapshot,
      automations: [{ ...automation, schedule: { kind: 'cron', expression: '61 * * * *' } }],
    },
    {
      ...snapshot,
      sessionOrigins: { 'session-1': { automationId: automation.id, runId: run.id } },
    },
    { ...snapshot, scheduler: { ...snapshot.scheduler, nextWakeAt: Number.NaN } },
  ];
  for (const candidate of malformed) {
    assertRejected({ type: 'automations.snapshot', snapshot: candidate });
  }
});

test('child history refresh preserves its mode and rejects malformed targeting', () => {
  const history = {
    type: 'session.history',
    appSessionId: 'parent',
    childSessionId: 'child',
    mode: 'refresh',
    progress: [],
    transcripts: [],
  };
  assertAccepted(history);
  assertRejected({ ...history, mode: 'unknown' });
  assertRejected({ ...history, childSessionId: 7 });
  assertRejected({ ...history, childSessionId: undefined });
});

test('validates automation command results by outcome', () => {
  const result = { type: 'automations.result', requestId: 'request-1' };
  assertAccepted({ ...result, ok: true, runId: 'run-1' });
  assertAccepted({ ...result, ok: false, error: 'Automation not found.' });
  assertRejected({ ...result, ok: false });
  assertRejected({ ...result, ok: true, runId: 4 });
});

test('project events accept the shapes the runtime sends and reject malformed ones', () => {
  const project = {
    id: 'project-1',
    name: 'Ship search',
    goal: 'Make search fast',
    cwd: '/repo',
    folder: '/projects/project-1',
    lead: { provider: 'droid', appSessionId: 'app-1' },
    earlierLeads: [{ provider: 'claude', appSessionId: 'app-0' }],
    tasks: [
      {
        id: 'T1',
        workers: [
          {
            id: 'W1',
            label: 'builder',
            harness: 'droid',
            appSessionId: 'app-2',
            pullRequestUrl: 'https://github.com/o/r/pull/1',
            state: 'working',
            lastReport: 'Indexed the catalogue.',
          },
        ],
        state: 'working',
      },
    ],
    waiting: [
      { id: 'w1', kind: 'question', taskId: 'T1', text: 'Ship?', options: [], createdAt: 1 },
    ],
    createdAt: 1,
    updatedAt: 2,
  };
  assertAccepted({ type: 'projects.snapshot', projects: [project] });
  for (const change of [
    { lead: { provider: 'x' } },
    { earlierLeads: [{ provider: 'x' }] },
    { folder: '' },
    { tasks: [{ ...project.tasks[0], state: 'stuck' }] },
    { waiting: [{ ...project.waiting[0], kind: 'gossip' }] },
  ]) {
    assertRejected({ type: 'projects.snapshot', projects: [{ ...project, ...change }] });
  }

  const [working] = project.tasks;
  const plannedWorker = { ...working, workers: [{ ...working.workers[0], state: 'planned' }] };
  assertRejected({ type: 'projects.snapshot', projects: [{ ...project, tasks: [plannedWorker] }] });
  const twice = { ...project, tasks: [working, { ...working, id: 'T2' }] };
  assertRejected({ type: 'projects.snapshot', projects: [twice] });

  const result = { type: 'project.result', requestId: 'request-1' };
  assertAccepted({ ...result, ok: true });
  assertAccepted({ ...result, ok: true, project });
  assertAccepted({ ...result, ok: false, error: 'Project not found.' });
  assertRejected({ ...result, ok: false });
  assertRejected({ ...result, ok: true, project: { ...project, archivedAt: 'yesterday' } });

  const files = { type: 'project.files.result', requestId: 'request-2', ok: true };
  assertAccepted({ ...files, files: [{ path: 'PLAN.md', version: 'v1', updatedAt: 3 }] });
  assertRejected({ ...files, files: [{ path: 'PLAN.md', updatedAt: 3 }] });

  const file = { type: 'project.file.result', requestId: 'request-3', ok: true, path: 'PLAN.md' };
  assertAccepted({ ...file, content: '', version: 'v1' });
  assertRejected({ ...file, content: null, version: 'v1' });

  const plan = { type: 'project.plan.result', requestId: 'request-4', ok: true };
  const task = {
    id: 'T1',
    title: 'Index',
    owner: 'builder',
    harness: 'codex',
    order: 1,
    doneWhen: 'Tests pass',
    assumptions: [],
  };
  assertAccepted({ ...plan, plan: null });
  assertAccepted({ ...plan, plan: { goal: 'Fast search', tasks: [task] } });
  assertRejected({ ...plan, plan: { goal: 'Fast search', tasks: [{ ...task, harness: 'x' }] } });
});
test('validates session.processes events and rejects malformed process entries', () => {
  const process = {
    pid: 123,
    name: 'ripgrep',
    command: 'rg foo',
    originCommand: 'rg foo &',
    startedAt: 1,
    ports: [],
  };
  const sessionProcesses = (entry: unknown) => ({
    type: 'session.processes',
    appSessionId: 'app-1',
    processes: [entry],
  });
  assertAccepted(sessionProcesses(process));
  assertAccepted(sessionProcesses({ ...process, managedId: 'managed-1' }));
  assertAccepted({ type: 'sessions.processes', processes: { 'app-1': [process] } });
  assertRejected(sessionProcesses({ ...process, managedId: '' }));
  assertRejected(sessionProcesses({ ...process, managedId: 123 }));
  const malformed = { ...process, originCommand: 123 };
  assertRejected(sessionProcesses(malformed));
  assertRejected({ type: 'sessions.processes', processes: { 'app-1': [malformed] } });
  assert.equal(
    serverWireMessage({
      type: 'bridge.snapshot',
      generation: 'generation-1',
      lastSeq: 1,
      reason: 'replay_unavailable',
      snapshot: {
        runtime: { mode: 'cli_auth', droidPath: '/bin/droid', apiKeyConfigured: false },
        sessions: [],
        children: [],
        processes: { 'app-1': [malformed] },
        persistence: { durable: true, hadUnflushedWork: false },
        interrupted: [],
      },
    }),
    null,
  );
  // pid feeds session.processes.stop, so a non-integer or out-of-range number
  // must not reach the reducer either.
  for (const pid of ['not-a-number', 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertRejected(sessionProcesses({ ...process, pid }));
  }
  assertRejected(sessionProcesses({ ...process, ports: ['8080', null] }));
  assertRejected(sessionProcesses({ ...process, ports: [0] }));
  assertRejected(sessionProcesses({ ...process, startedAt: -1 }));
});

test('accepts sidebar row requests and rejects unknown queries', () => {
  const request = (query: unknown) => ({
    type: 'sidebar.request',
    request: { requestId: 'r-1', expiresAt: 4_000, query },
  });
  assertAccepted(request({ kind: 'rows' }));
  assertAccepted(request({ kind: 'rows', appSessionIds: ['chat-a'] }));
  assertRejected(request({ kind: 'unknown' }));
});

test('the chat preferences on a summary accept only their own values', () => {
  const summary = {
    appSessionId: 'app-fast',
    provider: 'codex',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    role: 'primary',
    title: 'Fast',
    goal: '',
    cwd: '',
    autonomy: 'low',
    phase: 'paused',
    features: [],
    tokensIn: 0,
    tokensOut: 0,
    contextTokens: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  const updated = (session: Record<string, unknown>) => ({ type: 'session.updated', session });
  for (const fastMode of [true, false, undefined])
    assertAccepted(updated({ ...summary, fastMode }));
  for (const fastMode of ['true', 1, null]) assertRejected(updated({ ...summary, fastMode }));
  for (const contextWindowTokens of [200000, 1000000, undefined])
    assertAccepted(updated({ ...summary, contextWindowTokens }));
  for (const contextWindowTokens of [500000, '200000', null])
    assertRejected(updated({ ...summary, contextWindowTokens }));
});

test('transient transcript events accept only the literal true or an absent flag', () => {
  const event = {
    id: 'event-1',
    appSessionId: 'app-1',
    sourceSessionId: 'provider-1',
    role: 'primary',
    kind: 'status',
    ts: 1,
  };
  for (const transient of [undefined, true]) {
    assertAccepted({ type: 'event.appended', event: { ...event, transient } });
  }
  for (const transient of ['false', false, 1, null]) {
    assertRejected({ type: 'event.appended', event: { ...event, transient } });
  }
  // A prompt's pinned frames are names the bubble maps over, so nothing else gets in.
  assertAccepted({ type: 'event.appended', event: { ...event, canvasFrames: ['Pricing · Wide'] } });
  for (const canvasFrames of ['Pricing · Wide', [1], [null], {}]) {
    assertRejected({ type: 'event.appended', event: { ...event, canvasFrames } });
  }
  // Its tagged components are chip labels, checked the same way.
  assertAccepted({
    type: 'event.appended',
    event: { ...event, canvasComponents: ['Button · Acme'] },
  });
  for (const canvasComponents of ['Button', [1], [null], {}]) {
    assertRejected({ type: 'event.appended', event: { ...event, canvasComponents } });
  }
  // An artifact card opens the canvas and frame its activity names.
  const canvasActivity = {
    toolUseId: 'call-1',
    action: 'create',
    designIds: ['design-1'],
    state: 'completed',
    message: 'Created Hey',
    canvasId: 'canvas-1',
    title: 'Hey',
    firstArtifact: true,
  };
  assertAccepted({ type: 'event.appended', event: { ...event, canvasActivity } });
  const designSystem = { id: 'droidex', version: 2, status: 'proposed' };
  assertAccepted({
    type: 'event.appended',
    event: { ...event, canvasActivity: { ...canvasActivity, designSystem } },
  });
  for (const wrong of [
    { canvasId: 1 },
    { designIds: 'design-1' },
    { firstArtifact: false },
    { designSystem: { ...designSystem, version: 0 } },
    { designSystem: { ...designSystem, status: 'accepted' } },
  ]) {
    assertRejected({
      type: 'event.appended',
      event: { ...event, canvasActivity: { ...canvasActivity, ...wrong } },
    });
  }
});

test('native text updates require message identity and explicit delta or snapshot semantics', () => {
  const event = {
    id: 'event-1',
    appSessionId: 'app-1',
    sourceSessionId: 'child-1',
    role: 'worker',
    kind: 'text',
    ts: 1,
    text: 'A complete reply',
  };
  for (const kind of ['text', 'thinking']) {
    for (const updateKind of ['delta', 'snapshot']) {
      assertAccepted({
        type: 'event.appended',
        event: { ...event, kind, textUpdate: { messageId: 'native-item-1', kind: updateKind } },
      });
    }
  }
  for (const textUpdate of [
    null,
    'native-item-1',
    { messageId: '', kind: 'delta' },
    { messageId: 1, kind: 'delta' },
    { messageId: 'native-item-1' },
    { messageId: 'native-item-1', kind: 'append' },
  ]) {
    assertRejected({ type: 'event.appended', event: { ...event, textUpdate } });
  }
  for (const overrides of [
    { kind: 'tool_call' },
    { author: 'user' },
    { author: 'assistant' },
    { spoken: true },
    { spoken: 'yes' },
    { text: undefined },
  ]) {
    assertRejected({
      type: 'event.appended',
      event: {
        ...event,
        ...overrides,
        textUpdate: { messageId: 'native-item-1', kind: 'snapshot' },
      },
    });
  }
});

test('droidproxy reports and outcomes accept known providers and phases only', () => {
  const account = {
    provider: 'codex',
    id: 'codex-dev.json',
    email: 'dev@example.com',
    disabled: false,
  };
  const provider = { provider: 'codex', enabled: true, canLoginHere: true, accounts: [account] };
  const status = {
    appInstalled: true,
    proxyRunning: true,
    backendRunning: true,
    loginBinaryAvailable: true,
    metaContributorMode: false,
    factoryModelCount: 12,
    factoryModelsInstalled: true,
    providers: [provider],
  };
  const report = (overrides: Record<string, unknown>) => ({
    type: 'droidproxy.report',
    status: { ...status, ...overrides },
  });
  for (const overrides of [
    {},
    { loginInProgress: 'codex' },
    { installInProgress: 'downloading' },
    { installUnavailable: 'unsupported-arch' },
  ]) {
    assertAccepted(report(overrides));
  }
  for (const overrides of [
    { providers: [{ ...provider, provider: 'cursor' }] },
    { providers: [{ ...provider, accounts: [{ ...account, disabled: 'no' }] }] },
    { factoryModelCount: undefined },
    { loginInProgress: 'cursor' },
    { installInProgress: 'seeding' },
    { installUnavailable: 'windows-rt' },
  ]) {
    assertRejected(report(overrides));
  }

  const accountUpdate = {
    type: 'droidproxy.account.updated',
    provider: 'codex',
    id: 'codex-dev.json',
  };
  for (const event of [
    { ...accountUpdate, enabled: false, ok: true },
    { type: 'droidproxy.login.started', provider: 'kimi' },
    { type: 'droidproxy.login.done', provider: 'kimi', ok: true },
    { type: 'droidproxy.login.done', provider: 'kimi', ok: false, cancelled: true },
    { type: 'droidproxy.factoryModels.applied', ok: true, applied: 12, removed: 12 },
    {
      type: 'droidproxy.install.progress',
      phase: 'downloading',
      receivedBytes: 1024,
      totalBytes: 2048,
    },
    { type: 'droidproxy.install.progress', phase: 'launching' },
    { type: 'droidproxy.install.done', ok: true },
    { type: 'droidproxy.install.done', ok: false, cancelled: true, message: 'Install cancelled.' },
  ]) {
    assertAccepted(event);
  }
  for (const event of [
    { ...accountUpdate, enabled: 'no', ok: true },
    { type: 'droidproxy.login.started', provider: 'cursor' },
    { type: 'droidproxy.login.done', provider: 'kimi', ok: false, cancelled: 'yes' },
    { type: 'droidproxy.factoryModels.applied', ok: true, applied: '12', removed: 0 },
    { type: 'droidproxy.install.progress', phase: 'seeding' },
    { type: 'droidproxy.install.progress', phase: 'downloading', receivedBytes: 'lots' },
    { type: 'droidproxy.install.done', ok: 'yes' },
  ]) {
    assertRejected(event);
  }
});

test('session.history wire validation accepts slice mode, turnOutline, and turnRange and rejects malformed shapes', () => {
  const validOutline = [
    {
      turnIndex: 0,
      promptEventId: 'u-0',
      startSeq: 256,
      endSeq: 767,
      estimatedHeightPx: 220,
      promptLines: 1,
      replyLines: 3,
      label: 'First prompt',
      reply: 'First reply',
    },
  ];
  assertAccepted({
    type: 'session.history',
    appSessionId: 'app-1',
    progress: [],
    transcripts: [],
    mode: 'replace',
    hasMore: true,
    olderCursor: 'v2:0:10:0',
    turnOutline: validOutline,
  });
  assertAccepted({
    type: 'session.history',
    appSessionId: 'app-1',
    progress: [],
    transcripts: [],
    mode: 'slice',
    hasMore: true,
    turnRange: { start: 0, end: 4 },
  });
  assertAccepted({
    type: 'session.history.error',
    appSessionId: 'app-1',
    message: 'slice failed',
    turnRange: { start: 1, end: 3 },
  });
  for (const malformed of [
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'slice',
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'slice',
      turnRange: { start: -1, end: 2 },
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'slice',
      turnRange: { start: 4, end: 2 },
    },
    {
      type: 'session.history.error',
      appSessionId: 'app-1',
      message: 'slice failed',
      turnRange: { start: 3, end: 1 },
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'replace',
      turnOutline: [{ ...validOutline[0], turnIndex: -1 }],
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'replace',
      turnOutline: [{ ...validOutline[0], startSeq: 'bad' }],
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'replace',
      turnOutline: [{ ...validOutline[0], startSeq: 300, endSeq: 200 }],
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'replace',
      turnOutline: [{ ...validOutline[0], estimatedHeightPx: 0 }],
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'replace',
      turnOutline: [{ ...validOutline[0], estimatedHeightPx: Number.NaN }],
    },
    {
      type: 'session.history',
      appSessionId: 'app-1',
      progress: [],
      transcripts: [],
      mode: 'replace',
      turnOutline: [{ ...validOutline[0], promptLines: -1 }],
    },
  ]) {
    assertRejected(malformed);
  }
});
