import assert from 'node:assert/strict';
import { watch } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import type { McpServerConfig } from '@factory/droid-sdk';
import type { NormalizedEvent } from '../../normalize.js';
import type { ProviderInteractions } from '../interactions.js';
import { AcpProvider } from './AcpProvider.js';
import type { AcpClient } from './acpClient.js';
import { acpPromptContent } from './acpPrompt.js';
import { acpElicitation } from './acpPermissions.js';
import { readAcpForkSeed } from './acpForkSeed.js';
import { openCodeEnvironment } from './openCodePermissionConfig.js';
import { ACP_HARNESSES } from './acpAgents.js';
import { acpFixture as fixture, acpRequests as requests } from './acpTestFixture.js';
import { fakeAcpCli } from './fakeAcpCli.js';

function interactions(overrides: Partial<ProviderInteractions> = {}): ProviderInteractions {
  return {
    isActive: () => true,
    cancelPending: () => undefined,
    requestApproval: () => Promise.resolve('cancel'),
    requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
    ...overrides,
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function fileCreated(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const watcher = watch(dirname(path), (_event, file) => {
      if (file !== basename(path)) return;
      watcher.close();
      resolve();
    });
    watcher.on('error', (error) => {
      watcher.close();
      reject(error);
    });
  });
}

function openInput(cwd: string, custom?: ProviderInteractions, mcpServers: McpServerConfig[] = []) {
  return {
    cwd,
    appSessionId: 'app-1',
    autonomy: 'off' as const,
    interactionMode: 'auto' as const,
    mcpServers,
    interactions: custom ?? interactions(),
  };
}

async function approvalCountingSession(
  t: test.TestContext,
  autonomy: 'low' | 'medium' | 'high' | 'off',
) {
  const cwd = await fixture(t);
  let asked = 0;
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create({
    ...openInput(
      cwd,
      interactions({
        requestApproval: () => {
          asked += 1;
          return Promise.resolve('proceed_once');
        },
      }),
    ),
    autonomy,
  });
  t.after(() => session.close());
  return { cwd, session, asked: () => asked };
}

test('creates an ACP session and maps config, commands, transcript, tools, usage, and titles', async (t) => {
  const cwd = await fixture(t);
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create(openInput(cwd));
  t.after(() => session.close());

  const model = session.configOptions.find((option) => option.id === 'model');
  const effort = session.configOptions.find((option) => option.id === 'effort');
  const mode = session.configOptions.find((option) => option.id === 'mode');
  assert.equal(model?.currentValue, 'opencode/big-pickle');
  assert.equal(effort, undefined);
  assert.equal(mode?.currentValue, 'build');
  await session.setInteractionMode('spec');
  assert.equal(session.configOptions.find((option) => option.id === 'mode')?.currentValue, 'plan');
  await session.setInteractionMode('auto');
  assert.equal(session.configOptions.find((option) => option.id === 'mode')?.currentValue, 'build');
  assert.deepEqual(
    (await requests(cwd))
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['mode', 'plan'],
      ['mode', 'build'],
    ],
  );

  const catalogs: unknown[][] = [];
  session.onCatalogUpdated((items) => catalogs.push(items));
  const background: NormalizedEvent[] = [];
  session.onBackgroundEvent((event) => background.push(event));
  const events = await collect(session.stream('hello'));
  const kinds = events.map((event) => event.transcript?.kind).filter(Boolean);
  for (const expected of ['thinking', 'text', 'tool_call', 'tool_result'] as const)
    assert.ok(kinds.includes(expected), `missing ${expected}`);
  assert.deepEqual(
    events.find((event) => event.sessionTitle),
    {
      sessionTitle: 'Acp generated title',
    },
  );
  assert.deepEqual(
    events.filter((event) => event.tokens).map((event) => event.tokens),
    [
      { tokensIn: 0, tokensOut: 0, contextTokens: 100, maxContextTokens: 200 },
      { tokensIn: 10, tokensOut: 20, contextTokens: 100, maxContextTokens: 200 },
    ],
  );
  const nextTurn = await collect(session.stream('no-usage-update'));
  assert.deepEqual(nextTurn.find((event) => event.tokens)?.tokens, {
    tokensIn: 10,
    tokensOut: 20,
  });
  assert.ok(catalogs.at(-1)?.some((item) => (item as { name?: string }).name === 'review'));
  for (const owned of [
    'always-approve',
    'allow-all',
    'permissions',
    'reset-allowed-tools',
    'autopilot',
  ])
    assert.ok(!catalogs.at(-1)?.some((item) => (item as { name?: string }).name === owned));
  assert.deepEqual(background, []);
  assert.equal(await session.steer(), false);

  await session.setModel({ modelId: 'openai/gpt-6.1-sol' });
  assert.deepEqual(background, [{ sessionTitle: 'Acp refined title' }]);
});

