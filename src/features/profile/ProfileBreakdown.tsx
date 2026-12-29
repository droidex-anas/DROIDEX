import { useState, type ReactNode } from 'react';
import type { UsageBreakdown } from '../../../packages/remote/src/usage';
import { SectionHeader } from '../../components/ui/SectionHeader';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { modelDisplayName } from './modelDisplayName';
import type { ProfileUsageSnapshot } from './profileShare';
import { agentMark, modelMark, UsageRanking, type RankedRow } from './UsageRanking';
import { formatTokens, isUnpriced } from './usageFormat';

const RANGES = [
  { value: '7d' as const, label: '7 days' },
  { value: '30d' as const, label: '30 days' },
  { value: 'all' as const, label: 'All time' },
];
const EMPTY = 'Nothing used in this time.';

function rankedRow(row: UsageBreakdown<number | null>, name: string, mark: ReactNode): RankedRow {
  const unreported = row.tokens === 0 && !row.tokensComplete;
  return {
    id: row.id,
    name,
    mark,
    amount: row.tokens,
    amountText: unreported ? 'Not reported' : formatTokens(row.tokens),
  };
}

/** The agents and models that used the most tokens in a range, busiest first. */
export function ProfileBreakdown({ usage, color }: { usage: ProfileUsageSnapshot; color: string }) {
  const [range, setRange] = useState<keyof ProfileUsageSnapshot['ranges']>('30d');
  const { harnesses, models } = usage.ranges[range];
  return (
    <section aria-label="Usage">
      <SectionHeader
        title="Usage"
        action={
          <SegmentedControl
            size="sm"
            label="Usage range"
            options={RANGES}
            value={range}
            onChange={setRange}
          />
        }
      />
      <div className="mt-2 grid grid-cols-2 gap-6 phone:grid-cols-1">
        <UsageRanking
          title="Agents"
          color={color}
          empty={EMPTY}
          rows={harnesses
            .filter((row) => row.events > 0)
            .map((row) => rankedRow(row, row.name, agentMark(row.id)))}
        />
        <UsageRanking
          title="Models"
          color={color}
          empty={EMPTY}
          rows={models
            .filter((row) => row.events > 0)
            .map((row) => ({
              ...rankedRow(row, modelDisplayName(row.name), modelMark(row.name)),
              ...(isUnpriced(row) ? { note: 'Not priced' } : {}),
            }))}
        />
      </div>
    </section>
  );
}
