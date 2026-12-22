import {
  BOT_TOOL_ROLES,
  PROVIDER_KINDS,
  type BotChildKind,
  type BotDelegation,
  type BotDepth,
  type BotHarnessOption,
  type BotHomeSettings,
  type BotLogin,
  type BotToolRole,
  type DroidProfile,
  type ModelInfo,
  type ProviderKind,
  type ProviderReadiness,
  type ReasoningEffort,
} from '@droidex/protocol';
import { droidProfileLabel } from '../droidProfiles.js';
import { STANDARD_POOL } from '../providers/droid/factoryUsage.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import { harnessNames } from '../providers/providerKind.js';
import {
  DROID_CORE_POOL,
  SAMPLE_MAX_AGE_MS,
  admissionSampleFromLimitRow,
  checkAdmission,
  loginKey,
  type BotAdmissionOutcome,
  type BotAdmissionSample,
  type BotDroidPool,
  type BotService,
} from './BotService.js';
import type { BotRecord } from './botStore.js';
import { childRole } from './childScope.js';

const MAX_CANDIDATES = 5;

const HOME_DEFAULT_PROVIDER_ORDER: readonly ProviderKind[] = [
  'codex',
  'claude',
  'droid',
  'opencode',
  'devin',
];

const CONCRETE_EFFORT_ORDER: readonly ReasoningEffort[] = [
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
];

const MAX_EFFORT_INDEX = CONCRETE_EFFORT_ORDER.indexOf('max');

// Factory's SDK (`LLMModelTier.Overage`) and usage API label Droid Core models with these tiers.
const DROID_CORE_COST_TIERS = new Set(['overage', 'droid_core', 'droid core']);

interface BotRoleCapability {
  readonly proven: boolean;
  readonly scope: string;
  readonly reason?: string;
  readonly requiresGrant?: 'claudeShell';
}

type BotAdapterCapabilityMatrix = Readonly<
  Record<ProviderKind, Readonly<Record<BotToolRole, BotRoleCapability>>>
>;

function unprovenAdapter(name: string): Readonly<Record<BotToolRole, BotRoleCapability>> {
  return {
    home: {
      proven: false,
      scope: 'Unavailable',
      reason: `${name} Home containment is not proven yet.`,
    },
    reader: {
      proven: false,
      scope: 'Unavailable',
      reason: `${name} reader containment is not proven yet.`,
    },
    writer: {
      proven: false,
      scope: 'Unavailable',
      reason: `${name} writer containment is not proven yet.`,
    },
  };
}

/**
 * Per-harness, per-role containment matrix (docs/internal/bot-architecture.md 4.3).
 * Claude Code and Codex contain every role; Droid contains Home and readers
 * (providers/droid/droidBotContainment.ts) but has no sandbox for a writer.
 * OpenCode and Devin stay gated until their adapter containment checks pass.
 */
const BOT_ADAPTER_CAPABILITIES: BotAdapterCapabilityMatrix = {
  claude: {
    home: { proven: true, scope: 'Read/Glob/Grep, strict MCP (droidex-bot home)' },
    reader: { proven: true, scope: 'Read/Glob/Grep, strict MCP (droidex-bot reader)' },
    writer: {
      proven: true,
      requiresGrant: 'claudeShell',
      scope: 'Classifier-gated shell (high autonomy with gate hook)',
      reason: 'Enable "classifier-gated shell" in Delegation to allow Claude Code writers.',
    },
  },
  codex: {
    home: {
      proven: true,
      scope: 'Read-only sandbox, approvals never, outside MCP servers off (droidex-bot home)',
    },
    reader: {
      proven: true,
      scope: 'Read-only sandbox, approvals never, outside MCP servers off (droidex-bot reader)',
    },
    writer: {
      proven: true,
      scope: 'Workspace-write sandbox in worktree, no network, on-request approvals',
    },
  },
  droid: {
    home: {
      proven: true,
      scope: 'Read/Grep/Glob/LS, autonomy off, Bot-only Factory home (droidex-bot home)',
    },
    reader: {
      proven: true,
      scope: 'Read/Grep/Glob/LS, autonomy off, Bot-only Factory home (droidex-bot reader)',
    },
    writer: {
      proven: false,
      scope: 'Unavailable',
      reason: 'Droid has no sandbox that keeps a writer inside its worktree.',
    },
  },
  opencode: unprovenAdapter('OpenCode'),
  devin: unprovenAdapter('Devin'),
};

export type BotRouteBlockReason =
  | 'paused'
  | 'adapter-unproven'
  | 'claude-shell-disabled'
  | 'login-disabled'
  | 'provider-unavailable'
  | 'not-signed-in'
  | 'not-pinned'
  | 'model-unavailable'
  | 'effort-unsupported'
  | 'quota-unavailable'
  | 'stale-quota'
  | 'admission-consumed'
  | 'at-line'
  | 'unmetered'
  | 'extra-usage-disabled';

const BLOCK_PRIORITY: readonly BotRouteBlockReason[] = [
  'paused',
  'at-line',
  'admission-consumed',
  'stale-quota',
  'extra-usage-disabled',
  'unmetered',
  'effort-unsupported',
  'model-unavailable',
  'quota-unavailable',
  'claude-shell-disabled',
  'login-disabled',
  'not-signed-in',
  'provider-unavailable',
  'adapter-unproven',
  'not-pinned',
];

export interface BotLoginCatalog {
  readonly models: readonly ModelInfo[];
  readonly defaultModelId?: string;
  /** The Core model Droid falls back to, as the login's daemon reports it (DroidRuntime `readLoginModels`). */
  readonly defaultCoreModelId?: string;
}

export interface BotLoginAvailability extends BotLoginCatalog {
  readonly readiness: ProviderReadiness | undefined;
  /** Why it is not ready, when its harness said. */
  readonly message?: string;
}

export interface BotProviderAvailability extends BotLoginAvailability {
  readonly profileCatalogs?: Readonly<Partial<Record<DroidProfile, BotLoginAvailability>>>;
}

export type BotDelegationPolicy = Pick<
  BotDelegation,
  'logins' | 'pins' | 'depthModels' | 'unmetered' | 'extraUsage' | 'claudeShell' | 'quotaShare'
>;

export interface BotRouteInput {
  readonly commitmentId?: string;
  readonly kind: BotChildKind;
  readonly depth: BotDepth;
  readonly prefer?: string;
  readonly requested?: BotHomeSettings;
  readonly launchBlock?: (
    login: BotLogin,
    role: Exclude<BotToolRole, 'home'>,
  ) => Pick<BotRouteSkipped, 'blockReason' | 'reason'> | undefined;
  /** For review work, the harness that authored the change so another harness ranks first. */
  readonly authorHarness?: ProviderKind;
  readonly continuityLogins?: readonly BotLogin[];
  readonly activeCounts?: ReadonlyMap<string, number> | Readonly<Record<string, number>>;
  readonly paused?: boolean;
  readonly delegation: BotDelegationPolicy;
  readonly lastAdmittedAt?: Readonly<Record<string, number>>;
  readonly limits: readonly HarnessLimitRow[];
  readonly availability: Readonly<
    Partial<Record<ProviderKind, BotProviderAvailability | undefined>>
  >;
  readonly now?: number;
}

