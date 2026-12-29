import { createHash } from 'node:crypto';
import { type DatabaseSync } from 'node:sqlite';

import type { UsageEvent, UsageTokenCounts } from './types.js';

interface ModelPrice {
  model: string;
  effectiveFrom: number;
  pricingVersion: string;
  inputMicrousdPerMtok: number | null;
  outputMicrousdPerMtok: number | null;
  cacheWriteMicrousdPerMtok: number | null;
  cacheReadMicrousdPerMtok: number | null;
  maxStandardInputTokens: number | null;
}

export interface UsagePriceResult {
  estimatedCostMicrousd: number | null;
  pricingVersion: string | null;
}

export type UsagePricingInput = UsageTokenCounts &
  Pick<UsageEvent, 'harnessId' | 'model' | 'serviceTier' | 'tsMs' | 'cacheWrite1hTokens'>;

const MICROTOKENS_PER_MTOK = 1_000_000n;
const MAX_SAFE_INTEGER = BigInt(Number.MAX_SAFE_INTEGER);
const OPENAI_SHORT_CONTEXT_LIMIT = 272_000;
// A Grok prompt that reaches 200k tokens is already long.
const GROK_SHORT_CONTEXT_LIMIT = 199_999;

// Standard, global API list prices checked 2026-12-29. The exact model IDs,
// rates, and effective dates come from the providers' pricing and release notes:
// https://platform.claude.com/docs/en/about-claude/pricing
// https://platform.claude.com/docs/en/release-notes/overview
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/changelog
// https://ai.google.dev/gemini-api/docs/pricing
// https://ai.google.dev/gemini-api/docs/changelog
// https://ai.google.dev/gemini-api/docs/caching
// https://docs.x.ai/developers/models
const OFFICIAL_PRICES: readonly ModelPrice[] = [
  anthropic('claude-opus-4-6', '2026-02-05', 5, 25, 0.5),
  anthropic('claude-opus-4-7', '2026-04-16', 5, 25, 0.5),
  anthropic('claude-opus-4-8', '2026-05-28', 5, 25, 0.5),
  anthropic('claude-sonnet-4-6', '2026-02-17', 3, 15, 0.3),
  anthropic('claude-sonnet-4-5-20250929', '2025-09-29', 3, 15, 0.3, 200_000),
  anthropic('claude-opus-4-5-20251101', '2025-11-01', 5, 25, 0.5),
  anthropic('claude-haiku-4-5-20251001', '2025-10-01', 1, 5, 0.1),
  anthropic('claude-sonnet-5', '2026-06-30', 2, 10, 0.2),
  anthropic('claude-opus-5', '2026-07-24', 5, 25, 0.5),
  anthropic('claude-fable-5', '2026-06-30', 10, 50, 1),
  anthropic('claude-fable-5-1', '2026-09-01', 10, 50, 0.25),
  anthropic('claude-mythos-5-1', '2026-09-01', 10, 50, 0.25),
  anthropic('claude-opus-5-5', '2026-09-23', 4, 20, 0.2),
  anthropic('claude-sonnet-5-5', '2026-09-28', 2, 10, 0.2),
  anthropic('claude-sonnet-5-5', '2026-10-07', 2, 10, 0.1),
  anthropic('claude-fable-5-2', '2026-11-09', 8, 40, 0.2),
  anthropic('claude-mythos-5-2', '2026-11-09', 8, 40, 0.2),
  anthropic('claude-opus-5-6', '2026-12-21', 4, 20, 0.2),
  anthropic('claude-sonnet-5-6', '2026-12-21', 2, 10, 0.1),
  anthropic('claude-haiku-5-5', '2026-10-07', 0.1, 0.5, 0.01, 100_000),
  openai('gpt-5.1-codex-mini', '2025-11-13', 0.25, 2, 0.025, 0, null),
  openai('gpt-5.2', '2025-12-11', 1.75, 14, 0.175, 0, null),
  openai('gpt-5.2-codex', '2025-12-18', 1.75, 14, 0.175, 0, null),
  openai('gpt-5.3-codex', '2026-02-05', 1.75, 14, 0.175, 0, null),
  openai('gpt-5.3-codex-spark', '2026-02-12', 1.75, 14, 0.175, 0, null),
  openai('gpt-5.4', '2026-03-05', 2.5, 15, 0.25, 0),
  openai('gpt-5.4-mini', '2026-03-17', 0.75, 4.5, 0.075, 0, null),
  openai('gpt-5.5', '2026-04-23', 5, 30, 0.5, 0),
  openai('gpt-5.6-sol', '2026-07-09', 5, 30, 0.5, 6.25),
  openai('gpt-5.6-terra', '2026-07-09', 2.5, 15, 0.25, 3.125),
  openai('gpt-5.6-luna', '2026-07-09', 1, 6, 0.1, 1.25),
  openai('gpt-5.6-terra', '2026-07-30', 2, 12, 0.2, 2.5),
  openai('gpt-5.6-luna', '2026-07-30', 0.2, 1.2, 0.02, 0.25),
  openai('gpt-5.6-sol', '2026-08-21', 4, 20, 0.4, 5),
  openai('gpt-6-astra', '2026-09-03', 10, 50, 1, 12.5),
  openai('gpt-6-sol', '2026-09-22', 2, 10, 0.2, 2.5),
  openai('gpt-6-luna', '2026-09-22', 0.1, 0.5, 0.01, 0.125),
  openai('gpt-6.1-sol', '2026-09-29', 2, 10, 0.1, 2.5),
  openai('gpt-6.1-terra', '2026-10-26', 1, 5, 0.05, 1.25),
  openai('gpt-6.2-sol', '2026-11-17', 2, 10, 0.1, 2.5),
  openai('gpt-6.2-astra', '2026-11-17', 8, 40, 0.4, 10),
  openai('gpt-6.3-astra', '2026-12-11', 8, 40, 0.4, 10),
  gemini('gemini-3-flash-preview', '2025-12-17', 0.5, 3, 0.05),
  gemini('gemini-3.1-pro-preview', '2026-02-19', 2, 12, 0.2, 2, 200_000),
  gemini('gemini-3.1-flash-lite', '2026-05-07', 0.25, 1.5, 0.025),
  gemini('gemini-3.5-flash-lite', '2026-07-21', 0.3, 2.5, 0.03),
  gemini('gemini-3.6-flash', '2026-07-21', 1.5, 7.5, 0.15),
  gemini('gemini-3.6-flash', '2026-08-13', 0.75, 3.75, 0.075),
  gemini('gemini-3.6-flash', '2027-01-01', 1.5, 7.5, 0.15),
  gemini('gemini-3.7-flash', '2026-08-13', 0.75, 3.75, 0.075),
  gemini('gemini-3.7-flash', '2027-01-01', 1.5, 7.5, 0.15),
  gemini('gemini-3.8-flash', '2026-09-02', 0.75, 3.75, 0.075),
  gemini('gemini-3.8-flash', '2027-01-01', 1.5, 7.5, 0.15),
  gemini('gemini-4-carbon', '2026-11-10', 2, 10, 0.1),
  gemini('gemini-4-carbon', '2026-12-01', 4, 20, 0.2),
  gemini('gemini-4-neon', '2026-11-18', 3, 15, 0.15),
  gemini('gemini-4-hydrogen', '2026-11-12', 1.5, 7.5, 0.075),
  gemini('gemini-helium', '2026-12-18', 1.5, 7.5, 0.075),
  // Google charges for Gemini 4 cache writes from this day.
  gemini('gemini-4-carbon', '2027-01-12', 4, 20, 0.2, 5),
  gemini('gemini-4-neon', '2027-01-12', 3, 15, 0.15, 3.75),
  gemini('gemini-4-hydrogen', '2027-01-12', 1.5, 7.5, 0.075, 1.875),
  gemini('gemini-helium', '2027-01-12', 1.5, 7.5, 0.075, 1.875),
  grok('grok-4.5', '2026-07-08', 2, 6, 0.3),
  grok('grok-4.6', '2026-08-12', 2, 6, 0.5),
  grok('grok-4.7', '2026-09-21', 2, 6, 0.5),
];

