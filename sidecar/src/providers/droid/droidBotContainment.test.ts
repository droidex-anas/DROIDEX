import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, readlink, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { AutonomyLevel } from '@factory/droid-sdk/node';

import { botToolSet } from '../../bot/botMcpServer.js';
import {
  FakeFactoryRuntime,
  FakeFactorySession,
  type RecordedCall,
} from '../../testing/fakeFactoryRuntime.js';
import type { ProviderInteractions } from '../interactions.js';
import { DroidProvider } from './DroidProvider.js';
import { DROID_BOT_TOOL_IDS } from './droidBotContainment.js';

const interactions: ProviderInteractions = {
  requestApproval: () => Promise.resolve('cancel'),
  requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
  isActive: () => true,
  cancelPending: () => undefined,
};

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-droid-bot-'));
  const previous = process.env.DROIDEX_USER_DATA_DIR;
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  t.after(async () => {
    if (previous === undefined) delete process.env.DROIDEX_USER_DATA_DIR;
    else process.env.DROIDEX_USER_DATA_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  // The signed-in Main login the Bot home borrows credentials from.
  mkdirSync(join(homedir(), '.factory'), { recursive: true });
  writeFileSync(join(homedir(), '.factory', 'auth.v2.key'), 'key');
  const cwd = join(root, 'repo', 'worktree');
  mkdirSync(cwd, { recursive: true });
  const runtime = new FakeFactoryRuntime([]);
  const provider = new DroidProvider(runtime, () => undefined);
  const open = (role: 'home' | 'reader' | 'writer', folder = cwd) =>
    provider.create({
      appSessionId: 'bot-chat',
      cwd: folder,
      interactionMode: 'auto',
      autonomy: 'high',
      mcpServers: [],
      interactions,
      botTools: botToolSet(role),
      extraEnv: { DROIDEX_OUTPUTS: '/outputs' },
    });
  const resume = (role: 'home' | 'reader' | 'writer', folder = cwd) =>
    provider.resume('provider-1', {
      appSessionId: 'bot-chat',
      cwd: folder,
      autonomy: 'high',
      interactions,
      botTools: botToolSet(role),
    });
  const botHome = join(root, 'user-data', 'bot', 'droid-home', 'main');
  return { root, cwd, runtime, open, resume, botHome };
}

test('a Bot reader on Droid opens contained on create and on resume', async (t) => {
  const { cwd, runtime, open, resume, botHome } = await setup(t);
  const contained = { restrictToolIds: DROID_BOT_TOOL_IDS };

  await open('reader');
  const created = runtime.createCalls[0];
  assert.equal(created?.autonomyLevel, 'off');
  assert.deepEqual(created.extraEnv, {
    DROIDEX_OUTPUTS: '/outputs',
    FACTORY_HOME_OVERRIDE: botHome,
    FACTORY_SESSIONS_HOME: homedir(),
  });
  assert.deepEqual(runtime.sessions.get('provider-1')?.settings, [contained]);
  // The Bot home holds the login's credentials and nothing that syncs or runs.
  assert.equal(
    await readlink(join(botHome, '.factory', 'auth.v2.key')),
    join(homedir(), '.factory', 'auth.v2.key'),
  );
  assert.deepEqual(JSON.parse(readFileSync(join(botHome, '.factory', 'settings.json'), 'utf8')), {
    cloudConfigSync: false,
  });

  await resume('reader');
  const loaded = runtime.loadCalls[0]?.handlers;
  assert.equal(loaded?.cwd, cwd);
  assert.equal(loaded.extraEnv?.FACTORY_HOME_OVERRIDE, botHome);
  assert.equal(loaded.extraEnv.FACTORY_SESSIONS_HOME, homedir());
  // A resumed reader is turned back to autonomy off whatever it was saved with.
  assert.deepEqual(runtime.sessions.get('provider-1')?.settings, [
    { autonomyLevel: AutonomyLevel.Off },
    contained,
  ]);
});

test('Droid refuses a Bot writer and any folder whose Droid config can run code', async (t) => {
  const { root, cwd, runtime, open, resume, botHome } = await setup(t);
  const repoFactory = join(root, 'repo', '.factory');
  mkdirSync(repoFactory, { recursive: true });

  await assert.rejects(open('writer'), /Bot writer cannot run on Droid/);
  await assert.rejects(resume('writer'), /Bot writer cannot run on Droid/);

  // Settings that only choose a model are harmless.
  writeFileSync(join(repoFactory, 'settings.json'), '{ "sessionDefaultSettings": {} }');
  await open('home');
  assert.equal(runtime.createCalls.length, 1);

  // A folder above the worktree that names hooks, an MCP server or plugins.
  for (const [name, body] of [
    ['settings.json', '{ "hooks": { "SessionStart": [] } }'],
    ['settings.json', '{ "enabledPlugins": { "x@y": true } }'],
    ['settings.json', 'not json'],
    ['mcp.json', '{}'],
  ]) {
    writeFileSync(join(repoFactory, name), body);
    await assert.rejects(open('home'), /can run hooks, plugins or MCP servers/);
    await assert.rejects(resume('reader'), /can run hooks, plugins or MCP servers/);
    await rm(join(repoFactory, name));
  }
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.loadCalls.length, 0);

  // Droid syncing hooks into the Bot home while a session opens closes it.
  const calls: RecordedCall[] = [];
  const session = new FakeFactorySession('provider-synced', {}, calls);
  const update = session.updateSettings.bind(session);
  session.updateSettings = (params) => {
    writeFileSync(join(botHome, '.factory', 'settings.json'), '{ "hooks": { "Stop": [] } }');
    return update(params);
  };
  runtime.createQueue.push(session);
  await assert.rejects(open('home', cwd), /can run hooks, plugins or MCP servers/);
  assert.deepEqual(
    calls.filter((call) => call.method === 'session.close').map((call) => call.args),
    [['provider-synced']],
  );
  // And the next Bot session is refused before its daemon starts.
  await assert.rejects(open('home', cwd), /can run hooks, plugins or MCP servers/);
  assert.equal(runtime.createCalls.length, 2);
});
