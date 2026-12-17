import { useState, type ReactNode } from 'react';
import { Tooltip } from '../ui/Tooltip';
import { Gauge, X } from '@droidex/icons';

import { DROID_PROFILE_LOGINS, PROVIDER_LABELS } from '../../features/providers/providerIdentity';
import {
  extraLabel,
  formatDuration,
  meterLabel,
  paceLabel,
  updatedLabel,
  usedLabel,
} from '../../features/usage/usageCopy';
import { usagePace } from '../../features/usage/usagePace';
import { refreshUsage } from '../../features/usage/useProviderUsage';
import { formatResetTime } from '../../lib/usageLimit';
import type { DroidProfile, ProviderKind, ProviderUsage, UsageMeter } from '@droidex/protocol';
import { ComposerTab } from './ComposerTab';
import { ACTION_CLASS, ManageUsageButton } from './UsageLimitTab';

// What /usage shows: the current harness's account windows, each with how
// much is used, when it resets and how it is pacing, in the limit tab's slot.
export function UsagePanel({
  provider,
  droidProfile,
  usage: providerUsage,
  reachable,
  now,
  onClose,
}: {
  provider: ProviderKind;
  droidProfile?: DroidProfile;
  usage: ProviderUsage | undefined;
  // Whether the agent runtime can be asked; without it /usage shows only what
  // the app already knows.
  reachable: boolean;
  now: number;
  onClose: () => void;
}) {
  // Refreshing until the answer arrives as a new snapshot of the same harness.
  const [refreshedFrom, setRefreshedFrom] = useState<{
    provider: ProviderKind;
    usage: ProviderUsage | undefined;
  }>();
  const altLogin = droidProfile && DROID_PROFILE_LOGINS[droidProfile];
  const name = altLogin ? `${altLogin.label} account` : PROVIDER_LABELS[provider];
  const usage = altLogin ? undefined : providerUsage;
  const refreshing = refreshedFrom?.provider === provider && refreshedFrom.usage === usage;
  const extra = usage?.extra && extraLabel(usage.extra);
  // The oldest window's time, so the line never claims one a read did not refresh.
  const updatedAt = usage?.meters.length
    ? Math.min(...usage.meters.map((meter) => meter.updatedAt))
    : undefined;

  return (
    <ComposerTab>
      <div
        role="region"
        aria-label={`${name} usage`}
        className="flex min-w-0 flex-col gap-1 text-caption"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-4">
          <div className="flex min-w-0 flex-auto items-center gap-1.5 px-1.5 py-1">
            <span className="shrink-0 text-muted">
              <Gauge className="size-icon-sm" />
            </span>
            <span className="truncate font-medium text-primary">{name} usage</span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
            {updatedAt !== undefined && (
              <>
                <span className="pl-1.5 text-muted">
                  {updatedLabel(updatedAt, now)}
                  {usage?.stale && ' · Couldn’t refresh'}
                </span>
                <span className="pl-1 text-muted">·</span>
              </>
            )}
            {!altLogin && (
              <button
                type="button"
                disabled={refreshing}
                onClick={() => {
                  if (refreshUsage(provider, true, true)) setRefreshedFrom({ provider, usage });
                }}
                className={`${ACTION_CLASS} text-secondary disabled:opacity-60`}
              >
                {refreshing ? 'Refreshing…' : 'Refresh'}
              </button>
            )}
            <button
              type="button"
              aria-label="Close usage"
              onClick={onClose}
              className={`${ACTION_CLASS} text-muted`}
            >
              <X className="size-icon-sm" strokeWidth={2} />
            </button>
          </div>
        </div>
        {altLogin ? (
          <Note>{`${name} usage is not available here. Run /limits in ${altLogin.command}.`}</Note>
        ) : (
          <UsageBody provider={provider} usage={usage} reachable={reachable} now={now} />
        )}
        {extra && <div className="px-1.5 pb-0.5 text-muted">{extra}</div>}
      </div>
    </ComposerTab>
  );
}

function UsageBody({
  provider,
  usage,
  reachable,
  now,
}: {
  provider: ProviderKind;
  usage: ProviderUsage | undefined;
  reachable: boolean;
  now: number;
}) {
  if (usage?.unavailable === 'no_api_key')
    return (
      <Note>
        Droid’s limits need a Factory API key, and DROIDEX has none. Droid’s own /limits shows them.
        {/* Pulled back by its padding, so a wrapped button lines up with the note. */}
        <ManageUsageButton provider={provider} className="-ml-1.5 text-secondary" />
      </Note>
    );
  if (usage?.unavailable === 'no_plan_limits')
    return <Note>{PROVIDER_LABELS[provider]} reports no plan limits for this account.</Note>;
  if (!usage)
    return (
      <Note>
        {reachable
          ? 'Checking usage…'
          : 'Usage can’t be read while the agent runtime is unavailable.'}
      </Note>
    );
  if (usage.meters.length === 0)
    return <Note>{usage.stale ? 'Couldn’t read usage.' : 'No limits reported.'}</Note>;
  return (
    <ul className="flex min-w-0 flex-col gap-2 px-1.5 pb-0.5 pt-0.5">
      {usage.meters.map((meter) => (
        <MeterRow key={meter.id} meter={meter} stale={usage.stale === true} now={now} />
      ))}
    </ul>
  );
}

// Reset and pace wrap under the window's name on a narrow composer. A stale
// figure's bar is muted, so it never reads as fresh.
function MeterRow({ meter, stale, now }: { meter: UsageMeter; stale: boolean; now: number }) {
  const pace = usagePace(meter, now);
  const urgent = pace !== undefined && pace.kind !== 'lasts';
  let fill = urgent ? 'bg-warning' : 'bg-secondary';
  if (stale) fill = 'bg-muted';
  const resetsIn =
    meter.resetsAt !== undefined && meter.resetsAt > now
      ? `Resets in ${formatDuration(meter.resetsAt - now)}`
      : undefined;
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 tabular-nums">
        <span className="flex min-w-0 items-baseline gap-1">
          <span className="truncate text-secondary">{meterLabel(meter)}</span>
          <span className="shrink-0 text-muted">·</span>
          <span className="shrink-0 text-primary">{usedLabel(meter.usedPercent)}</span>
        </span>
        <span className="flex min-w-0 items-baseline gap-1 text-muted">
          {resetsIn && meter.resetsAt !== undefined && (
            <Tooltip label={`Resets ${formatResetTime(meter.resetsAt, now)}`}>
              <span>{resetsIn}</span>
            </Tooltip>
          )}
          {resetsIn && pace && <span>·</span>}
          {pace && <span className={urgent ? 'text-secondary' : ''}>{paceLabel(pace)}</span>}
        </span>
      </div>
      <div
        role="meter"
        aria-label={meterLabel(meter)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(meter.usedPercent)}
        className="h-1 w-full overflow-hidden rounded-full bg-elevated"
      >
        <div
          className={`h-full rounded-full ${fill}`}
          style={{ width: `${String(meter.usedPercent)}%` }}
        />
      </div>
    </li>
  );
}

function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 px-1.5 pb-0.5 text-muted">{children}</div>
  );
}