test('applies model before dynamic effort, clears remembered effort, and rolls back failures', async (t) => {
  const cwd = await fixture(t);
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create(openInput(cwd));
  t.after(() => session.close());

  await session.setModel({ modelId: 'openai/gpt-6.1-sol', reasoningEffort: 'high' });
  let effort = session.configOptions.find((option) => option.id === 'effort');
  assert.equal(effort?.currentValue, 'high');

  const writesBeforeClear = (await requests(cwd)).length;
  await session.setModel({ reasoningEffort: null });
  assert.equal((await requests(cwd)).length, writesBeforeClear);

  await session.setModel({ modelId: 'opencode/big-pickle' });
  assert.equal(
    session.configOptions.some((option) => option.id === 'effort'),
    false,
  );
  await session.setModel({ modelId: 'openai/gpt-6.1-sol' });
  effort = session.configOptions.find((option) => option.id === 'effort');
  assert.equal(effort?.currentValue, 'low');

  await session.setModel({ modelId: 'opencode/big-pickle' });
  await writeFile(join(cwd, 'reject-effort'), '');
  await assert.rejects(
    session.setModel({ modelId: 'openai/gpt-6.1-sol', reasoningEffort: 'high' }),
    /Invalid params/,
  );
  const model = session.configOptions.find((option) => option.id === 'model');
  assert.equal(model?.currentValue, 'opencode/big-pickle');
  const settings = (await requests(cwd))
    .filter((request) => request.method === 'session/set_config_option')
    .map((request) => [request.params?.configId, request.params?.value]);
  assert.deepEqual(settings.at(-3), ['model', 'openai/gpt-6.1-sol']);
  assert.deepEqual(settings.at(-2), ['effort', 'high']);
  assert.deepEqual(settings.at(-1), ['model', 'opencode/big-pickle']);
});

test('enforces autonomy on provider permission requests', async (t) => {
  const cases = [
    ['low', 'approve-edit', true],
    ['medium', 'approve-edit', true],
    ['high', 'approve-exec', true],
    ['low', 'approve-exec', false],
    ['off', 'approve-edit', false],
    ['low', 'approve-other', false],
  ] as const;
  for (const [autonomy, prompt, automatic] of cases) {
    await t.test(`${autonomy} ${prompt}`, async (t) => {
      const { session, asked } = await approvalCountingSession(t, autonomy);
      await collect(session.stream(prompt));
      assert.equal(asked(), automatic ? 0 : 1);
    });
  }
});

test('passes spec mode to the permission boundary', async (t) => {
  const { session, asked } = await approvalCountingSession(t, 'off');
  await session.setInteractionMode('spec');
  await collect(session.stream('approve-exec'));
  assert.equal(asked(), 0);
});

test('scalar policy survives remeda-style project key ordering', () => {
  const config = JSON.parse(openCodeEnvironment({ PATH: '/bin' }).OPENCODE_CONFIG_CONTENT ?? '{}');
  const merged = mergeJsonInPlace(
    {
      agent: {
        build: { permission: { task: 'allow', '*': 'ask' } },
        plan: { permission: { edit: { 'plan-bypass.txt': 'allow' }, '*': 'ask' } },
      },
    },
    config,
  ) as {
    agent: {
      build: { permission: Record<string, unknown> };
      plan: { permission: Record<string, unknown> };
    };
  };
  assert.equal(merged.agent.build.permission.task, 'deny');
  assert.equal(merged.agent.plan.permission.edit, 'deny');
});

function mergeJsonInPlace(base: unknown, override: unknown): unknown {
  if (!isPlainJsonObject(base) || !isPlainJsonObject(override)) return override;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override))
    merged[key] = mergeJsonInPlace(merged[key], value);
  return merged;
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

