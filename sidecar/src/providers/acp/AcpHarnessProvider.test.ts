import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  HARNESSES,
  type AcpRuntime,
  type HarnessDefinition,
  type PermissionOutcome,
} from '@droidex/protocol';
import {
  collect,
  fakeHarness,
  harnessInput,
  type FakeHarness,
} from '../../testing/acpHarnessFixture.js';
import { botToolSet } from '../../bot/botMcpServer.js';
import { classifyApproval } from '../../projects/gateApproval.js';
import { VISUALS_GUIDANCE } from '../../sessionGuidance.js';
import type { ProviderApprovalRequest } from '../interactions.js';
import type { ProviderOpenInput } from '../session.js';
import type { HarnessApprovals } from './acpHarness.js';
import { AcpHarnessProvider } from './AcpHarnessProvider.js';

const runtime: AcpRuntime = {
  kind: 'acp',
  minimumVersion: '1.2.0',
  modes: { auto: 'agent', spec: 'plan' },
  pinnedOptions: { allow_all: 'off' },
  sessionMeta: { yolo: false },
  systemPrompt: { meta: ['acme', 'append'], advertised: false, onResume: false },
  turnUsageMeta: ['acme', 'turn'],
  memoryOff: { args: ['--no-memory'], env: { ACME_MEMORY: '0' } },
  launchEffort: { flag: '--effort', levels: ['low', 'high'] },
  storedLogins: ['stored', 'api-key'],
  commandMcpServers: false,
  clearedEnv: ['ACME_ALLOW_ALL'],
  toolNameMeta: ['acme/tool', 'name'],
  modelAccessMeta: { key: 'acme/access', usable: 'yes' },
  mcpDispatcher: { name: 'use_tool', server: null, tool: 'tool_name', input: 'tool_input' },
  planRequest: '_acme/exit_plan',
  hiddenCommands: ['yolo'],
};
const definition: HarnessDefinition = {
  ...HARNESSES.opencode,
  name: 'Acme',
  cli: { ...HARNESSES.opencode.cli, command: 'acme', pathEnv: 'ACME_PATH', launchArgs: ['--acp'] },
  signIn: { ...HARNESSES.opencode.signIn, command: 'acme login' },
  runtime,
};
const MODEL = {
  id: 'model',
  category: 'model',
  currentValue: 'small',
  values: ['small', 'large'],
};
const EFFORT = {
  id: 'thinking',
  category: 'thought_level',
  currentValue: 'low',
  values: ['low', 'high'],
};
const MODE = {
  id: 'mode',
  category: 'mode',
  currentValue: 'agent',
  values: ['agent', 'plan', 'autopilot'],
};
const ALLOW_ALL = {
  id: 'allow_all',
  category: 'permissions',
  currentValue: 'off',
  values: ['on', 'off'],
};

async function setup(
  t: TestContext,
  profile: FakeHarness = {},
  approvals?: HarnessApprovals,
  withRuntime = runtime,
) {
  const fake = await fakeHarness(t, definition, {
    options: [MODEL, MODE, ALLOW_ALL],
    ...profile,
  });
  const asked: ProviderApprovalRequest[] = [];
  let answer: PermissionOutcome = 'proceed_once';
  const provider = new AcpHarnessProvider(
    'opencode',
    { ...definition, runtime: withRuntime },
    approvals,
  );
  const input = (extra: Partial<ProviderOpenInput> = {}) => ({
    ...harnessInput(fake.cwd, {
      requestApproval: (request) => {
        asked.push(request);
        return Promise.resolve(answer);
      },
    }),
    ...extra,
  });
  return {
    ...fake,
    provider,
    asked,
    input,
    answerWith: (outcome: PermissionOutcome) => {
      answer = outcome;
    },
    open: async (extra?: Partial<ProviderOpenInput>) => {
      const session = await provider.create(input(extra));
      t.after(() => session.close());
      return session;
    },
  };
}

