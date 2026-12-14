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
  for (const policy of ['session', 'projectLead', 'projectRescue'] as const) {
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

test('v2 rules follow inherited grants and preserve nested environment permissions', () => {
  const grant = { action: '*', resource: '*', effect: 'allow' };
  for (const policy of ['session', 'projectLead', 'projectRescue'] as const) {
    const env = openCodeEnvironment(
      {
        OPENCODE_CONFIG_CONTENT: JSON.stringify({
          permissions: [grant],
          agents: { build: { disabled: true, disable: true, permissions: [grant] }, custom: {} },
        }),
        OPENCODE_PERMISSION: JSON.stringify({ read: { 'private/*': 'deny' } }),
      },
      policy,
    );
    const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
    assert.deepEqual(config.permissions.slice(0, 2), [
      grant,
      { action: 'read', resource: 'private/*', effect: 'deny' },
    ]);
    assert.equal(config.agent, undefined);
    for (const agent of [config.agents.build, config.agents.plan]) {
      assert.equal(agent.disabled, false);
      assert.equal(agent.hidden, false);
      assert.equal(agent.disable, undefined);
    }
    assert.deepEqual(config.agents.custom, {});
    const permissions = config.permissions.slice(2);
    assert.deepEqual(config.agents.build.permissions, [grant, ...permissions]);
    assert.deepEqual(permissions[0], {
      action: '*',
      resource: '*',
      effect: policy === 'session' ? 'ask' : 'deny',
    });
    if (policy !== 'session')
      assert.deepEqual(permissions.slice(1), [
        ...(policy === 'projectRescue'
          ? [
              ...['read', 'glob', 'grep', 'list'].map((action) => ({
                action,
                resource: '*',
                effect: 'allow',
              })),
              { action: 'read', resource: '*.env', effect: 'ask' },
              { action: 'read', resource: '*.env.*', effect: 'ask' },
              { action: 'read', resource: '*.env.example', effect: 'allow' },
            ]
          : []),
        { action: 'droidex-project-*', resource: '*', effect: 'allow' },
      ]);
  }
});
