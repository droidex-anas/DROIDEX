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

// What Grok Build 1.0.45 answers, from its published source.
const published: FakeHarness = {
  version: '1.0.45',
  resume: true,
  authMethods: [
    { id: 'grok.com', name: 'Sign in with Grok' },
    { id: 'cached_token', name: 'Cached token' },
  ],
  defaultAuthMethodId: 'cached_token',
  options: [
    {
      id: 'model',
      category: 'model',
      currentValue: 'grok-build',
      values: ['grok-build', 'grok-4'],
    },
    {
      id: 'reasoning_effort',
      category: 'thought_level',
      currentValue: 'low',
      values: ['low', 'high'],
    },
  ],
  planRequest: '_x.ai/exit_plan_mode',
  ownTool: (alias, tool) => ({
    title: 'use_tool',
    rawInput: { tool_name: `${alias}__${tool}`, tool_input: { title: 'Next' } },
    _meta: { 'x.ai/tool': { name: 'use_tool' } },
  }),
};

async function grok(t: TestContext, profile: FakeHarness = {}) {
  const fake = await fakeHarness(t, HARNESSES.grok, { ...published, ...profile });
  const provider = new AcpHarnessProvider('grok', HARNESSES.grok);
  const asked: ProviderApprovalRequest[] = [];
  const input = {
    ...harnessInput(fake.cwd, {
      requestApproval: (request) => {
        asked.push(request);
        return Promise.resolve('proceed_always');
      },
    }),
    mcpServers: [
      { name: 'droidex-sessions', type: 'http' as const, url: 'http://127.0.0.1:1', headers: [] },
    ],
    ownedMcpServerNames: ['droidex-sessions'],
  };
  return { ...fake, provider, input, asked };
}

test('Grok never starts with its approvals off, new or resumed', async (t) => {
  process.env.GROK_SANDBOX_AUTO_ALLOW_BASH = '1';
  t.after(() => delete process.env.GROK_SANDBOX_AUTO_ALLOW_BASH);
  const { provider, input, sent } = await grok(t);
  const before = await provider.create(input);
  await before.close();
  const after = await provider.resume(before.providerSessionId, input);
  t.after(() => after.close());

  assert.deepEqual(await sent('argv'), [
    ['agent', 'stdio'],
    ['agent', 'stdio'],
  ]);
  const off = { yoloMode: false, autoMode: false };
  assert.deepEqual((await sent('session/new'))[0]?._meta, off);
  const [reopened] = [...(await sent('session/load')), ...(await sent('session/resume'))];
  assert.equal(reopened?.sessionId, before.providerSessionId);
  assert.deepEqual(reopened._meta, off);
  assert.doesNotMatch(JSON.stringify(await sent('env')), /GROK_SANDBOX_AUTO_ALLOW_BASH/);
});

test('Grok’s commands, DROIDEX’s own tools and leaving a plan all ask DROIDEX', async (t) => {
  const { provider, input, sent, asked } = await grok(t);
  const session = await provider.create(input);
  t.after(() => session.close());
  await collect(session.stream('run'));
  await collect(session.stream('own'));
  await session.setInteractionMode('spec');
  await collect(session.stream('leave-plan'));
  assert.deepEqual(asked[1]?.mcpTools, [
    { serverName: 'droidex-sessions', toolName: 'session_start' },
  ]);
  assert.equal(asked[2]?.confirmationType, 'exit_spec_mode');
  assert.deepEqual(await sent('answer'), [
    { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    { outcome: 'approved' },
  ]);
});

test('Grok takes a model and an effort in the running session', async (t) => {
  const { provider, input, sent } = await grok(t);
  const session = await provider.create(input);
  t.after(() => session.close());
  assert.equal(session.effortNeedsRestart('high'), false);
  await session.setModel({ modelId: 'grok-4', reasoningEffort: 'high' });
  assert.deepEqual(
    (await sent('session/set_config_option')).map((params) => [params?.configId, params?.value]),
    [
      ['model', 'grok-4'],
      ['reasoning_effort', 'high'],
    ],
  );
});

test('a signed-out Grok says how to sign in and never opens its own sign-in', async (t) => {
  const { provider, sent } = await grok(t, {
    signedOut: true,
    authMethods: [{ id: 'grok.com', name: 'Sign in with Grok' }],
    defaultAuthMethodId: 'grok.com',
  });
  const status = await provider.probe(AbortSignal.timeout(10_000));
  assert.equal(status.readiness, 'unauthenticated');
  assert.match(String(status.message), /Run `grok login`/);
  assert.deepEqual(await sent('authenticate'), []);
});
