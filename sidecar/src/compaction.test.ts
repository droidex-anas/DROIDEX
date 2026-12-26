import assert from 'node:assert/strict';
import test from 'node:test';

import { resolvedCompactionTokenLimit, resumedCompactionTokenLimit } from './compaction.js';

test("a resumed session's own limit outranks a default per-model limit", () => {
  assert.equal(
    resumedCompactionTokenLimit(
      'model-a',
      { compactionTokenLimit: 120_000 },
      { compactionTokenLimitPerModel: { 'model-a': 200_000 } },
    ),
    120_000,
  );
});

test('the UI snapshot outranks exposed and CLI compaction limits', () => {
  assert.equal(
    resolvedCompactionTokenLimit(
      'model-b',
      { compactionTokenLimit: 200_000, compactionTokenLimitPerModel: { 'model-b': 800_000 } },
      { compactionTokenLimit: 400_000 },
      { compactionTokenLimit: 100_000, compactionTokenLimitPerModel: { 'model-b': 300_000 } },
    ),
    800_000,
  );
  assert.equal(
    resolvedCompactionTokenLimit('model-a', {}, { compactionTokenLimit: 650.9 }, {}),
    650,
  );
  assert.equal(
    resolvedCompactionTokenLimit(
      'model-a',
      { compactionTokenLimit: 200_000, compactionTokenLimitPerModel: { 'model-a': 120_000 } },
      { compactionTokenLimit: 400_000 },
      { compactionTokenLimit: 300_000 },
    ),
    120_000,
  );
  assert.equal(
    resolvedCompactionTokenLimit(
      'model-b',
      { compactionTokenLimit: 200_000, compactionTokenLimitPerModel: { 'model-a': 120_000 } },
      { compactionTokenLimit: 400_000 },
      { compactionTokenLimit: 300_000 },
    ),
    200_000,
  );
  assert.equal(
    resolvedCompactionTokenLimit(
      'model-a',
      { compactionTokenLimit: null, compactionTokenLimitPerModel: {} },
      {},
      { compactionTokenLimit: 300_000, compactionTokenLimitPerModel: { 'model-a': 150_000 } },
    ),
    undefined,
  );
  assert.equal(
    resolvedCompactionTokenLimit(
      'model-a',
      { compactionTokenLimitPerModel: {} },
      { compactionTokenLimit: 210_000 },
      { compactionTokenLimit: 300_000, compactionTokenLimitPerModel: { 'model-a': 150_000 } },
    ),
    210_000,
  );
  assert.equal(
    resolvedCompactionTokenLimit('model-a', {}, { compactionTokenLimit: 400_000 }, {}),
    400_000,
  );
  assert.equal(
    resolvedCompactionTokenLimit(
      'model-a',
      {},
      {},
      { compactionTokenLimitPerModel: { 'model-a': 175_000 } },
    ),
    175_000,
  );
});
