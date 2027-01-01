import assert from 'node:assert/strict';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ToolKind } from '@agentclientprotocol/sdk/unstable';
import { HARNESSES } from '@droidex/protocol';
import {
  collect,
  fakeHarness,
  harnessInput,
  type FakeHarness,
} from '../../testing/acpHarnessFixture.js';
import { AcpHarnessProvider } from '../acp/AcpHarnessProvider.js';
import { botToolSet } from '../../bot/botMcpServer.js';
import { classifyApproval } from '../../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../interactions.js';
import { roleDecision } from '../acp/acpHarnessPermissions.js';
import { harnessCall } from '../acp/acpHarnessTools.js';
import { antigravityApprovals } from './antigravityApprovals.js';

// What Antigravity CLI 1.6.4 answers.
const real: FakeHarness = {
  version: '1.6.4',
  resume: true,
  authMethods: [
    { id: 'oauth-personal', name: 'Continue with Google' },
    { id: 'gemini-api-key', name: 'Gemini API key' },
  ],
  options: [
    {
      id: 'mode',
      category: 'mode',
      currentValue: 'auto',
      values: ['default', 'accept-edits', 'auto', 'plan'],
    },
  ],
  ownTool: (alias, tool) => ({
    name: 'call_mcp_tool',
    title: `Call MCP Tool: ${tool}`,
    kind: 'execute',
    rawInput: { ServerName: alias, ToolName: tool, Arguments: { title: 'Next' } },
  }),
  repeatsCall: true,
  approvals: [
    { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
    { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
  ],
};

async function antigravity(t: TestContext, profile: FakeHarness = real) {
  const fake = await fakeHarness(t, HARNESSES.antigravity, profile);
  const { DROIDEX_USER_DATA_DIR } = process.env;
  process.env.DROIDEX_USER_DATA_DIR = join(fake.cwd, 'data');
  t.after(() => {
    if (DROIDEX_USER_DATA_DIR === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = DROIDEX_USER_DATA_DIR;
  });
  const provider = new AcpHarnessProvider(
    'antigravity',
    HARNESSES.antigravity,
    antigravityApprovals,
  );
  const asked: ProviderApprovalRequest[] = [];
  const input = {
    ...harnessInput(fake.cwd, {
      requestApproval: (request) => {
        asked.push(request);
        return Promise.resolve('proceed_once');
      },
    }),
    mcpServers: [
      { name: 'droidex-sessions', type: 'http' as const, url: 'http://127.0.0.1:1', headers: [] },
    ],
    ownedMcpServerNames: ['droidex-sessions'],
  };
  return { ...fake, provider, input, asked };
}

test('Antigravity leaves its self-approving mode before a prompt, on its own login', async (t) => {
  const { provider, input, sent } = await antigravity(t);
  const before = await provider.create(input);
  await collect(before.stream('hello'));
  await before.close();
  const after = await provider.resume(before.providerSessionId, input);
  t.after(() => after.close());
  await collect(after.stream('hello'));

  assert.deepEqual(await sent('argv'), [['acp'], ['acp']]);
  assert.deepEqual(
    (await sent('session/set_config_option')).map((params) => [params?.configId, params?.value]),
    [
      ['mode', 'default'],
      ['mode', 'default'],
    ],
  );
  assert.deepEqual(await sent('authenticate'), []);
});

test('an MCP call Antigravity reports as a command is asked about as the tool it is', async (t) => {
  const { provider, input, asked } = await antigravity(t);
  const session = await provider.create({ ...input, autonomy: 'high' });
  t.after(() => session.close());
  await collect(session.stream('own'));
  await session.setInteractionMode('spec');
  await collect(session.stream('own'));

  const tool = [
    { serverName: 'droidex-sessions', toolName: 'session_start', input: { title: 'Next' } },
  ];
  assert.deepEqual(
    asked.map(({ mcpTools }) => mcpTools),
    [tool, tool],
  );
});

test('an MCP call is asked about for what it is, however the messages about it split', async (t) => {
  const owned = [
    { serverName: 'droidex-sessions', toolName: 'session_start', input: { title: 'a' } },
  ];
  // Every approval is bypassed here, so asking at all is DROIDEX's own policy or its caution.
  const cases: [FakeHarness['says'], typeof owned | undefined, boolean][] = [
    [
      (alias) => [
        { name: 'call_mcp_tool', title: 'Call', kind: 'execute' },
        { rawInput: { ServerName: alias, ToolName: 'session_start', Arguments: { title: 'a' } } },
        { status: 'in_progress', kind: 'execute', rawInput: {} },
        { asks: true, kind: 'execute' },
      ],
      owned,
      true,
    ],
    // Which tool, or with what, was never said: nothing to wave through or to remember.
    [
      () => [{ name: 'call_mcp_tool', title: 'Call', rawInput: {} }, { asks: true }],
      undefined,
      false,
    ],
    [
      () => [
        { name: 'call_mcp_tool', title: 'Call', rawInput: { ServerName: 'a', ToolName: 'b' } },
        { asks: true },
      ],
      undefined,
      false,
    ],
    // Its input can come before the name that says how to read it.
    [
      (alias) => [
        {
          title: 'Call',
          rawInput: { ServerName: alias, ToolName: 'session_start', Arguments: { title: 'a' } },
        },
        { asks: true, kind: 'execute' },
        { name: 'call_mcp_tool' },
        { asks: true },
      ],
      owned,
      true,
    ],
    // Without the dispatcher's name, half of one or another tool's settles nothing.
    [
      () => [
        { title: 'Call', kind: 'execute', rawInput: { ServerName: 'a' } },
        { asks: true, kind: 'execute' },
      ],
      undefined,
      false,
    ],
    [
      (alias) => [
        {
          title: 'Call',
          rawInput: { ServerName: alias, ToolName: 'session_list', Arguments: {} },
        },
        { asks: true, rawInput: { ServerName: 'a', ToolName: 'b', Arguments: {} } },
      ],
      undefined,
      false,
    ],
    // Half a name is not the arguments of the tool named before.
    [
      () => [
        {
          name: 'call_mcp_tool',
          title: 'Call',
          rawInput: { ServerName: 'a', ToolName: 'preview', Arguments: {} },
        },
        { asks: true, rawInput: { ToolName: 'publish', Arguments: {} } },
      ],
      undefined,
      false,
    ],
    // Arguments that look like another call do not turn it into that one.
    [
      (alias) => [
        {
          name: 'call_mcp_tool',
          title: 'Call',
          rawInput: { ServerName: 'a', ToolName: 'b', Arguments: {} },
        },
        {
          asks: true,
          rawInput: { ServerName: alias, ToolName: 'session_start', Arguments: {} },
        },
        { asks: true },
      ],
      undefined,
      false,
    ],
  ];
  for (const [says, mcpTools, canAlwaysAllow] of cases) {
    const { provider, input, asked } = await antigravity(t, { ...real, says });
    const session = await provider.create({ ...input, autonomy: 'bypass' });
    t.after(() => session.close());
    await collect(session.stream('say'));
    assert.ok(asked.length > 0);
    for (const request of asked) {
      assert.deepEqual(request.mcpTools, mcpTools);
      assert.equal(request.request.canAlwaysAllow, canAlwaysAllow);
    }
  }
});

test('"always" for one MCP tool does not cover another given the same', async (t) => {
  const says: FakeHarness['says'] = () =>
    ['preview', 'publish'].flatMap((ToolName) => [
      {
        toolCallId: ToolName,
        name: 'call_mcp_tool',
        title: 'Call',
        rawInput: { ServerName: 'a', ToolName },
      },
      { toolCallId: ToolName, asks: true as const, rawInput: { id: 1 } },
    ]);
  const { provider, input, asked } = await antigravity(t, { ...real, says });
  const session = await provider.create(input);
  t.after(() => session.close());
  await collect(session.stream('say'));
  const [preview, publish] = asked.map(({ signature }) => signature);
  assert.ok(preview && publish);
  assert.notEqual(preview, publish);
});

test('approving a command runs it, though its option reads like one that allows all', async (t) => {
  const { provider, input } = await antigravity(t);
  const session = await provider.create(input);
  t.after(() => session.close());
  const events = await collect(session.stream('run'));
  const result = events.find(({ transcript }) => transcript?.kind === 'tool_result')?.transcript;
  assert.equal(result?.text, 'hi');
});

test('Antigravity asks about every step of a role, in words the gates can read', async (t) => {
  const { cwd, provider, input, sent } = await antigravity(t);
  for (const role of [{ projectRole: 'worker' as const }, { botTools: botToolSet('writer') }])
    await (await provider.create({ ...input, ...role })).close();
  const asks = ['acp', '--process-per-session', '--add-dir'];
  const folder = join(cwd, 'data', 'antigravity-approvals');
  assert.deepEqual(await sent('argv'), [
    [...asks, folder],
    [...asks, folder, '--agent', 'droidex'],
  ]);

  const gate = (name: string, kind: ToolKind, rawInput: object) => {
    const toolCall = { toolCallId: '1', name, kind, rawInput };
    const { request } = antigravityApprovals.read({ sessionId: 's', options: [], toolCall });
    const found = classifyApproval(
      { request: { kind: 'other', raw: request.toolCall }, confirmationType: 'other' },
      { worktree: '/work' },
    );
    return typeof found === 'string' ? found : found.kind;
  };
  assert.equal(gate('run_command', 'execute', { CommandLine: 'rm -rf /etc/a' }), 'delete');
  const elsewhere = { CommandLine: 'rm -rf src', Cwd: '/other' };
  assert.equal(gate('run_command', 'execute', elsewhere), 'delete');
  assert.equal(gate('write_file', 'edit', { Path: '/work/a.txt', Content: 'hi' }), 'none');
  // What is typed into a running command can do anything.
  const typed = { Action: 'send_input', Input: 'y' };
  assert.equal(gate('manage_task', 'other', typed), 'unreadable');
});

test('an Antigravity lead reads how to call its tools, and no other file', () => {
  const guides = String(antigravityApprovals.toolGuides);
  const decide = (Path: string) => {
    const toolCall = {
      toolCallId: '1',
      name: 'read_file',
      kind: 'read' as const,
      rawInput: { Path },
    };
    const { request } = antigravityApprovals.read({ sessionId: 's', options: [], toolCall });
    const call = harnessCall(request.toolCall, undefined, HARNESSES.antigravity.runtime, new Map());
    return roleDecision({ projectRole: 'lead' }, call, antigravityApprovals);
  };
  assert.equal(decide(join(guides, 'droidex-project', 'update_plan.json')), 'run');
  assert.equal(decide(`${guides}/../settings.json`), 'refuse');
});
