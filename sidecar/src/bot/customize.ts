import { isDeepStrictEqual } from 'node:util';
import {
  DROID_PROFILES,
  type BotDelegation,
  type BotHarnessOption,
  type BotLogin,
  type BotQuotaLine,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderReadiness,
  type ProviderStatus,
  type ReasoningEffort,
} from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { canonicalPath } from '../filesystemPaths.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import { harnessNames } from '../providers/providerKind.js';
import { bindingWindowOf, evaluateLoginQuota, labelForLogin, supportsEffort } from './botRouter.js';
import { harnessRoles, isLoginEnabled, sameLogin } from './botRoles.js';
import type { BotHomeHost } from './BotRuntime.js';
import { folderKind } from './childFolder.js';
import {
  BotMutationError,
  DROID_CORE_POOL,
  loginKey,
  type BotDelegationUpdate,
  type BotDroidPool,
  type BotHarnessView,
  type BotService,
} from './BotService.js';

// Customize (docs/internal/bot-architecture.md 5.5): what each harness offers
// Bot, read from its owners each time, and the check a delegation passes before
// it becomes the policy that launches, routing and admission read.

/** How long a login's usage may hold up Customize. One that takes longer shows what was last known. */
const QUOTA_READ_MS = 4_000;
/** How long an Alt login may take to list its models before a save is refused, within the app's wait for an answer. */
const ALT_READ_MS = 10_000;

interface Account {
  login: BotLogin;
  /** Why Bot cannot run on it now. One without is connected. */
  reason?: string;
  models: readonly ModelInfo[];
}

/** One harness and the accounts DROIDEX knows on it. */
interface Harness {
  provider: ProviderKind;
  models: readonly ModelInfo[];
  accounts: Account[];
}

const NOT_READY: Record<Exclude<ProviderReadiness, 'ready'>, string> = {
  missing: 'Not installed.',
  unauthenticated: 'Not signed in.',
  unsupported: 'This version is not supported.',
  error: 'It did not answer.',
};

async function readHarnesses(
  host: Pick<BotHomeHost, 'loginStatus' | 'canRunHome'>,
  catalog: readonly ProviderStatus[],
): Promise<Harness[]> {
  return Promise.all(
    catalog.map(async (status) => {
      const { provider, models } = status;
      const profiles = provider === 'droid' ? DROID_PROFILES : [];
      const alternates = await Promise.all(
        profiles.map(async (droidProfile) => {
          const login: BotLogin = { provider, droidProfile };
          return { login, status: await host.loginStatus(login) };
        }),
      );
      const known = [{ login: { provider } as BotLogin, status }, ...alternates].flatMap((item) =>
        item.status ? [{ login: item.login, status: item.status }] : [],
      );
      // Bot signs in apart from the user's own chats, so a ready harness may still refuse it.
      const usable =
        known.some((item) => item.status.readiness === 'ready') &&
        (await host.canRunHome(provider));
      const accounts = known.map(({ login, status: { readiness, models: offered, message } }) => {
        const account = { login, models: offered };
        if (readiness !== 'ready') return { ...account, reason: message ?? NOT_READY[readiness] };
        return usable ? account : { ...account, reason: cannotSignIn(harnessNames[provider]) };
      });
      return { provider, models, accounts };
    }),
  );
}

/** What the harnesses last reported. It holds no policy, so any delegation can be shown against it. */
export interface HarnessReading {
  harnesses: readonly Harness[];
  usage: readonly { login: BotLogin; row: HarnessLimitRow | undefined }[];
  readAt: number;
}

export async function readHarnessState(
  host: Parameters<typeof readHarnesses>[0],
  service: Pick<BotService, 'readQuota'>,
  catalog: readonly ProviderStatus[],
): Promise<HarnessReading> {
  const harnesses = await readHarnesses(host, catalog);
  const usage = await Promise.all(
    connectedLogins(harnesses).map(async (login) => ({
      login,
      row: await within(service.readQuota(login), QUOTA_READ_MS),
    })),
  );
  return { harnesses, usage, readAt: Date.now() };
}

function connectedLogins(harnesses: readonly Harness[]): BotLogin[] {
  return harnesses.flatMap(({ accounts }) =>
    accounts.filter(({ reason }) => !reason).map(({ login }) => login),
  );
}

/**
 * `reading`, with what was last known of each login whose usage it could not
 * read. One that is not connected keeps it too, for when it is back.
 */
