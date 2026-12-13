import assert from 'node:assert/strict';
import test from 'node:test';

import { openCodeEnvironment } from './opencodePermissionConfig.js';

test("DROIDEX's OpenCode chats never connect to the servers outside agents reach it through", () => {
  const userConfig = {
    mcp: {
      'droidex-chats': { type: 'remote', url: 'http://127.0.0.1:1/sessions' },
      tracker: { type: 'local', command: ['tracker-mcp'] },
    },
  };
  for (const policy of ['session', 'projectLead'] as const) {
    const env = openCodeEnvironment(
      { PATH: '/bin', OPENCODE_CONFIG_CONTENT: JSON.stringify(userConfig) },
      policy,
    );
    const { mcp } = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}') as {
      mcp: Record<string, Record<string, unknown>>;
    };
    assert.deepEqual(mcp, {
      'droidex-chats': { type: 'remote', url: 'http://127.0.0.1:1/sessions', enabled: false },
      tracker: { type: 'local', command: ['tracker-mcp'] },
      // OpenCode takes a lone enabled flag for a server another config file defines.
      'droidex-secrets': { enabled: false },
    });
  }
});