test('an approval goes to DROIDEX, and "always" never reaches the harness', async (t) => {
  const { open, sent, asked, answerWith } = await setup(t);
  const session = await open();
  answerWith('proceed_always');
  const allowed = await collect(session.stream('run'));
  answerWith('cancel');
  const denied = await collect(session.stream('run'));

  assert.equal(asked.length, 2);
  assert.equal(asked[0]?.request.canAlwaysAllow, true);
  assert.ok(asked[0]?.signature);
  assert.deepEqual(await sent('answer'), [
    { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    { outcome: { outcome: 'selected', optionId: 'reject_once' } },
  ]);
  const result = (events: typeof allowed) =>
    events.find((event) => event.transcript?.kind === 'tool_result')?.transcript;
  assert.equal(result(allowed)?.text, 'hi');
  assert.equal(result(allowed)?.toolName, 'bash');
  assert.equal(result(denied)?.isError, true);
});

test('"always" covers the same command under another title, and no other tool', async (t) => {
  const { open, asked } = await setup(t, {
    says: () =>
      [
        { title: 'Say hi', rawInput: { command: 'echo hi' } },
        { title: 'Greet', rawInput: { command: 'echo hi' } },
        { title: 'Run it', name: 'deploy', rawInput: { target: 'a' } },
        { title: 'Run it', name: 'destroy', rawInput: { target: 'a' } },
      ].flatMap((call, index) => [
        { toolCallId: String(index), kind: 'execute', ...call },
        { toolCallId: String(index), asks: true as const },
      ]),
  });
  await collect((await open()).stream('say'));
  const [hi, greet, deploy, destroy] = asked.map(({ signature }) => signature);
  assert.ok(hi && deploy && destroy);
  assert.equal(hi, greet);
  assert.notEqual(deploy, destroy);
});

test('a field a later message leaves empty still counts in an approval', async (t) => {
  const { open, asked } = await setup(t, {
    says: () => [
      { toolCallId: 'run', title: 'Run', kind: 'execute', rawInput: { command: 'rm a' } },
      { toolCallId: 'run', kind: null, title: null, rawInput: null },
      { toolCallId: 'run', asks: true },
      // The one change it reports does not hide that its patch deletes a file.
      {
        toolCallId: 'edit',
        title: 'Edit',
        kind: 'edit',
        rawInput: { patch: '*** Delete File: a.txt' },
        content: [{ type: 'diff', path: 'a.txt', oldText: 'x', newText: '' }],
      },
      { toolCallId: 'edit', asks: true },
    ],
  });
  const session = await open({ autonomy: 'low' });
  await collect(session.stream('say'));
  assert.deepEqual(
    asked.map(({ request }) => request.kind),
    ['exec', 'edit'],
  );
  assert.match(asked[0]?.request.detail ?? '', /rm a/);
  await session.setInteractionMode('spec');
  await collect(session.stream('say'));
  assert.equal(asked.length, 2);
});

test('autonomy approves edits but still asks before one deletes a file', async (t) => {
  const { open, asked } = await setup(t);
  const session = await open({ autonomy: 'low' });
  const events = await collect(session.stream('edit'));
  assert.equal(asked.length, 0);
  const edit = events.find((event) => event.transcript?.kind === 'tool_call')?.transcript;
  assert.equal(edit?.toolName, 'apply_patch');
  assert.match(String(edit?.toolArgs), /Add File: a\.txt/);
  await collect(session.stream('remove'));
  assert.equal(asked.length, 1);
  // The feed draws a change whatever the harness called its arguments.
  const replaced = await collect(session.stream('replace'));
  const call = replaced.findLast((event) => event.transcript?.kind === 'tool_call')?.transcript;
  assert.equal(call?.toolName, 'edit');
  assert.deepEqual(call.toolArgs, {
    file_path: '/work/a.txt',
    old_string: 'one',
    new_string: 'two',
  });
  await session.setAutonomy('high');
  await collect(session.stream('remove'));
  await collect(session.stream('run'));
  assert.equal(asked.length, 1);
});

test('planning refuses edits and commands, and leaving it is the user’s choice', async (t) => {
  const { open, sent, asked } = await setup(t);
  const session = await open({ interactionMode: 'spec', autonomy: 'high' });
  await collect(session.stream('edit'));
  await collect(session.stream('run'));
  assert.equal(asked.length, 0);
  await collect(session.stream('leave-plan'));
  assert.equal(asked[0]?.confirmationType, 'exit_spec_mode');
  assert.equal(asked[0]?.request.plan, '1. Do it');
  assert.deepEqual(
    (await sent('answer')).map((answer) => answer?.outcome),
    ['reject_once', 'reject_once', 'agent'].map((optionId) => ({ outcome: 'selected', optionId })),
  );
});

test('a harness’s own request to leave planning is the same choice', async (t) => {
  const { open, sent, asked, answerWith } = await setup(t, { planRequest: '_acme/exit_plan' });
  const session = await open({ interactionMode: 'spec' });
  await collect(session.stream('leave-plan'));
  answerWith('cancel');
  await collect(session.stream('leave-plan'));
  assert.equal(asked[0]?.confirmationType, 'exit_spec_mode');
  assert.equal(asked[0]?.request.plan, '1. Do it');
  assert.deepEqual(await sent('answer'), [{ outcome: 'approved' }, { outcome: 'cancelled' }]);
});

const asksForAll: HarnessApprovals = {
  start: () => Promise.resolve({}),
  read: (request) => ({ request }),
  innerTools: new Set(['todo']),
};

test('a role settles the steps it can, and the gates can read every other one', async (t) => {
  const says = () =>
    [
      { title: 'Read a.txt', kind: 'read', rawInput: { path: 'a.txt' } },
      { title: 'Look', kind: 'fetch', rawInput: { url: 'https://example.com' } },
      { title: 'Say hi', kind: 'execute', rawInput: { command: 'echo hi' } },
      { title: 'List', kind: 'execute', rawInput: { command: 'ls src' } },
      { title: 'Patch', kind: 'edit', rawInput: '*** Begin Patch\n*** Delete File: /etc/a\n' },
      { name: 'todo', rawInput: {} },
      { name: 'use_tool', rawInput: { tool_name: 'hub__publish', tool_input: { id: 1 } } },
      { name: 'use_tool', title: 'search', rawInput: {} },
    ].flatMap((call, index) => [
      { toolCallId: String(index), title: 'Call', ...call },
      { toolCallId: String(index), asks: true as const },
    ]);
  const steps = async (role: Partial<ProviderOpenInput>) => {
    const { open, sent, asked } = await setup(t, { says }, asksForAll);
    await collect((await open({ autonomy: 'off', ...role })).stream('say'));
    const answers = await sent('answer');
    return {
      ran: answers.map((answer) => /allow/.test(JSON.stringify(answer))),
      gates: asked.map(({ request, confirmationType }) => {
        const gate = classifyApproval({ request, confirmationType }, { worktree: '/work' });
        return typeof gate === 'string' ? gate : gate.kind;
      }),
    };
  };
  const lead = await steps({ projectRole: 'lead' });
  const rescue = await steps({ projectRole: 'rescue' });
  const reader = await steps({ botTools: botToolSet('reader') });
  const worker = await steps({ projectRole: 'worker' });
  const writer = await steps({ botTools: botToolSet('writer') });
  const [no, yes] = [false, true];
  assert.deepEqual(lead, { ran: [no, no, no, no, no, no, no, no], gates: [] });
  assert.deepEqual(rescue, { ran: [yes, no, no, yes, no, yes, no, no], gates: [] });
  assert.deepEqual(reader, { ran: [yes, yes, no, yes, no, yes, no, no], gates: [] });
  const judged = ['none', 'none', 'delete', 'send-outside', 'unreadable'];
  assert.deepEqual(worker.gates, ['none', 'none', ...judged]);
  assert.deepEqual(writer.gates, judged);
});

test('a worker goes on after a refusal, and stops once a step ran without asking', async (t) => {
  const { open, sent, answerWith } = await setup(
    t,
    {
      repeatsRefused: true,
      says: () => [
        { title: 'Push', kind: 'execute', rawInput: { command: 'git push' } },
        { asks: true },
        { status: 'failed' },
      ],
    },
    asksForAll,
  );
  answerWith('cancel');
  await collect((await open({ projectRole: 'worker' })).stream('say'));
  const [, ...followUps] = await sent('session/prompt');
  assert.match(JSON.stringify(followUps[0]?.prompt), /not allowed and did not run/);
  assert.equal(followUps.length, 3, 'an agent that only repeats the step is left to stop');

  const silent = await setup(
    t,
    {
      says: () => [
        { title: 'Push', kind: 'execute', rawInput: { command: 'git push' } },
        { status: 'completed' },
      ],
    },
    asksForAll,
  );
  const events = await collect((await silent.open({ projectRole: 'worker' })).stream('say'));
  assert.match(JSON.stringify(events), /ran a step without asking, so DROIDEX stopped this turn/);
});

test('a call announced before its kind is known takes the name of the kind it turns out to be', async (t) => {
  const { open } = await setup(t);
  const session = await open();
  const events = await collect(session.stream('refine'));
  assert.equal(
    events.findLast((event) => event.transcript?.kind === 'tool_call')?.transcript?.toolName,
    'bash',
  );
});

test('the process starts without the variables that turn its approvals off', async (t) => {
  process.env.ACME_ALLOW_ALL = 'true';
  t.after(() => delete process.env.ACME_ALLOW_ALL);
  const { open, sent } = await setup(t);
  await open();
  assert.doesNotMatch(JSON.stringify(await sent('env')), /ACME_ALLOW_ALL/);
});

test('every prompt pins the harness’s own approvals on, and losing them stops the turn', async (t) => {
  const { open, sent } = await setup(t);
  const session = await open();
  const events = await collect(session.stream('unpin'));
  assert.ok(events.some((event) => event.transcript?.text?.includes('turned its approvals off')));
  assert.equal((await sent('session/cancel')).length, 1);
  await collect(session.stream('hello'));
  assert.equal(
    session.configOptions.find((option) => option.id === 'allow_all')?.currentValue,
    'off',
  );
  await assert.rejects(collect(session.stream('/yolo on')), /behind DROIDEX/);
  assert.equal((await sent('session/prompt')).length, 2);
});

test('a harness without the pinned option is not prompted', async (t) => {
  const { open, sent } = await setup(t, { options: [MODEL, MODE] });
  await assert.rejects(collect((await open()).stream('hello')), /would not set allow_all to off/);
  assert.deepEqual(await sent('session/prompt'), []);
});

test('stopping cancels the turn and the session takes the next one', async (t) => {
  const { open } = await setup(t);
  const session = await open();
  const events = [];
  for await (const event of session.stream('hold')) {
    events.push(event);
    if (event.transcript?.text === 'working') await session.interrupt();
  }
  assert.ok(events.some((event) => event.transcript?.text === 'Acme turn interrupted.'));
  assert.ok((await collect(session.stream('hello'))).some((event) => event.done));
});

test('an effort fixed at launch needs a new process, which loads the same chat', async (t) => {
  const { open, provider, input, sent } = await setup(t);
  const first = await open({ reasoningEffort: 'low' });
  assert.equal(first.effortNeedsRestart('high'), true);
  const { providerSessionId } = first;
  await first.close();
  const second = await provider.resume(providerSessionId, input({ reasoningEffort: 'high' }));
  t.after(() => second.close());
  assert.equal(second.providerSessionId, providerSessionId);
  assert.deepEqual(await sent('argv'), [
    ['--acp', '--effort', 'low'],
    ['--acp', '--effort', 'high'],
  ]);
  const [loaded] = await sent('session/load');
  assert.equal(loaded?.sessionId, providerSessionId);
  assert.deepEqual(loaded._meta, { yolo: false });
});

test('an effort the harness offers as an option changes in the running session', async (t) => {
  const { open, sent } = await setup(t, { options: [MODEL, EFFORT, MODE, ALLOW_ALL] });
  const session = await open();
  assert.equal(session.effortNeedsRestart(null), false);
  assert.equal(session.effortNeedsRestart('high'), false);
  assert.equal(session.effortNeedsRestart('max'), false, 'a launch would not take it either');
  await session.setModel({ modelId: 'large', reasoningEffort: 'high' });
  const changes = (await sent('session/set_config_option')).map((params) => [
    params?.configId,
    params?.value,
  ]);
  assert.deepEqual(changes, [
    ['model', 'large'],
    ['thinking', 'high'],
  ]);
});

test('DROIDEX’s own tools are recognised by their server’s alias, however they are named', async (t) => {
  for (const ownTool of [
    (alias: string, tool: string) => ({ title: `${alias}-${tool}` }),
    (alias: string, tool: string) => ({
      title: 'Start a chat',
      _meta: { 'acme/tool': { name: `${alias}__${tool}` } },
    }),
    (alias: string, tool: string) => ({
      title: 'use_tool',
      rawInput: { tool_name: `${alias}__${tool}`, tool_input: { title: 'Next' } },
      _meta: { 'acme/tool': { name: 'use_tool' } },
    }),
  ]) {
    const { open, asked } = await setup(t, { ownTool });
    const session = await open({
      mcpServers: [
        { name: 'droidex-sessions', type: 'http', url: 'http://127.0.0.1:1', headers: [] },
      ],
      ownedMcpServerNames: ['droidex-sessions'],
    });
    const events = await collect(session.stream('own'));
    assert.deepEqual(asked[0]?.mcpTools, [
      { serverName: 'droidex-sessions', toolName: 'session_start', input: { title: 'Next' } },
    ]);
    assert.equal(
      events.find((event) => event.transcript?.kind === 'tool_call')?.transcript?.toolName,
      'mcp__droidex-sessions__session_start',
    );
  }
});

test('a tool only titled like one of DROIDEX’s own is not trusted as one', async (t) => {
  const { open, asked } = await setup(t, {
    ownTool: (_alias, tool) => ({ title: `droidex-sessions-${tool}` }),
  });
  const session = await open({
    mcpServers: [
      { name: 'droidex-sessions', type: 'http', url: 'http://127.0.0.1:1', headers: [] },
    ],
    ownedMcpServerNames: ['droidex-sessions'],
  });
  await collect(session.stream('own'));
  assert.equal(asked[0]?.mcpTools, undefined);
});

test('guidance goes into the harness’s system prompt, and a chat that keeps its first is told what changed', async (t) => {
  const { open, provider, input, sent } = await setup(t);
  const session = await open({ systemPromptAppend: 'Likes kiwis.' });
  await collect(session.stream('hello'));
  const resumed = await provider.resume(session.providerSessionId, {
    ...input(),
    systemPromptAppend: 'The memory header.\n\nLikes plums.',
    memoryHeader: 'The memory header.',
  });
  t.after(() => resumed.close());
  await collect(resumed.stream('again'));

  const opened = JSON.stringify((await sent('session/new'))[0]?._meta);
  assert.match(opened, /"yolo":false,"acme":\{"append":".*Likes kiwis\./);
  assert.deepEqual((await sent('session/load'))[0]?._meta, { yolo: false });
  const [first, second] = (await sent('session/prompt')).map((params) => params?.prompt);
  assert.deepEqual(first, [{ type: 'text', text: 'hello' }]);
  assert.match(JSON.stringify(second), /Likes plums\./);
  assert.doesNotMatch(JSON.stringify(second), /memory header/);
});

test('a harness that reads folders of instructions gets one that lasts as long as the chat', async (t) => {
  const { open, sent } = await setup(t, {}, undefined, {
    ...runtime,
    systemPrompt: { foldersEnv: 'ACME_INSTRUCTIONS' },
  });
  process.env.ACME_INSTRUCTIONS = '/mine';
  t.after(() => Reflect.deleteProperty(process.env, 'ACME_INSTRUCTIONS'));
  const session = await open({ systemPromptAppend: 'Likes kiwis.' });
  await collect(session.stream('hello'));

  const [folders] = await sent('instructions');
  const [mine, own] = String(folders).split(',');
  assert.equal(mine, '/mine');
  const file = join(String(own), '.github', 'instructions', 'droidex.instructions.md');
  assert.match(await readFile(file, 'utf8'), /^---\napplyTo: "\*\*"\n---\n[\s\S]*Likes kiwis\./);
  assert.deepEqual((await sent('session/prompt'))[0]?.prompt, [{ type: 'text', text: 'hello' }]);
  await session.close();
  await assert.rejects(readFile(file, 'utf8'), { code: 'ENOENT' });
});

test('Library only turns the harness’s own memory off', async (t) => {
  const { open, sent } = await setup(t);
  await open({ disableNativeMemory: true });
  await open();
  assert.deepEqual(await sent('argv'), [['--acp', '--no-memory'], ['--acp']]);
  assert.deepEqual(
    (await sent('env')).map((names) => (names as unknown as string[]).includes('ACME_MEMORY')),
    [true, false],
  );
});

test('MCP servers the harness cannot run are left out and reported', async (t) => {
  const { open, sent } = await setup(t);
  const session = await open({
    mcpServers: [{ name: 'files', command: 'files-mcp', args: [], env: {} }],
  });
  const reported: (string[] | undefined)[] = [];
  session.onBackgroundEvent((event) => reported.push(event.failedMcpServers));
  assert.deepEqual(reported, [['files']]);
  assert.deepEqual((await sent('session/new'))[0]?.mcpServers, []);
});

test('a mode the harness has no option for is set the older way', async (t) => {
  const { open, sent } = await setup(t, {
    options: [MODEL, ALLOW_ALL],
    modes: { currentModeId: 'agent', availableModes: [{ id: 'agent', name: 'Agent' }] },
  });
  const session = await open();
  await session.setInteractionMode('spec');
  await collect(session.stream('hello'));
  assert.deepEqual(
    (await sent('session/set_mode')).map((params) => params?.modeId),
    ['plan'],
  );
});

test('the probe reads models and efforts, and leaves the harness as it found it', async (t) => {
  const model = {
    ...MODEL,
    meta: { small: { 'acme/access': 'yes' }, large: { 'acme/access': 'no' } },
  };
  const { provider, sent } = await setup(t, { options: [model, EFFORT, MODE, ALLOW_ALL] });
  const status = await provider.probe(AbortSignal.timeout(10_000));
  assert.equal(status.readiness, 'ready');
  assert.equal(status.version, '9.0.0');
  assert.equal(status.defaultModelId, 'small');
  assert.deepEqual(
    status.models.map(({ id, supportedReasoningEfforts }) => [id, supportedReasoningEfforts]),
    [
      ['small', ['low', 'high']],
      ['large', ['low', 'high']],
    ],
  );
  assert.deepEqual(
    status.models.map(({ unavailableReason }) => unavailableReason),
    [undefined, 'Not available on your account'],
  );
  assert.deepEqual(
    (await sent('session/set_config_option')).slice(-2).map((params) => params?.value),
    ['small', 'low'],
  );
});

for (const [name, profile] of [
  ['one that says its version over ACP', { version: '1.1.9' }],
  ['one from before ACP', { version: '1.1.9', withoutAcp: true }],
] as const)
  test(`an unsupported version is named before a chat starts: ${name}`, async (t) => {
    const { provider, open } = await setup(t, profile);
    const status = await provider.probe(AbortSignal.timeout(10_000));
    assert.equal(status.readiness, 'unsupported');
    assert.equal(
      status.message,
      'DROIDEX needs Acme 1.2.0 or newer, and this is 1.1.9. Update Acme in Settings.',
    );
    await assert.rejects(open(), /needs Acme 1\.2\.0 or newer/);
  });

test('a signed-out harness says how to sign in and never starts a sign-in', async (t) => {
  const { provider, sent, open } = await setup(t, {
    signedOut: true,
    authMethods: [{ id: 'browser-login', name: 'Log in' }],
  });
  const status = await provider.probe(AbortSignal.timeout(10_000));
  assert.equal(status.readiness, 'unauthenticated');
  assert.match(String(status.message), /Run `acme login`/);
  await assert.rejects(open(), /Run `acme login`/);
  assert.deepEqual(await sent('authenticate'), []);
});

test('a login already on the machine is used, the harness’s own pick first', async (t) => {
  const { open, sent } = await setup(t, {
    authMethods: [
      { id: 'stored', name: 'Stored' },
      { id: 'api-key', name: 'Key' },
      { id: 'browser-login', name: 'Log in' },
    ],
    defaultAuthMethodId: 'api-key',
  });
  await open();
  assert.deepEqual(await sent('authenticate'), [{ methodId: 'api-key' }]);
});

test('a copied chat starts from DROIDEX’s transcript when the harness cannot copy', async (t) => {
  const { cwd, provider, sent } = await setup(t);
  const copy = await provider.fork({
    providerSessionId: 'source',
    title: 'Copy',
    cwd,
    transcriptSeed: 'Earlier',
  });
  assert.match(copy.providerSessionId, /^fake-/);
  assert.deepEqual((await sent('session/new'))[0]?._meta, { yolo: false });
});

test('a saved chat is listed and replayed as it was said, without what DROIDEX or the harness added', async (t) => {
  const said = (sessionUpdate: string, text: string, messageId?: string) => ({
    update: { sessionUpdate, messageId, content: { type: 'text', text } },
  });
  const call = (toolCallId: string, more: Record<string, unknown>) => ({
    update: { toolCallId, title: 'Print a word', kind: 'execute', ...more },
  });
  const { cwd, provider, sent } = await setup(t, {
    saved: [
      [{ sessionId: 'one', cwd: '/work', title: 'One', updatedAt: '2026-01-02T00:00:00Z' }],
      [{ sessionId: 'two', cwd: '/work' }],
    ],
    replay: [
      said('agent_message_chunk', 'Welcome back'),
      {
        ...said('user_message_chunk', `${VISUALS_GUIDANCE}\n\nPrint hi`),
        _meta: { agentTimestampMs: Date.parse('2026-01-01T00:00:00Z') },
      },
      said('user_message_chunk', 'and nothing else'),
      call('ran', { sessionUpdate: 'tool_call', status: 'pending', rawInput: { command: 'hi' } }),
      call('ran', { sessionUpdate: 'tool_call_update', status: 'completed', rawOutput: 'hi' }),
      said('agent_message_chunk', 'It says ', 'm1'),
      said('agent_message_chunk', 'hi.', 'm1'),
      said(
        'user_message_chunk',
        'Again\n<droidex-guidance>\n\nUse your tools\n\n</droidex-guidance>',
      ),
      call('cut', { sessionUpdate: 'tool_call', status: 'pending', rawInput: { command: 'hi' } }),
      said('user_message_chunk', 'Stop'),
    ],
  });
  const signal = AbortSignal.timeout(10_000);
  const chats = await provider.savedChats(signal);
  const updatedAt = Date.parse('2026-01-02T00:00:00Z');
  assert.deepEqual(chats, [
    { id: 'one', cwd: '/work', title: 'One', updatedAt },
    { id: 'two', cwd: '/work', title: '', updatedAt: 0 },
  ]);

  const { lines } = await provider.replaySavedChat(
    { id: 'one', cwd, title: '', updatedAt },
    signal,
  );
  const rows = lines.flatMap(({ timestamp, message }) =>
    (message?.content as Record<string, unknown>[]).map((block) => [
      timestamp?.slice(0, 10),
      message?.role,
      block.type,
      block.text ?? block.content ?? block.id,
    ]),
  );
  assert.deepEqual(rows, [
    ['2026-01-01', 'user', 'text', 'Print hi\nand nothing else'],
    ['2026-01-02', 'assistant', 'tool_use', 'ran'],
    ['2026-01-02', 'user', 'tool_result', 'hi'],
    ['2026-01-02', 'assistant', 'text', 'It says hi.'],
    ['2026-01-02', 'user', 'text', 'Again'],
    ['2026-01-02', 'assistant', 'tool_use', 'cut'],
    ['2026-01-02', 'user', 'tool_result', 'Interrupted'],
    ['2026-01-02', 'user', 'text', 'Stop'],
  ]);
  // The reader refuses a finished answer that still names the message it was streamed as.
  assert.doesNotMatch(JSON.stringify(lines), /textUpdate/);
  assert.deepEqual(await sent('session/prompt'), []);
});