interface BotRouteCandidate {
  readonly rank: number;
  readonly login: BotLogin;
  readonly label: string;
  readonly role: Exclude<BotToolRole, 'home'>;
  readonly modelId: string;
  readonly reasoningEffort?: ReasoningEffort;
  readonly pool?: BotDroidPool;
  readonly fallbackFrom?: 'standard';
  readonly usage: 'metered' | 'unmetered';
  readonly usedPercent?: number;
  readonly headroomPercent?: number;
  readonly resetsAt?: number;
  readonly observedAt?: number;
  readonly usesExtraUsage?: boolean;
  readonly reason: string;
}

interface BotRouteSkipped {
  readonly login: BotLogin;
  readonly label: string;
  readonly pool?: BotDroidPool;
  readonly blockReason: BotRouteBlockReason;
  readonly reason: string;
  readonly usedPercent?: number;
  readonly resetsAt?: number;
  readonly observedAt?: number;
}

export interface BotRouteResult {
  readonly commitmentId?: string;
  readonly kind: BotChildKind;
  readonly role: Exclude<BotToolRole, 'home'>;
  readonly depth: BotDepth;
  readonly candidates: BotRouteCandidate[];
  readonly skipped: BotRouteSkipped[];
  readonly earliestResetsAt?: number;
  readonly blockReason?: BotRouteBlockReason;
}

type QuotaBlockedReason =
  | 'quota-unavailable'
  | 'stale-quota'
  | 'admission-consumed'
  | 'at-line'
  | 'unmetered'
  | 'extra-usage-disabled';

type QuotaAdmitted =
  | { readonly eligible: true; readonly usage: 'unmetered' }
  | {
      readonly eligible: true;
      readonly usage: 'metered';
      readonly usedPercent: number;
      readonly headroomPercent: number;
      readonly resetsAt?: number;
      readonly observedAt: number;
      readonly usesExtraUsage: boolean;
    };

interface QuotaBlocked {
  readonly eligible: false;
  readonly blockReason: QuotaBlockedReason;
  readonly reason: string;
  readonly usedPercent?: number;
  readonly resetsAt?: number;
  readonly observedAt?: number;
}

export type BotQuotaEvaluation = QuotaAdmitted | QuotaBlocked;

export interface BotHomeSelectionInput {
  readonly delegation: Pick<BotDelegation, 'logins' | 'claudeShell'>;
  readonly limits: readonly HarnessLimitRow[];
  readonly availability: Readonly<
    Partial<Record<ProviderKind, BotProviderAvailability | undefined>>
  >;
}

export interface BotAdmitCandidateInput {
  readonly service: Pick<BotService, 'admit' | 'readRecord' | 'readQuota'>;
  readonly kind: BotChildKind;
  readonly requireCurrent?: () => void;
  readonly candidate: Pick<
    BotRouteCandidate,
    'login' | 'modelId' | 'reasoningEffort' | 'pool' | 'observedAt'
  >;
}

export type BotAdmitCandidateResult =
  | { readonly admitted: true }
  | {
      readonly admitted: false;
      readonly blockReason:
        | 'paused'
        | 'adapter-unproven'
        | 'claude-shell-disabled'
        | 'login-disabled'
        | 'not-pinned'
        | 'stale-quota'
        | 'admission-consumed'
        | 'at-line'
        | 'unmetered'
        | 'extra-usage-disabled';
      readonly reason: string;
      readonly resetsAt?: number;
    };

export function isBotRoleEnabled(
  provider: ProviderKind,
  role: BotToolRole,
  delegation: Pick<BotDelegation, 'claudeShell'>,
):
  | { readonly enabled: true; readonly scope: string }
  | {
      readonly enabled: false;
      readonly blockReason: 'adapter-unproven' | 'claude-shell-disabled';
      readonly reason: string;
    } {
  const capability = BOT_ADAPTER_CAPABILITIES[provider][role];
  if (!capability.proven) {
    return {
      enabled: false,
      blockReason: 'adapter-unproven',
      reason: capability.reason ?? `${harnessNames[provider]} ${role} containment is not proven.`,
    };
  }
  if (capability.requiresGrant === 'claudeShell' && !delegation.claudeShell) {
    return {
      enabled: false,
      blockReason: 'claude-shell-disabled',
      reason:
        capability.reason ??
        'Enable "classifier-gated shell" in Delegation to allow Claude Code writers.',
    };
  }
  return { enabled: true, scope: capability.scope };
}

export function botHarnessRoles(
  provider: ProviderKind,
  delegation: Pick<BotDelegation, 'claudeShell'>,
): BotHarnessOption['roles'] {
  return BOT_TOOL_ROLES.map((role) => {
    const capability = BOT_ADAPTER_CAPABILITIES[provider][role];
    const availability = isBotRoleEnabled(provider, role, delegation);
    return availability.enabled
      ? { role, proven: true, scope: capability.scope }
      : { role, proven: false, scope: capability.scope, reason: availability.reason };
  });
}

/**
 * Droid Core is the models Factory serves itself. Droid lists each with
 * Factory as its provider and, as of 1.39, without a tier.
 */
export function droidModelPool(
  model: Pick<ModelInfo, 'id' | 'provider' | 'costTier'>,
  defaultCoreModelId?: string,
): BotDroidPool {
  if (defaultCoreModelId !== undefined && model.id === defaultCoreModelId) return 'core';
  if (model.provider === 'factory') return 'core';
  const tier = model.costTier?.trim().toLowerCase();
  if (tier !== undefined && DROID_CORE_COST_TIERS.has(tier)) return 'core';
  return 'standard';
}

export function effortForDepth(
  model: Pick<ModelInfo, 'supportedReasoningEfforts' | 'defaultReasoningEffort'>,
  depth: BotDepth,
): ReasoningEffort | undefined {
  const advertised = model.supportedReasoningEfforts;
  if (!advertised || advertised.length === 0) return model.defaultReasoningEffort;

  const concrete = CONCRETE_EFFORT_ORDER.filter((level) => advertised.includes(level));
  if (depth === 'standard') {
    if (model.defaultReasoningEffort && advertised.includes(model.defaultReasoningEffort)) {
      return model.defaultReasoningEffort;
    }
    return concrete.includes('medium')
      ? 'medium'
      : (concrete.at(Math.floor(concrete.length / 2)) ?? advertised.at(0));
  }
  if (depth === 'light') {
    return concrete.at(0) ?? model.defaultReasoningEffort ?? advertised.at(0);
  }

  // `deep`: highest advertised effort strictly below `max` (docs/internal/bot-architecture.md 4.9).
  const belowMax = concrete.filter(
    (level) => CONCRETE_EFFORT_ORDER.indexOf(level) < MAX_EFFORT_INDEX,
  );
  if (belowMax.length > 0) return belowMax.at(-1);
  if (model.defaultReasoningEffort && advertised.includes(model.defaultReasoningEffort)) {
    return model.defaultReasoningEffort;
  }
  return concrete.at(0) ?? advertised.at(0);
}

type MeteredSample = Extract<BotAdmissionSample, { kind: 'metered' }>;

function poolRecoveryReset(
  blocking: readonly { resetsAt?: number }[],
  now: number,
): number | undefined {
  if (blocking.length === 0) return undefined;
  let latest: number | undefined;
  for (const window of blocking) {
    if (
      window.resetsAt === undefined ||
      !Number.isSafeInteger(window.resetsAt) ||
      window.resetsAt <= now
    ) {
      return undefined;
    }
    if (latest === undefined || window.resetsAt > latest) latest = window.resetsAt;
  }
  return latest;
}

