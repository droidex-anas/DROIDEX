import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { AutonomyLevel } from '@factory/droid-sdk/node';

import { botToolSet } from '../../bot/botMcpServer.js';
import {
  FakeFactoryRuntime,
  type FakeFactorySession,
  fakeFactorySessionWithAuto,
} from '../../testing/fakeFactoryRuntime.js';
import type { ProviderInteractions } from '../interactions.js';
import { DroidProvider } from './DroidProvider.js';

const interactions: ProviderInteractions = {
  requestApproval: () => Promise.resolve('cancel'),
  requestQuestion: () => Promise.resolve({ cancelled: true, answers: [] }),
  isActive: () => true,
  cancelPending: () => undefined,
};

// Each Alt login is a disposable home signed in with its own key.
function signedInHome(root: string, name: string): string {
  const home = join(root, name);
  mkdirSync(join(home, '.factory'), { recursive: true });
  writeFileSync(join(home, '.factory', 'auth.v2.key'), name);
  return home;
}

// A link to the login's file, or a copy of it where Windows refuses links.
function assertAuthFile(botFactory: string, loginHome: string, name: string, login: string): void {
  const path = join(botFactory, name);
  if (lstatSync(path).isSymbolicLink())
    assert.equal(readlinkSync(path), join(loginHome, '.factory', name));
  assert.equal(readFileSync(path, 'utf8'), login);
}

// What Droid Alt reports for its own account: one model, the one it runs.
function altSession(autonomyLevel: AutonomyLevel): FakeFactorySession {
  const session = fakeFactorySessionWithAuto('provider-1', []);
  session.initResult.settings.modelId = 'auto';
  session.initResult.settings.autonomyLevel = autonomyLevel;
  return session;
}

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'droidex-droid-bot-'));
  const previous = {
    DROIDEX_USER_DATA_DIR: process.env.DROIDEX_USER_DATA_DIR,
    DROIDEX_ALT_HOME: process.env.DROIDEX_ALT_HOME,
  };
  process.env.DROIDEX_USER_DATA_DIR = join(root, 'user-data');
  process.env.DROIDEX_ALT_HOME = signedInHome(root, 'alt-login');
  t.after(async () => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  });
  const cwd = join(root, 'repo', 'worktree');
  mkdirSync(cwd, { recursive: true });
  const runtime = new FakeFactoryRuntime([]);
  runtime.createQueue.push(altSession(AutonomyLevel.Off));
  runtime.loadQueue.set('provider-1', [altSession(AutonomyLevel.High)]);
  const provider = new DroidProvider(runtime, () => undefined);
  const open = (role: 'home' | 'reader' | 'writer') =>
    provider.create({
      appSessionId: 'bot-chat',
      cwd,
      interactionMode: 'auto',
      autonomy: 'high',
      modelId: 'auto',
      mcpServers: [],
      interactions,
      botTools: botToolSet(role),
      droidProfile: 'alt',
      extraEnv: { DROIDEX_OUTPUTS: '/outputs' },
    });
  const resume = (role: 'home' | 'reader' | 'writer') =>
    provider.resume('provider-1', {
      appSessionId: 'bot-chat',
      cwd,
      autonomy: 'high',
      interactions,
      botTools: botToolSet(role),
      droidProfile: 'alt',
    });
  const botFactory = join(root, 'user-data', 'bot', 'droid-home', 'alt', '.factory');
  return { root, cwd, runtime, open, resume, botFactory };
}

test('a Bot reader on Droid Alt opens fenced and contained on create and on resume', async (t) => {
  const { root, cwd, runtime, open, resume, botFactory } = await setup(t);
  const loginHome = process.env.DROIDEX_ALT_HOME!;
  writeFileSync(join(loginHome, '.factory', 'auth.v2.keyring'), 'alt-login');
  const botEnv = {
    FACTORY_HOME_OVERRIDE: join(root, 'user-data', 'bot', 'droid-home', 'alt'),
    FACTORY_SESSIONS_HOME: loginHome,
    FACTORY_REQUIRE_FOLDER_TRUST: '1',
  };
  const contained = {
    restrictToolIds: [
      ...['Read', 'Grep', 'Glob', 'LS', 'FetchUrl', 'WebSearch'],
      ...['mcp:droidex-bot', 'mcp:droidex-browser', 'mcp:droidex-computer'],
    ],
  };

  // Asked for High, the session reports the Off it runs with.
  assert.equal((await open('reader')).autonomy, 'off');
  const created = runtime.createCalls[0];
  assert.equal(created?.autonomyLevel, 'off');
  assert.equal(created.fencedFolder, cwd);
  assert.deepEqual(created.extraEnv, { DROIDEX_OUTPUTS: '/outputs', ...botEnv });
  assert.deepEqual(runtime.sessions.get('provider-1')?.settings, [contained]);
  assertAuthFile(botFactory, loginHome, 'auth.v2.key', 'alt-login');
  assertAuthFile(botFactory, loginHome, 'auth.v2.keyring', 'alt-login');

  // Whatever was written into the Bot home since is reset before the next open,
  // and a profile moved to another login is rebound to that login's credentials.
  writeFileSync(join(botFactory, 'settings.json'), '{ "hooks": { "Stop": [] } }');
  process.env.DROIDEX_ALT_HOME = signedInHome(root, 'other-login');
  await resume('reader');
  const loaded = runtime.loadCalls[0]?.handlers;
  assert.equal(loaded?.fencedFolder, cwd);
  assert.equal(loaded.extraEnv?.FACTORY_SESSIONS_HOME, process.env.DROIDEX_ALT_HOME);
  assert.equal(loaded.extraEnv.FACTORY_REQUIRE_FOLDER_TRUST, '1');
  assertAuthFile(botFactory, process.env.DROIDEX_ALT_HOME, 'auth.v2.key', 'other-login');
  assert.equal(existsSync(join(botFactory, 'auth.v2.keyring')), false);
  assert.deepEqual(JSON.parse(readFileSync(join(botFactory, 'settings.json'), 'utf8')), {
    cloudConfigSync: false,
  });
  // A resumed reader is turned back to autonomy off whatever it was saved with.
  assert.deepEqual(runtime.sessions.get('provider-1')?.settings, [
    { autonomyLevel: AutonomyLevel.Off },
    contained,
  ]);
});

test('a Bot writer on Droid is offered the tools that build, and Droid itself still asks for each step', async (t) => {
  const { runtime, open } = await setup(t);
  assert.equal((await open('writer')).autonomy, 'high');
  assert.equal(runtime.createCalls[0]?.autonomyLevel, 'off');
  const [{ restrictToolIds = [] }] = (runtime.sessions.get('provider-1')?.settings ?? [{}]) as {
    restrictToolIds?: string[];
  }[];
  for (const tool of ['Edit', 'Create', 'Execute', 'mcp:droidex-bot'])
    assert.ok(restrictToolIds.includes(tool), tool);
});

test('Droid refuses a Bot home holding its own MCP servers', async (t) => {
  const { runtime, open, resume, botFactory } = await setup(t);
  await open('home');
  writeFileSync(join(botFactory, 'mcp.json'), '{}');
  await assert.rejects(open('home'), /mcp\.json can run hooks or MCP servers/);
  await assert.rejects(resume('reader'), /mcp\.json can run hooks or MCP servers/);
  assert.equal(runtime.createCalls.length, 1);
  assert.equal(runtime.loadCalls.length, 0);
});