test('forces a visible build policy and fails closed without build mode', async (t) => {
  const config = JSON.parse(
    openCodeEnvironment({ PATH: '/bin' }).OPENCODE_CONFIG_CONTENT ?? '{}',
  ) as {
    default_agent?: string;
    permission?: Record<string, unknown>;
    agent?: Record<string, Record<string, unknown> | undefined>;
  };
  assert.equal(config.default_agent, 'build');
  assert.equal(config.permission?.edit, 'ask');
  assert.equal(config.permission?.bash, 'ask');
  assert.equal(config.agent?.build?.disable, false);
  assert.equal(config.agent?.build?.hidden, false);
  assert.equal(config.agent?.plan?.disable, false);
  assert.equal(config.agent?.plan?.hidden, false);

  const cwd = await fixture(t);
  await writeFile(join(cwd, 'custom-mode-only'), '');
  await assert.rejects(
    new AcpProvider(ACP_HARNESSES.opencode).create(openInput(cwd)),
    /no auto interaction mode/,
  );
});

test('revoking autonomy stops later automatic permission approvals', async (t) => {
  const { session, asked } = await approvalCountingSession(t, 'high');
  await collect(session.stream('approve-exec'));
  assert.equal(asked(), 0);
  await session.setAutonomy('off');
  await collect(session.stream('approve-exec'));
  assert.equal(asked(), 1);
});

test('switch-mode permission requests cannot earn always-allow grants', async (t) => {
  const cwd = await fixture(t);
  const seen: { kind: string; canAlwaysAllow: boolean }[] = [];
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create(
    openInput(
      cwd,
      interactions({
        requestApproval: (approval) => {
          seen.push({
            kind: approval.request.kind,
            canAlwaysAllow: approval.request.canAlwaysAllow,
          });
          return Promise.resolve('proceed_once');
        },
      }),
    ),
  );
  t.after(() => session.close());
  await collect(session.stream('approve-switch'));
  assert.deepEqual(seen, [{ kind: 'spec', canAlwaysAllow: false }]);
});

test('bridges permissions and form elicitation into provider interactions', async (t) => {
  const cwd = await fixture(t);
  let approvalKind: string | undefined;
  let asked = 0;
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create(
    openInput(
      cwd,
      interactions({
        requestApproval: (approval) => {
          approvalKind = approval.request.kind;
          return Promise.resolve('proceed_once');
        },
        requestQuestion: (questions) => {
          asked = questions.length;
          return Promise.resolve({
            cancelled: false,
            answers: [{ index: 0, question: questions[0]?.question ?? '', selected: ['one'] }],
          });
        },
      }),
    ),
  );
  t.after(() => session.close());
  const events = await collect(session.stream('approve-exec ask-me'));
  assert.equal(approvalKind, 'exec');
  assert.equal(asked, 1);
  assert.ok(events.some((event) => event.done));
});

test('a closed connection preserves a fork seed instead of consuming it', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const copy = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  const session = await provider.resume(copy.providerSessionId, openInput(cwd));
  t.after(() => session.close().catch(() => undefined));
  const client = Reflect.get(session, 'client') as AcpClient;
  await writeFile(join(cwd, 'close-stdout-now'), '');
  await client.connection.closed;
  await assert.rejects(collect(session.stream('First request')));
  assert.equal(
    await readAcpForkSeed(ACP_HARNESSES.opencode.kind, copy.providerSessionId),
    'Earlier conversation',
  );
});

test('a transport write failure preserves a fork seed instead of consuming it', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const copy = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  const session = await provider.resume(copy.providerSessionId, openInput(cwd));
  t.after(() => session.close().catch(() => undefined));

  const stdinClosed = fileCreated(join(cwd, 'stdin-closed'));
  await writeFile(join(cwd, 'close-stdin-now'), '');
  await stdinClosed;
  await assert.rejects(collect(session.stream('First request')));
  assert.equal(
    await readAcpForkSeed(ACP_HARNESSES.opencode.kind, copy.providerSessionId),
    'Earlier conversation',
  );
});

test('integer elicitation answers become numbers', async () => {
  const result = await acpElicitation(
    {
      mode: 'form',
      sessionId: 'session',
      message: 'Choose a count',
      requestedSchema: {
        type: 'object',
        properties: { count: { type: 'integer', title: 'Count' } },
        required: ['count'],
      },
    },
    interactions({
      requestQuestion: () =>
        Promise.resolve({
          cancelled: false,
          answers: [{ index: 0, question: 'Count', selected: ['42'] }],
        }),
    }),
  );
  assert.deepEqual(result, { action: 'accept', content: { count: 42 } });
});