function earliestFutureReset(
  windows: readonly { resetsAt?: number }[],
  now: number,
): number | undefined {
  let soonest: number | undefined;
  for (const window of windows) {
    if (
      window.resetsAt !== undefined &&
      Number.isSafeInteger(window.resetsAt) &&
      window.resetsAt > now &&
      (soonest === undefined || window.resetsAt < soonest)
    ) {
      soonest = window.resetsAt;
    }
  }
  return soonest;
}

function bindingWindowOf(
  windows: readonly { usedPercent: number; resetsAt?: number }[],
): { usedPercent: number; resetsAt?: number } | undefined {
  let binding: { usedPercent: number; resetsAt?: number } | undefined;
  for (const window of windows) {
    if (!binding) {
      binding = window;
      continue;
    }
    const tiesEarlier =
      window.usedPercent === binding.usedPercent &&
      (window.resetsAt ?? Number.MAX_SAFE_INTEGER) < (binding.resetsAt ?? Number.MAX_SAFE_INTEGER);
    if (window.usedPercent > binding.usedPercent || tiesEarlier) binding = window;
  }
  return binding;
}

function blockedWindowStats(
  windows: MeteredSample['windows'],
  quotaShare: number,
  now: number,
): { readonly usedPercent?: number; readonly resetsAt?: number } {
  const blocking = windows.filter((window) => window.usedPercent >= quotaShare);
  const resetsAt = poolRecoveryReset(blocking, now);
  const binding = bindingWindowOf(blocking.length > 0 ? blocking : windows);
  return {
    ...(binding ? { usedPercent: binding.usedPercent } : {}),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
  };
}

function classifyMeteredFailure(
  outcome: 'stale' | 'at-line' | 'extra-usage',
  sample: MeteredSample,
  delegation: Pick<BotDelegation, 'quotaShare' | 'unmetered' | 'extraUsage'>,
  lastAdmittedAt: number | undefined,
  now: number,
): QuotaBlocked {
  const { quotaShare } = delegation;
  const bounding = sample.requiresExtraUsage ? (sample.extraUsageWindows ?? []) : sample.windows;
  if (outcome === 'extra-usage') {
    return {
      eligible: false,
      blockReason: 'extra-usage-disabled',
      reason: 'Plan quota is exhausted and paid extra usage is disabled in Delegation.',
      ...blockedWindowStats(sample.windows, quotaShare, now),
      observedAt: sample.observedAt,
    };
  }
  if (outcome === 'at-line') {
    const stats = blockedWindowStats(bounding, quotaShare, now);
    const usedText =
      stats.usedPercent !== undefined ? `${String(Math.round(stats.usedPercent))}%` : 'limit';
    return {
      eligible: false,
      blockReason: 'at-line',
      reason: `Quota at ${usedText} (stop line ${String(quotaShare)}%).`,
      ...stats,
      observedAt: sample.observedAt,
    };
  }
  const consumed =
    lastAdmittedAt !== undefined &&
    sample.observedAt <= lastAdmittedAt &&
    checkAdmission(delegation, sample, undefined, now) !== 'stale';
  if (consumed) {
    const binding = bindingWindowOf(bounding);
    return {
      eligible: false,
      blockReason: 'admission-consumed',
      reason: 'Quota sample was already consumed by a prior admission; refresh limits first.',
      ...(binding ? { usedPercent: binding.usedPercent } : {}),
      observedAt: sample.observedAt,
    };
  }
  return {
    eligible: false,
    blockReason: 'stale-quota',
    reason: 'Quota sample is stale or incomplete; refresh limits before dispatching.',
    observedAt: sample.observedAt,
  };
}

function buildAdmittedMetered(sample: MeteredSample, now: number): QuotaAdmitted {
  const bounding = sample.requiresExtraUsage ? (sample.extraUsageWindows ?? []) : sample.windows;
  const usedPercent = bindingWindowOf(bounding)?.usedPercent ?? 0;
  const resetsAt = earliestFutureReset(bounding, now);
  return {
    eligible: true,
    usage: 'metered',
    usedPercent,
    headroomPercent: Math.max(0, 100 - usedPercent),
    ...(resetsAt !== undefined ? { resetsAt } : {}),
    observedAt: sample.observedAt,
    usesExtraUsage: Boolean(sample.requiresExtraUsage),
  };
}

export function evaluateLoginQuota(input: {
  readonly row: HarnessLimitRow | undefined;
  readonly pool: BotDroidPool;
  readonly delegation: Pick<BotDelegation, 'quotaShare' | 'unmetered' | 'extraUsage'>;
  readonly lastAdmittedAt: number | undefined;
  readonly now: number;
}): BotQuotaEvaluation {
  const { row, pool, delegation, lastAdmittedAt, now } = input;
  if (!row?.signed_in) {
    return {
      eligible: false,
      blockReason: 'quota-unavailable',
      reason: row ? 'Not signed in.' : 'No quota reading is available for this login.',
    };
  }
  if (row.unavailable !== undefined && row.unavailable !== 'no_plan_limits') {
    return {
      eligible: false,
      blockReason: 'quota-unavailable',
      reason: `Quota is unavailable (${row.unavailable}).`,
    };
  }

  const sample = admissionSampleFromLimitRow(row, pool);
  if (sample.kind === 'unmetered') {
    return checkAdmission(delegation, sample, lastAdmittedAt, now) === 'admitted'
      ? { eligible: true, usage: 'unmetered' }
      : {
          eligible: false,
          blockReason: 'unmetered',
          reason: 'Unmetered harnesses require the unmetered grant in Delegation.',
        };
  }
  if (sample.kind === 'unavailable') {
    const targetPool = pool === 'core' ? DROID_CORE_POOL : STANDARD_POOL;
    const hasPoolWindow =
      row.harness === 'droid'
        ? row.windows.some((window) => window.pool === targetPool)
        : row.windows.length > 0;
    return hasPoolWindow
      ? {
          eligible: false,
          blockReason: 'stale-quota',
          reason: 'Quota reading is missing a valid observation or reset timestamp.',
        }
      : {
          eligible: false,
          blockReason: 'quota-unavailable',
          reason: `No quota windows reported for the ${pool} pool.`,
        };
  }

  const outcome = checkAdmission(delegation, sample, lastAdmittedAt, now);
  if (outcome === 'admitted') return buildAdmittedMetered(sample, now);
  return classifyMeteredFailure(
    outcome === 'unmetered' ? 'stale' : outcome,
    sample,
    delegation,
    lastAdmittedAt,
    now,
  );
}

export function sameLogin(left: BotLogin, right: BotLogin): boolean {
  return left.provider === right.provider && left.droidProfile === right.droidProfile;
}

function loginFromRow(row: HarnessLimitRow): BotLogin {
  return row.harness === 'droid' && row.profile && row.profile !== 'main'
    ? { provider: 'droid', droidProfile: row.profile }
    : { provider: row.harness };
}

export function labelForLogin(login: BotLogin, multipleDroidLogins: boolean): string {
  if (login.provider !== 'droid') return harnessNames[login.provider];
  if (login.droidProfile) return `Droid ${droidProfileLabel(login.droidProfile)}`;
  return multipleDroidLogins ? 'Droid Main' : harnessNames.droid;
}