export function withKnownUsage(
  reading: HarnessReading,
  last: HarnessReading | undefined,
): HarnessReading {
  const usage = reading.harnesses.flatMap(({ accounts }) =>
    accounts.map(({ login }) => {
      const row = usageOf(reading, login);
      const isRead = row && (row.windows.length > 0 || row.unavailable !== undefined);
      return { login, row: isRead ? row : ((last && usageOf(last, login)) ?? row) };
    }),
  );
  return { ...reading, usage };
}

function usageOf({ usage }: HarnessReading, login: BotLogin): HarnessLimitRow | undefined {
  return usage.find((entry) => sameLogin(entry.login, login))?.row;
}

/** Customize's harness options and quota lines, as `delegation` leaves them. */
export function harnessView(
  reading: HarnessReading,
  delegation: BotDelegationUpdate,
): BotHarnessView {
  const { harnesses, readAt } = reading;
  return {
    customize: harnesses.map(harnessOption),
    quota: connectedLogins(harnesses).flatMap((login) => {
      const row = usageOf(reading, login);
      const pools = login.provider === 'droid' ? (['standard', 'core'] as const) : [undefined];
      return pools.map((pool) => quotaLine(login, pool, row, delegation, readAt));
    }),
  };
}

function harnessOption({ provider, models, accounts }: Harness): BotHarnessOption {
  return {
    provider,
    logins: accounts.map(({ login, reason }) => ({
      login,
      label: labelForLogin(login, accounts.length > 1),
      connected: !reason,
      ...(reason && { reason }),
    })),
    roles: harnessRoles(provider),
    models: models.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      efforts: [...(model.supportedReasoningEfforts ?? [])],
      ...(model.defaultReasoningEffort && { defaultEffort: model.defaultReasoningEffort }),
    })),
  };
}

function quotaLine(
  login: BotLogin,
  pool: BotDroidPool | undefined,
  row: HarnessLimitRow | undefined,
  delegation: BotDelegationUpdate,
  readAt: number,
): BotQuotaLine {
  const reading = evaluateLoginQuota({
    row,
    pool: pool ?? 'standard',
    delegation,
    admittedAt: undefined,
    now: readAt,
  });
  const line = { login, ...(pool && { pool }), state: quotaState(reading) };
  if (line.state === 'unmetered') return line;
  const isStopped = !reading.eligible && line.state === 'at-line';
  const { usedPercent, resetsAt, observedAt } = isStopped
    ? reading
    : fullestWindow(row, pool, readAt);
  return {
    ...line,
    ...(usedPercent !== undefined && { usedPercent }),
    ...(resetsAt !== undefined && { resetsAt }),
    ...(observedAt !== undefined && { observedAt }),
  };
}

/** The limit closest to running out. One that has started over since says nothing of now. */
function fullestWindow(
  row: HarnessLimitRow | undefined,
  pool: BotDroidPool | undefined,
  now: number,
): Pick<BotQuotaLine, 'usedPercent' | 'resetsAt' | 'observedAt'> {
  const poolName = pool === 'core' ? DROID_CORE_POOL : STANDARD_POOL;
  const current = (row?.windows ?? [])
    .filter((window) => !pool || window.pool === null || window.pool === poolName)
    .map(({ used_pct: usedPercent, resets_at, observedAt }) => ({
      usedPercent,
      resetsAt: resets_at === null ? undefined : Date.parse(resets_at),
      observedAt,
    }))
    .filter(({ resetsAt }) => resetsAt === undefined || resetsAt > now);
  return bindingWindowOf(current) ?? {};
}

function quotaState(reading: ReturnType<typeof evaluateLoginQuota>): BotQuotaLine['state'] {
  if (reading.eligible) return reading.usage === 'unmetered' ? 'unmetered' : 'below';
  switch (reading.blockReason) {
    case 'unmetered':
      return 'unmetered';
    case 'at-line':
    case 'extra-usage-disabled':
      return 'at-line';
    default:
      return 'stale';
  }
}

/** What `work` resolves to, or undefined when it fails or takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, ms);
  });
  try {
    return await Promise.race([work, expired]);
  } catch (error) {
    console.error('Bot could not read a login’s usage', error);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function cannotSignIn(name: string): string {
  return `Bot cannot run on ${name} yet. Check its sign-in and version.`;
}

function invalid(message: string): BotMutationError {
  return new BotMutationError('invalid', message);
}

/**
 * The delegation as it may be saved, or the reason it may not. Only what the
 * user added is checked against the harnesses and the disk: an older choice
 * whose harness signed out must not block an unrelated edit, and taking a
 * grant away must not wait for a harness to answer.
 */