test('a descriptor-declared mode is written when the agent omits the mode selector', async (t) => {
  const cwd = await fixture(t, 'GROK_PATH');
  const session = await new AcpProvider(ACP_HARNESSES.grok).create(openInput(cwd));
  t.after(() => session.close().catch(() => undefined));

  await session.setInteractionMode('spec');

  const entries = await requests(cwd);
  assert.deepEqual(
    entries.filter((request) => request.method === 'authenticate').map((request) => request.params),
    [{ methodId: 'cached_token' }],
  );
  assert.deepEqual(entries.find((request) => request.method === 'initialize')?.params?._meta, {
    clientType: 'extension',
    clientIdentifier: 'droidex',
  });
  assert.deepEqual(
    entries
      .filter((request) => request.method === 'session/set_mode')
      .map((request) => request.params),
    [
      { sessionId: session.providerSessionId, modeId: 'default' },
      { sessionId: session.providerSessionId, modeId: 'plan' },
    ],
  );
});

test('cursor writes preserve legacy selectors through modern config responses', async (t) => {
  const cwd = await fixture(t, 'CURSOR_AGENT_PATH');
  const session = await new AcpProvider(ACP_HARNESSES.cursor).create({
    ...openInput(cwd),
    modelId: 'openai/gpt-6.1-sol',
    reasoningEffort: 'low',
  });
  t.after(() => session.close());

  const model = session.configOptions.find((option) => option.id === 'model');
  const mode = session.configOptions.find((option) => option.id === 'mode');
  assert.equal(model?.currentValue, 'openai/gpt-6.1-sol');
  assert.equal(mode?.currentValue, 'agent');
  const entries = await requests(cwd);
  assert.deepEqual(
    entries.filter((request) => request.method === 'authenticate').map((request) => request.params),
    [{ methodId: 'cursor_login' }],
  );
  assert.ok(
    entries.findIndex((request) => request.method === 'authenticate') <
      entries.findIndex((request) => request.method === 'session/new'),
  );
});

test('grok forks authenticate before cloning the provider session', async (t) => {
  const cwd = await fixture(t, 'GROK_PATH');
  const fork = await new AcpProvider(ACP_HARNESSES.grok).fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
  });

  assert.equal(fork.providerSessionId, 'fork-1');
  const methods = (await requests(cwd)).map((request) => request.method);
  assert.ok(methods.indexOf('authenticate') < methods.indexOf('session/fork'));
});

test('legacy ACP model and mode state uses its legacy write methods', async (t) => {
  const cwd = await fixture(t, 'GEMINI_PATH');
  await writeFile(join(cwd, 'legacy-acp'), '');
  const session = await new AcpProvider(ACP_HARNESSES.gemini).create(openInput(cwd));
  t.after(() => session.close());

  await session.setInteractionMode('spec');
  await session.setModel({ modelId: 'openai/gpt-6.1-sol' });

  const entries = await requests(cwd);
  assert.deepEqual(
    entries
      .filter((request) => request.method?.startsWith('session/set'))
      .map((request) => [request.method, request.params]),
    [
      ['session/set_mode', { sessionId: session.providerSessionId, modeId: 'plan' }],
      [
        'session/set_model',
        { sessionId: session.providerSessionId, modelId: 'openai/gpt-6.1-sol' },
      ],
    ],
  );
});

