import { useState } from 'react';
import { hasReportedTokens } from '../../../packages/remote/src';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { cn } from '../../components/ui/cn';
import { dateFromDayKey, heatFill } from './activityCalendar';
import type { ProfileUsageSnapshot } from './profileShare';
import { formatShare, formatTokens, formatUsd, isUnpriced } from './usageFormat';

// A handful of entries without a count does not qualify a total of billions.
const MATERIAL_GAP_SHARE = 0.01;

function hasMaterialTokenGap(usage: ProfileUsageSnapshot): boolean {
  const missing = (field: 'inputTokens' | 'outputTokens') => {
    const coverage = Object.hasOwn(usage.coverage, field) ? usage.coverage[field] : undefined;
    return coverage ? coverage.events - coverage.known : 0;
  };
  const missingEvents = Math.max(missing('inputTokens'), missing('outputTokens'));
  return usage.totals.events > 0 && missingEvents / usage.totals.events > MATERIAL_GAP_SHARE;
}

/** The share of all tokens from models without a price, when it is enough to qualify the cost. */
function unpricedShare({ ranges }: ProfileUsageSnapshot): string | null {
  const { costMicrousd, tokens, models } = ranges.all;
  const unpriced = models.filter(isUnpriced).reduce((sum, model) => sum + model.tokens, 0);
  return costMicrousd !== null && unpriced / tokens > MATERIAL_GAP_SHARE
    ? formatShare(unpriced, tokens)
    : null;
}

/** Only what the ledger measured: a value nothing reported has no row. */
function insights(usage: ProfileUsageSnapshot): { label: string; value: string }[] {
  const { totals, ranges, days, sessions } = usage;
  const { activeDays, costMicrousd } = ranges.all;
  const busiest = days.reduce<(typeof days)[number] | null>(
    (best, day) => (day.tokens > (best?.tokens ?? 0) ? day : best),
    null,
  );
  return [
    busiest && {
      label: 'Busiest day',
      value: dateFromDayKey(busiest.date).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      }),
    },
    activeDays > 0 &&
      usage.lifetimeTokens > 0 && {
        label: 'Average active day',
        value: formatTokens(usage.lifetimeTokens / activeDays),
      },
    totals.cacheReadTokens !== null && {
      label: 'Read from cache',
      value: formatTokens(totals.cacheReadTokens),
    },
    totals.reasoningTokens !== null && {
      label: 'Spent reasoning',
      value: formatTokens(totals.reasoningTokens),
    },
    costMicrousd !== null && {
      label: 'Worth at API prices',
      value: formatUsd(costMicrousd),
    },
    { label: 'Chats in DROIDEX', value: sessions.toLocaleString() },
  ].filter((row) => row !== null && row !== false);
}

const MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

/** Tokens per weekday over the recorded days, Monday first. */
function weekdayTokens(usage: ProfileUsageSnapshot): { tokens: number; name: Date }[] {
  const totals = new Map<number, { tokens: number; name: Date }>();
  for (const day of usage.days) {
    const date = dateFromDayKey(day.date);
    const total = totals.get(date.getDay());
    totals.set(date.getDay(), { tokens: (total?.tokens ?? 0) + day.tokens, name: date });
  }
  return MONDAY_FIRST.map((weekday) => {
    // 5 January 2025 was a Sunday: it only names a weekday with nothing recorded.
    return totals.get(weekday) ?? { tokens: 0, name: new Date(2025, 0, 5 + weekday) };
  });
}

function WeekRhythm({ usage, color }: { usage: ProfileUsageSnapshot; color: string }) {
  const [pointed, setPointed] = useState<number | null>(null);
  const weekdays = weekdayTokens(usage);
  const total = weekdays.reduce((sum, { tokens }) => sum + tokens, 0);
  const peak = Math.max(...weekdays.map(({ tokens }) => tokens));
  const shown = pointed ?? weekdays.findIndex(({ tokens }) => tokens === peak);
  const { name, tokens } = weekdays[shown];
  const weekday = name.toLocaleDateString(undefined, { weekday: 'long' });
  const share = total > 0 ? `${String(Math.round((tokens / total) * 100))}%` : '0%';
  return (
    <figure
      className="flex min-w-0 flex-col"
      onPointerLeave={() => {
        setPointed(null);
      }}
    >
      <figcaption className="flex h-control-md items-center justify-between gap-4 text-body">
        <span className="min-w-0 truncate text-muted">
          <span className="text-primary">{weekday}</span>
          {pointed === null && ' is your busiest day'}
        </span>
        <span className="shrink-0 tabular-nums text-primary">{share}</span>
      </figcaption>
      <div aria-hidden="true" className="mt-2 flex min-h-32 flex-1 gap-2">
        {weekdays.map((day, index) => (
          <div
            key={MONDAY_FIRST[index]}
            className="flex min-w-0 flex-1 flex-col gap-2"
            onPointerEnter={() => {
              setPointed(index);
            }}
          >
            <span className="relative flex-1 overflow-hidden rounded-md bg-elevated">
              <span
                className="absolute inset-x-0 bottom-0 rounded-md transition-colors duration-quick"
                style={{
                  height: `${String((day.tokens / peak) * 100)}%`,
                  background: heatFill(index === shown ? 4 : 2, color, 'var(--elevated)'),
                }}
              />
            </span>
            <span
              className={cn(
                'text-center text-caption transition-colors duration-quick',
                index === shown ? 'text-primary' : 'text-muted',
              )}
            >
              {day.name.toLocaleDateString(undefined, { weekday: 'short' })}
            </span>
          </div>
        ))}
      </div>
    </figure>
  );
}

export function ProfileInsights({ usage, color }: { usage: ProfileUsageSnapshot; color: string }) {
  const unpriced = unpricedShare(usage);
  return (
    <section aria-label="Insights">
      <SectionHeader title="Insights" />
      <div className="mt-1 grid grid-cols-2 gap-6 phone:grid-cols-1">
        {hasReportedTokens(usage) && <WeekRhythm usage={usage} color={color} />}
        <dl>
          {insights(usage).map(({ label, value }) => (
            <div
              key={label}
              className="flex min-h-control-md items-center justify-between gap-4 text-body"
            >
              <dt className="min-w-0 text-muted">{label}</dt>
              <dd className="shrink-0 tabular-nums text-primary">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="mt-6 text-pretty text-caption text-muted">
        Counted on this computer from your agents’ own history. Prompts and replies are never
        stored.
        {hasMaterialTokenGap(usage) &&
          ' Some agents did not report every token, so real totals are higher.'}
        {unpriced &&
          ` “Worth at API prices” leaves out models with no known price, at least ${unpriced} of your tokens.`}
      </p>
    </section>
  );
}
