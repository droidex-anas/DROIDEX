import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mcpSwitches } from './mcpSwitches.js';
import { loadFactoryMcpServers } from './FactoryMcpConfig.js';
import { openChats, withoutSwitchedOff } from './chatMcpServers.js';

import { McpServerStatus, McpServerType, SettingsLevel } from '@factory/droid-sdk';

import { McpSettings } from './McpSettings.js';
import { sessionOptions } from './providers/claude/claudeOptions.js';
import type { ServerEvent } from '@droidex/protocol';
import { FakeFactorySession } from './testing/fakeFactoryRuntime.js';

const NO_CHATS = openChats(
  () => [],
  async () => ({ servers: [], configs: [] }),
);

test('MCP catalog publishes tools after a connecting server settles', async () => {
  const session = new FakeFactorySession('mcp-settle', {}, []);
  const server = (status: McpServerStatus) => ({
    name: 'local-tools',
    status,
    source: SettingsLevel.User,
    isManaged: false,
    serverType: McpServerType.Stdio,
  });
  session.nextMcpServers = {
    servers: [server(McpServerStatus.Connecting)],
    summary: { total: 1, connected: 0, connecting: 1, failed: 0, disabled: 0 },
  };
  const events: ServerEvent[] = [];
  const settings = new McpSettings(
    async () => session,
    () => [],
    { add: async () => undefined, remove: async () => undefined },
    (event) => events.push(event),
    NO_CHATS,
    async () => {
      session.nextMcpServers = {
        servers: [{ ...server(McpServerStatus.Connected), toolCount: 1 }],
        summary: { total: 1, connected: 1, connecting: 0, failed: 0, disabled: 0 },
      };
      session.nextMcpTools = {
        tools: [{ serverName: 'local-tools', name: 'echo', isEnabled: true }],
      };
    },
  );

  await settings.handle({ type: 'mcp.list', requestId: 'settle-1' });

  const catalogs = events.filter((event) => event.type === 'mcp.catalog');
  assert.equal(catalogs.length, 2);
  assert.equal(catalogs[0]?.summary.connecting, 1);
  assert.equal(catalogs[1]?.summary.connected, 1);
  assert.equal(catalogs[1]?.tools[0]?.name, 'echo');
});