export function isLoginEnabled(
  login: BotLogin,
  delegation: Pick<BotDelegation, 'logins'>,
): boolean {
  const entry = delegation.logins.find((item) => sameLogin(item.login, login));
  return entry ? entry.enabled : true;
}

// An Alt login routes only on its own catalog: Main's would offer models and a
// Core default the Alt account may not have.
function availabilityForLogin(
  { droidProfile }: BotLogin,
  provider: BotProviderAvailability | undefined,
): BotLoginAvailability | undefined {
  return droidProfile ? provider?.profileCatalogs?.[droidProfile] : provider;
}

export function defaultModelOf(catalog: BotLoginCatalog): ModelInfo | undefined {
  if (catalog.defaultModelId) {
    const matched = catalog.models.find((model) => model.id === catalog.defaultModelId);
    if (matched) return matched;
  }
  return catalog.models.find((model) => model.isDefault) ?? catalog.models.at(0);
}

function coreFallbackModelOf(catalog: BotLoginCatalog): ModelInfo | undefined {
  if (catalog.defaultCoreModelId) {
    const matched = catalog.models.find((model) => model.id === catalog.defaultCoreModelId);
    if (matched) return matched;
  }
  return catalog.models.find(
    (model) => droidModelPool(model, catalog.defaultCoreModelId) === 'core',
  );
}

export function supportsEffort(model: ModelInfo, effort: ReasoningEffort): boolean {
  return model.supportedReasoningEfforts !== undefined
    ? model.supportedReasoningEfforts.includes(effort)
    : model.defaultReasoningEffort === effort;
}

interface ParsedPrefer {
  readonly login?: BotLogin;
  readonly provider?: ProviderKind;
  readonly avoidProvider?: ProviderKind;
}

const PROVIDER_ALIASES: ReadonlyMap<string, ProviderKind> = new Map([
  ['claude', 'claude'],
  ['claude code', 'claude'],
  ['claude-code', 'claude'],
  ['codex', 'codex'],
  ['droid', 'droid'],
  ['opencode', 'opencode'],
  ['open code', 'opencode'],
  ['open-code', 'opencode'],
  ['devin', 'devin'],
]);

const LOGIN_ALIASES: ReadonlyMap<string, BotLogin> = new Map([
  ['droid:alt', { provider: 'droid', droidProfile: 'alt' }],
  ['droid alt', { provider: 'droid', droidProfile: 'alt' }],
  ['alt', { provider: 'droid', droidProfile: 'alt' }],
  ['droid:alt2', { provider: 'droid', droidProfile: 'alt2' }],
  ['droid alt2', { provider: 'droid', droidProfile: 'alt2' }],
  ['droid alt 2', { provider: 'droid', droidProfile: 'alt2' }],
  ['alt2', { provider: 'droid', droidProfile: 'alt2' }],
  ['droid:main', { provider: 'droid' }],
  ['droid main', { provider: 'droid' }],
]);

function parsePrefer(prefer: string | undefined): ParsedPrefer {
  const normalized = prefer?.trim().toLowerCase().replace(/\s+/gu, ' ');
  if (!normalized) return {};

  const avoidMatch = /^(?:not|avoid|different\s+from|other\s+than)\s+(.+)$/u.exec(normalized);
  if (avoidMatch?.[1]) {
    const avoided = PROVIDER_ALIASES.get(avoidMatch[1]);
    return avoided ? { avoidProvider: avoided } : {};
  }
  const login = LOGIN_ALIASES.get(normalized);
  if (login) return { login };
  const provider = PROVIDER_ALIASES.get(normalized);
  return provider ? { provider } : {};
}

function preferRank(login: BotLogin, prefer: ParsedPrefer): number {
  if (prefer.login) return sameLogin(login, prefer.login) ? 0 : 2;
  if (prefer.provider) return login.provider === prefer.provider ? 1 : 2;
  if (prefer.avoidProvider) return login.provider === prefer.avoidProvider ? 3 : 1;
  return 2;
}

function activeCountOf(activeCounts: BotRouteInput['activeCounts'], key: string): number {
  if (!activeCounts) return 0;
  if (activeCounts instanceof Map)
    return (activeCounts as ReadonlyMap<string, number>).get(key) ?? 0;
  return (activeCounts as Readonly<Record<string, number>>)[key] ?? 0;
}

function earliestDefined(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return Math.min(left, right);
}

function profileOrder(profile: DroidProfile | undefined): number {
  if (profile === undefined) return 0;
  return profile === 'alt' ? 1 : 2;
}

function canonicalLoginOrder(login: BotLogin): number {
  const providerIndex = HOME_DEFAULT_PROVIDER_ORDER.indexOf(login.provider);
  return (
    (providerIndex < 0 ? PROVIDER_KINDS.length : providerIndex) * 10 +
    profileOrder(login.droidProfile)
  );
}

function candidateReason(parts: {
  readonly label: string;
  readonly pinned: boolean;
  readonly preferred: boolean;
  readonly reviewHarness?: 'independent' | 'author';
  readonly continuity: boolean;
  readonly fallbackFrom?: 'standard';
  readonly usesExtraUsage?: boolean;
  readonly usage: 'metered' | 'unmetered';
  readonly headroomPercent?: number;
}): string {
  const tags: string[] = [];
  if (parts.pinned) tags.push('pinned');
  if (parts.preferred) tags.push('preferred');
  if (parts.reviewHarness === 'independent') tags.push('independent review harness');
  if (parts.reviewHarness === 'author') tags.push('author harness, last resort');
  if (parts.continuity) tags.push('continuity');
  if (parts.fallbackFrom === 'standard') tags.push('Droid Core fallback');
  if (parts.usesExtraUsage) tags.push('extra usage');
  if (parts.usage === 'unmetered') tags.push('unmetered');
  else if (parts.headroomPercent !== undefined) {
    tags.push(`${String(Math.round(parts.headroomPercent))}% headroom`);
  }
  return `${parts.label} (${tags.join(', ')})`;
}

function collectLogins(input: BotRouteInput): {
  readonly logins: BotLogin[];
  readonly rowsByKey: Map<string, HarnessLimitRow>;
} {
  const loginsByKey = new Map<string, BotLogin>();
  const rowsByKey = new Map<string, HarnessLimitRow>();
  const addLogin = (login: BotLogin) => {
    const key = loginKey(login);
    if (!loginsByKey.has(key)) loginsByKey.set(key, login);
  };

  for (const row of input.limits) {
    const login = loginFromRow(row);
    addLogin(login);
    rowsByKey.set(loginKey(login), row);
  }
  for (const provider of PROVIDER_KINDS) {
    const avail = input.availability[provider];
    if (!avail) continue;
    addLogin({ provider });
    if (provider !== 'droid' || !avail.profileCatalogs) continue;
    for (const profile of ['alt', 'alt2'] as const) {
      if (avail.profileCatalogs[profile]) addLogin({ provider: 'droid', droidProfile: profile });
    }
  }
  const pin = input.delegation.pins.find((entry) => entry.kind === input.kind);
  if (pin?.login) addLogin(pin.login);
  if (input.requested) addLogin(input.requested.login);
  for (const { login } of input.delegation.logins) addLogin(login);
  return { logins: [...loginsByKey.values()], rowsByKey };
}

