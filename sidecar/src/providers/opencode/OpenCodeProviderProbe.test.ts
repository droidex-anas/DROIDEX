import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import {
  openCodeExecutableCandidates,
  parseOpenCodeVersion,
  resolveOpenCodePath,
  wrapOpenCodeInvocation,
} from './opencodeExecutable.js';
import { configModelCatalog, effortMetadata } from '../acp/acpModels.js';
import { AcpCatalog } from '../acp/acpCatalog.js';
import { OPENCODE_CATALOG_OPTIONS } from './opencodeSession.js';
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

test('parses bare and prefixed OpenCode versions', () => {
  assert.equal(parseOpenCodeVersion('1.18.30\n'), '1.18.30');
  assert.equal(parseOpenCodeVersion('opencode v1.18.30'), '1.18.30');
  assert.equal(parseOpenCodeVersion('opencode 2.0.0-beta.1'), '2.0.0-beta.1');
  assert.equal(parseOpenCodeVersion('not a version'), undefined);
});

test('falls back past broken wrapper candidates', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'opencode-executable-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const envDir = join(dir, 'env');
  const brokenDir = join(dir, 'broken');
  const validDir = join(dir, 'valid');
  await Promise.all([mkdir(envDir), mkdir(brokenDir), mkdir(validDir)]);
  const missingTarget = join(dir, 'removed', 'opencode');
  const wrapper = `#!/bin/sh\nexec "${missingTarget}" "$@"\n`;
  const envCandidate = join(envDir, 'opencode');
  const brokenCandidate = join(brokenDir, 'opencode');
  const validCandidate = join(validDir, 'opencode');
  await writeFile(envCandidate, wrapper, { mode: 0o755 });
  await writeFile(brokenCandidate, wrapper, { mode: 0o755 });
  await writeFile(validCandidate, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

  const previousOpenCodePath = process.env.OPENCODE_PATH;
  const previousPath = process.env.PATH;
  process.env.OPENCODE_PATH = envCandidate;
  process.env.PATH = [brokenDir, validDir].join(delimiter);
  t.after(() => {
    if (previousOpenCodePath === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previousOpenCodePath;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  assert.deepEqual(openCodeExecutableCandidates().slice(0, 3), [
    envCandidate,
    brokenCandidate,
    validCandidate,
  ]);
  assert.equal(resolveOpenCodePath(), validCandidate);
});

test('puts the Windows user install executable before the extensionless fallback', (t) => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (!platform) throw new Error('process.platform cannot be controlled');
  const previousOpenCodePath = process.env.OPENCODE_PATH;
  const previousPath = process.env.PATH;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  delete process.env.OPENCODE_PATH;
  delete process.env.PATH;
  t.after(() => {
    Object.defineProperty(process, 'platform', platform);
    if (previousOpenCodePath === undefined) delete process.env.OPENCODE_PATH;
    else process.env.OPENCODE_PATH = previousOpenCodePath;
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  const directory = join(homedir(), '.opencode', 'bin');
  const candidates = openCodeExecutableCandidates();
  const executable = candidates.indexOf(join(directory, 'opencode.exe'));
  const extensionless = candidates.indexOf(join(directory, 'opencode'));
  assert.notEqual(executable, -1);
  assert.notEqual(extensionless, -1);
  assert.ok(executable < extensionless);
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

test('annotates each ACP model only with its own valid effort scan', () => {
  const model: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'openai/gpt-6.1-sol',
    options: [
      { value: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol' },
      { value: 'opencode-go/hy3', name: 'Hy3' },
      { value: 'opencode-go/step-5', name: 'Step 5' },
    ],
  };
  const effort = (currentValue: string, values: string[]): SessionConfigOption => ({
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  });
  const efforts = new Map([
    [
      'openai/gpt-6.1-sol',
      effortMetadata(effort('default', ['low', 'medium', 'high', 'xhigh', 'max', 'default'])),
    ],
    ['opencode-go/hy3', effortMetadata(effort('none', ['none', 'thinking', 'low', 'high']))],
  ]);

  const catalog = configModelCatalog(model, efforts);
  assert.equal(catalog.defaultModelId, 'openai/gpt-6.1-sol');
  assert.deepEqual(
    catalog.models.map((row) => [
      row.id,
      row.isDefault,
      row.supportedReasoningEfforts,
      row.defaultReasoningEffort,
    ]),
    [
      ['openai/gpt-6.1-sol', true, ['low', 'medium', 'high', 'xhigh', 'max'], undefined],
      ['opencode-go/hy3', false, ['none', 'low', 'high'], 'none'],
      ['opencode-go/step-5', false, undefined, undefined],
    ],
  );
});

test('publishes OpenCode commands once and hides client-owned modes', async () => {
  const catalog = new AcpCatalog(OPENCODE_CATALOG_OPTIONS);
  const updates: string[][] = [];
  const stop = catalog.onCatalogUpdated((items) => updates.push(items.map((item) => item.name)));
  const commands: AvailableCommand[] = [
    {
      name: 'review',
      description: 'Review code',
      _meta: { 'opencode/category': 'Skills' },
    },
    { name: 'build', description: 'Build mode' },
    { name: 'plan', description: 'Plan mode' },
  ];

  catalog.update(commands);
  catalog.update(commands.map((command) => ({ ...command })));
  assert.deepEqual(updates, [['review']]);
  assert.deepEqual(
    (await catalog.catalogItems()).map((item) => [
      item.kind,
      item.scope,
      item.location,
      item.filePath,
    ]),
    [['command', 'system', 'builtin', 'opencode://command/review']],
  );

  stop();
  catalog.update([...commands, { name: 'compact', description: 'Compact the session' }]);
  assert.deepEqual(updates, [['review']]);
});
