// The agents and accounts the bot can use, read from what its backend last saw
// of them. The welcome and Customize ask the same questions of it.

import {
  BOT_HARNESSES,
  BOT_HOME_HARNESSES,
  type BotDelegation,
  type BotHarnessOption,
  type BotHomeSettings,
  type BotLogin,
  type BotQuotaLine,
  type BotSnapshot,
  type ProviderKind,
  type ReasoningEffort,
  type BotHomeHarness,
} from '@droidex/protocol';
import { PROVIDER_LABELS } from '../../features/providers/providerIdentity';

type Harnesses = BotSnapshot['customize'];
type Logins = BotDelegation['logins'];
export type BotModel = BotHarnessOption['models'][number];

export const loginKey = ({ provider, droidProfile }: BotLogin) =>
  droidProfile ? `${provider}:${droidProfile}` : provider;

const sameLogin = (a: BotLogin, b: BotLogin) => loginKey(a) === loginKey(b);

export function harnessOf(harnesses: Harnesses, provider: ProviderKind) {
  return harnesses.find((harness) => harness.provider === provider);
}

/** An account by its own name, like "Droid Alt", where its agent has several. */
export function accountName(harnesses: Harnesses, login: BotLogin): string {
  const accounts = harnessOf(harnesses, login.provider)?.logins;
  const account = accounts?.find((one) => sameLogin(one.login, login));
  return account?.label ?? PROVIDER_LABELS[login.provider];
}

/** Whether you set a kind of work aside for this account. */
export const isFor = (pin: BotDelegation['pins'][number], login: BotLogin) =>
  pin.login !== undefined && sameLogin(pin.login, login);

/** An account with no entry is on. */
export function isOn(logins: Logins, login: BotLogin): boolean {
  return logins.find((entry) => sameLogin(entry.login, login))?.enabled ?? true;
}

export function allow(logins: Logins, which: BotLogin[], enabled: boolean): Logins {
  return [
    ...logins.filter(({ login }) => !which.some((one) => sameLogin(one, login))),
    ...which.map((login) => ({ login, enabled })),
  ];
}

/** An agent's accounts that are signed in. */
export function signedIn(harnesses: Harnesses, provider: ProviderKind): BotLogin[] {
  const accounts = harnessOf(harnesses, provider)?.logins ?? [];
  return accounts.filter(({ connected }) => connected).map(({ login }) => login);
}

/** The ones of them you let the bot use. */
export function usable(harnesses: Harnesses, logins: Logins, provider: ProviderKind): BotLogin[] {
  return signedIn(harnesses, provider).filter((login) => isOn(logins, login));
}

/** Everyone signed in and switched on. */
export function onTheTeam(harnesses: Harnesses, logins: Logins): ProviderKind[] {
  return BOT_HARNESSES.filter((agent) => usable(harnesses, logins, agent).length > 0);
}

/** Why the bot cannot think with this agent, or null when it can. */
export function whyNotThinking(
  harnesses: Harnesses,
  logins: Logins,
  agent: BotHomeHarness,
): string | null {
  const harness = harnessOf(harnesses, agent);
  if (!harness || signedIn(harnesses, agent).length === 0)
    return harness?.logins.at(0)?.reason ?? 'Not set up';
  const role = harness.roles.find((one) => one.role === 'home');
  if (role?.available === false) return role.reason ?? 'It cannot run the bot';
  return usable(harnesses, logins, agent).length > 0 ? null : 'Not on the team';
}

/** The first agent that can do the bot's thinking, on an account that is on. */
export function firstToThink(harnesses: Harnesses, logins: Logins): BotLogin | undefined {
  const agent = BOT_HOME_HARNESSES.find((one) => whyNotThinking(harnesses, logins, one) === null);
  return agent && usable(harnesses, logins, agent).at(0);
}