export function latestModelPrice(model: string): Readonly<ModelPrice> | undefined {
  const newest = (matches: (listed: string) => boolean) =>
    OFFICIAL_PRICES.filter((price) => matches(price.model) && price.effectiveFrom <= Date.now())
      .sort((a, b) => b.effectiveFrom - a.effectiveFrom)
      .at(0);
  // A Claude version released after this build ranks at its family's newest price.
  const family = /^(?:claude-)?(haiku|sonnet|opus|fable|mythos)\b/.exec(model)?.[1];
  return (
    newest((listed) => listed === model) ??
    newest((listed) => listed.startsWith(`${model}-`)) ??
    (family ? newest((listed) => listed.startsWith(`claude-${family}-`)) : undefined)
  );
}

export function canonicalModel(model: string, aliases: ReadonlyMap<string, string>): string {
  return (aliases.get(model) ?? model).replace(/^claude-([a-z]+)-(\d+)\.(\d+)$/, 'claude-$1-$2-$3');
}

/** Their entries add up many requests, which says nothing about the size of any one prompt. */
const SUMMED_HARNESSES: ReadonlySet<string> = new Set(['antigravity', 'droid', 'grok']);

export class UsagePricer {
  /** Each model's prices, newest first. */
  private readonly catalog = new Map<string, ModelPrice[]>();

