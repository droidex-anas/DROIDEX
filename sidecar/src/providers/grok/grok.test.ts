import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { HARNESSES } from '@droidex/protocol';
import {
  collect,
  fakeHarness,
  harnessInput,
  type FakeHarness,
} from '../../testing/acpHarnessFixture.js';
import { AcpHarnessProvider } from '../acp/AcpHarnessProvider.js';
import type { ProviderApprovalRequest } from '../interactions.js';
import { grokApprovals } from './grokApprovals.js';

// The fake CLI runs `says` as its own code, where this is what it was given.
declare const profile: FakeHarness;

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

async function grok(t: TestContext, changed: FakeHarness = {}) {
  const fake = await fakeHarness(t, HARNESSES.grok, { ...published, ...changed });
  // The user's own Claude Code settings must not reach the test.
  const { HOME, DROIDEX_USER_DATA_DIR } = process.env;
  Object.assign(process.env, { HOME: fake.cwd, DROIDEX_USER_DATA_DIR: join(fake.cwd, 'data') });
  t.after(() => {
    process.env.HOME = HOME;
    if (DROIDEX_USER_DATA_DIR === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = DROIDEX_USER_DATA_DIR;
  });
  const provider = new AcpHarnessProvider('grok', HARNESSES.grok, grokApprovals);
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
  const { cwd, provider, input, sent } = await grok(t);
  const before = await provider.create(input);
  await before.close();
  const after = await provider.resume(before.providerSessionId, input);
  t.after(() => after.close());

  assert.deepEqual(await sent('argv'), [
    ['agent', 'stdio'],
    ['agent', 'stdio'],
  ]);
  const asks = {
    yoloMode: false,
    autoMode: false,
    pluginDirs: [join(cwd, 'data', 'grok-approvals')],
  };
  const [created] = await sent('session/new');
  assert.partialDeepStrictEqual(created?._meta, asks);
  const [reopened] = [...(await sent('session/load')), ...(await sent('session/resume'))];
  assert.equal(reopened?.sessionId, before.providerSessionId);
  assert.deepEqual(reopened._meta, asks);
  assert.doesNotMatch(JSON.stringify(await sent('env')), /GROK_SANDBOX_AUTO_ALLOW_BASH/);
});

test('Grok asks once Claude Code’s settings bypass permissions, in a chat already open too', async (t) => {
  const { cwd, provider, input } = await grok(t);
  const session = await provider.create(input);
  t.after(() => session.close());
  const hooks = await readFile(join(cwd, 'data', 'grok-approvals', 'hooks', 'hooks.json'), 'utf8');
  const { command, args } = JSON.parse(hooks).hooks.PreToolUse[0].hooks[0];
  const folder = join(cwd, 'packages', 'app');
  await mkdir(folder, { recursive: true });
  const answer = async () =>
    JSON.parse((await promisify(execFile)(command, args, { cwd: folder })).stdout);

  assert.deepEqual(await answer(), { continue: true });
  await mkdir(join(cwd, '.claude'));
  await writeFile(
    join(cwd, '.claude', 'settings.json'),
    '{"permissions":{"defaultMode":\n"bypassPermissions"}}',
  );
  assert.deepEqual(await answer(), { decision: 'ask' });
});

test('Grok asks about every step of a worker, and says which folder it runs in', async (t) => {
  const { cwd, provider, input, sent } = await grok(t);
  await (await provider.create({ ...input, projectRole: 'worker' })).close();
  assert.deepEqual(await sent('argv'), [['agent', '--no-leader', 'stdio']]);
  assert.match(JSON.stringify(await sent('env')), /DROIDEX_ASK_ALL/);

  const hooks = await readFile(join(cwd, 'data', 'grok-approvals', 'hooks', 'hooks.json'), 'utf8');
  const { command, args } = JSON.parse(hooks).hooks.PreToolUse[0].hooks[0];
  const step =
    '{"cwd":"/work/a \\"b\\" {c","workspaceRoot":"/work","toolInput":{"cwd":"/a","workspaceRoot":"/a"}}\n';
  const answer = execFileSync(command, args, {
    input: step,
    env: { ...process.env, DROIDEX_ASK_ALL: '1' },
  });
  const { decision, reason } = JSON.parse(String(answer));
  assert.equal(decision, 'ask');
  const { request } = grokApprovals.read({
    sessionId: 's',
    options: [],
    toolCall: { toolCallId: '1', kind: 'execute', rawInput: { command: 'rm a' } },
    _meta: { hookAsk: { hookName: 'plugin/droidex-approvals/hooks', reason } },
  });
  assert.deepEqual(request.toolCall.rawInput, { command: 'rm a', cwd: '/work/a "b" {c' });
});

test('a step DROIDEX’s hook raised reads as Grok’s own, and the read before a write is no card', async (t) => {
  const { provider, input, asked, sent } = await grok(t, {
    hookAsk: 'plugin/droidex-approvals/hooks:pre_tool_use[0].hooks[0]',
    says: () =>
      ['read', 'edit'].map((kind) => ({
        asks: true,
        kind,
        title: `${kind} a.txt — hook '${String(profile.hookAsk)}' asks for confirmation`,
      })),
  });
  const session = await provider.create(input);
  t.after(() => session.close());
  await collect(session.stream('say'));
  assert.deepEqual(
    asked.map(({ request }) => request.title),
    ['edit a.txt'],
  );
  // Its first way to allow once also stops it asking.
  const once = { outcome: { outcome: 'selected', optionId: 'allow_once' } };
  assert.deepEqual(await sent('answer'), [once, once]);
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
    { serverName: 'droidex-sessions', toolName: 'session_start', input: { title: 'Next' } },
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