test('probe scans each ACP model for its own reasoning efforts', async (t) => {
  const cwd = await fixture(t);
  const models: unknown[][] = [];
  const status = await new AcpProvider(ACP_HARNESSES.opencode).probe(
    new AbortController().signal,
    () => undefined,
    (rows) => models.push(rows),
  );
  assert.equal(status.readiness, 'ready', status.message);
  assert.equal(status.version, '1.18.30');
  assert.equal(status.defaultModelId, 'opencode/big-pickle');
  const bigPickle = status.models.find((model) => model.id === 'opencode/big-pickle');
  const sol = status.models.find((model) => model.id === 'openai/gpt-6.1-sol');
  assert.equal(bigPickle?.isDefault, true);
  assert.equal(bigPickle?.supportedReasoningEfforts, undefined);
  assert.deepEqual(sol?.supportedReasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(sol?.defaultReasoningEffort, 'low');
  assert.equal(models.at(-1)?.length, 2);
  const entries = await requests(cwd);
  assert.deepEqual(
    entries
      .filter((request) => request.method === 'session/set_config_option')
      .map((request) => [request.params?.configId, request.params?.value]),
    [
      ['model', 'opencode/big-pickle'],
      ['model', 'openai/gpt-6.1-sol'],
    ],
  );
  assert.equal(
    entries.some((request) => request.method === 'authenticate'),
    false,
  );
});

test('grok probe reports its authenticated account and client identity', async (t) => {
  const cwd = await fixture(t, 'GROK_PATH');
  const status = await new AcpProvider(ACP_HARNESSES.grok).probe(new AbortController().signal);

  assert.equal(status.readiness, 'ready', status.message);
  assert.equal(status.accountLabel, 'grok@example.com');
  const entries = await requests(cwd);
  assert.deepEqual(entries.find((request) => request.method === 'initialize')?.params?._meta, {
    clientType: 'extension',
    clientIdentifier: 'droidex',
  });
  assert.deepEqual(
    entries.filter((request) => request.method === 'authenticate').map((request) => request.params),
    [{ methodId: 'cached_token' }],
  );
});

test('cursor probe reads its extension catalog without selecting each model', async (t) => {
  const cwd = await fixture(t, 'CURSOR_AGENT_PATH');
  const models: unknown[][] = [];
  const status = await new AcpProvider(ACP_HARNESSES.cursor).probe(
    new AbortController().signal,
    undefined,
    (rows) => models.push(rows),
  );

  assert.equal(status.readiness, 'ready', status.message);
  assert.equal(status.defaultModelId, 'opencode/big-pickle');
  assert.equal(status.models.length, 2);
  const sol = status.models.find((model) => model.id === 'openai/gpt-6.1-sol');
  assert.deepEqual(sol?.supportedReasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(sol?.defaultReasoningEffort, 'high');
  assert.equal(models.at(-1)?.length, 2);
  const entries = await requests(cwd);
  assert.equal(
    entries.some((request) => request.method === 'cursor/list_available_models'),
    true,
  );
  assert.equal(
    entries.some((request) => request.method === 'session/set_model'),
    false,
  );
  assert.equal(
    entries.find((request) => request.method === 'initialize')?.params?.clientCapabilities?._meta
      ?.parameterizedModelPicker,
    true,
  );
});

test('probe turns an auth-required session rejection into a sign-in action', async (t) => {
  await fixture(t);
  const previous = process.env['ACP_FAKE_AUTH_REQUIRED'];
  process.env['ACP_FAKE_AUTH_REQUIRED'] = '1';
  t.after(() => {
    if (previous === undefined) delete process.env['ACP_FAKE_AUTH_REQUIRED'];
    else process.env['ACP_FAKE_AUTH_REQUIRED'] = previous;
  });
  const status = await new AcpProvider(ACP_HARNESSES.opencode).probe(new AbortController().signal);
  assert.equal(status.readiness, 'unauthenticated');
  assert.match(status.message ?? '', /opencode auth login/);
});

test('delivers stdio, http, and sse MCP servers when advertised', async (t) => {
  const cwd = await fixture(t);
  const mcpServers: McpServerConfig[] = [
    { name: 'stdio', command: '/bin/echo', args: ['ready'], env: { A: 'b' } },
    {
      name: 'http',
      type: 'http',
      url: 'https://mcp.example/http',
      headers: [{ name: 'Authorization', value: 'Bearer test' }],
    },
    { name: 'sse', type: 'sse', url: 'https://mcp.example/sse', headers: [] },
  ];
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create(
    openInput(cwd, undefined, mcpServers),
  );
  await session.close();
  const created = (await requests(cwd)).find((request) => request.method === 'session/new');
  assert.deepEqual(created?.params?.mcpServers, [
    {
      name: 'stdio',
      command: '/bin/echo',
      args: ['ready'],
      env: [{ name: 'A', value: 'b' }],
    },
    {
      name: 'http',
      type: 'http',
      url: 'https://mcp.example/http',
      headers: [{ name: 'Authorization', value: 'Bearer test' }],
    },
    { name: 'sse', type: 'sse', url: 'https://mcp.example/sse', headers: [] },
  ]);
});

test('a new ACP session records declared Canvas tools', async (t) => {
  const cwd = await fixture(t);
  const canvas: McpServerConfig = {
    name: 'droidex-canvas',
    type: 'http',
    url: 'http://127.0.0.1:3000/mcp',
    headers: [],
  };
  const session = await new AcpProvider(ACP_HARNESSES.opencode).create({
    ...openInput(cwd, undefined, [canvas]),
    ownedMcpServerNames: ['droidex-canvas'],
  });
  assert.equal(session.canvasTools, 'at_start');
  await session.close();
});

test('pi opens without unsupported owned HTTP MCP servers', async (t) => {
  const cwd = await fixture(t, 'PI_ACP_PATH');
  const canvas: McpServerConfig = {
    name: 'droidex-canvas',
    type: 'http',
    url: 'http://127.0.0.1:3000/mcp',
    headers: [],
  };
  const session = await new AcpProvider(ACP_HARNESSES.pi).create({
    ...openInput(cwd, undefined, [canvas]),
    ownedMcpServerNames: ['droidex-canvas'],
  });
  assert.equal(session.canvasTools, 'none');
  await session.close();

  const created = (await requests(cwd)).find((request) => request.method === 'session/new');
  assert.deepEqual(created?.params?.mcpServers, []);
});

test('resumes, forks, and closes whole provider sessions without delete or authenticate', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const resumed = await provider.resume('session-1', openInput(cwd));
  assert.equal(resumed.providerSessionId, 'session-1');
  const fork = await provider.fork({
    providerSessionId: resumed.providerSessionId,
    cwd,
    title: 'copy',
  });
  assert.equal(fork.providerSessionId, 'fork-1');
  await assert.rejects(
    provider.fork({ providerSessionId: 'session-1', cwd, title: 'copy', forkPointId: 'point' }),
    /transcript is unavailable or empty/,
  );
  await resumed.close();
  const methods = (await requests(cwd)).map((request) => request.method);
  assert.ok(methods.includes('session/close'));
  assert.equal(methods.includes('session/delete'), false);
  assert.equal(methods.includes('authenticate'), false);
});

test('grok hides only its agent-host control plane and supervisor helpers', () => {
  const ignored = ACP_HARNESSES.grok.controlsHarnessProcess;
  assert.ok(ignored);
  assert.equal(ignored('/bin/sh -c helper grok-agent-host-supervisor /tmp/daemon.sock'), 'self');
  assert.equal(
    ignored(
      '/home/user/.grok/runtime/host-dist/bin/xai-grok-agent-host.cjs --listen unix:///tmp/daemon.sock',
    ),
    'self',
  );
  assert.equal(
    ignored('/bin/sh -c \\012command -p cat || exit\\012command -p sleep "$stop_bound"'),
    true,
  );
  assert.equal(ignored('/bin/zsh -c sleep 60'), false);
});

test('pi hides only its provider runtime row', () => {
  const ignored = ACP_HARNESSES.pi.controlsHarnessProcess;
  assert.ok(ignored);
  assert.equal(ignored('pi'), 'self');
  assert.equal(ignored('pi serve'), false);
  assert.equal(ignored('/bin/zsh -c sleep 60'), false);
});

test('abandoned streams interrupt, while close lets session close cancel an active turn', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const abandoned = await provider.create(openInput(cwd));
  t.after(() => abandoned.close().catch(() => undefined));
  assert.equal(abandoned.isHarnessProcess?.('/opt/opencode serve --stdio --port 0'), 'self');
  assert.equal(abandoned.isHarnessProcess?.('/bin/zsh -c sleep 60'), false);
  const abandonedStream = abandoned.stream('hold-turn');
  assert.equal((await abandonedStream.next()).done, false);
  await abandonedStream.return(undefined);
  assert.equal(
    (await requests(cwd)).filter((request) => request.method === 'session/cancel').length,
    1,
  );
  await abandoned.close();

  const closing = await provider.create(openInput(cwd));
  const stream = closing.stream('hold-turn');
  assert.equal((await stream.next()).done, false);
  await closing.close();
  for (;;) if ((await stream.next()).done) break;
  const methods = (await requests(cwd)).map((request) => request.method);
  assert.ok(methods.lastIndexOf('session/prompt') < methods.lastIndexOf('session/close'));
  assert.equal(methods.filter((method) => method === 'session/cancel').length, 1);
});