  readonly fingerprint: string;

  constructor(
    db: DatabaseSync,
    private readonly aliases: ReadonlyMap<string, string> = new Map(),
  ) {
    seedPrices(db);
    const catalog = db.prepare('SELECT * FROM model_price ORDER BY model, effective_from').all();
    const sortedAliases = [...aliases].sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    this.fingerprint = createHash('sha256')
      .update(JSON.stringify(['canonical-model-rollups-v2', catalog, sortedAliases]))
      .digest('hex');
    // Only this constructor writes the catalog, so pricing an event needs no query.
    for (const row of catalog) {
      const price = priceFromRow(row);
      const prices = this.catalog.get(price.model) ?? [];
      prices.unshift(price);
      this.catalog.set(price.model, prices);
    }
  }

  price(event: UsagePricingInput): UsagePriceResult {
    if (!event.model) return unknownPrice();
    const model = canonicalModel(event.model, this.aliases);
    const tierMultiplier = serviceTierMultiplier(model, event.serviceTier, event.tsMs);
    if (tierMultiplier === null) return unknownPrice();
    const price = this.catalog.get(model)?.find((listed) => listed.effectiveFrom <= event.tsMs);
    if (!price) return unknownPrice();
    const longContext =
      !SUMMED_HARNESSES.has(event.harnessId) &&
      price.maxStandardInputTokens !== null &&
      event.inputTokens !== null &&
      event.inputTokens > price.maxStandardInputTokens;
    const haikuLong = longContext && model === 'claude-haiku-5-5';
    const longOutput = model.startsWith('grok-') ? 2 : 1.5;
    let inputMultiplier = tierMultiplier;
    let outputMultiplier = tierMultiplier;
    if (longContext) {
      inputMultiplier *= haikuLong ? 5 : 2;
      outputMultiplier *= haikuLong ? 5 : longOutput;
    }
    const estimatedCostMicrousd = calculateEstimatedCost(event, {
      inputMicrousdPerMtok: scale(price.inputMicrousdPerMtok, inputMultiplier),
      outputMicrousdPerMtok: scale(price.outputMicrousdPerMtok, outputMultiplier),
      cacheWriteMicrousdPerMtok: scale(price.cacheWriteMicrousdPerMtok, inputMultiplier),
      cacheReadMicrousdPerMtok: scale(price.cacheReadMicrousdPerMtok, inputMultiplier),
      cacheWrite1hMicrousdPerMtok:
        model.startsWith('claude-') && price.inputMicrousdPerMtok !== null
          ? price.inputMicrousdPerMtok * 2 * inputMultiplier
          : null,
    });
    return estimatedCostMicrousd === null
      ? unknownPrice()
      : {
          estimatedCostMicrousd,
          pricingVersion: [
            price.pricingVersion,
            ...(tierMultiplier !== 1 ? [event.serviceTier] : []),
            ...(longContext ? ['long'] : []),
          ].join(':'),
        };
  }
}

