import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import type { AvailableCommand, SessionConfigOption } from '@agentclientprotocol/sdk/unstable';
import {
  openCodeExecutableCandidates,
  openCodeMajor,
  parseOpenCodeVersion,
  resolveOpenCodePath,
} from './opencodeExecutable.js';
import { configModelCatalog, parseOpenCodeModelListing } from './opencodeModels.js';
import { OpenCodeCatalog } from './opencodeCatalog.js';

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
  verboseBlock('opencode-go/qwen3.8-flash', {
    id: 'qwen3.8-flash',
    providerID: 'opencode-go',
    cost: { input: 0.15, output: 0.47, cache: { read: 0.016, write: 0.2 } },
    limit: { context: 1000000, output: 131072 },
    variants: {
      xhigh: { effort: 'xhigh' },
      low: { effort: 'low' },
      medium: { effort: 'medium' },
    },
  }),
  verboseBlock('opencode-go/minimax-m3', {
    id: 'minimax-m3',
    providerID: 'opencode-go',
    cost: { input: 0.3, output: 1.2 },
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

test('parses bare and prefixed OpenCode versions', () => {
  assert.equal(parseOpenCodeVersion('1.18.30\n'), '1.18.30');
  assert.equal(parseOpenCodeVersion('opencode v1.18.30'), '1.18.30');
  assert.equal(parseOpenCodeVersion('opencode 2.0.0-beta.1'), '2.0.0-beta.1');
  assert.equal(parseOpenCodeVersion('not a version'), undefined);
  assert.equal(openCodeMajor('1.18.30'), 1);
  assert.equal(openCodeMajor('not a version'), undefined);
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
  assert.deepEqual(listing.get('opencode-go/qwen3.8-flash'), {
    maxContextTokens: 1000000,
    supportedReasoningEfforts: ['low', 'medium', 'xhigh'],
    defaultReasoningEffort: 'low',
    costTier: 'Metered',
    costSummary: '$0.15/M input · $0.47/M output',
  });
  assert.deepEqual(listing.get('opencode-go/minimax-m3'), {
    maxContextTokens: 1000000,
    supportedReasoningEfforts: ['none'],
    costTier: 'Metered',
    costSummary: '$0.3/M input · $1.2/M output',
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
      { value: 'opencode-go/qwen3.8-flash', name: 'Qwen3.8 Flash' },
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
      ['opencode-go/qwen3.8-flash', false, ['low', 'medium', 'xhigh'], 'low', 1000000, 'Metered'],
    ],
  );

  const legacy = configModelCatalog(model, effort);
  assert.ok(Array.isArray(legacy));
  assert.equal(legacy[0]?.id, 'openai/gpt-6.1-sol');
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