test('a launch failure falls back to the next executable candidate', async (t) => {
  const cwd = await fixture(t);
  const validDir = join(cwd, 'path-bin');
  await mkdir(validDir);
  await writeFile(join(validDir, 'opencode'), fakeAcpCli, { mode: 0o755 });
  const broken = join(cwd, 'broken-opencode');
  await writeFile(broken, '#!/bin/sh\nexec /definitely/missing/opencode\n', { mode: 0o755 });
  process.env.OPENCODE_PATH = broken;
  const previousPath = process.env.PATH;
  process.env.PATH = [validDir, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter);
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  const session = await new AcpProvider(ACP_HARNESSES.opencode).create(openInput(cwd));
  t.after(() => session.close());
  const events = await collect(session.stream('hello'));
  assert.deepEqual(events.at(-1), { done: true });
  assert.ok((await requests(cwd)).some((request) => request.method === 'session/new'));
});

test('checkpoint forks stay idle and seed their first non-command prompt', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const copy = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  assert.equal(
    (await requests(cwd)).some((request) => request.method === 'session/prompt'),
    false,
  );

  const first = await provider.resume(copy.providerSessionId, openInput(cwd));
  await collect(first.stream('/review'));
  assert.equal(
    await readAcpForkSeed(ACP_HARNESSES.opencode.kind, copy.providerSessionId),
    'Earlier conversation',
  );
  await collect(first.stream('First request'));
  await first.close();
  const resumed = await provider.resume(copy.providerSessionId, openInput(cwd));
  t.after(() => resumed.close());
  await collect(resumed.stream('Second request'));

  const prompts = (await requests(cwd)).filter((request) => request.method === 'session/prompt');
  assert.deepEqual(
    prompts.map((request) => request.params?.prompt),
    [
      [{ type: 'text', text: '/review' }],
      [
        {
          type: 'resource',
          resource: {
            uri: `droidex://fork-seed/${encodeURIComponent(copy.providerSessionId)}`,
            mimeType: 'text/markdown',
            text: 'Conversation so far:\nEarlier conversation',
          },
        },
        { type: 'text', text: 'First request' },
      ],
      [{ type: 'text', text: 'Second request' }],
    ],
  );
  assert.equal(
    (await requests(cwd)).some((request) => request.method === 'session/fork'),
    false,
  );
});