export function calculateEstimatedCost(
  counts: UsageTokenCounts & Pick<UsageEvent, 'cacheWrite1hTokens'>,
  price: Pick<
    ModelPrice,
    | 'inputMicrousdPerMtok'
    | 'outputMicrousdPerMtok'
    | 'cacheWriteMicrousdPerMtok'
    | 'cacheReadMicrousdPerMtok'
  > & { cacheWrite1hMicrousdPerMtok?: number | null },
): number | null {
  const { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens } = counts;
  if (
    inputTokens === null ||
    outputTokens === null ||
    cacheWriteTokens === null ||
    cacheReadTokens === null
  ) {
    return null;
  }
  const uncachedInputTokens = inputTokens - cacheWriteTokens - cacheReadTokens;
  const oneHourWrites = counts.cacheWrite1hTokens ?? 0;
  if (uncachedInputTokens < 0 || oneHourWrites > cacheWriteTokens) return null;
  const components = [
    [uncachedInputTokens, price.inputMicrousdPerMtok],
    [outputTokens, price.outputMicrousdPerMtok],
    [cacheWriteTokens - oneHourWrites, price.cacheWriteMicrousdPerMtok],
    [oneHourWrites, price.cacheWrite1hMicrousdPerMtok ?? null],
    [cacheReadTokens, price.cacheReadMicrousdPerMtok],
  ] as const;
  let numerator = 0n;
  for (const [tokens, rate] of components) {
    if (tokens === 0) continue;
    if (rate === null) return null;
    numerator += BigInt(tokens) * BigInt(rate);
  }
  const rounded = (numerator + MICROTOKENS_PER_MTOK / 2n) / MICROTOKENS_PER_MTOK;
  return rounded <= MAX_SAFE_INTEGER ? Number(rounded) : null;
}

function anthropic(
  model: string,
  effectiveDate: string,
  inputUsdPerMtok: number,
  outputUsdPerMtok: number,
  cacheReadUsdPerMtok: number,
  maxStandardInputTokens: number | null = null,
): ModelPrice {
  return {
    model,
    effectiveFrom: utcDate(effectiveDate),
    pricingVersion: `anthropic-${effectiveDate}-standard`,
    inputMicrousdPerMtok: microusd(inputUsdPerMtok),
    outputMicrousdPerMtok: microusd(outputUsdPerMtok),
    // The default cache TTL is five minutes; reported one-hour writes are priced separately.
    cacheWriteMicrousdPerMtok: microusd(inputUsdPerMtok * 1.25),
    cacheReadMicrousdPerMtok: microusd(cacheReadUsdPerMtok),
    maxStandardInputTokens,
  };
}

function openai(
  model: string,
  effectiveDate: string,
  inputUsdPerMtok: number,
  outputUsdPerMtok: number,
  cacheReadUsdPerMtok: number,
  cacheWriteUsdPerMtok: number,
  maxStandardInputTokens: number | null = OPENAI_SHORT_CONTEXT_LIMIT,
): ModelPrice {
  return listed(
    model,
    effectiveDate,
    `openai-${effectiveDate}-standard-short`,
    [inputUsdPerMtok, outputUsdPerMtok, cacheWriteUsdPerMtok, cacheReadUsdPerMtok],
    maxStandardInputTokens,
  );
}

function gemini(
  model: string,
  effectiveDate: string,
  inputUsdPerMtok: number,
  outputUsdPerMtok: number,
  cacheReadUsdPerMtok: number,
  cacheWriteUsdPerMtok = inputUsdPerMtok,
  maxStandardInputTokens: number | null = null,
): ModelPrice {
  return listed(
    model,
    effectiveDate,
    `google-${effectiveDate}-standard`,
    [inputUsdPerMtok, outputUsdPerMtok, cacheWriteUsdPerMtok, cacheReadUsdPerMtok],
    maxStandardInputTokens,
  );
}

function grok(
  model: string,
  effectiveDate: string,
  inputUsdPerMtok: number,
  outputUsdPerMtok: number,
  cacheReadUsdPerMtok: number,
): ModelPrice {
  return listed(
    model,
    effectiveDate,
    `xai-${effectiveDate}-standard-short`,
    [inputUsdPerMtok, outputUsdPerMtok, inputUsdPerMtok, cacheReadUsdPerMtok],
    GROK_SHORT_CONTEXT_LIMIT,
  );
}

function listed(
  model: string,
  effectiveDate: string,
  pricingVersion: string,
  [input, output, cacheWrite, cacheRead]: [number, number, number, number],
  maxStandardInputTokens: number | null,
): ModelPrice {
  return {
    model,
    effectiveFrom: utcDate(effectiveDate),
    pricingVersion,
    inputMicrousdPerMtok: microusd(input),
    outputMicrousdPerMtok: microusd(output),
    cacheWriteMicrousdPerMtok: microusd(cacheWrite),
    cacheReadMicrousdPerMtok: microusd(cacheRead),
    maxStandardInputTokens,
  };
}

