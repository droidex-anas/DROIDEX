import { Card } from '../../components/ui/Card';
import { cn } from '../../components/ui/cn';

/** Five all-time numbers in one strip, a skeleton in place of each still unknown. */
export function ProfileStats({
  stats,
}: {
  stats: readonly { label: string; value: string | null }[];
}) {
  return (
    <Card
      as="section"
      aria-label="All-time usage"
      aria-busy={stats.some(({ value }) => value === null)}
      className="py-5 phone:px-2"
    >
      <dl className="grid grid-cols-5 phone:grid-cols-2 phone:gap-y-4">
        {stats.map(({ label, value }, index) => (
          <div
            key={label}
            className={cn(
              'flex min-w-0 flex-col-reverse items-center gap-1 px-1 text-center',
              // The first over two pairs, so five stats fill a phone's rows without a gap.
              index === 0 && 'phone:col-span-2',
            )}
          >
            <dt className="max-w-full truncate text-caption text-muted">{label}</dt>
            <dd className="flex max-w-full items-center text-heading tabular-nums text-primary">
              {value !== null ? (
                <span className="truncate">{value}</span>
              ) : (
                <span className="invisible">0</span>
              )}
              {value === null && (
                <span aria-hidden="true" className="skeleton-block h-3 w-14 rounded-full" />
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}
