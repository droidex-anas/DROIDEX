import type { BotQuotaLine } from '@droidex/protocol';
import { PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { meterLabel } from '../../features/usage/usageCopy';
import { formatResetTime, resetsWhen } from '../../lib/usageLimit';
import { ModelIcon } from '../ModelIcon';
import { MeterBar } from '../ui/Meter';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';
import { planLimits, type AccountUsage } from './accounts';
import { UsageRing } from './UsageRing';

const NAMES = new Intl.ListFormat('en', { type: 'conjunction' });

const percent = (used: number) => `${String(Math.round(used))}%`;

/** A reading older than this says when it was taken. */
const OLD_MS = 15 * 60_000;

type Limit = ReturnType<typeof planLimits>['main'];

function resetText({ resetsAt }: Limit): string {
  return resetsAt === undefined ? '' : `Resets ${resetsWhen(resetsAt, Date.now())}`;
}

/** When a reading was taken, once it is old. */
function ageOf({ observedAt }: BotQuotaLine): string {
  const isOld = observedAt !== undefined && Date.now() - observedAt > OLD_MS;
  return isOld ? `As of ${formatResetTime(observedAt, Date.now())}` : '';
}

const joined = (...parts: string[]) => parts.filter(Boolean).join(' · ');

/** Every limit of an account on a line, like "Weekly 62% · Resets Sat 10:30". */
function detailsOf(pools: BotQuotaLine[]): string[] {
  return pools.flatMap((pool) =>
    planLimits(pool).current.map((limit) =>
      joined(
        `${pool.pool === 'core' ? 'Core ' : ''}${meterLabel(limit)} ${percent(limit.usedPercent)}`,
        resetText(limit),
      ),
    ),
  );
}

/** What is used of each account's plan, and when it starts over. `share` is how much Bot may use. */
export function UsageList({ usage, share }: { usage: AccountUsage[]; share: number }) {
  const unmetered = usage.filter(({ pools }) => pools[0].state === 'unmetered');
  return (
    <>
      <ul>
        {usage
          .filter((account) => !unmetered.includes(account))
          .map((account) => (
            <Account key={account.id} account={account} share={share} />
          ))}
      </ul>
      {unmetered.length > 0 && (
        <p className="px-2 pb-1.5 pt-1 text-caption text-muted">
          {NAMES.format(unmetered.map(({ label }) => label))}{' '}
          {unmetered.length === 1 ? 'shows no limit' : 'show no limits'}.
        </p>
      )}
    </>
  );
}

/** The ring is the plan's longer limit and the bar its 5-hour one; every limit is a hover away. */
function Account({
  account: { provider, label, pools },
  share,
}: {
  account: AccountUsage;
  share: number;
}) {
  const plan = pools[0];
  const core = pools.at(1);
  const { main, fiveHour } = planLimits(plan);
  // Until the share has loaded, the fullest limit is the one known to be at its line.
  const line = Math.min(share, plan.usedPercent ?? share);
  const isFull = ({ usedPercent = 0 }: Limit) => plan.state === 'at-line' && usedPercent >= line;
  const details = detailsOf(pools);
  const age = ageOf(plan);
  return (
    <li>
      <Tooltip
        label={details.map((detail) => (
          <span key={detail} className="block text-left">
            {detail}
          </span>
        ))}
        placement="right"
        disabled={details.length === 0}
        className="w-full"
      >
        <div
          role="group"
          tabIndex={0}
          aria-label={label}
          className="flex w-full items-center gap-3 rounded-md px-2 py-2 tabular-nums outline-none focus-visible:bg-raised-hover"
        >
          <UsageRing used={main.usedPercent} atLine={isFull(main)} className="size-control-md">
            <ModelIcon provider={PROVIDER_MARKS[provider]} size={14} />
          </UsageRing>
          <div className="min-w-0 flex-1">
            <p className="flex justify-between gap-3 text-body">
              <span className="truncate text-primary">{label}</span>
              {main.usedPercent !== undefined && (
                <span className={isFull(main) ? 'text-warning' : 'text-primary'}>
                  {percent(main.usedPercent)}
                </span>
              )}
            </p>
            <div className="flex items-center gap-2 text-caption text-muted">
              {fiveHour && !age ? (
                <>
                  <span className="shrink-0">5-hour</span>
                  <MeterBar
                    label={`${label} 5-hour`}
                    usedPercent={fiveHour.usedPercent}
                    tone={isFull(fiveHour) ? 'warning' : 'normal'}
                    className="bg-active"
                  />
                  <span className={cn('shrink-0', isFull(fiveHour) && 'text-warning')}>
                    {percent(fiveHour.usedPercent)}
                  </span>
                </>
              ) : (
                <span className="min-w-0 flex-1 truncate">{age || noteOf(main)}</span>
              )}
              {core?.state === 'at-line' && core.usedPercent !== undefined && (
                <span className="shrink-0 text-warning">Core {percent(core.usedPercent)}</span>
              )}
            </div>
          </div>
        </div>
      </Tooltip>
    </li>
  );
}

function noteOf(limit: Limit): string {
  if (limit.usedPercent === undefined) return 'Can’t be read right now';
  // A reading saved before limits were listed does not say which one it is.
  return 'state' in limit ? resetText(limit) : joined(meterLabel(limit), resetText(limit));
}
