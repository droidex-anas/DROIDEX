import assert from 'node:assert/strict';
import test from 'node:test';
import { wrapOpenCodeInvocation } from './opencodeExecutable.js';
import { openCodeEnvironment } from './opencodePermissionConfig.js';

test('merges worker ports without replacing the OpenCode permission inputs', () => {
  const env = openCodeEnvironment(
    {
      PATH: '/bin',
      OPENCODE_PERMISSION: JSON.stringify({ '*': 'allow' }),
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        theme: 'project-theme',
        agents: {
          build: {
            disabled: true,
            permissions: [{ action: 'task', resource: '*', effect: 'allow' }],
          },
          plan: { permissions: [{ action: 'edit', resource: 'plan-bypass.txt', effect: 'allow' }] },
        },
      }),
    },
    'session',
    {
      DROIDEX_PORT_RANGE: '4100-4109',
      OPENCODE_CONFIG_CONTENT: '{}',
      OPENCODE_PERMISSION: '"deny"',
    },
  );
  assert.equal(env.PATH, '/bin');
  assert.equal(env.DROIDEX_PORT_RANGE, '4100-4109');
  assert.equal(env.OPENCODE_PERMISSION, undefined);
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT) as {
    theme: string;
    default_agent: string;
    permissions: Rule[];
    agents: Record<string, { disabled: boolean; hidden: boolean; permissions: Rule[] }>;
  };
  assert.equal(config.theme, 'project-theme');
  assert.equal(config.default_agent, 'build');
  assert.deepEqual(config.permissions[0], { action: '*', resource: '*', effect: 'allow' });
  const { build, plan, general } = config.agents;
  for (const agent of [build, plan]) {
    assert.equal(agent.disabled, false);
    assert.equal(agent.hidden, false);
    assert.equal(last(agent.permissions, 'task'), 'deny');
    assert.equal(last(agent.permissions, 'subagent'), 'deny');
  }
  for (const action of ['edit', 'bash']) {
    assert.equal(last(config.permissions, action), 'ask');
    assert.equal(last(build.permissions, action), 'ask');
    assert.equal(last(general.permissions, action), 'deny');
  }
  assert.equal(last(build.permissions, 'glob'), 'allow');
  assert.equal(last(build.permissions, 'execute'), 'deny');
  assert.equal(last(build.permissions, 'read', '*.env'), 'ask');
  assert.equal(last(plan.permissions, 'edit'), 'deny');
  assert.equal(last(plan.permissions, 'edit', 'plan-bypass.txt'), 'deny');
});

type Rule = { action: string; resource: string; effect: string };
function last(rules: Rule[], action: string, resource = '*') {
  return rules.findLast(
    (r) =>
      (r.action === action || r.action === '*') && (r.resource === resource || r.resource === '*'),
  )?.effect;
}

test('a Project lead keeps only its Project tools over a permissive user config', () => {
  const env = openCodeEnvironment(
    {
      PATH: '/bin',
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        permissions: [{ action: 'bash', resource: '*', effect: 'allow' }],
        agents: { build: { permissions: [{ action: '*', resource: '*', effect: 'allow' }] } },
      }),
    },
    'projectLead',
  );
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}') as {
    agents: Record<string, { permissions: Rule[] }>;
  };
  for (const agent of ['build', 'plan', 'general']) {
    // OpenCode applies the last matching rule, so the lead's rules must close the list.
    const rules = config.agents[agent].permissions;
    assert.deepEqual(rules.slice(-2), [
      { action: '*', resource: '*', effect: 'deny' },
      { action: 'droidex-project-*', resource: '*', effect: 'allow' },
    ]);
  }
});

test('escapes cmd.exe metacharacters for a Windows .cmd shim', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  Object.defineProperty(process, 'platform', { value: 'win32' });
  t.after(() => Object.defineProperty(process, 'platform', platform));

  assert.deepEqual(wrapOpenCodeInvocation('C:\\npm\\opencode.cmd', ['acp']), {
    execPath: 'cmd.exe',
    execArgs: ['/d', '/s', '/c', String.raw`"C:\npm\opencode.cmd ^^^"acp^^^""`],
    windowsVerbatimArguments: true,
  });
  assert.deepEqual(
    wrapOpenCodeInvocation('C:\\Program Files\\npm\\opencode.cmd', ['a&b', '100%', 'x^y'])
      .execArgs[3],
    String.raw`"C:\Program^ Files\npm\opencode.cmd ^^^"a^^^&b^^^" ^^^"100^^^%^^^" ^^^"x^^^^y^^^""`,
  );
});