function summarizeBlockReason(
  paused: boolean,
  pinnedLogin: BotLogin | undefined,
  skipped: readonly BotRouteSkipped[],
): BotRouteBlockReason {
  if (paused) return 'paused';
  if (pinnedLogin) {
    const pinnedSkip = skipped.find((entry) => sameLogin(entry.login, pinnedLogin));
    if (pinnedSkip) return pinnedSkip.blockReason;
  }
  let best: BotRouteBlockReason = 'provider-unavailable';
  let bestRank = Number.POSITIVE_INFINITY;
  for (const entry of skipped) {
    const rank = BLOCK_PRIORITY.indexOf(entry.blockReason);
    if (rank >= 0 && rank < bestRank) {
      bestRank = rank;
      best = entry.blockReason;
    }
  }
  return best;
}

function skipEntry(
  login: BotLogin,
  label: string,
  blockReason: BotRouteBlockReason,
  reason: string,
  extra?: Pick<BotRouteSkipped, 'pool' | 'usedPercent' | 'resetsAt' | 'observedAt'>,
): BotRouteSkipped {
  return { login, label, blockReason, reason, ...extra };
}

interface RouteContext {
  readonly input: BotRouteInput;
  readonly role: Exclude<BotToolRole, 'home'>;
  readonly now: number;
  readonly pin: BotDelegation['pins'][number] | undefined;
  readonly parsedPrefer: ParsedPrefer;
  readonly continuityKeys: ReadonlySet<string>;
  readonly rowsByKey: ReadonlyMap<string, HarnessLimitRow>;
  readonly multipleDroidLogins: boolean;
}

function checkLoginEligibility(params: {
  readonly login: BotLogin;
  readonly label: string;
  readonly row: HarnessLimitRow | undefined;
  readonly ctx: RouteContext;
}):
  | { readonly ok: true; readonly catalog: BotLoginCatalog }
  | { readonly ok: false; readonly skipped: BotRouteSkipped } {
  const { login, label, row, ctx } = params;
  const { input, role, pin, multipleDroidLogins } = ctx;
  if (input.paused)
    return { ok: false, skipped: skipEntry(login, label, 'paused', 'Bot is paused.') };
  if (pin?.login && !sameLogin(login, pin.login)) {
    const pinnedLabel = labelForLogin(pin.login, multipleDroidLogins);
    return {
      ok: false,
      skipped: skipEntry(
        login,
        label,
        'not-pinned',
        `${input.kind} work is pinned to ${pinnedLabel}.`,
      ),
    };
  }
  const roleCheck = isBotRoleEnabled(login.provider, role, input.delegation);
  if (!roleCheck.enabled) {
    return { ok: false, skipped: skipEntry(login, label, roleCheck.blockReason, roleCheck.reason) };
  }
  const launchBlock = input.launchBlock?.(login, role);
  if (launchBlock) {
    return { ok: false, skipped: { login, label, ...launchBlock } };
  }
  if (!isLoginEnabled(login, input.delegation)) {
    return {
      ok: false,
      skipped: skipEntry(login, label, 'login-disabled', `${label} is disabled in Delegation.`),
    };
  }
  const status = availabilityForLogin(login, input.availability[login.provider]);
  if (!status?.readiness) {
    return {
      ok: false,
      skipped: skipEntry(login, label, 'provider-unavailable', `${label} status is still loading.`),
    };
  }
  if (status.readiness === 'unauthenticated' || (row && !row.signed_in)) {
    return {
      ok: false,
      skipped: skipEntry(login, label, 'not-signed-in', `${label} is not signed in.`),
    };
  }
  if (status.readiness !== 'ready') {
    const reason =
      status.readiness === 'missing'
        ? `${label} CLI is not installed.`
        : `${label} is unavailable: ${status.message ?? `${status.readiness}.`}`;
    return { ok: false, skipped: skipEntry(login, label, 'provider-unavailable', reason) };
  }
  return { ok: true, catalog: status };
}

function resolveLoginModel(
  login: BotLogin,
  label: string,
  catalog: BotLoginCatalog,
  ctx: RouteContext,
):
  | { readonly ok: true; readonly model: ModelInfo; readonly explicit: boolean }
  | { readonly ok: false; readonly skipped: BotRouteSkipped } {
  const { input, pin } = ctx;
  const depthModel = input.delegation.depthModels.find(
    (entry) => sameLogin(entry.login, login) && entry.depth === input.depth,
  );
  const configuredModelId = pin?.modelId ?? depthModel?.modelId;
  const requestedModelId = input.requested?.modelId;
  if (requestedModelId && configuredModelId && requestedModelId !== configuredModelId) {
    const setting = pin?.modelId ? 'the delegation pin' : `Customize for ${input.depth} work`;
    return {
      ok: false,
      skipped: skipEntry(
        login,
        label,
        'model-unavailable',
        `Requested model ${requestedModelId} conflicts with ${setting}, which requires ${configuredModelId}.`,
      ),
    };
  }
  const explicitModelId = requestedModelId ?? configuredModelId;
  const model = explicitModelId
    ? catalog.models.find((entry) => entry.id === explicitModelId)
    : defaultModelOf(catalog);
  if (!model) {
    const reason = explicitModelId
      ? `Model ${explicitModelId} is not available on ${label}.`
      : `No models are available on ${label}.`;
    return { ok: false, skipped: skipEntry(login, label, 'model-unavailable', reason) };
  }
  if (pin?.reasoningEffort && !supportsEffort(model, pin.reasoningEffort)) {
    return {
      ok: false,
      skipped: skipEntry(
        login,
        label,
        'effort-unsupported',
        `Model ${model.id} does not support pinned reasoning effort "${pin.reasoningEffort}".`,
      ),
    };
  }
  return { ok: true, model, explicit: explicitModelId !== undefined };
}

function quotaSkipMeta(
  quota: Pick<QuotaBlocked, 'usedPercent' | 'resetsAt' | 'observedAt'>,
  pool?: BotDroidPool,
): Pick<BotRouteSkipped, 'pool' | 'usedPercent' | 'resetsAt' | 'observedAt'> {
  return {
    ...(pool !== undefined ? { pool } : {}),
    ...(quota.usedPercent !== undefined ? { usedPercent: quota.usedPercent } : {}),
    ...(quota.resetsAt !== undefined ? { resetsAt: quota.resetsAt } : {}),
    ...(quota.observedAt !== undefined ? { observedAt: quota.observedAt } : {}),
  };
}

