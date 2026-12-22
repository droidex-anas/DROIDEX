import { realpath } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  DROID_PROFILES,
  type BotDelegation,
  type BotHarnessOption,
  type BotLogin,
  type BotQuotaLine,
  type ModelInfo,
  type ProviderKind,
  type ReasoningEffort,
} from '@droidex/protocol';
import { repositoryRoot } from '../gitWorktrees.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { harnessNames } from '../providers/providerKind.js';
import {
  botHarnessRoles,
  evaluateLoginQuota,
  labelForLogin,
  sameLogin,
  supportsEffort,
} from './botRouter.js';
import type { BotHomeHost } from './BotRuntime.js';
import {
  BotMutationError,
  loginKey,
  type BotDelegationUpdate,
  type BotDroidPool,
  type BotHarnessView,
  type BotService,
} from './BotService.js';
import { childRole, runsChildRole } from './childLaunch.js';

// Customize (docs/internal/bot-architecture.md 5.5): what each harness offers
// Bot, read from its owners each time, and the check a delegation passes before
// it becomes the policy that launches, routing and admission read.

/** How long a login's usage may hold up Customize. One that takes longer shows as stale. */
const QUOTA_READ_MS = 4_000;

interface Account {
  login: BotLogin;
  connected: boolean;
  models: readonly ModelInfo[];
}

/** One harness and the accounts DROIDEX knows on it. */
export interface Harness {
  provider: ProviderKind;
  models: readonly ModelInfo[];
  accounts: Account[];
}

export async function readHarnesses(
  host: Pick<BotHomeHost, 'catalog' | 'loginStatus' | 'canRunHome'>,
): Promise<Harness[]> {
  const catalog = await host.catalog();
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
      const accounts = known.map((item) => ({
        login: item.login,
        connected: usable && item.status.readiness === 'ready',
        models: item.status.models,
      }));
      return { provider, models, accounts };
    }),
  );
}

/** Customize's harness options and quota lines, as `delegation` leaves them. */
export async function readCustomize(
  service: Pick<BotService, 'readQuota'>,
  harnesses: readonly Harness[],
  delegation: BotDelegationUpdate,
): Promise<BotHarnessView> {
  const connected = harnesses.flatMap(({ accounts }) => accounts.filter((item) => item.connected));
  const quota = await Promise.all(
    connected.map(async ({ login }) => {
      const row = await within(service.readQuota(login), QUOTA_READ_MS);
      const pools = login.provider === 'droid' ? (['standard', 'core'] as const) : [undefined];
      return pools.map((pool) => quotaLine(login, pool, row, delegation));
    }),
  );
  return {
    customize: harnesses.map((harness) => harnessOption(harness, delegation)),
    quota: quota.flat(),
  };
}

function harnessOption(
  { provider, models, accounts }: Harness,
  delegation: BotDelegationUpdate,
): BotHarnessOption {
  return {
    provider,
    logins: accounts.map(({ login, connected }) => ({
      login,
      label: labelForLogin(login, accounts.length > 1),
      connected,
    })),
    roles: botHarnessRoles(provider, delegation).map((option) =>
      option.role === 'home' || !option.proven || runsChildRole(provider, option.role)
        ? option
        : { ...option, proven: false, reason: cannotRun(provider, option.role) },
    ),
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
): BotQuotaLine {
  const reading = evaluateLoginQuota({
    row,
    pool: pool ?? 'standard',
    delegation,
    lastAdmittedAt: undefined,
    now: Date.now(),
  });
  const line = { login, ...(pool && { pool }), state: quotaState(reading) };
  if (reading.eligible && reading.usage === 'unmetered') return line;
  const { usedPercent, resetsAt, observedAt } = reading;
  return {
    ...line,
    ...(usedPercent !== undefined && { usedPercent }),
    ...(resetsAt !== undefined && { resetsAt }),
    ...(observedAt !== undefined && { observedAt }),
  };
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

function cannotRun(provider: ProviderKind, role: string): string {
  return `${harnessNames[provider]} cannot run a Bot ${role} yet.`;
}

function invalid(message: string): BotMutationError {
  return new BotMutationError('invalid', message);
}

/**
 * The delegation as it may be saved, or the reason it may not. Only what the
 * user changed is checked against the harnesses and the disk: an older choice
 * whose harness signed out must not block an unrelated edit.
 */
export async function checkDelegation(
  input: BotDelegationUpdate,
  current: Readonly<BotDelegation>,
  harnesses: readonly Harness[],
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
  const accounts = harnesses.flatMap((harness) => harness.accounts);
  for (const pin of pins) {
    if (current.pins.some((item) => isDeepStrictEqual(item, pin))) continue;
    const { kind, login, modelId, reasoningEffort } = pin;
    if (login && !runsChildRole(login.provider, childRole(kind)))
      throw invalid(cannotRun(login.provider, childRole(kind)));
    if (modelId) requireOffered(accounts, login, modelId, reasoningEffort);
  }
  for (const row of depthModels) {
    if (current.depthModels.some((item) => isDeepStrictEqual(item, row))) continue;
    requireOffered(accounts, row.login, row.modelId);
  }
  const workspaces = await Promise.all(
    input.workspaces.map(async (path) =>
      current.workspaces.includes(path) ? path : await canonicalCheckout(path),
    ),
  );
  return { ...input, workspaces: [...new Set(workspaces)] };
}

function requireDistinct(keys: readonly string[], message: string): void {
  if (new Set(keys).size !== keys.length) throw invalid(message);
}

/** Refuses a model no matching account offers. An account that lists none yet proves nothing. */
function requireOffered(
  accounts: readonly Account[],
  login: BotLogin | undefined,
  modelId: string,
  effort?: ReasoningEffort,
): void {
  const matching = accounts.filter((item) =>
    login ? sameLogin(item.login, login) : item.connected,
  );
  if (matching.length === 0 || matching.some(({ models }) => models.length === 0)) return;
  const offered = matching.flatMap(({ models }) => models).filter(({ id }) => id === modelId);
  if (offered.length === 0) throw invalid(`${modelId} is not offered by that account.`);
  if (effort && !offered.some((model) => supportsEffort(model, effort)))
    throw invalid(`${modelId} does not offer ${effort} reasoning.`);
}

/** Children start from a granted checkout by its exact path, so it is saved as Git names it. */
async function canonicalCheckout(path: string): Promise<string> {
  const root = await realpath(path).catch(() => undefined);
  if (!root || (await repositoryRoot(root)) !== root)
    throw invalid(`${path} is not the root of a Git checkout.`);
  return root;
}
