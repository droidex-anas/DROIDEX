import {
  PROVIDER_KINDS,
  type DroidProfile,
  type ProviderKind,
  type SessionSummary,
  type ModelSwitch,
} from '@droidex/protocol';
import { droidHome, droidProfileLabel, enabledDroidProfiles } from '../droidProfiles.js';
import type { AccountUsage } from './accountUsage.js';
import { readDroidLogin } from './droid/droidLogin.js';
import { readFactoryAccount, STANDARD_POOL, type AfterStandard } from './droid/factoryUsage.js';
import { harnessNames } from './providerKind.js';
import type { UsageReading } from './session.js';

const afterStandard: Record<AfterStandard, string> = {
  droid_core: 'Droid moves to a Droid Core model until Standard resets.',
  extra_usage: 'When Standard runs out, Droid spends the extra usage balance.',
  refused: 'When Standard runs out, work is refused until Standard resets.',
};

type Profile = 'main' | DroidProfile;

function usageState(five?: number, week?: number) {
  if (five === undefined && week === undefined) return 'unknown';
  if ((five ?? 0) >= 100 || (week ?? 0) >= 100) return 'over';
  if ((five ?? 0) > 80 || (week ?? 0) >= 90) return 'near';
  return 'room';
}

const isoTime = (ms?: number) => (ms ? new Date(ms).toISOString() : null);

// The summary fields read the general pool (Droid's Standard); `windows` lists
// every window, Droid Core's and model-specific ones included.
function windows(harness: ProviderKind, reading?: UsageReading) {
  const meters = reading?.meters ?? [];
  const general = meters.filter((meter) => !meter.model);
  const five = general.find((meter) => meter.window === 'five_hour');
  const week = general.find((meter) => meter.window === 'weekly');
  const state = usageState(five?.usedPercent, week?.usedPercent);
  return {
    usage: state === 'unknown' ? 'unknown' : 'known',
    state,
    five_hour_used_pct: five?.usedPercent ?? null,
    five_hour_resets_at: isoTime(five?.resetsAt),
    weekly_used_pct: week?.usedPercent ?? null,
    weekly_resets_at: isoTime(week?.resetsAt),
    windows: meters.map((meter) => meterWindow(harness, meter)),
    extra: reading?.extra ?? null,
  };
}

function meterWindow(harness: ProviderKind, meter: UsageReading['meters'][number]) {
  return {
    pool: meter.model ?? (harness === 'droid' ? STANDARD_POOL : null),
    window: meter.window ?? null,
    used_pct: meter.usedPercent,
    resets_at: isoTime(meter.resetsAt),
  };
}

export class HarnessLimits {
  private readonly moves = new Map<ProviderKind | Profile, string>();
  private readonly logins = new Map<
    Profile,
    { at: number; read: Promise<UsageReading | undefined> }
  >();

  constructor(
    private readonly accounts: Pick<AccountUsage, 'limits'>,
    private readonly ready: (provider: ProviderKind) => boolean,
    private readonly hasFactoryKey: () => boolean,
  ) {}

  modelChanged(session: SessionSummary, change: ModelSwitch): void {
    const key = session.provider === 'droid' ? (session.droidProfile ?? 'main') : session.provider;
    if (change.cause)
      this.moves.set(key, `${harnessNames[session.provider]} moved to ${change.to}.`);
    else this.moves.delete(key);
  }

  async read(harness?: ProviderKind) {
    const selected = harness ? [harness] : PROVIDER_KINDS;
    const rows = selected.flatMap((provider) => {
      if (provider !== 'droid') return [this.row(provider, null)];
      const profiles: Profile[] = ['main', ...enabledDroidProfiles()];
      return profiles.map((profile) => this.row(provider, profile));
    });
    return { harnesses: await Promise.all(rows) };
  }

  private async row(harness: ProviderKind, profile: Profile | null) {
    let signedIn = this.ready(harness);
    let reading: UsageReading | undefined;
    let label = harnessNames[harness];
    if (profile) label = profile === 'main' ? 'Main' : droidProfileLabel(profile);
    if (profile === 'main' && this.hasFactoryKey()) {
      signedIn = true;
      reading = await this.accounts.limits('droid');
    } else if (profile) {
      reading = await this.login(profile);
      signedIn = reading !== undefined;
    } else if (signedIn && (harness === 'claude' || harness === 'codex')) {
      reading = await this.accounts.limits(harness);
    }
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
      note: note.filter(Boolean).join(' ') || null,
    };
  }

  // Only CLI logins lack an account in the panel's cache. Share even an
  // in-flight or failed read across all sessions for the minute.
  private login(profile: Profile) {
    const cached = this.logins.get(profile);
    const at = Date.now();
    if (cached && at - cached.at < 60_000) return cached.read;
    const read = this.readLogin(profile);
    this.logins.set(profile, { at, read });
    return read;
  }

  private async readLogin(profile: Profile) {
    let login;
    try {
      login = await readDroidLogin(droidHome(profile === 'main' ? undefined : profile));
    } catch {
      // An expired or unreadable login must not hide any other account.
      return undefined;
    }
    try {
      return await readFactoryAccount(login, AbortSignal.timeout(15_000));
    } catch {
      // Usage can be unavailable even with a valid login.
      return { meters: [] };
    }
  }
}
