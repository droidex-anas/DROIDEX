import {
  PROVIDER_KINDS,
  type ProviderKind,
  type UsageExtra,
  type UsageMeter,
  type UsageWindow,
} from '@droidex/protocol';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { extraLabel, meterLabel, paceLabel } from '../../features/usage/usageCopy';
import { usagePace } from '../../features/usage/usagePace';
import { formatResetTime } from '../../lib/usageLimit';
import { ModelIcon } from '../ModelIcon';
import { cn } from '../ui/cn';
import { Meter, type MeterTone } from '../ui/Meter';

/* What `check_limits` answered, as the composer's usage meters: a block per
   harness or Droid login, a meter per window it reported. The figures are as
   of the call, so a window's pace is read at that moment. */

type Fields = Record<string, unknown>;

const HOUR_MS = 60 * 60_000;
const WINDOW_MS: Record<UsageWindow, number | undefined> = {
  five_hour: 5 * HOUR_MS,
  daily: undefined,
  weekly: 7 * 24 * HOUR_MS,
  monthly: undefined,
};

const isWindow = (value: unknown): value is UsageWindow =>
  typeof value === 'string' && Object.hasOwn(WINDOW_MS, value);

function fieldsOf(value: unknown): Fields {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
}

function epoch(value: unknown): number | undefined {
  const at = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? undefined : at;
}

// A window as the composer's meters read it. Droid's pools (Standard, Droid
// Core) and Claude's model limits (Opus) both name what the window covers.
function meterOf(entry: Fields, index: number, readAt: number): UsageMeter | undefined {
  if (typeof entry.used_pct !== 'number') return undefined;
  const window = isWindow(entry.window) ? entry.window : undefined;
  const resetsAt = epoch(entry.resets_at);
  return {
    id: String(index),
    usedPercent: entry.used_pct,
    updatedAt: readAt,
    ...(window && { window, durationMs: WINDOW_MS[window] }),
    ...(typeof entry.pool === 'string' && entry.pool && { model: entry.pool }),
    ...(resetsAt !== undefined && { resetsAt }),
  };
}

// Results saved before the tool listed every window carry only the summary
// fields for the 5-hour and weekly windows.
function windowsOf(row: Fields): Fields[] {
  if (Array.isArray(row.windows)) return row.windows.map(fieldsOf);
  return [
    { window: 'five_hour', used_pct: row.five_hour_used_pct, resets_at: row.five_hour_resets_at },
    { window: 'weekly', used_pct: row.weekly_used_pct, resets_at: row.weekly_resets_at },
  ];
}

const EXTRA_KINDS = new Set<unknown>(['limit_resets', 'extra_usage', 'extra_balance']);

function isExtra(value: unknown): value is UsageExtra {
  return EXTRA_KINDS.has(fieldsOf(value).kind);
}

// The sooner of two facts closes the line: when the window runs out at its
// pace, in the warning tone with its bar, or else when it resets.
function WindowMeter({
  meter,
  label,
  readAt,
}: {
  meter: UsageMeter;
  label: string;
  readAt: number;
}) {
  const now = Date.now();
  // A window that has reset since the call says nothing more about now.
  const current = meter.resetsAt === undefined || meter.resetsAt > now;
  const pace = current ? usagePace(meter, readAt) : undefined;
  const warning = pace !== undefined && pace.kind !== 'lasts';
  let tone: MeterTone = warning ? 'warning' : 'normal';
  if (!current) tone = 'stale';
  let trailing: string | undefined;
  if (pace?.kind === 'runs_out') trailing = paceLabel(pace);
  else if (!current) trailing = 'Has reset since';
  else if (meter.resetsAt !== undefined)
    trailing = `Resets ${formatResetTime(meter.resetsAt, now)}`;
  return (
    <Meter
      label={label}
      usedPercent={meter.usedPercent}
      tone={tone}
      trailing={trailing && <span className={cn(warning && 'text-warning')}>{trailing}</span>}
    />
  );
}

interface Harness {
  harness?: ProviderKind;
  name: string;
  login?: string;
  signedIn: boolean;
  meters: UsageMeter[];
  notes: string[];
}

