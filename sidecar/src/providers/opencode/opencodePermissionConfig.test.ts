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

test('only OpenCode 1.x uses singular permission and agent keys', () => {
  for (const version of [undefined, '2.5.1', '2.0.0', '1.18.30']) {
    for (const policy of ['session', 'projectRescue'] as const) {
      const env = openCodeEnvironment({}, policy, undefined, version);
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
      if (version !== '1.18.30') {
        assert.ok(Array.isArray(config.permissions));
        assert.equal(config.agents.build.disabled, false);
        assert.equal(config.permission, undefined);
        continue;
      }
      assert.equal(config.permissions, undefined);
      assert.equal(config.agents, undefined);
      assert.equal(config.agent.build.disable, false);
      assert.equal(config.agent.plan.disable, false);
      assert.deepEqual(config.agent.build.permission, config.permission);
      assert.equal(config.permission.read['*.env'], 'ask');
      assert.equal(config.permission.read['*.env.*'], 'ask');
      if (policy === 'session')
        for (const action of ['task', 'subagent', 'execute'])
          assert.equal(config.permission[action], 'deny');
      else assert.equal(config.permission['*'], 'deny');
    }
  }
});

test('v1 overrides disk grants for controlled and inherited actions at each scope', () => {
  const base = {
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      permission: { github_delete_file: 'allow', task: 'allow' },
      agent: { plan: { permission: { edit: 'allow', tracker: { '*': 'allow' } } } },
    }),
  };
  for (const policy of ['session', 'projectLead', 'projectRescue'] as const) {
    const env = openCodeEnvironment(base, policy, undefined, '1.18.30');
    const { permission, agent } = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
    const fallback = policy === 'session' ? 'ask' : 'deny';
    assert.equal(permission.github_delete_file, fallback);
    assert.equal(agent.plan.permission.tracker, fallback);
    for (const scope of [
      permission,
      agent.build.permission,
      agent.plan.permission,
      agent.general.permission,
    ]) {
      const expected = scope === agent.general.permission ? 'deny' : fallback;
      for (const key of [
        'bash',
        'webfetch',
        'websearch',
        'skill',
        'lsp',
        'doom_loop',
        'plan_enter',
        'plan_exit',
        'workflow_tool_approval',
        'external_directory',
      ])
        assert.equal(scope[key], expected, key);
      for (const key of ['task', 'subagent', 'execute']) assert.equal(scope[key], 'deny', key);
      assert.equal(scope.edit, scope === agent.plan.permission ? 'deny' : expected);
    }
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
