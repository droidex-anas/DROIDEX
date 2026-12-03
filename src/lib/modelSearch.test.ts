import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelInfo } from '@droidex/protocol';
import { searchModels } from './modelSearch';

function model(id: string, displayName: string, overrides: Partial<ModelInfo> = {}): ModelInfo {
  return { id, displayName, isCustom: false, ...overrides };
}

function ids(models: readonly ModelInfo[]): string[] {
  return models.map((entry) => entry.id);
}

test('a family search ranks newer semantic versions first', () => {
  const catalog = [
    model('claude-opus-4-5-20251101', 'Opus 4.5'),
    model('claude-opus-4-6', 'Opus 4.6'),
    model('claude-opus-5', 'Opus 5'),
    model('claude-opus-5-fast', 'Opus 5 Fast Mode'),
    model('claude-opus-5-5-fast', 'Opus 5.5 Fast Mode'),
    model('claude-opus-5-5', 'Opus 5.5'),
  ];

  assert.deepEqual(ids(searchModels(catalog, 'opus')), [
    'claude-opus-5-5',
    'claude-opus-5-5-fast',
    'claude-opus-5',
    'claude-opus-5-fast',
    'claude-opus-4-6',
    'claude-opus-4-5-20251101',
  ]);
});

test('sol matches display-name suffixes and ids and ranks newest first', () => {
  const catalog = [
    model('gpt-5.6-sol', 'GPT-5.6 Sol'),
    model('gpt-6-sol', 'GPT-6 Sol'),
    // Sol is only in this row's id, as some provider catalogs publish it.
    model('gpt-6.1-sol', 'GPT-6.1'),
  ];

  assert.deepEqual(ids(searchModels(catalog, 'sol')), ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-5.6-sol']);
});

test('unordered tokens and punctuation-insensitive shorthand find the relevant model', () => {
  const catalog = [
    model('claude-opus-4-6', 'Opus 4.6'),
    model('claude-opus-5-5', 'Opus 5.5'),
    model('gpt-6-sol', 'GPT-6 Sol'),
    model('gpt-6.1-sol', 'GPT-6.1 Sol'),
    model('glm-5.3', 'GLM-5.3'),
    model('glm-5.4', 'GLM-5.4'),
  ];

  assert.equal(searchModels(catalog, '5 opus')[0]?.id, 'claude-opus-5-5');
  assert.equal(searchModels(catalog, 'opus 5')[0]?.id, 'claude-opus-5-5');
  assert.equal(searchModels(catalog, 'sol 6')[0]?.id, 'gpt-6.1-sol');
  assert.deepEqual(ids(searchModels(catalog, 'claude opus')), [
    'claude-opus-5-5',
    'claude-opus-4-6',
  ]);
  for (const query of ['gpt 6.1', 'gpt-6.1', 'gpt6.1', 'gpt61']) {
    assert.deepEqual(ids(searchModels(catalog, query)), ['gpt-6.1-sol']);
  }
  assert.deepEqual(ids(searchModels(catalog, 'glm54')), ['glm-5.4']);
});

test('tight typo matching remains relevant', () => {
  const catalog = [
    model('claude-opus-4-6', 'Opus 4.6'),
    model('claude-opus-5-5', 'Opus 5.5'),
    model('claude-sonnet-5', 'Sonnet 5'),
    model('claude-sonnet-5-5', 'Sonnet 5.5'),
    model('gpt-5.6-sol', 'GPT-5.6 Sol'),
    model('gpt-6-sol', 'GPT-6 Sol'),
    model('gpt-6.1-sol', 'GPT-6.1 Sol'),
    model('custom:droidproxy:opus-5-5', 'DroidProxy: Opus 5.5', { isCustom: true }),
  ];

  assert.equal(searchModels(catalog, 'opsu')[0]?.id, 'claude-opus-5-5');
  assert.deepEqual(ids(searchModels(catalog, 'sonet')), ['claude-sonnet-5-5', 'claude-sonnet-5']);
  assert.ok(ids(searchModels(catalog, 'clade')).includes('claude-opus-5-5'));
  assert.equal(searchModels(catalog, 'gp6')[0]?.id, 'gpt-6.1-sol');
  assert.ok(!ids(searchModels(catalog, 'gp6')).includes('gpt-5.6-sol'));
  assert.ok(!ids(searchModels(catalog, 'gpt6')).includes('gpt-5.6-sol'));
  assert.ok(ids(searchModels(catalog, 'ops5')).includes('custom:droidproxy:opus-5-5'));
});

test('relevance outranks version', () => {
  const catalog = [model('xopus-9', 'Xopus 9'), model('opus-1', 'Opus 1')];

  assert.deepEqual(ids(searchModels(catalog, 'opus')), ['opus-1', 'xopus-9']);
});

test('gibberish has no matches', () => {
  const catalog = [model('claude-opus-5-5', 'Opus 5.5'), model('gpt-6.1-sol', 'GPT-6.1 Sol')];

  assert.deepEqual(searchModels(catalog, 'zzzzqx'), []);
});

test('exact compact version queries outrank minor-version extensions', () => {
  const catalog = [model('gpt-5.10-sol', 'GPT-5.10 Sol'), model('gpt-5.1-sol', 'GPT-5.1 Sol')];

  for (const query of ['gpt-5.1', 'gpt5.1', 'gpt51', 'gpt 5.1']) {
    assert.equal(searchModels(catalog, query)[0]?.id, 'gpt-5.1-sol');
  }
  assert.equal(searchModels(catalog, 'gpt 5')[0]?.id, 'gpt-5.10-sol');
  assert.equal(searchModels(catalog, 'gpt5')[0]?.id, 'gpt-5.10-sol');
});

test('compact versions ignore trailing parameter sizes and dates', () => {
  const catalog = [
    model('gpt-5.10-7b', 'GPT-5.10-7B'),
    model('gpt-5.1-70b', 'GPT-5.1-70B'),
    model('gpt-5.1-20250611', 'GPT-5.1-20250611'),
  ];

  for (const query of ['gpt51', 'gpt5.1']) {
    const results = ids(searchModels(catalog, query));
    assert.ok(results.indexOf('gpt-5.1-70b') < results.indexOf('gpt-5.10-7b'));
    assert.ok(results.indexOf('gpt-5.1-20250611') < results.indexOf('gpt-5.10-7b'));
  }
});

test('attached version queries do not consume parameter sizes', () => {
  const catalog = [
    model('qwen3-8b', 'Qwen3-8B'),
    model('gpt-oss-120b', 'GPT-OSS 120B'),
    model('mixtral-8x7b', 'Mixtral 8x7B'),
  ];

  assert.deepEqual(searchModels(catalog, 'qwen3.8'), []);
  assert.deepEqual(searchModels(catalog, 'qwen38'), []);
  assert.deepEqual(ids(searchModels(catalog, 'qwen3')), ['qwen3-8b']);
  assert.deepEqual(ids(searchModels(catalog, '8b')), ['qwen3-8b']);
  assert.deepEqual(ids(searchModels(catalog, '120b')), ['gpt-oss-120b']);
  assert.deepEqual(ids(searchModels(catalog, '8x7b')), ['mixtral-8x7b']);
});

test('version and metadata boundaries survive compact normalization', () => {
  const catalog = [
    model('gpt-5.1.1', 'GPT-5.1.1'),
    model('gpt-5.1', 'GPT-5.1'),
    model('qwen3-1.7b-instruct', 'Qwen3-1.7B_Instruct'),
    model('deepseek-v4-flash-0731', 'DeepSeek V4 Flash 0731'),
    model('gpt-5.1-2025-06-11', 'GPT-5.1 2025-06-11'),
    model('gpt-5.1-128k', 'GPT-5.1-128K'),
  ];

  for (const query of ['gpt51', 'gpt5.1', 'gpt-5.1']) {
    assert.equal(searchModels(catalog, query)[0]?.id, 'gpt-5.1');
  }
  assert.deepEqual(searchModels(catalog, 'qwen3.1'), []);
  assert.deepEqual(searchModels(catalog, 'qwen31'), []);
  assert.deepEqual(ids(searchModels(catalog, 'deepseek v4 flash 0731')), [
    'deepseek-v4-flash-0731',
  ]);
  assert.deepEqual(ids(searchModels(catalog, 'gpt-5.1 2025-06-11')), ['gpt-5.1-2025-06-11']);
  assert.deepEqual(searchModels(catalog, 'gpt5.1.128'), []);
  assert.deepEqual(ids(searchModels(catalog, '128k')), ['gpt-5.1-128k']);
});

test('token-aligned compact matching preserves exact metadata ids', () => {
  const catalog = [
    model('qwen3-8b', 'Qwen3-8B'),
    model('gpt-oss-120b', 'GPT-OSS 120B'),
    model('mixtral-8x7b', 'Mixtral 8x7B'),
    model('deepseek-v4-flash-0731', 'DeepSeek V4 Flash 0731'),
    model('gpt-5.1-2025-06-11', 'GPT-5.1-2025-06-11'),
  ];
  const queries = new Map([
    ['qwen3-8b', 'qwen3-8b'],
    ['qwen38b', 'qwen3-8b'],
    ['gptoss120b', 'gpt-oss-120b'],
    ['mixtral8x7b', 'mixtral-8x7b'],
    ['deepseekv4flash0731', 'deepseek-v4-flash-0731'],
    ['gpt-5.1-2025-06-11', 'gpt-5.1-2025-06-11'],
  ]);

  for (const [query, id] of queries) assert.deepEqual(ids(searchModels(catalog, query)), [id]);
  assert.deepEqual(searchModels(catalog, 'gpt510611'), []);
});

test('decimal parameter sizes stay out of compact versions', () => {
  const catalog = [
    model('qwen3-1.7b', 'Qwen3-1.7B'),
    model('gpt-5.10-7b', 'GPT-5.10-7B'),
    model('gpt-5.1-0.5b', 'GPT-5.1-0.5B'),
    model('gpt-5.1-70b', 'GPT-5.1-70B'),
    model('gpt-5.1-2025-06-11', 'GPT-5.1-2025-06-11'),
  ];

  assert.deepEqual(searchModels(catalog, 'qwen3.1'), []);
  assert.deepEqual(searchModels(catalog, 'qwen31'), []);
  for (const query of ['gpt51', 'gpt5.1', 'gpt-5.1']) {
    const results = ids(searchModels(catalog, query));
    assert.ok(results.indexOf('gpt-5.1-0.5b') < results.indexOf('gpt-5.10-7b'));
    assert.ok(results.indexOf('gpt-5.1-70b') < results.indexOf('gpt-5.10-7b'));
    assert.ok(results.indexOf('gpt-5.1-2025-06-11') < results.indexOf('gpt-5.10-7b'));
  }
});

test('decimal size tokens remain distinct from integer sizes', () => {
  const catalog = [model('qwen3-17b', 'Qwen3-17B'), model('qwen3-1.7b', 'Qwen3-1.7B')];

  for (const query of ['qwen3-1.7b', 'qwen3 1.7b', 'qwen31.7b']) {
    assert.equal(searchModels(catalog, query)[0]?.id, 'qwen3-1.7b');
  }
});

test('fuzzy numeric shorthand respects exact version boundaries', () => {
  const catalog = [
    model('gpt-6.10-sol', 'GPT-6.10 Sol'),
    model('gpt-6.1.1-sol', 'GPT-6.1.1 Sol'),
    model('gpt-6.1-sol', 'GPT-6.1 Sol'),
  ];

  assert.equal(searchModels(catalog, 'gp61')[0]?.id, 'gpt-6.1-sol');
});

test('hyphenated parameter sizes do not erase model versions', () => {
  const catalog = [
    model('qwen2-7b', 'Qwen2-7B'),
    model('qwen2.5-72b', 'Qwen2.5-72B'),
    model('qwen3-30b', 'Qwen3-30B'),
    model('qwen3-235b-a22b', 'Qwen3-235B-A22B'),
  ];
  const results = ids(searchModels(catalog, 'qwen'));

  assert.ok(results.indexOf('qwen3-235b-a22b') < results.indexOf('qwen2.5-72b'));
  assert.ok(results.indexOf('qwen3-30b') < results.indexOf('qwen2-7b'));
  assert.ok(results.indexOf('qwen2.5-72b') < results.indexOf('qwen2-7b'));
});

test('numeric constraints do not match date stamps or parameter sizes', () => {
  const catalog = [
    model('claude-opus-4-5-20250611', 'Opus 4.5'),
    model('claude-opus-5', 'Opus 5'),
    model('claude-opus-6-1', 'Opus 6.1'),
    model('gpt-oss-120b', 'GPT-OSS 120B'),
    model('gpt-oss-2', 'GPT-OSS 2'),
  ];

  assert.deepEqual(ids(searchModels(catalog, 'opus 6.1')), ['claude-opus-6-1']);
  assert.deepEqual(ids(searchModels(catalog, 'opus 5')), ['claude-opus-5']);
  assert.deepEqual(ids(searchModels(catalog, 'gpt oss 2')), ['gpt-oss-2']);
  assert.deepEqual(ids(searchModels(catalog, 'gpt oss 2.0')), ['gpt-oss-2']);
  assert.deepEqual(searchModels(catalog, 'gpt oss 12.0'), []);
  assert.deepEqual(searchModels(catalog, 'gpt oss 120'), []);
});

test('letter suffixes do not truncate versions and size suffixes are not versions', () => {
  const catalog = [
    model('glm-4.1', 'GLM-4.1'),
    model('glm-4.5v', 'GLM-4.5V'),
    model('gpt-oss-120b', 'GPT-OSS 120B'),
    model('gpt-oss-2', 'GPT-OSS 2'),
  ];

  assert.equal(searchModels(catalog, 'glm')[0]?.id, 'glm-4.5v');
  assert.equal(searchModels(catalog, 'gpt oss')[0]?.id, 'gpt-oss-2');
});

test('version comparison is numeric within each component', () => {
  const catalog = [model('x-5', 'X 5'), model('x-5-2', 'X 5.2'), model('x-5-10', 'X 5.10')];

  assert.deepEqual(ids(searchModels(catalog, 'x')), ['x-5-10', 'x-5-2', 'x-5']);
});

test('an empty search keeps the catalog order', () => {
  const catalog = [model('claude-opus-4-6', 'Opus 4.6'), model('claude-opus-5-5', 'Opus 5.5')];

  assert.deepEqual(ids(searchModels(catalog, '  ')), ['claude-opus-4-6', 'claude-opus-5-5']);
});