function harnessOf(row: Fields, readAt: number): Harness {
  const harness = PROVIDER_KINDS.find((kind) => kind === row.harness);
  const name = harness
    ? PROVIDER_LABELS[harness]
    : (typeof row.harness === 'string' && row.harness) || 'Harness';
  const signedIn = row.signed_in !== false;
  const extra = isExtra(row.extra) ? extraLabel(row.extra) : undefined;
  return {
    harness,
    name,
    // Droid names each login it reads; the other harnesses have one account.
    ...(Boolean(row.profile) && typeof row.label === 'string' && { login: row.label }),
    signedIn,
    meters: signedIn
      ? windowsOf(row).flatMap((entry, index) => {
          const meter = meterOf(entry, index, readAt);
          return meter ? [meter] : [];
        })
      : [],
    notes: [typeof row.note === 'string' ? row.note : undefined, extra].filter(
      (note): note is string => Boolean(note),
    ),
  };
}

// Droid's windows all belong to a pool (Standard, Droid Core), so each pool
// is said once over its windows. Claude's Opus window, among plain ones,
// keeps its name on the meter.
function poolsOf(meters: UsageMeter[]): [string | undefined, UsageMeter[]][] {
  if (!meters.every((meter) => meter.model)) return [[undefined, meters]];
  const pools = new Map<string | undefined, UsageMeter[]>();
  for (const meter of meters) pools.set(meter.model, [...(pools.get(meter.model) ?? []), meter]);
  return [...pools];
}

function HarnessUsage({ usage, readAt }: { usage: Harness; readAt: number }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h4 className="flex min-w-0 items-center gap-2 text-body-strong text-primary">
        {usage.harness && <ModelIcon provider={PROVIDER_MARKS[usage.harness]} size={14} />}
        <span className="truncate">{usage.name}</span>
        {usage.login && <span className="shrink-0 font-normal text-muted">{usage.login}</span>}
      </h4>
      {poolsOf(usage.meters).map(([pool, meters], index) => (
        <div key={pool ?? ''} className="flex min-w-0 flex-col gap-2">
          {pool && <h5 className={cn('text-caption text-muted', index > 0 && 'pt-1')}>{pool}</h5>}
          <ul className="flex min-w-0 flex-col gap-2.5">
            {meters.map((meter) => (
              <WindowMeter
                key={meter.id}
                meter={meter}
                label={pool ? meterLabel({ ...meter, model: undefined }) : meterLabel(meter)}
                readAt={readAt}
              />
            ))}
          </ul>
        </div>
      ))}
      {usage.notes.length > 0 && <p className="text-caption text-muted">{usage.notes.join(' ')}</p>}
    </section>
  );
}

const names = new Intl.ListFormat('en', { type: 'conjunction' });

// The harnesses with no meters to show, said together in one closing line.
function quietLine(quiet: Harness[]): string {
  const named = (list: Harness[]) =>
    names.format(list.map((usage) => [usage.name, usage.login].filter(Boolean).join(' ')));
  const unlimited = quiet.filter((usage) => usage.signedIn);
  const signedOut = quiet.filter((usage) => !usage.signedIn);
  return [
    unlimited.length > 0 && `No limits reported for ${named(unlimited)}`,
    signedOut.length > 0 &&
      `${named(signedOut)} ${signedOut.length === 1 ? 'is' : 'are'} not signed in`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function UsageCard({ result, readAt }: { result: Fields; readAt: number }) {
  const rows = Array.isArray(result.harnesses)
    ? result.harnesses.map((row) => harnessOf(fieldsOf(row), readAt))
    : [];
  if (rows.length === 0) return <p className="text-muted">No harness reported its usage.</p>;
  const quiet = rows.filter((usage) => usage.meters.length === 0);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {rows.map(
        (usage, index) =>
          usage.meters.length > 0 && (
            <HarnessUsage key={String(index)} usage={usage} readAt={readAt} />
          ),
      )}
      {quiet.length > 0 && <p className="text-caption text-muted">{quietLine(quiet)}</p>}
    </div>
  );
}
