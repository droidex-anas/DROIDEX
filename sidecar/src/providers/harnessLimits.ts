import {
  HARNESSES,
  PROVIDER_KINDS,
  type DroidProfile,
  type ProviderKind,
  type SessionSummary,
  type ModelSwitch,
} from '@droidex/protocol';
import { droidProfileLabel, enabledDroidProfiles } from '../droidProfiles.js';
import type { AccountUsage } from './accountUsage.js';
import { ExpiredDroidLoginError, type DroidLogin } from './droid/droidLogin.js';
import { readFactoryAccount, STANDARD_POOL, type AfterStandard } from './droid/factoryUsage.js';
import { harnessNames } from './harnessNames.js';
import type { ReportedMeter, UsageReading } from './session.js';

const afterStandard: Record<AfterStandard, string> = {
  droid_core: 'Droid moves to a Droid Core model until Standard resets.',
  extra_usage: 'When Standard runs out, Droid spends the extra usage balance.',
  refused: 'When Standard runs out, work is refused until Standard resets.',
};

type Profile = 'main' | DroidProfile;
type LimitMeter = ReportedMeter & { updatedAt?: number };
type LimitReading = Omit<UsageReading, 'meters'> & { meters: LimitMeter[] };

export interface HarnessLimitsReadOptions {
  immediate?: boolean;
  profile?: Profile;
}

export type HarnessLimitRow = Awaited<ReturnType<HarnessLimits['read']>>['harnesses'][number];

function usageState(five?: number, longer?: number) {
  if (five === undefined && longer === undefined) return 'unknown';
  if ((five ?? 0) >= 100 || (longer ?? 0) >= 100) return 'over';
  if ((five ?? 0) > 80 || (longer ?? 0) >= 90) return 'near';
  return 'room';
}

const isoTime = (ms?: number) => (ms ? new Date(ms).toISOString() : null);

function meterObservedAt(meter: LimitMeter): number | undefined {
  const { updatedAt } = meter;
  return typeof updatedAt === 'number' && Number.isSafeInteger(updatedAt) && updatedAt >= 0
    ? updatedAt
    : undefined;
}

// A row's observation time is its oldest meter so partial updates cannot mask a
// stale window as fresh.
function readingObservedAt(meters: readonly LimitMeter[]): number | undefined {
  if (meters.length === 0) return undefined;
  let oldest = Number.POSITIVE_INFINITY;
  for (const meter of meters) {
    const at = meterObservedAt(meter);
    if (at === undefined) return undefined;
    if (at < oldest) oldest = at;
  }
  return oldest;
}

function readingMetadata(reading?: LimitReading) {
  const observedAt = readingObservedAt(reading?.meters ?? []);
  return {
    ...(observedAt !== undefined ? { observedAt } : {}),
    ...(reading?.afterStandard ? { afterStandard: reading.afterStandard } : {}),
  };
}

// The summary fields read the general pool (Droid's Standard); `windows` lists
// every window, Droid Core's and model-specific ones included.
function windows(harness: ProviderKind, reading?: LimitReading) {
  const meters = reading?.meters ?? [];
  const general = meters.filter((meter) => !meter.model);
  const five = general.find((meter) => meter.window === 'five_hour');
  const week = general.find((meter) => meter.window === 'weekly');
  // A plan counted by the month, or by a window its harness does not name, is no less used up.
  const longer = general.filter((meter) => meter !== five).map((meter) => meter.usedPercent);
  const state = usageState(five?.usedPercent, longer.length ? Math.max(...longer) : undefined);
  return {
    usage: state === 'unknown' ? 'unknown' : 'known',
    state,
    five_hour_used_pct: five?.usedPercent ?? null,
    five_hour_resets_at: isoTime(five?.resetsAt),
    weekly_used_pct: week?.usedPercent ?? null,
    weekly_resets_at: isoTime(week?.resetsAt),
    windows: meters.map((meter) => meterWindow(harness, meter)),
    extra: reading?.extra ?? null,
    ...readingMetadata(reading),
  };
}

function meterWindow(harness: ProviderKind, meter: LimitMeter) {
  const observedAt = meterObservedAt(meter);
  return {
    pool:
      meter.model ??
      (harness === 'droid' && meter.id.startsWith('standard_') ? STANDARD_POOL : null),
    window: meter.window ?? null,
    ...(meter.durationMs !== undefined ? { durationMs: meter.durationMs } : {}),
    used_pct: meter.usedPercent,
    resets_at: isoTime(meter.resetsAt),
    ...(observedAt !== undefined ? { observedAt } : {}),
  };
}

export class HarnessLimits {
  private readonly moves = new Map<ProviderKind | Profile, string>();
  private readonly logins = new Map<
    Profile,
    { at: number; value: LimitReading | undefined; inFlight?: Promise<LimitReading | undefined> }
  >();