function tryDroidCoreFallback(params: {
  readonly login: BotLogin;
  readonly label: string;
  readonly row: HarnessLimitRow;
  readonly catalog: BotLoginCatalog;
  readonly standardQuota: QuotaBlocked;
  readonly pinnedEffort: ReasoningEffort | undefined;
  readonly delegation: Pick<BotDelegation, 'quotaShare' | 'unmetered' | 'extraUsage'>;
  readonly lastAdmittedAt: number | undefined;
  readonly now: number;
}):
  | { readonly ok: true; readonly model: ModelInfo; readonly quota: QuotaAdmitted }
  | { readonly ok: false; readonly skipped: BotRouteSkipped } {
  const {
    login,
    label,
    row,
    catalog,
    standardQuota,
    pinnedEffort,
    delegation,
    lastAdmittedAt,
    now,
  } = params;
  const coreModel = coreFallbackModelOf(catalog);
  if (!coreModel) {
    return {
      ok: false,
      skipped: skipEntry(
        login,
        label,
        'at-line',
        `${standardQuota.reason} No Droid Core fallback model is available.`,
        quotaSkipMeta(standardQuota, 'standard'),
      ),
    };
  }
  if (pinnedEffort && !supportsEffort(coreModel, pinnedEffort)) {
    return {
      ok: false,
      skipped: skipEntry(
        login,
        label,
        'effort-unsupported',
        `Standard pool is at the quota line and Droid Core fallback ${coreModel.id} does not support pinned effort "${pinnedEffort}".`,
        quotaSkipMeta(
          {
            ...(standardQuota.resetsAt !== undefined ? { resetsAt: standardQuota.resetsAt } : {}),
            ...(standardQuota.observedAt !== undefined
              ? { observedAt: standardQuota.observedAt }
              : {}),
          },
          'core',
        ),
      ),
    };
  }
  const coreQuota = evaluateLoginQuota({
    row,
    pool: 'core',
    delegation,
    lastAdmittedAt,
    now,
  });
  if (!coreQuota.eligible) {
    const resetsAt = earliestDefined(standardQuota.resetsAt, coreQuota.resetsAt);
    return {
      ok: false,
      skipped: skipEntry(
        login,
        label,
        coreQuota.blockReason,
        `Standard pool at quota line; Droid Core fallback blocked: ${coreQuota.reason}`,
        quotaSkipMeta(
          {
            ...coreQuota,
            ...(resetsAt !== undefined ? { resetsAt } : {}),
          },
          'core',
        ),
      ),
    };
  }
  return { ok: true, model: coreModel, quota: coreQuota };
}

interface ScoredCandidate {
  readonly preferOrder: number;
  readonly reviewDiffOrder: number;
  readonly fallbackOrder: number;
  readonly continuityOrder: number;
  readonly usageOrder: number;
  readonly headroom: number;
  readonly resetOrder: number;
  readonly activeCount: number;
  readonly canonicalOrder: number;
  readonly candidate: Omit<BotRouteCandidate, 'rank'>;
}

function canFallbackToDroidCore(
  login: BotLogin,
  pool: BotDroidPool,
  explicitModel: boolean,
  quota: QuotaBlocked,
  row: HarnessLimitRow | undefined,
): row is HarnessLimitRow {
  return (
    login.provider === 'droid' &&
    pool === 'standard' &&
    quota.blockReason === 'at-line' &&
    !explicitModel &&
    row?.afterStandard === 'droid_core'
  );
}

export function resolveLoginQuota(params: {
  readonly login: BotLogin;
  readonly label: string;
  readonly row: HarnessLimitRow | undefined;
  readonly catalog: BotLoginCatalog;
  readonly model: ModelInfo;
  readonly explicitModel: boolean;
  readonly pinnedEffort?: ReasoningEffort;
  readonly delegation: Pick<BotDelegation, 'quotaShare' | 'unmetered' | 'extraUsage'>;
  readonly lastAdmittedAt: number | undefined;
  readonly now: number;
}):
  | {
      readonly ok: true;
      readonly model: ModelInfo;
      readonly pool?: BotDroidPool;
      readonly fallbackFrom?: 'standard';
      readonly quota: QuotaAdmitted;
    }
  | { readonly ok: false; readonly skipped: BotRouteSkipped } {
  const {
    login,
    label,
    row,
    catalog,
    model,
    explicitModel,
    pinnedEffort,
    delegation,
    lastAdmittedAt,
    now,
  } = params;
  const initialPool: BotDroidPool =
    login.provider === 'droid' ? droidModelPool(model, catalog.defaultCoreModelId) : 'standard';
  const quota = evaluateLoginQuota({
    row,
    pool: initialPool,
    delegation,
    lastAdmittedAt,
    now,
  });
  if (quota.eligible) {
    return {
      ok: true,
      model,
      ...(login.provider === 'droid' ? { pool: initialPool } : {}),
      quota,
    };
  }
  if (canFallbackToDroidCore(login, initialPool, explicitModel, quota, row)) {
    const fallback = tryDroidCoreFallback({
      login,
      label,
      row,
      catalog,
      standardQuota: quota,
      pinnedEffort,
      delegation,
      lastAdmittedAt,
      now,
    });
    return fallback.ok
      ? {
          ok: true,
          model: fallback.model,
          pool: 'core',
          fallbackFrom: 'standard',
          quota: fallback.quota,
        }
      : fallback;
  }
  return {
    ok: false,
    skipped: skipEntry(
      login,
      label,
      quota.blockReason,
      quota.reason,
      quotaSkipMeta(quota, login.provider === 'droid' ? initialPool : undefined),
    ),
  };
}

function meteredCandidateFields(
  quota: QuotaAdmitted,
): Pick<
  BotRouteCandidate,
  'usedPercent' | 'headroomPercent' | 'resetsAt' | 'observedAt' | 'usesExtraUsage'
> {
  if (quota.usage !== 'metered') return {};
  return {
    usedPercent: quota.usedPercent,
    headroomPercent: quota.headroomPercent,
    ...(quota.resetsAt !== undefined ? { resetsAt: quota.resetsAt } : {}),
    observedAt: quota.observedAt,
    ...(quota.usesExtraUsage ? { usesExtraUsage: true } : {}),
  };
}

function buildRouteCandidate(params: {
  readonly login: BotLogin;
  readonly label: string;
  readonly model: ModelInfo;
  readonly pool?: BotDroidPool;
  readonly fallbackFrom?: 'standard';
  readonly quota: QuotaAdmitted;
  readonly prefRank: number;
  readonly reviewHarness?: 'independent' | 'author';
  readonly hasContinuity: boolean;
  readonly ctx: RouteContext;
}): Omit<BotRouteCandidate, 'rank'> {
  const {
    login,
    label,
    model,
    pool,
    fallbackFrom,
    quota,
    prefRank,
    reviewHarness,
    hasContinuity,
    ctx,
  } = params;
  const reasoningEffort = ctx.pin?.reasoningEffort ?? effortForDepth(model, ctx.input.depth);
  const metered = meteredCandidateFields(quota);
  return {
    login,
    label,
    role: ctx.role,
    modelId: model.id,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(pool !== undefined ? { pool } : {}),
    ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
    usage: quota.usage,
    ...metered,
    reason: candidateReason({
      label,
      pinned: Boolean(ctx.pin),
      preferred: prefRank < 2,
      reviewHarness,
      continuity: hasContinuity,
      ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
      ...(metered.usesExtraUsage ? { usesExtraUsage: true } : {}),
      usage: quota.usage,
      ...(metered.headroomPercent !== undefined
        ? { headroomPercent: metered.headroomPercent }
        : {}),
    }),
  };
}