export async function checkDelegation(
  input: BotDelegationUpdate,
  current: Readonly<BotDelegation>,
  host: Pick<BotHomeHost, 'catalog' | 'loginStatus' | 'canRunHome' | 'readAltLogin'>,
): Promise<BotDelegationUpdate> {
  const { logins, pins, depthModels } = input;
  requireDistinct(
    logins.map(({ login }) => loginKey(login)),
    'List each account once.',
  );
  requireDistinct(
    pins.map(({ kind }) => kind),
    'Pin each kind of work once.',
  );
  requireDistinct(
    depthModels.map(({ login, depth }) => `${loginKey(login)}:${depth}`),
    'Choose one model per account and depth.',
  );
  const newPins = added(pins, current.pins);
  const choices: ModelChoice[] = [...newPins, ...added(depthModels, current.depthModels)];
  for (const { login } of newPins) {
    if (login && !isLoginEnabled(login, input))
      throw invalid(`Let Bot use ${labelForLogin(login, false)} before pinning work to it.`);
  }
  if (choices.some(({ modelId }) => modelId !== undefined)) {
    const harnesses = await readHarnesses(host, await host.catalog());
    const accounts = harnesses.flatMap((harness) => harness.accounts);
    await Promise.all(choices.map((choice) => requireOffered(accounts, choice, input, host)));
  }
  const workspaces = await Promise.all(
    input.workspaces.map(async (path) =>
      current.workspaces.includes(path) ? path : await workFolder(path),
    ),
  );
  return { ...input, workspaces: [...new Set(workspaces)] };
}

function added<T>(next: readonly T[], current: readonly T[]): T[] {
  return next.filter((item) => !current.some((saved) => isDeepStrictEqual(saved, item)));
}

function requireDistinct(keys: readonly string[], message: string): void {
  if (new Set(keys).size !== keys.length) throw invalid(message);
}

interface ModelChoice {
  login?: BotLogin;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
}

/**
 * Refuses a model unless an account this delegation may use offers it. An Alt
 * account answers with the list routing reads, and only when no other settles
 * it. Any other account that lists none yet proves nothing.
 */
async function requireOffered(
  accounts: readonly Account[],
  { login, modelId, reasoningEffort: effort }: ModelChoice,
  delegation: BotDelegationUpdate,
  host: Pick<BotHomeHost, 'readAltLogin'>,
): Promise<void> {
  if (!modelId) return;
  const matching = accounts.filter((item) =>
    login ? sameLogin(item.login, login) : !item.reason && isLoginEnabled(item.login, delegation),
  );
  const others = matching.filter((item) => !item.login.droidProfile);
  if (others.some(({ models }) => models.length === 0)) return;
  const offered = others.flatMap(({ models }) => models).filter(({ id }) => id === modelId);
  const fits = () => offered.some((model) => !effort || supportsEffort(model, effort));
  if (fits()) return;
  const alts = await Promise.all(
    matching.flatMap(({ login: alt }) =>
      alt.droidProfile ? [readAlt(host, alt.droidProfile)] : [],
    ),
  );
  offered.push(...alts.flatMap(({ models }) => models).filter(({ id }) => id === modelId));
  if (fits()) return;
  if (effort && offered.length > 0) throw invalid(`${modelId} does not offer ${effort} reasoning.`);
  throw invalid(
    alts.find(({ unread }) => unread)?.unread ??
      `${modelId} is not offered by an account Bot may use.`,
  );
}

async function readAlt(host: Pick<BotHomeHost, 'readAltLogin'>, droidProfile: DroidProfile) {
  const { models, message } = (await within(host.readAltLogin(droidProfile), ALT_READ_MS)) ?? {
    models: [],
    message: 'Droid is still starting on it. Try again in a moment.',
  };
  const label = labelForLogin({ provider: 'droid', droidProfile }, true);
  return { models, unread: message && `${label} is unavailable: ${message}` };
}

/** Children start in a granted folder by its exact path, so it is saved as the disk names it. */
async function workFolder(path: string): Promise<string> {
  const folder = canonicalPath(path);
  await folderKind(folder).catch((error: unknown) => {
    throw invalid(errMsg(error));
  });
  return folder;
}
