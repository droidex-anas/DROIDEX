import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { BotStarter, SessionSummary } from '@droidex/protocol';
import type { AutomaticSessionLaunch } from '../SessionLifecycle.js';
import type { ProviderOpenInput, ProviderResumeInput } from '../providers/session.js';
import { enableAlt } from '../testing/leadToolFixture.js';
import { createCommand, createHarness, summary } from '../testing/sessionLifecycleHarness.js';
import { botToolSet } from './botMcpServer.js';

const starter: BotStarter = { by: 'bot', botId: 'bot-1', commitmentId: 'c_1' };
const homeTurn = {
  prompt: () => 'hello',
  isCurrent: () => true,
  dispatched: () => undefined,
};

// Records which Bot tools the servers and the harness are opened with, then
// stops the open there: the launch is what these cases are about.
function launchHarness(summaries: SessionSummary[] = []) {
  const served: unknown[] = [];
  const opened: (ProviderOpenInput | ProviderResumeInput)[] = [];
  const h = createHarness(summaries, undefined, {
    startLocalMcpServers: (ref) => {
      served.push(ref.botTools);
      return Promise.resolve({ servers: [], configs: [], botTools: ref.botTools });
    },
  });
  const stop = (input: ProviderOpenInput | ProviderResumeInput) => {
    opened.push(input);
    return Promise.reject(new Error('stopped after open'));
  };
  h.setProvider({
    kind: 'codex',
    create: stop,
    resume: (_id, input) => stop(input),
    fork: () => Promise.reject(new Error('unexpected fork')),
    readUsage: () => Promise.reject(new Error('unexpected usage read')),
  });
  return { h, served, opened };
}

test('a Bot session opens its servers and harness with its role on create and on resume', async () => {
  const launches: [ReturnType<typeof createCommand>, AutomaticSessionLaunch][] = [
    [
      { ...createCommand(), sessionPurpose: 'bot' },
      { firstTurn: homeTurn, botTools: botToolSet('home') },
    ],
    [createCommand(), { startedBy: starter, firstTurn: homeTurn, botTools: botToolSet('reader') }],
    [createCommand(), { startedBy: starter, firstTurn: homeTurn, botTools: botToolSet('writer') }],
  ];
  for (const [command, launch] of launches) {
    const { h, served, opened } = launchHarness();
    await h.lifecycle.createAutomatic(command, 'bot-chat', launch);
    assert.deepEqual(served, [launch.botTools]);
    assert.equal(opened[0]?.botTools, launch.botTools);
  }

  const writer = summary('child', 'child', {
    provider: 'codex',
    startedBy: starter,
    botTools: botToolSet('writer'),
  });
  const { h, served, opened } = launchHarness([writer]);
  await h.lifecycle.resume('child');
  assert.deepEqual(served, [botToolSet('writer')]);
  assert.equal(opened[0]?.botTools, botToolSet('writer'));
});

test("a Bot reader on Droid Alt compacts on its own model, not on the login's saved one", async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'droidex-bot-compaction-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await enableAlt(t, root);
  // A Bot daemon loads no custom model, and an Alt launch refuses one it does not list.
  const settings = join(root, '.droid-alt-home', '.factory', 'settings.json');
  await writeFile(settings, JSON.stringify({ compactionModel: 'custom:own' }));
  const { h, opened } = launchHarness();
  await h.lifecycle.createAutomatic(
    { ...createCommand(), provider: 'droid', droidProfile: 'alt' },
    'bot-chat',
    { startedBy: starter, firstTurn: homeTurn, botTools: botToolSet('reader') },
  );
  const [input] = opened as ProviderOpenInput[];
  assert.equal(input?.droidLaunch?.compactionModel, 'current-model');
});

test('a launch whose Bot marks and tools disagree is refused before any server starts', async () => {
  const refused: [ReturnType<typeof createCommand>, AutomaticSessionLaunch | undefined][] = [
    [{ ...createCommand(), sessionPurpose: 'bot' }, undefined],
    [createCommand(), { startedBy: starter }],
    [createCommand(), { startedBy: starter, botTools: 'reader-00000000' }],
    [createCommand(), { startedBy: starter, botTools: botToolSet('home') }],
    [
      createCommand(),
      { startedBy: { by: 'outside', clientId: 'c' }, botTools: botToolSet('reader') },
    ],
  ];
  for (const [command, launch] of refused) {
    const { h, served, opened } = launchHarness();
    await h.lifecycle.createAutomatic(command, 'bot-chat', launch);
    assert.deepEqual(served, []);
    assert.deepEqual(opened, []);
    assert.ok(
      h.events.some(
        (event) => event.type === 'error' && /opens only with its role/.test(event.message),
      ),
    );
  }
});