function scoreCandidate(params: {
  readonly login: BotLogin;
  readonly label: string;
  readonly model: ModelInfo;
  readonly pool?: BotDroidPool;
  readonly fallbackFrom?: 'standard';
  readonly quota: QuotaAdmitted;
  readonly ctx: RouteContext;
}): ScoredCandidate {
  const { login, label, model, pool, fallbackFrom, quota, ctx } = params;
  const key = loginKey(login);
  const prefRank = preferRank(login, ctx.parsedPrefer);
  const { kind, authorHarness } = ctx.input;
  let reviewHarness: 'independent' | 'author' | undefined;
  if (kind === 'review' && authorHarness !== undefined) {
    reviewHarness = login.provider === authorHarness ? 'author' : 'independent';
  }
  const hasContinuity = ctx.continuityKeys.has(key);
  const isMetered = quota.usage === 'metered';

  return {
    preferOrder: prefRank,
    reviewDiffOrder: reviewHarness === 'author' ? 1 : 0,
    fallbackOrder: fallbackFrom ? 1 : 0,
    continuityOrder: hasContinuity ? 0 : 1,
    usageOrder: isMetered ? 0 : 1,
    headroom: isMetered ? quota.headroomPercent : -1,
    resetOrder:
      isMetered && quota.resetsAt !== undefined ? quota.resetsAt : Number.MAX_SAFE_INTEGER,
    activeCount: activeCountOf(ctx.input.activeCounts, key),
    canonicalOrder: canonicalLoginOrder(login),
    candidate: buildRouteCandidate({
      login,
      label,
      model,
      ...(pool !== undefined ? { pool } : {}),
      ...(fallbackFrom !== undefined ? { fallbackFrom } : {}),
      quota,
      prefRank,
      reviewHarness,
      hasContinuity,
      ctx,
    }),
  };
}

function compareScored(left: ScoredCandidate, right: ScoredCandidate): number {
  return (
    left.reviewDiffOrder - right.reviewDiffOrder ||
    left.preferOrder - right.preferOrder ||
    left.fallbackOrder - right.fallbackOrder ||
    left.continuityOrder - right.continuityOrder ||
    left.usageOrder - right.usageOrder ||
    right.headroom - left.headroom ||
    left.resetOrder - right.resetOrder ||
    left.activeCount - right.activeCount ||
    left.canonicalOrder - right.canonicalOrder
  );
}

function evaluateLoginForRoute(
  login: BotLogin,
  ctx: RouteContext,
):
  | { readonly ok: true; readonly scored: ScoredCandidate }
  | { readonly ok: false; readonly skipped: BotRouteSkipped } {
  const label = labelForLogin(login, ctx.multipleDroidLogins);
  const key = loginKey(login);
  const row = ctx.rowsByKey.get(key);
  const eligible = checkLoginEligibility({ login, label, row, ctx });
  if (!eligible.ok) return eligible;
  const { catalog } = eligible;
  const selected = resolveLoginModel(login, label, catalog, ctx);
  if (!selected.ok) return selected;
  const resolved = resolveLoginQuota({
    login,
    label,
    row,
    catalog,
    model: selected.model,
    explicitModel: selected.explicit,
    ...(ctx.pin?.reasoningEffort !== undefined ? { pinnedEffort: ctx.pin.reasoningEffort } : {}),
    delegation: ctx.input.delegation,
    lastAdmittedAt: ctx.input.lastAdmittedAt?.[key],
    now: ctx.now,
  });
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    scored: scoreCandidate({
      login,
      label,
      model: resolved.model,
      ...(resolved.pool !== undefined ? { pool: resolved.pool } : {}),
      ...(resolved.fallbackFrom !== undefined ? { fallbackFrom: resolved.fallbackFrom } : {}),
      quota: resolved.quota,
      ctx,
    }),
  };
}

function earliestSkippedReset(
  skipped: readonly BotRouteSkipped[],
  now: number,
): number | undefined {
  let earliest: number | undefined;
  for (const entry of skipped) {
    if (entry.resetsAt !== undefined && entry.resetsAt > now) {
      earliest = earliestDefined(earliest, entry.resetsAt);
    }
  }
  return earliest;
}

export function routeWork(input: BotRouteInput): BotRouteResult {
  const { logins, rowsByKey } = collectLogins(input);
  const pin = input.delegation.pins.find((entry) => entry.kind === input.kind);
  const ctx: RouteContext = {
    input,
    role: childRole(input.kind),
    now: input.now ?? Date.now(),
    pin: input.requested
      ? {
          kind: input.kind,
          ...pin,
          login: input.requested.login,
          reasoningEffort: input.requested.reasoningEffort ?? pin?.reasoningEffort,
        }
      : pin,
    parsedPrefer: parsePrefer(input.prefer),
    continuityKeys: new Set((input.continuityLogins ?? []).map(loginKey)),
    rowsByKey,
    multipleDroidLogins: logins.filter((login) => login.provider === 'droid').length > 1,
  };

  const skipped: BotRouteSkipped[] = [];
  const scored: ScoredCandidate[] = [];
  for (const login of logins) {
    const outcome = evaluateLoginForRoute(login, ctx);
    if (outcome.ok) scored.push(outcome.scored);
    else skipped.push(outcome.skipped);
  }

  scored.sort(compareScored);
  const candidates: BotRouteCandidate[] = scored
    .slice(0, MAX_CANDIDATES)
    .map(({ candidate }, index) => ({ rank: index + 1, ...candidate }));
  const earliestResetsAt =
    candidates.length === 0 ? earliestSkippedReset(skipped, ctx.now) : undefined;

  return {
    ...(input.commitmentId !== undefined ? { commitmentId: input.commitmentId } : {}),
    kind: input.kind,
    role: ctx.role,
    depth: input.depth,
    candidates,
    skipped,
    ...(candidates.length === 0
      ? {
          blockReason: summarizeBlockReason(Boolean(input.paused), ctx.pin?.login, skipped),
          ...(earliestResetsAt !== undefined ? { earliestResetsAt } : {}),
        }
      : {}),
  };
}

function defaultHomeForProvider(
  provider: ProviderKind,
  avail: BotProviderAvailability,
  input: BotHomeSelectionInput,
): BotHomeSettings | undefined {
  const signedInRows = input.limits.filter((row) => row.harness === provider && row.signed_in);
  const candidateLogins: BotLogin[] =
    signedInRows.length > 0 ? signedInRows.map(loginFromRow) : [{ provider }];

  for (const login of candidateLogins) {
    if (!isLoginEnabled(login, input.delegation)) continue;
    const explicitlySignedOut =
      signedInRows.length === 0 &&
      input.limits.some((row) => sameLogin(loginFromRow(row), login) && !row.signed_in);
    if (explicitlySignedOut) continue;

    const catalog = availabilityForLogin(login, avail);
    const model = catalog && defaultModelOf(catalog);
    if (!model) continue;
    const effort =
      model.defaultReasoningEffort && supportsEffort(model, model.defaultReasoningEffort)
        ? model.defaultReasoningEffort
        : undefined;
    return {
      login,
      modelId: model.id,
      ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    };
  }
  return undefined;
}

/**
 * First-open Home selection (docs/internal/bot-architecture.md 4.12): first
 * harness in Codex then Claude Code order that is signed in, enabled and
 * proven for Home, at its default model and default effort.
 */
export function selectDefaultHome(input: BotHomeSelectionInput): BotHomeSettings | undefined {
  for (const provider of HOME_DEFAULT_PROVIDER_ORDER) {
    if (!isBotRoleEnabled(provider, 'home', input.delegation).enabled) continue;
    const avail = input.availability[provider];
    if (avail?.readiness !== 'ready') continue;
    const selected = defaultHomeForProvider(provider, avail, input);
    if (selected) return selected;
  }
  return undefined;
}

const ADMIT_REFUSALS: Readonly<
  Record<
    'paused' | 'at-line' | 'unmetered' | 'extra-usage',
    {
      readonly blockReason: 'paused' | 'at-line' | 'unmetered' | 'extra-usage-disabled';
      readonly reason: string;
    }
  >