function seedPrices(db: DatabaseSync): void {
  const insert = db.prepare(`
    INSERT INTO model_price (
      model, effective_from, pricing_version, input_microusd_per_mtok,
      output_microusd_per_mtok, cache_write_microusd_per_mtok,
      cache_read_microusd_per_mtok, max_standard_input_tokens
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(model, effective_from) DO UPDATE SET
      pricing_version = excluded.pricing_version,
      input_microusd_per_mtok = excluded.input_microusd_per_mtok,
      output_microusd_per_mtok = excluded.output_microusd_per_mtok,
      cache_write_microusd_per_mtok = excluded.cache_write_microusd_per_mtok,
      cache_read_microusd_per_mtok = excluded.cache_read_microusd_per_mtok,
      max_standard_input_tokens = excluded.max_standard_input_tokens
    WHERE pricing_version IS NOT excluded.pricing_version
      OR input_microusd_per_mtok IS NOT excluded.input_microusd_per_mtok
      OR output_microusd_per_mtok IS NOT excluded.output_microusd_per_mtok
      OR cache_write_microusd_per_mtok IS NOT excluded.cache_write_microusd_per_mtok
      OR cache_read_microusd_per_mtok IS NOT excluded.cache_read_microusd_per_mtok
      OR max_standard_input_tokens IS NOT excluded.max_standard_input_tokens
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const price of OFFICIAL_PRICES) {
      insert.run(
        price.model,
        price.effectiveFrom,
        price.pricingVersion,
        price.inputMicrousdPerMtok,
        price.outputMicrousdPerMtok,
        price.cacheWriteMicrousdPerMtok,
        price.cacheReadMicrousdPerMtok,
        price.maxStandardInputTokens,
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Preserve the catalog failure.
    }
    throw error;
  }
}

function priceFromRow(row: Record<string, unknown>): ModelPrice {
  return {
    model: requiredString(row.model),
    effectiveFrom: requiredInteger(row.effective_from),
    pricingVersion: requiredString(row.pricing_version),
    inputMicrousdPerMtok: nullableInteger(row.input_microusd_per_mtok),
    outputMicrousdPerMtok: nullableInteger(row.output_microusd_per_mtok),
    cacheWriteMicrousdPerMtok: nullableInteger(row.cache_write_microusd_per_mtok),
    cacheReadMicrousdPerMtok: nullableInteger(row.cache_read_microusd_per_mtok),
    maxStandardInputTokens: nullableInteger(row.max_standard_input_tokens),
  };
}

function microusd(usd: number): number {
  return Math.round(usd * 1_000_000);
}

function utcDate(date: string): number {
  return Date.parse(`${date}T00:00:00.000Z`);
}

function serviceTierMultiplier(model: string, tier: string | null, tsMs: number): number | null {
  if (tier === null || tier === 'auto' || tier === 'default' || tier === 'standard') return 1;
  if (tier === 'batch') return 0.5;
  if (tier === 'flex' && model.startsWith('gpt-')) return 0.5;
  if (tier !== 'fast' && tier !== 'priority') return null;
  if (model.startsWith('gpt-') && tsMs >= utcDate('2026-07-30')) return 2;
  if (
    [
      'claude-fable-5-2',
      'claude-mythos-5-2',
      'claude-opus-5-6',
      'claude-opus-5-5',
      'claude-opus-5',
      'claude-opus-4-8',
    ].includes(model)
  )
    return 2;
  return null;
}

function scale(rate: number | null, multiplier: number): number | null {
  return rate === null ? null : Math.round(rate * multiplier);
}

function unknownPrice(): UsagePriceResult {
  return { estimatedCostMicrousd: null, pricingVersion: null };
}

function requiredString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw corruptCatalog();
  return value;
}

function requiredInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw corruptCatalog();
  return Number(value);
}

function nullableInteger(value: unknown): number | null {
  return value === null ? null : requiredInteger(value);
}

function corruptCatalog(): Error {
  return new Error('Usage price catalog is corrupt.');
}
