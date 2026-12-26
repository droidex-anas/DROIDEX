import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk';

import type { Autonomy, BotToolSet } from '@droidex/protocol';
import { botToolSet } from '../../bot/botMcpServer.js';
import { managedExecutableSettings, sessionOptions } from './claudeOptions.js';

const BOT_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/bot' };
const BROWSER_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/browser' };
const COMPUTER_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/computer' };
const USER_SERVER = { type: 'stdio' as const, command: 'mine' };
// The Bot tools stay in view; the other two wait for a tool search.
const BOT_CHAT_SERVERS = {
  'droidex-bot': { ...BOT_SERVER, alwaysLoad: true },
  'droidex-browser': BROWSER_SERVER,
  'droidex-computer': COMPUTER_SERVER,
};

function options(
  input: {
    botTools?: BotToolSet;
    projectRole?: 'lead' | 'worker';
    resumeId?: string;
    autonomy?: Autonomy;
  } = {},
  mcpServers: Record<string, typeof BOT_SERVER | typeof USER_SERVER> = {
    'droidex-bot': BOT_SERVER,
    'droidex-browser': BROWSER_SERVER,
    'droidex-computer': COMPUTER_SERVER,
    mine: USER_SERVER,
  },
) {
  return sessionOptions(
    {
      appSessionId: 'app',
      executable: '/unused',
      cwd: '/workspace',
      autonomy: input.autonomy ?? 'high',
      interactionMode: 'auto',
      ...(input.botTools ? { botTools: input.botTools } : {}),
      ...(input.projectRole ? { projectRole: input.projectRole } : {}),
      ...(input.resumeId ? { resumeId: input.resumeId } : {}),
      models: [],
      mcpServers,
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
    () => input.autonomy ?? 'high',
  );
}

test("a Bot reader runs with read-only built-in tools, DROIDEX's servers alone and no settings file, on start and resume, at every autonomy", () => {
  for (const resumeId of [undefined, 'provider-1'])
    for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
      const scoped = options({ botTools: botToolSet('reader'), resumeId, autonomy });
      assert.deepEqual(scoped.tools, [
        ...['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch'],
        'ToolSearch',
      ]);
      assert.deepEqual(scoped.mcpServers, BOT_CHAT_SERVERS);
      assert.equal(scoped.strictMcpConfig, true);
      // The user's hooks and plugins come from settings files, not MCP config.
      assert.deepEqual(scoped.settingSources, []);
    }
  const ordinary = options();
  assert.deepEqual(ordinary.settingSources, ['user', 'project', 'local']);
  assert.deepEqual(Object.values(ordinary.mcpServers ?? {}), [
    ...[BOT_SERVER, BROWSER_SERVER, COMPUTER_SERVER],
    USER_SERVER,
  ]);
  assert.equal(ordinary.tools, undefined);
});

test("Bot Home and a writer build with DROIDEX's servers alone and no settings file, and only a writer has tools whose card or work Home could not follow", () => {
  for (const role of ['home', 'writer'] as const) {
    const scoped = options({ botTools: botToolSet(role) });
    assert.ok(Array.isArray(scoped.tools));
    for (const tool of ['Edit', 'Write', 'Bash']) assert.ok(scoped.tools.includes(tool), tool);
    for (const tool of ['Agent', 'AskUserQuestion'])
      assert.equal(scoped.tools.includes(tool), role === 'writer', tool);
    assert.deepEqual(scoped.settingSources, []);
    assert.deepEqual(scoped.mcpServers, BOT_CHAT_SERVERS);
    assert.equal(scoped.strictMcpConfig, true);
  }
});

test('a Project chat always has its Project tools in view, since a lead has no tool search', () => {
  for (const projectRole of ['lead', 'worker'] as const)
    assert.deepEqual(
      options({ projectRole }, { 'droidex-project': BOT_SERVER, 'droidex-browser': BROWSER_SERVER })
        .mcpServers,
      {
        'droidex-project': { ...BOT_SERVER, alwaysLoad: true },
        'droidex-browser': BROWSER_SERVER,
      },
    );
});

test('Claude Code refuses a Bot chat opened without its Bot server, on start and resume', () => {
  for (const role of ['home', 'writer'] as const)
    for (const resumeId of [undefined, 'provider-1'])
      assert.throws(
        () => options({ botTools: botToolSet(role), resumeId }, { mine: USER_SERVER }),
        /without its Bot tools/,
      );
});

test('managed hooks and helpers, which run whatever a Bot session turns off, are found in the policy tier', async () => {
  const resolved = await resolveSettings({
    settingSources: [],
    serverManagedSettings: {
      model: 'opus',
      apiKeyHelper: '/usr/local/bin/key',
      hooks: { PreToolUse: [{ matcher: '', hooks: [{ type: 'command', command: 'true' }] }] },
      enabledPlugins: {},
    },
  });
  assert.deepEqual(managedExecutableSettings(resolved), ['hooks', 'apiKeyHelper']);
});