test('copying an unsent seeded fork seeds the next copy instead of cloning incomplete history', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const first = await provider.fork({
    providerSessionId: 'source',
    cwd,
    title: 'first copy',
    forkPointId: 'point',
    transcriptSeed: 'Earlier conversation',
  });
  const second = await provider.fork({
    providerSessionId: first.providerSessionId,
    cwd,
    title: 'second copy',
    transcriptSeed: 'Earlier conversation',
  });
  assert.notEqual(second.providerSessionId, first.providerSessionId);
  assert.equal(
    (await requests(cwd)).some((request) => request.method === 'session/fork'),
    false,
  );
});

test('inline fork seeds are plain prompt text when embedded context is not advertised', () => {
  assert.deepEqual(
    acpPromptContent(
      'Current',
      undefined,
      { fork: { sessionId: 'copy', seed: 'Earlier' } },
      undefined,
    ),
    [{ type: 'text', text: 'Conversation so far:\nEarlier\n\nCurrent request:\nCurrent' }],
  );
});

test('project lead instructions reach create and resume prompts as assistant context', async (t) => {
  const cwd = await fixture(t);
  const provider = new AcpProvider(ACP_HARNESSES.opencode);
  const created = await provider.create({ ...openInput(cwd), leadsProject: true });
  await collect(created.stream('lead the project'));
  const createdSessionId = created.providerSessionId;
  await created.close();

  const prompts = async () =>
    (await requests(cwd))
      .filter((request) => request.method === 'session/prompt')
      .map((request) => request.params?.prompt);
  const leadContext = (prompt: unknown) =>
    Array.isArray(prompt) &&
    prompt.some((block) => {
      if (typeof block !== 'object' || block === null) return false;
      const candidate = block as { annotations?: { audience?: string[] }; text?: string };
      return (
        candidate.annotations?.audience?.includes('assistant') === true &&
        candidate.text?.startsWith('# You lead a DROIDEX project') === true
      );
    });
  assert.equal(leadContext((await prompts())[0]), true);

  const resumed = await provider.resume(createdSessionId, {
    ...openInput(cwd),
    appSessionId: 'app-1',
    leadsProject: true,
  });
  await collect(resumed.stream('continue leading'));
  await resumed.close();
  assert.equal(leadContext((await prompts())[1]), true);
});