> = {
  paused: { blockReason: 'paused', reason: 'Bot is paused.' },
  'at-line': {
    blockReason: 'at-line',
    reason: 'Quota share reached for this login.',
  },
  unmetered: {
    blockReason: 'unmetered',
    reason: 'Unmetered harnesses require the unmetered grant in Delegation.',
  },
  'extra-usage': {
    blockReason: 'extra-usage-disabled',
    reason: 'Plan quota is exhausted and paid extra usage is disabled in Delegation.',
  },
};

function checkCandidatePolicy(
  kind: BotChildKind,
  candidate: Pick<BotRouteCandidate, 'login' | 'modelId' | 'reasoningEffort'>,
  record: Pick<BotRecord, 'paused' | 'delegation'>,
): Extract<BotAdmitCandidateResult, { admitted: false }> | undefined {
  if (record.paused) {
    return { admitted: false, blockReason: 'paused', reason: 'Bot is paused.' };
  }
  const pin = record.delegation.pins.find((entry) => entry.kind === kind);
  if (pin?.login && !sameLogin(candidate.login, pin.login)) {
    const pinnedLabel = labelForLogin(pin.login, pin.login.droidProfile !== undefined);
    return {
      admitted: false,
      blockReason: 'not-pinned',
      reason: `${kind} work is pinned to ${pinnedLabel}.`,
    };
  }
  const role = childRole(kind);
  const roleCheck = isBotRoleEnabled(candidate.login.provider, role, record.delegation);
  if (!roleCheck.enabled) {
    return { admitted: false, blockReason: roleCheck.blockReason, reason: roleCheck.reason };
  }
  if (!isLoginEnabled(candidate.login, record.delegation)) {
    const label = labelForLogin(candidate.login, candidate.login.droidProfile !== undefined);
    return {
      admitted: false,
      blockReason: 'login-disabled',
      reason: `${label} is disabled in Delegation.`,
    };
  }
  if (pin?.modelId !== undefined && candidate.modelId !== pin.modelId) {
    return {
      admitted: false,
      blockReason: 'not-pinned',
      reason: `${kind} work is pinned to model ${pin.modelId}.`,
    };
  }
  if (pin?.reasoningEffort !== undefined && candidate.reasoningEffort !== pin.reasoningEffort) {
    return {
      admitted: false,
      blockReason: 'not-pinned',
      reason: `${kind} work is pinned to reasoning effort "${pin.reasoningEffort}".`,
    };
  }
  return undefined;
}

async function readLimitRow(
  service: Pick<BotService, 'readQuota'>,
  login: BotLogin,
  pool: BotDroidPool,
): Promise<HarnessLimitRow | undefined> {
  try {
    return await service.readQuota(login, pool);
  } catch {
    return undefined;
  }
}

function blockingWindowsForOutcome(
  sample: MeteredSample,
  outcome: 'at-line' | 'extra-usage',
): MeteredSample['windows'] {
  if (outcome === 'extra-usage') return sample.windows;
  return sample.requiresExtraUsage ? (sample.extraUsageWindows ?? []) : sample.windows;
}

async function recoveryResetFromLimits(params: {
  readonly service: Pick<BotService, 'readQuota'>;
  readonly login: BotLogin;
  readonly pool: BotDroidPool;
  readonly outcome: 'at-line' | 'extra-usage';
  readonly quotaShare: number;
  readonly now: number;
}): Promise<number | undefined> {
  const row = await readLimitRow(params.service, params.login, params.pool);
  const sample = admissionSampleFromLimitRow(row, params.pool);
  if (sample.kind !== 'metered') return undefined;
  return blockedWindowStats(
    blockingWindowsForOutcome(sample, params.outcome),
    params.quotaShare,
    params.now,
  ).resetsAt;
}

async function classifyStaleOrConsumedRefusal(params: {
  readonly service: Pick<BotService, 'readQuota'>;
  readonly login: BotLogin;
  readonly pool: BotDroidPool;
  readonly observedAt: number | undefined;
  readonly delegation: BotRecord['delegation'];
  readonly lastAdmittedAt: number | undefined;
  readonly now: number;
}): Promise<Extract<BotAdmitCandidateResult, { admitted: false }>> {
  const { service, login, pool, observedAt, delegation, lastAdmittedAt, now } = params;
  const row = await readLimitRow(service, login, pool);
  const sample = admissionSampleFromLimitRow(row, pool);
  const consumed =
    lastAdmittedAt !== undefined &&
    (sample.kind === 'metered'
      ? sample.observedAt <= lastAdmittedAt &&
        checkAdmission(delegation, sample, undefined, now) !== 'stale'
      : observedAt !== undefined &&
        observedAt <= lastAdmittedAt &&
        now < observedAt + SAMPLE_MAX_AGE_MS);
  return consumed
    ? {
        admitted: false,
        blockReason: 'admission-consumed',
        reason: 'Quota sample was already consumed by an earlier admission; refresh limits first.',
      }
    : {
        admitted: false,
        blockReason: 'stale-quota',
        reason: 'Quota sample is stale or unavailable; refresh limits before dispatching.',
      };
}

/**
 * Recheck a routed candidate against current Delegation policy and BotService's
 * serialized admission gate immediately before launching a child turn.
 */
export async function admitRouteCandidate(
  input: BotAdmitCandidateInput,
): Promise<BotAdmitCandidateResult> {
  const { service, kind, candidate, requireCurrent } = input;
  requireCurrent?.();
  const preRefusal = checkCandidatePolicy(kind, candidate, service.readRecord());
  if (preRefusal) return preRefusal;

  const outcome = await service.admit(
    candidate.login,
    candidate.pool ? { pool: candidate.pool } : undefined,
    requireCurrent,
  );
  requireCurrent?.();
  if (outcome === 'admitted') {
    return checkCandidatePolicy(kind, candidate, service.readRecord()) ?? { admitted: true };
  }
  return explainAdmissionRefusal(service, candidate, outcome);
}

export async function explainAdmissionRefusal(
  service: Pick<BotService, 'readQuota' | 'readRecord'>,
  candidate: BotAdmitCandidateInput['candidate'],
  outcome: Exclude<BotAdmissionOutcome, 'admitted'>,
): Promise<Extract<BotAdmitCandidateResult, { admitted: false }>> {
  if (outcome === 'paused' || outcome === 'unmetered') {
    return { admitted: false, ...ADMIT_REFUSALS[outcome] };
  }

  const now = Date.now();
  const latest = service.readRecord();
  const pool: BotDroidPool = candidate.pool ?? 'standard';
  if (outcome === 'at-line' || outcome === 'extra-usage') {
    const resetsAt = await recoveryResetFromLimits({
      service,
      login: candidate.login,
      pool,
      outcome,
      quotaShare: latest.delegation.quotaShare,
      now,
    });
    return {
      admitted: false,
      ...ADMIT_REFUSALS[outcome],
      ...(resetsAt !== undefined ? { resetsAt } : {}),
    };
  }

  return classifyStaleOrConsumedRefusal({
    service,
    login: candidate.login,
    pool,
    observedAt: candidate.observedAt,
    delegation: latest.delegation,
    lastAdmittedAt: latest.admission.lastAdmittedAt[loginKey(candidate.login)],
    now,
  });
}
