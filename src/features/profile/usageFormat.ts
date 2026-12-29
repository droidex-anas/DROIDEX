import type { UsageBreakdown } from '../../../packages/remote/src/usage';

const COMPACT = new Intl.NumberFormat(undefined, {
  notation: 'compact',
  maximumFractionDigits: 1,
});

// narrowSymbol keeps "$" in locales such as en-IN that would otherwise write "US$".
const USD = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'narrowSymbol',
});
const COMPACT_USD = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'narrowSymbol',
  notation: 'compact',
  maximumFractionDigits: 1,
});

export function formatTokens(tokens: number): string {
  return COMPACT.format(tokens);
}

export function formatUsd(microusd: number): string {
  const dollars = microusd / 1_000_000;
  return (dollars < 1_000 ? USD : COMPACT_USD).format(dollars);
}

export function formatShare(amount: number, total: number): string {
  const percent = (amount / total) * 100;
  return percent < 1 ? '<1%' : `${String(Math.round(percent))}%`;
}

/** A model whose tokens the cost total leaves out. */
export function isUnpriced(model: UsageBreakdown<number | null>): boolean {
  return model.tokens > 0 && model.costMicrousd === null;
}

export function formatDays(days: number): string {
  return `${days.toLocaleString()} ${days === 1 ? 'day' : 'days'}`;
}
