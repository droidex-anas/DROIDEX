import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { HARNESSES } from '@droidex/protocol';
import {
  collect,
  fakeHarness,
  harnessInput,
  type FakeHarness,
} from '../../testing/acpHarnessFixture.js';
import { AcpHarnessProvider } from '../acp/AcpHarnessProvider.js';
import type { ProviderApprovalRequest } from '../interactions.js';

// What Antigravity CLI 1.6.4 answers, from Google's ACP docs and calls its users published.
const published: FakeHarness = {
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
};

async function antigravity(t: TestContext, profile: FakeHarness = published) {
  const fake = await fakeHarness(t, HARNESSES.antigravity, profile);
  const provider = new AcpHarnessProvider('antigravity', HARNESSES.antigravity);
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

  const tool = [{ serverName: 'droidex-sessions', toolName: 'session_start' }];
  assert.deepEqual(
    asked.map(({ mcpTools }) => mcpTools),
    [tool, tool],
  );
});

test('an MCP call is asked about for what it is, however the messages about it split', async (t) => {
  const owned = [{ serverName: 'droidex-sessions', toolName: 'session_start' }];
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
    const { provider, input, asked } = await antigravity(t, { ...published, says });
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