/** What the bot runs on, with what else that agent offers. */
export interface Home {
  login: BotLogin;
  models: BotModel[];
  /** Undefined for one its agent no longer lists. */
  model: BotModel | undefined;
  /** The levels to choose between; empty when the model offers no choice. */
  efforts: ReasoningEffort[];
  effort: ReasoningEffort | undefined;
}

/** What to run it on; without a model, on its agent's usual one. */
export type HomeSettings = Omit<BotHomeSettings, 'modelId'> & { modelId?: string };

export function homeOf(harnesses: Harnesses, settings: HomeSettings): Home {
  const { login, modelId, reasoningEffort } = settings;
  const models = harnessOf(harnesses, login.provider)?.models ?? [];
  const model = models.find(({ id }) => id === modelId);
  const efforts = model && model.efforts.length > 1 ? model.efforts : [];
  return { login, models, model, efforts, effort: reasoningEffort ?? model?.defaultEffort };
}

/**
 * The bot's own account once it is at the share of it you allow. The bot still
 * answers you then, but does nothing by itself, like hearing from its agents.
 */
export function shareReached({
  home,
  quota,
}: Pick<BotSnapshot, 'home' | 'quota'>): BotQuotaLine | undefined {
  const own = home.settings && loginKey(home.settings.login);
  return quota.find(
    ({ login, pool, state }) =>
      state === 'at-line' &&
      loginKey(login) === own &&
      // Only Bot knows which of Droid's counts its model is in, so there its waiting tells.
      (pool === undefined || home.waiting?.what === 'updates'),
  );
}

/** What is used of one account's plan. */
export interface AccountUsage {
  id: string;
  provider: ProviderKind;
  label: string;
  /** Droid counts its Core models apart from the rest; everyone else has one count. */
  pools: BotQuotaLine[];
}

type QuotaWindow = NonNullable<BotQuotaLine['windows']>[number];

/**
 * A plan's limits that still count, and the two worth drawing: the fullest of
 * its longer ones, and its 5-hour one where the plan has both.
 */
export function planLimits(plan: BotQuotaLine): {
  current: QuotaWindow[];
  main: QuotaWindow | BotQuotaLine;
  fiveHour?: QuotaWindow;
} {
  // A saved reading can hold a limit that has started over since.
  const current = (plan.windows ?? []).filter(({ resetsAt = Infinity }) => resetsAt > Date.now());
  const fullestFirst = current.toSorted((a, b) => b.usedPercent - a.usedPercent);
  const main = fullestFirst.find(({ window }) => window !== 'five_hour');
  const fiveHour = fullestFirst.find(({ window }) => window === 'five_hour');
  return main ? { current, main, fiveHour } : { current, main: fiveHour ?? plan };
}

export function accountUsage({
  quota,
  customize,
}: Pick<BotSnapshot, 'quota' | 'customize'>): AccountUsage[] {
  const accounts = new Map<string, AccountUsage>();
  for (const pool of quota) {
    const id = loginKey(pool.login);
    const known = accounts.get(id);
    if (known) known.pools.push(pool);
    else
      accounts.set(id, {
        id,
        provider: pool.login.provider,
        label: accountName(customize, pool.login),
        pools: [pool],
      });
  }
  return BOT_HARNESSES.flatMap((agent) =>
    [...accounts.values()].filter(({ provider }) => provider === agent),
  );
}

/** `usage`, where a plan not read yet keeps its last reading until that window starts over. */
export function withLastReading(
  usage: AccountUsage[],
  earlier: readonly AccountUsage[],
  now = Date.now(),
): AccountUsage[] {
  return usage.map((account) => {
    const known = earlier.find(({ id }) => id === account.id)?.pools ?? [];
    const pools = account.pools.map((pool, index) => {
      const last = known.at(index);
      const isUnread = pool.state === 'stale' && pool.usedPercent === undefined;
      return isUnread && last?.usedPercent !== undefined && (last.resetsAt ?? Infinity) > now
        ? last
        : pool;
    });
    return { ...account, pools };
  });
}
