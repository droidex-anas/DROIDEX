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
import { configModelCatalog, parseOpenCodeModelListing } from './opencodeModels.js';
import { OpenCodeCatalog } from './opencodeCatalog.js';
import { openCodeEnvironment } from './opencodePermissionConfig.js';

const verboseListing = [
  '[rtk] rtk binary not found in PATH — plugin disabled',
  verboseBlock('openai/gpt-6.1-sol', {
    id: 'gpt-6.1-sol',
    providerID: 'openai',
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 1050000, input: 922000, output: 128000 },
    variants: {
      low: { reasoningEffort: 'low', reasoningSummary: 'auto' },
      medium: { reasoningEffort: 'medium', reasoningSummary: 'auto' },
      high: { reasoningEffort: 'high', reasoningSummary: 'auto' },
      xhigh: { reasoningEffort: 'xhigh', reasoningSummary: 'auto' },
      max: { reasoningEffort: 'max', reasoningSummary: 'auto' },
    },
  }),
  verboseBlock('opencode-go/hy3', {
    id: 'hy3',
    providerID: 'opencode-go',
    cost: { input: 0.14, output: 0.58, cache: { read: 0.035, write: 0 } },
    limit: { context: 256000, input: 192000, output: 128000 },
    variants: {
      none: { reasoningEffort: 'none' },
      low: { reasoningEffort: 'low' },
      high: { reasoningEffort: 'high' },
    },
  }),
  verboseBlock('opencode-go/minimax-m3', {
    id: 'minimax-m3',
    providerID: 'opencode-go',
    cost: {
      input: 0.3,
      output: 1.2,
      cache: { read: 0.06, write: 0 },
      tiers: [
        {
          input: 0.6,
          output: 2.4,
          cache: { read: 0.12, write: 0 },
          tier: { type: 'context', size: 512000 },
        },
      ],
      experimentalOver200K: { input: 0.6, output: 2.4, cache: { read: 0.12, write: 0 } },
    },
    limit: { context: 1000000, output: 131072 },
    variants: {
      none: { thinking: { type: 'disabled' } },
      thinking: { thinking: { type: 'adaptive' } },
    },
  }),
].join('\n');

function verboseBlock(id: string, metadata: unknown): string {
  return `${id}\n${JSON.stringify(metadata, null, 2)}`;
}

test('composes an enforcing agent permission policy without raw env overrides', () => {
  const env = openCodeEnvironment({
    PATH: '/bin',
    OPENCODE_PERMISSION: JSON.stringify({ '*': 'allow' }),
    OPENCODE_CONFIG_CONTENT: JSON.stringify({
      permission: { edit: 'allow' },
      agent: { plan: { permission: { edit: { '*': 'allow' } } } },
    }),
  });
  assert.equal(env.OPENCODE_PERMISSION, undefined);
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}') as {
    default_agent?: string;
    permission?: Record<string, unknown>;
    agent?: {
      build?: { disable?: boolean; hidden?: boolean; permission?: Record<string, unknown> };
      plan?: { disable?: boolean; hidden?: boolean; permission?: Record<string, unknown> };
      general?: { permission?: Record<string, unknown> };
    };
  };
  assert.equal(config.default_agent, 'build');
  assert.equal(config.permission?.['*'], 'allow');
  assert.equal(config.permission?.edit, 'ask');
  assert.equal(config.permission?.bash, 'ask');
  assert.equal(config.agent?.build?.disable, false);
  assert.equal(config.agent?.build?.hidden, false);
  assert.equal(config.agent?.plan?.disable, false);
  assert.equal(config.agent?.plan?.hidden, false);
  assert.equal(config.agent?.build?.permission?.['*'], 'ask');
  assert.equal(config.agent?.build?.permission?.glob, 'allow');
  assert.equal(config.agent?.build?.permission?.edit, 'ask');
  assert.equal(config.agent?.build?.permission?.bash, 'ask');
  assert.equal(config.agent?.build?.permission?.task, 'deny');
  assert.equal(config.agent?.plan?.permission?.task, 'deny');
  assert.equal(
    (config.agent?.build?.permission?.read as Record<string, unknown> | undefined)?.['*.env'],
    'ask',
  );

  const planPermission = config.agent.plan?.permission ?? {};
  assert.equal(planPermission.edit, 'deny');
  assert.equal(config.agent?.general?.permission?.edit, 'deny');
  assert.equal(config.agent?.general?.permission?.bash, 'deny');
  assert.ok(Object.keys(planPermission).indexOf('edit') > Object.keys(planPermission).indexOf('*'));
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

test('parses verbose model rows with costs, context and heterogeneous variants', () => {
  const listing = parseOpenCodeModelListing(verboseListing);
  if (!listing) throw new Error('listing did not parse');
  assert.equal(listing.size, 3);
  assert.deepEqual(listing.get('openai/gpt-6.1-sol'), {
    maxContextTokens: 1050000,
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    defaultReasoningEffort: 'low',
    costTier: 'Free',
    costSummary: 'No per-token charge',
  });
  assert.deepEqual(listing.get('opencode-go/hy3'), {
    maxContextTokens: 256000,
    supportedReasoningEfforts: ['none', 'low', 'high'],
    defaultReasoningEffort: 'none',
    costTier: 'Metered',
    costSummary: '$0.14/M input · $0.58/M output',
  });
  assert.deepEqual(listing.get('opencode-go/minimax-m3'), {
    maxContextTokens: 1000000,
    supportedReasoningEfforts: ['none'],
    defaultReasoningEffort: 'none',
    costTier: 'Metered',
    costSummary: '$0.3/M input · $1.2/M output; higher tiered rates apply',
  });
});

test('enriches the authoritative ACP model list and reports its default', () => {
  const listing = parseOpenCodeModelListing(verboseListing);
  if (!listing) throw new Error('listing did not parse');
  const model: SessionConfigOption = {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'openai/gpt-6.1-sol',
    options: [
      { value: 'openai/gpt-6.1-sol', name: 'GPT-6.1 Sol' },
      { value: 'opencode-go/hy3', name: 'Hy3' },
    ],
  };
  const effort: SessionConfigOption = {
    id: 'effort',
    name: 'Effort',
    category: 'thought_level',
    type: 'select',
    currentValue: 'high',
    options: [
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  };

  const catalog = configModelCatalog(model, effort, listing);
  assert.equal(catalog.defaultModelId, 'openai/gpt-6.1-sol');
  assert.deepEqual(
    catalog.models.map((row) => [
      row.id,
      row.isDefault,
      row.supportedReasoningEfforts,
      row.defaultReasoningEffort,
      row.maxContextTokens,
      row.costTier,
    ]),
    [
      ['openai/gpt-6.1-sol', true, ['medium', 'high'], 'high', 1050000, 'Free'],
      ['opencode-go/hy3', false, ['none', 'low', 'high'], 'none', 256000, 'Metered'],
    ],
  );
});

test('publishes OpenCode commands once and hides client-owned modes', async () => {
  const catalog = new OpenCodeCatalog();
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
