import assert from 'node:assert/strict';
import test from 'node:test';

import type { BotToolSet } from '@droidex/protocol';
import { botToolSet } from '../../bot/botMcpServer.js';
import { sessionOptions } from './claudeOptions.js';

function options(botTools?: BotToolSet, resumeId?: string) {
  return sessionOptions(
    {
      appSessionId: 'app',
      executable: '/unused',
      cwd: '/workspace',
      autonomy: 'high',
      interactionMode: 'auto',
      ...(botTools ? { botTools } : {}),
      ...(resumeId ? { resumeId } : {}),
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
}

test('Bot Home and readers run read-only with no settings file, on start and resume, at any autonomy', () => {
  for (const role of ['home', 'reader'] as const)
    for (const resumeId of [undefined, 'provider-1']) {
      const scoped = options(botToolSet(role), resumeId);
      assert.deepEqual(scoped.tools, ['Read', 'Glob', 'Grep']);
      assert.equal(scoped.strictMcpConfig, true);
      // The user's hooks and plugins come from settings files, not MCP config.
      assert.deepEqual(scoped.settingSources, []);
    }
  const ordinary = options();
  assert.deepEqual(ordinary.settingSources, ['user', 'project', 'local']);
  assert.equal(ordinary.tools, undefined);
});

test('Claude Code refuses to launch a Bot writer, whose shell it cannot contain', () => {
  assert.throws(() => options(botToolSet('writer')), /cannot run a Bot writer/);
});
