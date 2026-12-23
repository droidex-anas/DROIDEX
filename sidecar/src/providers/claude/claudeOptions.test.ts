import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSettings } from '@anthropic-ai/claude-agent-sdk';

import type { Autonomy, BotToolSet } from '@droidex/protocol';
import { botToolSet } from '../../bot/botMcpServer.js';
import { managedExecutableSettings, sessionOptions } from './claudeOptions.js';

const BOT_SERVER = { type: 'http' as const, url: 'http://127.0.0.1:1/bot' };
const USER_SERVER = { type: 'stdio' as const, command: 'mine' };

function options(
  input: { botTools?: BotToolSet; resumeId?: string; autonomy?: Autonomy } = {},
  mcpServers: Record<string, typeof BOT_SERVER | typeof USER_SERVER> = {
    'droidex-bot': BOT_SERVER,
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

test('Bot Home and readers run read-only with their Bot server alone and no settings file, on start and resume, at every autonomy', () => {
  for (const role of ['home', 'reader'] as const)
    for (const resumeId of [undefined, 'provider-1'])
      for (const autonomy of ['off', 'low', 'medium', 'high'] as const) {
        const scoped = options({ botTools: botToolSet(role), resumeId, autonomy });
        assert.deepEqual(scoped.tools, ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch']);
        assert.deepEqual(scoped.mcpServers, { 'droidex-bot': BOT_SERVER });
        assert.equal(scoped.strictMcpConfig, true);
        // The user's hooks and plugins come from settings files, not MCP config.
        assert.deepEqual(scoped.settingSources, []);
      }
  const ordinary = options();
  assert.deepEqual(ordinary.settingSources, ['user', 'project', 'local']);
  assert.deepEqual(ordinary.mcpServers, { 'droidex-bot': BOT_SERVER, mine: USER_SERVER });
  assert.equal(ordinary.tools, undefined);
});

test('a Bot writer builds with its Bot server alone and no settings file', () => {
  const writer = options({ botTools: botToolSet('writer') });
  assert.ok(Array.isArray(writer.tools));
  for (const tool of ['Edit', 'Write', 'Bash']) assert.ok(writer.tools.includes(tool), tool);
  assert.deepEqual(writer.settingSources, []);
  assert.deepEqual(writer.mcpServers, { 'droidex-bot': BOT_SERVER });
  assert.equal(writer.strictMcpConfig, true);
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
