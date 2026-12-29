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
      harnessId: 'claude-code',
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

test('pricing resolves exact aliases and Claude spelling and covers the December catalog', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initializeUsageSchema(db, ':memory:');
    const aliases = new Map([['custom:droidproxy:opus-5-5', 'claude-opus-5-5']]);
    const pricer = new UsagePricer(db, aliases);
    const event = {
      harnessId: 'opencode',
      inputTokens: 100_000,
      outputTokens: 10_000,
      cacheWriteTokens: 20_000,
      cacheReadTokens: 10_000,
      reasoningTokens: 0,
      serviceTier: null,
      tsMs: Date.parse('2026-12-19'),
    };
    const cases = [
      ['claude-fable-5.1', 1_452_500],
      ['claude-fable-5-2', 1_162_000],
      ['gpt-6.1-terra', 145_500],
      ['gpt-6.2-sol', 291_000],
      ['gpt-6.2-astra', 1_164_000],
      ['gpt-6.3-astra', 1_164_000],
      ['custom:droidproxy:opus-5-5', 582_000],
      ['gemini-helium', 210_750],
      ['grok-4.7', 245_000],
      ['claude-gpt-6-astra', null],
    ] as const;
    for (const [model, expected] of cases) {
      assert.equal(pricer.price({ ...event, model }).estimatedCostMicrousd, expected, model);
    }
    assert.equal(
      pricer.price({
        ...event,
        model: 'claude-fable-5.2',
        cacheWrite1hTokens: 10_000,
      }).estimatedCostMicrousd,
      1_222_000,
    );
    assert.deepEqual(pricer.price({ ...event, model: 'gpt-6.2-sol', inputTokens: 300_000 }), {
      estimatedCostMicrousd: 1_332_000,
      pricingVersion: 'openai-2026-11-17-standard-short:long',
    });
    // The same tokens are one long prompt in OpenCode's log and a sum of prompts in these.
    const long = { ...event, model: 'grok-4.7', inputTokens: 200_000 };
    assert.equal(pricer.price(long).estimatedCostMicrousd, 890_000);
    for (const harnessId of ['antigravity', 'droid', 'grok']) {
      assert.equal(pricer.price({ ...long, harnessId }).estimatedCostMicrousd, 445_000, harnessId);
    }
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