test('opening and refreshing read settings without launching servers and keep switches with their source', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'mcp-discovery-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const cwd = join(home, 'project');
  mkdirSync(join(cwd, '.factory'), { recursive: true });
  const cli = join(home, 'cli');
  const marker = join(home, 'unexpected-launch');
  writeFileSync(
    cli,
    `#!/bin/sh
if [ "$1 $2" = "mcp list" ]; then exit 0; fi
touch "${marker}"
exit 1
`,
    { mode: 0o700 },
  );
  Object.assign(process.env, {
    HOME: home,
    CLAUDE_PATH: cli,
    CODEX_PATH: cli,
    OPENCODE_PATH: cli,
    DEVIN_PATH: cli,
    CLAUDE_CONFIG_DIR: home,
    CODEX_HOME: home,
    XDG_CONFIG_HOME: home,
  });
  writeFileSync(join(home, 'config.toml'), '[mcp_servers.droidex-custom]\ncommand = "cli"');
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({ mcpServers: { db: { url: 'https://native.example/db?key=private' } } }),
  );
  writeFileSync(
    join(cwd, '.factory', 'mcp.json'),
    JSON.stringify({ mcpServers: { db: { type: 'http', url: 'https://shared.example/db' } } }),
  );
  writeFileSync(
    join(cwd, 'opencode.json'),
    JSON.stringify({
      mcp: {
        servers: {
          bad: { url: 'file:///tmp/no' },
          another: { url: 'https://native.example/db?key=private' },
        },
      },
    }),
  );
  const events: ServerEvent[] = [];
  const settings = new McpSettings(
    async () => assert.fail('opened Droid'),
    loadFactoryMcpServers,
    { add: async () => assert.fail(), remove: async () => assert.fail('removed a project server') },
    (event) => events.push(event),
    NO_CHATS,
  );
  const request = { cwd, requestId: 'overview' };
  const target = { owner: 'shared', harness: 'claude', project: cwd, name: 'db' } as const;
  const ownTarget = { owner: 'claude', harness: 'claude', name: 'db' } as const;
  await settings.handle({ ...request, type: 'mcp.list', overview: true });
  try {
    await settings.handle({ ...request, type: 'mcp.toggle', targets: [target], enabled: false });
    await settings.handle({ ...request, type: 'mcp.list', overview: true, refresh: true });
    await settings.handle({ ...request, type: 'mcp.list', overview: true });
    assert.equal(existsSync(marker), false);
    const last = events.at(-1);
    assert.ok(last?.type === 'mcp.catalog');
    assert.doesNotMatch(JSON.stringify(last), /private/);
    const find = (name: string, owner: string) =>
      last.servers.find((row) => row.name === name && row.owner === owner);
    assert.equal(find('bad', 'opencode')?.status, 'failed');
    assert.equal(find('droidex-custom', 'codex')?.status, 'unchecked');
    const native = find('db', 'claude');
    assert.ok(native?.connectionId !== undefined);
    assert.equal(native.connectionId, find('another', 'opencode')?.connectionId);
    assert.equal(native.loads?.[0]?.enabled, true);
    assert.equal(find('db', 'shared')?.source, 'project');
    assert.deepEqual(mcpSwitches.sharedOff('claude'), [target]);
    assert.deepEqual(mcpSwitches.offFor('claude'), []);
    const chat = await withoutSwitchedOff(
      { configs: loadFactoryMcpServers(cwd), servers: [] },
      'claude',
      'chat',
      cwd,
    );
    assert.deepEqual(chat.configs, []);
    // An address here would also deny other servers and accounts that share it.
    await settings.handle({ ...request, type: 'mcp.toggle', targets: [ownTarget], enabled: false });
    assert.deepEqual(claudeDenies(cwd), ['droidex-secrets', 'droidex-chats', 'db']);
    await settings.handle({ ...request, type: 'mcp.remove', serverName: 'db' });
    const removal = events.at(-1);
    assert.ok(removal?.type === 'mcp.error' && /user settings/.test(removal.message));
  } finally {
    await mcpSwitches.set([target, ownTarget], true);
  }
});

/** The names a Claude Code chat denies, or the whole rule where it is not by name. */
function claudeDenies(cwd: string): unknown[] {
  const { settings } = sessionOptions(
    {
      appSessionId: 'app',
      executable: '/unused',
      cwd,
      autonomy: 'high',
      interactionMode: 'auto',
      models: [],
      mcpServers: {},
      interactions: {
        requestApproval: async () => 'cancel',
        requestQuestion: async () => ({ cancelled: true, answers: [] }),
        isActive: () => true,
        cancelPending: () => undefined,
      },
    },
    new AbortController(),
    () => false,
    () => undefined,
    () => 'high',
  );
  assert.ok(typeof settings === 'object');
  return (settings.deniedMcpServers ?? []).map((rule) => rule.serverName ?? rule);
}

test('a connector that fails to connect is answered with its problem and no list', async () => {
  const events: ServerEvent[] = [];
  const settings = new McpSettings(
    async () => assert.fail('opened Droid'),
    () => [],
    { add: async () => assert.fail(), remove: async () => assert.fail() },
    (event) => events.push(event),
    NO_CHATS,
  );
  const answers = (requestId: string) =>
    events.filter((event) => 'requestId' in event && event.requestId === requestId);
  const connector = { name: 'Pages', url: 'ftp://pages.example' };
  await settings.handle({ type: 'mcp.add', requestId: 'fails', connector });
  assert.deepEqual(
    answers('fails').map(({ type }) => type),
    ['mcp.error'],
  );
  await settings.handle({
    type: 'mcp.authenticate',
    requestId: 'works',
    serverName: 'droidex-my-pages',
    owner: 'connector',
    cancel: true,
  });
  assert.deepEqual(
    answers('works').map(({ type }) => type),
    ['mcp.catalog'],
  );
});