  constructor(
    private readonly accounts: Pick<AccountUsage, 'limits'> &
      Partial<Pick<AccountUsage, 'refresh'>>,
    private readonly ready: (provider: ProviderKind) => boolean,
    private readonly hasFactoryKey: () => boolean,
    private readonly readLogin: (profile?: DroidProfile) => Promise<DroidLogin>,
  ) {}

  modelChanged(session: SessionSummary, change: ModelSwitch): void {
    const key = session.provider === 'droid' ? (session.droidProfile ?? 'main') : session.provider;
    if (change.cause)
      this.moves.set(key, `${harnessNames[session.provider]} moved to ${change.to}.`);
    else this.moves.delete(key);
  }

  async read(harness?: ProviderKind, options?: HarnessLimitsReadOptions) {
    const immediate = options?.immediate ?? false;
    const selected = harness ? [harness] : PROVIDER_KINDS;
    const rows = selected.flatMap((provider) => {
      if (provider !== 'droid') return [this.row(provider, null, immediate)];
      const available: Profile[] = ['main', ...enabledDroidProfiles()];
      const profiles = options?.profile
        ? available.filter((profile) => profile === options.profile)
        : available;
      return profiles.map((profile) => this.row(provider, profile, immediate));
    });
    return { harnesses: await Promise.all(rows) };
  }

  private async readAccount(
    harness: ProviderKind,
    profile: Profile | null,
    immediate: boolean,
  ): Promise<{ signedIn: boolean; reading?: LimitReading }> {
    if (profile === 'main' && this.hasFactoryKey()) {
      return { signedIn: true, reading: await this.readUsage('droid', immediate) };
    }
    if (profile) {
      const reading = await this.login(profile, immediate);
      return { signedIn: reading !== undefined, reading };
    }
    const signedIn = this.ready(harness);
    if (!signedIn || !HARNESSES[harness].usage.planLimits) return { signedIn };
    return { signedIn: true, reading: await this.readUsage(harness, immediate) };
  }

  private async readUsage(
    provider: ProviderKind,
    immediate: boolean,
  ): Promise<LimitReading | undefined> {
    if (immediate) await this.accounts.refresh?.(provider, { panelOpen: true, immediate: true });
    return this.accounts.limits(provider);
  }

  private rowLabel(harness: ProviderKind, profile: Profile | null): string {
    if (profile === null) return harnessNames[harness];
    return profile === 'main' ? 'Main' : droidProfileLabel(profile);
  }

  private async row(harness: ProviderKind, profile: Profile | null, immediate: boolean) {
    const label = this.rowLabel(harness, profile);
    const { signedIn, reading } = await this.readAccount(harness, profile, immediate);
    const unavailable =
      reading?.unavailable ??
      (signedIn && !HARNESSES[harness].usage.planLimits ? 'no_plan_limits' : undefined);
    const note = [
      this.moves.get(profile ?? harness),
      reading?.afterStandard && afterStandard[reading.afterStandard],
    ];
    return {
      harness,
      profile,
      label,
      signed_in: signedIn,
      ...windows(harness, reading),
      ...(unavailable ? { unavailable } : {}),
      note: note.filter(Boolean).join(' ') || null,
    };
  }

  // Only CLI logins lack an account in the panel's cache. Share an in-flight
  // read across concurrent callers, and cache settled reads for a minute unless
  // an immediate refresh is requested.
  private login(profile: Profile, immediate: boolean): Promise<LimitReading | undefined> {
    const cached = this.logins.get(profile);
    if (cached?.inFlight) return cached.inFlight;
    const at = Date.now();
    if (!immediate && cached && at - cached.at < 60_000) return Promise.resolve(cached.value);
    const entry: {
      at: number;
      value: LimitReading | undefined;
      inFlight?: Promise<LimitReading | undefined>;
    } = { at, value: cached?.value };
    const read = this.readLoginLimits(profile).then((value) => {
      entry.at = Date.now();
      entry.value = value;
      entry.inFlight = undefined;
      return value;
    });
    entry.inFlight = read;
    this.logins.set(profile, entry);
    return read;
  }

  private async readLoginLimits(profile: Profile): Promise<LimitReading | undefined> {
    let login;
    try {
      login = await this.readLogin(profile === 'main' ? undefined : profile);
    } catch (error) {
      // One account's failure must not hide the others, and a login that Droid
      // could not renew now, as when offline, is not signed out.
      return error instanceof ExpiredDroidLoginError ? { meters: [] } : undefined;
    }
    try {
      const reading = await readFactoryAccount(login, AbortSignal.timeout(15_000));
      const observedAt = Date.now();
      return {
        ...reading,
        meters: reading.meters.map((meter) => ({ ...meter, updatedAt: observedAt })),
      };
    } catch {
      // Usage can be unavailable even with a valid login.
      return { meters: [] };
    }
  }
}
