import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { calculateEstimatedCost, UsagePricer } from './UsagePricing.js';
import { initializeUsageSchema } from './UsageSchema.js';

const TOKENS = {
  inputTokens: 1_000_000,
  outputTokens: 50_000,
  cacheWriteTokens: 200_000,
  cacheReadTokens: 100_000,
  reasoningTokens: 25_000,
};
const PRICE = {
  inputMicrousdPerMtok: 2_000_000,
  outputMicrousdPerMtok: 10_000_000,
  cacheWriteMicrousdPerMtok: 2_500_000,
  cacheReadMicrousdPerMtok: 100_000,
};

test('UsagePricer applies catalog rates, effective dates, and service multipliers', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initializeUsageSchema(db, ':memory:');
    const pricer = new UsagePricer(db);
    const event = {
      ...TOKENS,
      model: 'claude-opus-5-5',
      serviceTier: null,
      tsMs: Date.parse('2026-10-14T10:00:00Z'),
    };
    assert.equal(pricer.price(event).estimatedCostMicrousd, 4_820_000);
    assert.equal(
      pricer.price({ ...event, cacheWrite1hTokens: 50_000 }).estimatedCostMicrousd,
      4_970_000,
    );
    // Fast mode bills twice the standard rate.
    assert.equal(
      pricer.price({
        ...event,
        model: 'claude-mythos-5-2',
        serviceTier: 'fast',
        tsMs: Date.parse('2026-12-22'),
      }).estimatedCostMicrousd,
      19_240_000,
    );

    const historical = {
      ...event,
      cacheWriteTokens: 0,
      model: 'gpt-5.3-codex',
      tsMs: Date.parse('2026-03-01T10:00:00Z'),
    };
    assert.equal(pricer.price(historical).estimatedCostMicrousd, 2_292_500);
    assert.equal(
      pricer.price({ ...historical, model: 'unknown-model' }).estimatedCostMicrousd,
      null,
    );

    const gpt56 = {
      ...event,
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheWriteTokens: 0,
      cacheReadTokens: 0,
      model: 'gpt-5.6-sol',
    };
    assert.equal(
      pricer.price({ ...gpt56, tsMs: Date.parse('2026-07-15') }).estimatedCostMicrousd,
      800_000,
    );
    assert.equal(
      pricer.price({ ...gpt56, tsMs: Date.parse('2026-08-22') }).estimatedCostMicrousd,
      600_000,
    );

    const gpt61 = {
      ...event,
      cacheWriteTokens: 0,
      model: 'gpt-6.1-sol',
      serviceTier: 'default',
    };
    assert.equal(pricer.price(gpt61).estimatedCostMicrousd, 4_370_000);
    assert.equal(
      pricer.price({ ...gpt61, serviceTier: 'priority' }).estimatedCostMicrousd,
      8_740_000,
    );
  } finally {
    db.close();
  }
});

test('calculated cost prices disjoint token buckets once and stays unknown when accounting is incomplete', () => {
  assert.equal(calculateEstimatedCost(TOKENS, PRICE), 2_410_000);
  assert.equal(
    calculateEstimatedCost(
      { ...TOKENS, inputTokens: 1, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 },
      { ...PRICE, inputMicrousdPerMtok: 500_000 },
    ),
    1,
  );
  assert.equal(calculateEstimatedCost({ ...TOKENS, cacheReadTokens: null }, PRICE), null);
  assert.equal(
    calculateEstimatedCost(
      { ...TOKENS, cacheWriteTokens: 1 },
      { ...PRICE, cacheWriteMicrousdPerMtok: null },
    ),
    null,
  );
  assert.equal(
    calculateEstimatedCost(
      { ...TOKENS, inputTokens: 10, cacheWriteTokens: 6, cacheReadTokens: 5 },
      PRICE,
    ),
    null,
  );
});
