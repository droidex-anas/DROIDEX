import type { BotQuotaLine } from '@droidex/protocol';
import { PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { formatResetTime, resetsWhen } from '../../lib/usageLimit';
import { ModelIcon } from '../ModelIcon';
import { Tooltip } from '../ui/Tooltip';
import { cn } from '../ui/cn';
import type { AccountUsage } from './accounts';
import { UsageRing } from './UsageRing';

const NAMES = new Intl.ListFormat('en', { type: 'conjunction' });

const percent = (used: number) => `${String(Math.round(used))}%`;

/** A reading older than this says when it was taken. */
const OLD_MS = 15 * 60_000;

function resetText({ resetsAt }: BotQuotaLine): string {
  return resetsAt === undefined ? '' : `Resets ${resetsWhen(resetsAt, Date.now())}`;
}

function noteOf(plan: BotQuotaLine): string {
  if (plan.usedPercent === undefined) return 'Can’t be read right now';
  const { observedAt } = plan;
  const isOld = observedAt !== undefined && Date.now() - observedAt > OLD_MS;
  return isOld ? `As of ${formatResetTime(observedAt, Date.now())}` : resetText(plan);
}

/** What is used of each account's plan, and when it starts over. */
export function UsageList({ usage }: { usage: AccountUsage[] }) {
  const unmetered = usage.filter(({ pools }) => pools[0].state === 'unmetered');
  return (
    <>
      <ul>
        {usage
          .filter((account) => !unmetered.includes(account))
          .map((account) => (
            <Account key={account.id} account={account} />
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

function Account({ account: { provider, label, pools } }: { account: AccountUsage }) {
  const plan = pools[0];
  const core = pools.at(1);
  const atLine = plan.state === 'at-line';
  return (
    <li className="flex items-center gap-3 px-2 py-2 tabular-nums">
      <UsageRing used={plan.usedPercent} atLine={atLine} className="size-control-md">
        <ModelIcon provider={PROVIDER_MARKS[provider]} size={14} />
      </UsageRing>
      <div className="min-w-0 flex-1">
        <p className="flex justify-between gap-3 text-body">
          <span className="truncate text-primary">{label}</span>
          {plan.usedPercent !== undefined && (
            <span className={atLine ? 'text-warning' : 'text-primary'}>
              {percent(plan.usedPercent)}
            </span>
          )}
        </p>
        <p className="flex justify-between gap-3 text-caption text-muted">
          <span className="truncate">{noteOf(plan)}</span>
          {core?.usedPercent !== undefined && (
            <Tooltip label={noteOf(core)} disabled={!noteOf(core)}>
              <span className={cn('shrink-0', core.state === 'at-line' && 'text-warning')}>
                Core {percent(core.usedPercent)}
              </span>
            </Tooltip>
          )}
        </p>
      </div>
    </li>
  );
}
