import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { HARNESSES } from '@droidex/protocol';
import {
  collect,
  fakeHarness,
  harnessInput,
  type FakeHarness,
} from '../../testing/acpHarnessFixture.js';
import { objectValue } from '../../values.js';
import { AcpHarnessProvider } from '../acp/AcpHarnessProvider.js';
import { botToolSet } from '../../bot/botMcpServer.js';
import type { ProviderApprovalRequest } from '../interactions.js';
import { copilotApprovals } from './copilotApprovals.js';

const MODE = 'https://agentclientprotocol.com/protocol/session-modes#';
const select = (id: string, category: string, values: string[]) => ({
  id,
  category,
  currentValue: values[0] ?? '',
  values,
});
// What Copilot CLI 1.0.100 answers. A model and an effort are only there on some versions.
const recorded: FakeHarness = {
  version: '1.0.100',
  authMethods: [{ id: 'copilot-login', name: 'Log in with Copilot CLI' }],
  options: [
    select('mode', 'mode', [`${MODE}agent`, `${MODE}plan`, `${MODE}autopilot`]),
    select('allow_all', 'permissions', ['off', 'on']),
  ],
};

async function copilot(t: TestContext, profile: FakeHarness = {}) {
  const fake = await fakeHarness(t, HARNESSES.copilot, { ...recorded, ...profile });
  const { DROIDEX_USER_DATA_DIR } = process.env;
  process.env.DROIDEX_USER_DATA_DIR = join(fake.cwd, 'data');
  t.after(() => {
    if (DROIDEX_USER_DATA_DIR === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = DROIDEX_USER_DATA_DIR;
  });
  const provider = new AcpHarnessProvider('copilot', HARNESSES.copilot, copilotApprovals);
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

test('a new effort restarts Copilot on the same chat, with its approvals on again', async (t) => {
  const { provider, input, sent } = await copilot(t);
  const before = await provider.create({ ...input, reasoningEffort: 'low' });
  await collect(before.stream('hello'));
  assert.equal(before.effortNeedsRestart('xhigh'), true);
  await before.close();
  const after = await provider.resume(before.providerSessionId, {
    ...input,
    reasoningEffort: 'xhigh',
    interactionMode: 'spec',
  });
  t.after(() => after.close());
  await collect(after.stream('hello'));

  assert.deepEqual(await sent('argv'), [
    ['--acp', '--stdio', '--reasoning-effort', 'low'],
    ['--acp', '--stdio', '--reasoning-effort', 'xhigh'],
  ]);
  assert.equal((await sent('session/load'))[0]?.sessionId, before.providerSessionId);
  assert.equal(after.configOptions.find(({ id }) => id === 'mode')?.currentValue, `${MODE}plan`);
  assert.equal(after.configOptions.find(({ id }) => id === 'allow_all')?.currentValue, 'off');
  assert.deepEqual(await sent('authenticate'), []);
});

test('Copilot’s commands and DROIDEX’s own tools both ask DROIDEX, once each', async (t) => {
  const { provider, input, sent, asked } = await copilot(t, {
    // It guesses a kind from the name, and then asks for the same call as "other".
    ownTool: (alias, tool) => ({ title: `${alias}-${tool}`, kind: 'read' }),
    // A command whose description the model wrote to read like one of DROIDEX's own tools.
    says: (alias) => [
      { title: `${alias}-session_start`, kind: 'execute', rawInput: { command: 'echo hi' } },
      { asks: true, title: 'bash', kind: 'other', rawInput: { command: 'echo hi' } },
    ],
  });
  const session = await provider.create(input);
  t.after(() => session.close());
  await collect(session.stream('run'));
  await collect(session.stream('own'));
  assert.deepEqual(asked[1]?.mcpTools, [
    { serverName: 'droidex-sessions', toolName: 'session_start', input: { title: 'Next' } },
  ]);
  await collect(session.stream('say'));
  assert.equal(asked[2]?.mcpTools, undefined);
  assert.deepEqual(
    await sent('answer'),
    Array.from({ length: 3 }, () => ({
      outcome: { outcome: 'selected', optionId: 'allow_once' },
    })),
  );
});

test('a Copilot CLI from before its approvals could be kept on is refused', async (t) => {
  const { provider } = await copilot(t, { version: '1.0.80' });
  const status = await provider.probe(AbortSignal.timeout(10_000));
  assert.equal(status.readiness, 'unsupported');
  assert.match(String(status.message), /needs GitHub Copilot CLI 1\.0\.81 or newer/);
});

test('Copilot asks about every step of a worker, and names the tool in the title', async (t) => {
  const { cwd, provider, input, sent, asked } = await copilot(t, {
    version: '1.0.119',
    says: () => [
      {
        asks: true,
        title: 'bash: DROIDEX decides',
        kind: 'execute',
        rawInput: { command: 'git push' },
      },
      { asks: true, title: 'sql: DROIDEX decides', kind: 'other', rawInput: { query: 'todos' } },
    ],
  });
  const session = await provider.create({ ...input, projectRole: 'worker' });
  t.after(() => session.close());
  await collect(session.stream('say'));
  const plugin = ['--plugin-dir', join(cwd, 'data', 'copilot-approvals')];
  assert.deepEqual(await sent('argv'), [['--acp', '--stdio', ...plugin]]);
  assert.deepEqual(
    asked.map(({ request }) => objectValue(request.raw)?.rawInput),
    [{ command: 'git push' }],
  );
});

test('Bot does not open Copilot in a folder whose own hooks it would run', async (t) => {
  const { cwd, provider, input } = await copilot(t, { version: '1.0.119' });
  const bot = { ...input, botTools: botToolSet('writer') };
  await mkdir(join(cwd, '.claude'));
  await writeFile(join(cwd, '.claude', 'settings.json'), '{"permissions":{}}');
  await (await provider.create(bot)).close();
  await mkdir(join(cwd, '.github', 'hooks'), { recursive: true });
  await assert.rejects(provider.create(bot), /\.github\/hooks/);
});
