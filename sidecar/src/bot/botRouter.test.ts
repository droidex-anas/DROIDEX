import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type { BotLogin, DroidProfile, ModelInfo, ProviderKind } from '@droidex/protocol';
import { AccountUsage } from '../providers/accountUsage.js';
import { STANDARD_POOL, type AfterStandard } from '../providers/droid/factoryUsage.js';
import { HarnessLimits, type HarnessLimitRow } from '../providers/harnessLimits.js';
import { BotService, SAMPLE_MAX_AGE_MS, loginKey } from './BotService.js';
import {
  admitRouteCandidate,
  botHarnessRoles,
  droidModelPool,
  effortForDepth,
  evaluateLoginQuota,
  isBotRoleEnabled,
  resolveLoginQuota,
  routeWork,
  selectDefaultHome,
  type BotDelegationPolicy,
  type BotLoginCatalog,
  type BotProviderAvailability,
  type BotRouteBlockReason,
  type BotRouteInput,
} from './botRouter.js';
import { childRole } from './childScope.js';

const NOW = 1_000_000;
const FRESH_AT = NOW - 5_000;
const RESET_1H = NOW + 3_600_000;
const RESET_2H = NOW + 7_200_000;
const RESET_1D = NOW + 86_400_000;

const model = (
  id: string,
  displayName: string,
  provider: string,
  efforts: NonNullable<ModelInfo['supportedReasoningEfforts']>,
  defaultEffort: NonNullable<ModelInfo['defaultReasoningEffort']>,
  options: { isDefault?: boolean; costTier?: string } = {},
): ModelInfo => ({
  id,
  displayName,
  provider,
  isCustom: false,
  ...(options.isDefault ? { isDefault: true } : {}),
  ...(options.costTier !== undefined ? { costTier: options.costTier } : {}),
  supportedReasoningEfforts: efforts,
  defaultReasoningEffort: defaultEffort,
});

const CLAUDE_OPUS = model(
  'claude-opus-5-5',
  'Claude Opus 5.5',
  'anthropic',
  ['low', 'medium', 'high', 'xhigh', 'max'],
  'high',
  { isDefault: true },
);
const CLAUDE_SONNET = model(
  'claude-sonnet-5',
  'Claude Sonnet 5',
  'anthropic',
  ['low', 'medium', 'high'],
  'medium',
);
const CODEX_SOL = model(
  'gpt-6.2-sol',
  'GPT-6.2 Sol',
  'openai',
  ['minimal', 'low', 'medium', 'high', 'xhigh'],
  'medium',
  { isDefault: true },
);
const DROID_NEON = model(
  'gemini-4-neon',
  'Gemini 4 Neon',
  'google',
  ['low', 'medium', 'high'],
  'high',
  { isDefault: true, costTier: 'standard' },
);
const DROID_GLM_OVERAGE = model(
  'glm-5.3',
  'GLM-5.3',
  'factory',
  ['low', 'medium', 'high'],
  'high',
  {
    costTier: 'overage',
  },
);
const DROID_KIMI_OVERAGE = model('kimi-k3', 'Kimi K3', 'factory', ['low', 'medium'], 'medium', {
  costTier: 'overage',
});
const DROID_LOOKALIKE_STANDARD = model(
  'droid-core',
  'Kimi K2.7 Code (Droid Core)',
  'openai',
  ['low', 'medium'],
  'medium',
);

const delegation = (overrides: Partial<BotDelegationPolicy> = {}): BotDelegationPolicy => ({
  logins: [],
  pins: [],
  depthModels: [],
  unmetered: false,
  extraUsage: false,
  claudeShell: false,
  quotaShare: 90,
  ...overrides,
});

interface WinSpec {
  pool: string | null;
  window: 'five_hour' | 'weekly' | 'monthly' | null;
  usedPct: number;
  resetsAt: number | null;
  observedAt?: number;
}

const win = (
  usedPct: number,
  resetsAt: number | null = RESET_2H,
  window: WinSpec['window'] = 'five_hour',
  pool: string | null = null,
): WinSpec => ({ pool, window, usedPct, resetsAt });

function limitRow(options: {
  harness: ProviderKind;
  profile?: 'main' | DroidProfile | null;
  signedIn?: boolean;
  observedAt?: number;
  afterStandard?: AfterStandard;
  extra?: HarnessLimitRow['extra'];
  unavailable?: HarnessLimitRow['unavailable'];
  windows?: WinSpec[];
}): HarnessLimitRow {
  const profile =
    options.profile !== undefined ? options.profile : options.harness === 'droid' ? 'main' : null;
  const rawWindows = options.windows ?? [
    win(20, RESET_2H, 'five_hour', options.harness === 'droid' ? STANDARD_POOL : null),
  ];
  const first = rawWindows[0];
  return {
    harness: options.harness,
    profile,
    label: profile ?? options.harness,
    signed_in: options.signedIn ?? true,
    usage: rawWindows.length > 0 ? 'known' : 'unknown',
    state: 'room',
    five_hour_used_pct: first?.usedPct ?? null,
    five_hour_resets_at: first?.resetsAt != null ? new Date(first.resetsAt).toISOString() : null,
    weekly_used_pct: null,
    weekly_resets_at: null,
    windows: rawWindows.map((w) => ({
      pool: w.pool,
      window: w.window,
      used_pct: w.usedPct,
      resets_at: w.resetsAt === null ? null : new Date(w.resetsAt).toISOString(),
      ...(w.observedAt !== undefined
        ? { observedAt: w.observedAt }
        : options.observedAt !== undefined
          ? { observedAt: options.observedAt }
          : {}),
    })),
    extra: options.extra ?? null,
    ...(options.observedAt !== undefined ? { observedAt: options.observedAt } : {}),
    ...(options.afterStandard !== undefined ? { afterStandard: options.afterStandard } : {}),
    ...(options.unavailable !== undefined ? { unavailable: options.unavailable } : {}),
    note: null,
  };
}

const availability = (
  overrides: Partial<Record<ProviderKind, BotProviderAvailability>> = {},
): Partial<Record<ProviderKind, BotProviderAvailability>> => ({
  claude: {
    readiness: 'ready',
    defaultModelId: CLAUDE_OPUS.id,
    models: [CLAUDE_OPUS, CLAUDE_SONNET],
  },
  codex: { readiness: 'ready', defaultModelId: CODEX_SOL.id, models: [CODEX_SOL] },
  droid: {
    readiness: 'ready',
    defaultModelId: DROID_NEON.id,
    defaultCoreModelId: DROID_GLM_OVERAGE.id,
    models: [DROID_NEON, DROID_GLM_OVERAGE, DROID_KIMI_OVERAGE],
  },
  ...overrides,
});

const route = (overrides: Partial<BotRouteInput> & Pick<BotRouteInput, 'limits'>) =>
  routeWork({
    kind: 'review',
    depth: 'standard',
    delegation: delegation(),
    availability: availability(),
    now: NOW,
    ...overrides,
  });

const candidateProviders = (result: ReturnType<typeof routeWork>) =>
  result.candidates.map((c) => c.login.provider);

async function tempHistory(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-router-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('default capability matrix gates unproven adapters, Droid writers and Claude writer grant', () => {
  assert.equal(childRole('implement'), 'writer');
  assert.equal(childRole('review'), 'reader');
  assert.equal(childRole('investigate'), 'reader');
  assert.equal(childRole('write'), 'reader');

  const off = delegation({ claudeShell: false });
  assert.equal(isBotRoleEnabled('codex', 'writer', off).enabled, true);
  assert.equal(isBotRoleEnabled('claude', 'reader', off).enabled, true);
  const claudeWriterOff = isBotRoleEnabled('claude', 'writer', off);
  assert.equal(claudeWriterOff.enabled, false);
  assert.equal(claudeWriterOff.blockReason, 'claude-shell-disabled');

  for (const provider of ['opencode', 'devin'] as const) {
    const check = isBotRoleEnabled(provider, 'reader', off);
    assert.equal(check.enabled, false);
    assert.equal(check.blockReason, 'adapter-unproven');
  }
  // Droid contains Home and readers, never a writer (droidBotContainment.ts).
  assert.deepEqual(
    botHarnessRoles('droid', delegation({ claudeShell: true })).map((r) => [r.role, r.proven]),
    [
      ['home', true],
      ['reader', true],
      ['writer', false],
    ],
  );

  assert.equal(botHarnessRoles('claude', off).find((r) => r.role === 'writer')?.proven, false);
  assert.equal(
    botHarnessRoles('claude', delegation({ claudeShell: true })).find((r) => r.role === 'writer')
      ?.proven,
    true,
  );

  const result = route({
    commitmentId: 'c_1',
    kind: 'implement',
    delegation: off,
    limits: [
      limitRow({ harness: 'claude', observedAt: FRESH_AT }),
      limitRow({ harness: 'codex', observedAt: FRESH_AT }),
      limitRow({ harness: 'droid', observedAt: FRESH_AT }),
    ],
  });
  assert.deepEqual(candidateProviders(result), ['codex']);
  const expectedSkipped: Record<string, BotRouteBlockReason> = {
    claude: 'claude-shell-disabled',
    droid: 'adapter-unproven',
  };
  for (const [provider, reason] of Object.entries(expectedSkipped)) {
    assert.equal(result.skipped.find((s) => s.login.provider === provider)?.blockReason, reason);
  }
});

test('selectDefaultHome picks Codex, then Claude Code, then Droid among proven signed-in harnesses', () => {
  const avail = availability();
  assert.deepEqual(
    selectDefaultHome({
      delegation: delegation(),
      limits: [
        limitRow({ harness: 'claude', observedAt: FRESH_AT }),
        limitRow({ harness: 'codex', observedAt: FRESH_AT }),
      ],
      availability: avail,
    }),
    { login: { provider: 'codex' }, modelId: CODEX_SOL.id, reasoningEffort: 'medium' },
  );

  assert.deepEqual(
    selectDefaultHome({
      delegation: delegation(),
      limits: [
        limitRow({ harness: 'codex', signedIn: false }),
        limitRow({ harness: 'claude', observedAt: FRESH_AT }),
      ],
      availability: avail,
    }),
    { login: { provider: 'claude' }, modelId: CLAUDE_OPUS.id, reasoningEffort: 'high' },
  );

  assert.deepEqual(
    selectDefaultHome({
      delegation: delegation(),
      limits: [limitRow({ harness: 'droid', observedAt: FRESH_AT })],
      availability: { droid: avail.droid },
    }),
    { login: { provider: 'droid' }, modelId: DROID_NEON.id, reasoningEffort: 'high' },
  );
});

test('effortForDepth maps standard, deep (below max), and light across advertised efforts', () => {
  assert.equal(effortForDepth(CLAUDE_OPUS, 'standard'), 'high');
  assert.equal(effortForDepth(CLAUDE_OPUS, 'deep'), 'xhigh');
  assert.equal(effortForDepth(CLAUDE_OPUS, 'light'), 'low');
  assert.equal(
    effortForDepth(
      {
        supportedReasoningEfforts: ['low', 'high', 'xhigh', 'ultra'],
        defaultReasoningEffort: 'high',
      },
      'deep',
    ),
    'xhigh',
  );
  assert.equal(effortForDepth(CODEX_SOL, 'standard'), 'medium');
  assert.equal(effortForDepth(CODEX_SOL, 'deep'), 'xhigh');
  assert.equal(effortForDepth(CODEX_SOL, 'light'), 'minimal');
  assert.equal(
    effortForDepth({ supportedReasoningEfforts: ['max'], defaultReasoningEffort: 'max' }, 'deep'),
    'max',
  );
  assert.equal(effortForDepth({ supportedReasoningEfforts: [] }, 'deep'), undefined);
});

test('user pins, depthModels, and disabled logins override routing without silent substitution', () => {
  const limits = [
    limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(60, RESET_2H)] }),
    limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(10, RESET_1H)] }),
  ];

  const pinned = route({
    depth: 'light',
    delegation: delegation({
      pins: [
        {
          kind: 'review',
          login: { provider: 'claude' },
          modelId: CLAUDE_SONNET.id,
          reasoningEffort: 'high',
        },
      ],
    }),
    limits,
  });
  assert.equal(pinned.candidates.length, 1);
  assert.equal(pinned.candidates[0]?.login.provider, 'claude');
  assert.equal(pinned.candidates[0]?.modelId, CLAUDE_SONNET.id);
  assert.equal(pinned.candidates[0]?.reasoningEffort, 'high');
  assert.equal(pinned.skipped.find((s) => s.login.provider === 'codex')?.blockReason, 'not-pinned');

  // Blocked pin surfaces pinned blockReason + resetsAt without substituting Codex.
  const blockedPin = route({
    delegation: delegation({ pins: [{ kind: 'review', login: { provider: 'claude' } }] }),
    limits: [
      limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(95, RESET_2H)] }),
      limits[1]!,
    ],
  });
  assert.equal(blockedPin.candidates.length, 0);
  assert.equal(blockedPin.blockReason, 'at-line');
  assert.equal(blockedPin.earliestResetsAt, RESET_2H);

  // Unsupported pinned effort refuses cleanly.
  const badEffort = route({
    delegation: delegation({
      pins: [
        {
          kind: 'review',
          login: { provider: 'claude' },
          modelId: CLAUDE_SONNET.id,
          reasoningEffort: 'xhigh',
        },
      ],
    }),
    limits,
  });
  assert.equal(badEffort.candidates.length, 0);
  assert.equal(badEffort.blockReason, 'effort-unsupported');

  // depthModels chooses per-(login, depth) model and refuses missing models.
  const depthConfigured = route({
    kind: 'investigate',
    depth: 'light',
    delegation: delegation({
      depthModels: [
        { login: { provider: 'claude' }, depth: 'light', modelId: CLAUDE_SONNET.id },
        { login: { provider: 'codex' }, depth: 'light', modelId: 'missing-model' },
      ],
    }),
    limits,
  });
  assert.equal(depthConfigured.candidates.length, 1);
  assert.equal(depthConfigured.candidates[0]?.modelId, CLAUDE_SONNET.id);
  assert.equal(depthConfigured.candidates[0]?.reasoningEffort, 'low');
  assert.equal(
    depthConfigured.skipped.find((s) => s.login.provider === 'codex')?.blockReason,
    'model-unavailable',
  );

  // Disabled login is skipped with login-disabled.
  const disabled = route({
    kind: 'write',
    delegation: delegation({ logins: [{ login: { provider: 'codex' }, enabled: false }] }),
    limits,
  });
  assert.deepEqual(candidateProviders(disabled), ['claude']);
  assert.equal(
    disabled.skipped.find((s) => s.login.provider === 'codex')?.blockReason,
    'login-disabled',
  );
});

test('ranking honors prefer, independent review harness, continuity, headroom, reset, and spread', () => {
  const twoHarnesses = [
    limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(10, RESET_1H)] }),
    limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(45, RESET_2H)] }),
  ];

  // Independent review harness via authorHarness and via natural-language prefer.
  const review = route({ depth: 'deep', authorHarness: 'codex', limits: twoHarnesses });
  assert.deepEqual(candidateProviders(review), ['claude', 'codex']);
  assert.equal(review.candidates[0]?.reasoningEffort, 'xhigh');
  assert.deepEqual(
    candidateProviders(route({ prefer: 'different from codex', limits: twoHarnesses })),
    ['claude', 'codex'],
  );

  // Continuity beats higher headroom; otherwise higher headroom wins.
  assert.deepEqual(
    candidateProviders(
      route({
        kind: 'investigate',
        continuityLogins: [{ provider: 'claude' }],
        limits: twoHarnesses,
      }),
    ),
    ['claude', 'codex'],
  );
  assert.deepEqual(candidateProviders(route({ kind: 'investigate', limits: twoHarnesses })), [
    'codex',
    'claude',
  ]);

  // Earlier reset wins on tied headroom; lower active count spreads work on tied reset.
  assert.deepEqual(
    candidateProviders(
      route({
        kind: 'investigate',
        limits: [
          limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(40, RESET_2H)] }),
          limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(40, RESET_1H)] }),
        ],
      }),
    ),
    ['claude', 'codex'],
  );
  const spread = route({
    kind: 'investigate',
    activeCounts: new Map([
      ['codex', 2],
      ['claude', 0],
    ]),
    limits: [
      limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(40, RESET_1H)] }),
      limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(40, RESET_1H)] }),
    ],
  });
  assert.deepEqual(candidateProviders(spread), ['claude', 'codex']);
  assert.deepEqual(
    spread.candidates.map((c) => c.rank),
    [1, 2],
  );
});

test('Droid Core detection uses catalog metadata (never regex) and Standard-to-Core fallback honors policy', () => {
  // Catalog metadata (Factory as the provider, a Core `costTier`, or `defaultCoreModelId`) identifies Core.
  assert.equal(droidModelPool({ id: 'glm-5.4', provider: 'factory' }), 'core');
  assert.equal(droidModelPool(DROID_GLM_OVERAGE), 'core');
  assert.equal(droidModelPool({ id: 'm1', costTier: 'Droid Core' }), 'core');
  assert.equal(droidModelPool(DROID_NEON), 'standard');
  assert.equal(droidModelPool(DROID_NEON, DROID_NEON.id), 'core');
  // A model whose id/displayName mentions "Droid Core" without Core catalog metadata stays Standard.
  assert.equal(droidModelPool(DROID_LOOKALIKE_STANDARD), 'standard');

  const droidLogin: BotLogin = { provider: 'droid' };
  const catalogWithCore: BotLoginCatalog = {
    defaultModelId: DROID_NEON.id,
    defaultCoreModelId: DROID_KIMI_OVERAGE.id,
    models: [DROID_NEON, DROID_GLM_OVERAGE, DROID_KIMI_OVERAGE],
  };
  const resolveDroid = (
    row: HarnessLimitRow,
    overrides: Partial<Parameters<typeof resolveLoginQuota>[0]> = {},
  ) =>
    resolveLoginQuota({
      login: droidLogin,
      label: 'Droid',
      row,
      catalog: catalogWithCore,
      model: DROID_NEON,
      explicitModel: false,
      delegation: delegation(),
      admittedAt: undefined,
      now: NOW,
      ...overrides,
    });

  const droidCoreFallbackRow = limitRow({
    harness: 'droid',
    observedAt: FRESH_AT,
    afterStandard: 'droid_core',
    windows: [
      win(100, RESET_2H, 'weekly', STANDARD_POOL),
      win(15, RESET_1D, 'weekly', 'Droid Core'),
    ],
  });

  // Standard at-line with afterStandard: droid_core falls back to defaultCoreModelId on the Core pool.
  const fallback = resolveDroid(droidCoreFallbackRow);
  assert.equal(fallback.ok, true);
  assert.equal(fallback.pool, 'core');
  assert.equal(fallback.fallbackFrom, 'standard');
  assert.equal(fallback.model.id, DROID_KIMI_OVERAGE.id);

  // Without defaultCoreModelId, first model with overage costTier is chosen; lookalike names without metadata fail closed.
  const overageFallback = resolveDroid(droidCoreFallbackRow, {
    catalog: {
      defaultModelId: DROID_NEON.id,
      models: [DROID_NEON, DROID_LOOKALIKE_STANDARD, DROID_GLM_OVERAGE],
    },
  });
  assert.equal(overageFallback.ok, true);
  assert.equal(overageFallback.model.id, DROID_GLM_OVERAGE.id);

  const noCoreMetadata = resolveDroid(droidCoreFallbackRow, {
    catalog: {
      defaultModelId: DROID_NEON.id,
      models: [DROID_NEON, DROID_LOOKALIKE_STANDARD],
    },
  });
  assert.equal(noCoreMetadata.ok, false);
  assert.equal(noCoreMetadata.skipped.blockReason, 'at-line');
  assert.equal(noCoreMetadata.skipped.resetsAt, RESET_2H);

  // afterStandard: refused blocks without Core fallback.
  const refused = resolveDroid({ ...droidCoreFallbackRow, afterStandard: 'refused' });
  assert.equal(refused.ok, false);
  assert.equal(refused.skipped.blockReason, 'at-line');
  assert.equal(refused.skipped.resetsAt, RESET_2H);

  // Pinned or depthModels-selected Standard model is never swapped to Core.
  const explicitStandard = resolveDroid(droidCoreFallbackRow, { explicitModel: true });
  assert.equal(explicitStandard.ok, false);
  assert.equal(explicitStandard.skipped.blockReason, 'at-line');

  // Shared account window blocks both Standard and Core; independent blocked pools report earliest reset.
  const sharedBlocked = resolveDroid(
    limitRow({
      harness: 'droid',
      observedAt: FRESH_AT,
      afterStandard: 'droid_core',
      windows: [
        win(100, RESET_2H, 'weekly', STANDARD_POOL),
        win(10, RESET_1H, 'weekly', 'Droid Core'),
        win(95, RESET_1D, 'monthly', null),
      ],
    }),
  );
  assert.equal(sharedBlocked.ok, false);
  assert.equal(sharedBlocked.skipped.resetsAt, RESET_1D);

  const bothBlocked = resolveDroid(
    limitRow({
      harness: 'droid',
      observedAt: FRESH_AT,
      afterStandard: 'droid_core',
      windows: [
        win(100, RESET_1D, 'weekly', STANDARD_POOL),
        win(95, RESET_1H, 'five_hour', 'Droid Core'),
      ],
    }),
  );
  assert.equal(bothBlocked.ok, false);
  assert.equal(bothBlocked.skipped.resetsAt, RESET_1H);

  // afterStandard: extra_usage requires delegation.extraUsage === true.
  const extraRow = limitRow({
    harness: 'droid',
    observedAt: FRESH_AT,
    afterStandard: 'extra_usage',
    extra: { kind: 'extra_balance', cents: 500 },
    windows: [
      win(100, RESET_2H, 'five_hour', STANDARD_POOL),
      win(30, RESET_1D, 'weekly', STANDARD_POOL),
    ],
  });
  const extraOff = resolveDroid(extraRow, { delegation: delegation({ extraUsage: false }) });
  assert.equal(extraOff.ok, false);
  assert.equal(extraOff.skipped.blockReason, 'extra-usage-disabled');
  assert.equal(extraOff.skipped.resetsAt, RESET_2H);

  const extraOn = resolveDroid(extraRow, { delegation: delegation({ extraUsage: true }) });
  assert.equal(extraOn.ok, true);
  assert.equal(extraOn.quota.usage, 'metered');
  if (extraOn.quota.usage === 'metered') {
    assert.equal(extraOn.quota.usesExtraUsage, true);
    assert.equal(extraOn.quota.headroomPercent, 70);
  }
});

test('a paid balance takes one turn per reading, since it shows no percentage to fill', () => {
  const evalPaid = (admittedAt: number[]) =>
    evaluateLoginQuota({
      row: limitRow({
        harness: 'droid',
        observedAt: FRESH_AT,
        afterStandard: 'extra_usage',
        extra: { kind: 'extra_balance', cents: 500 },
        windows: [
          win(100, RESET_2H, 'five_hour', STANDARD_POOL),
          win(40, RESET_2H, 'weekly', STANDARD_POOL),
        ],
      }),
      pool: 'standard',
      delegation: delegation({ extraUsage: true }),
      admittedAt,
      now: NOW,
    });
  assert.equal(evalPaid([FRESH_AT - 1]).eligible, true);
  assert.equal(evalPaid([FRESH_AT]).eligible, false);
});

test('refuses stale quota samples, readings their turns have filled, pause, and unmetered without grant, returning earliest resetsAt', () => {
  const evalCodex = (row: HarnessLimitRow, admittedAt?: number[]) =>
    evaluateLoginQuota({
      row,
      pool: 'standard',
      delegation: delegation(),
      admittedAt,
      now: NOW,
    });

  const expired = evalCodex(
    limitRow({
      harness: 'codex',
      observedAt: NOW - SAMPLE_MAX_AGE_MS,
      windows: [win(10, RESET_1H)],
    }),
  );
  assert.equal(expired.eligible, false);
  assert.equal(expired.blockReason, 'stale-quota');

  const pastReset = evalCodex(
    limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(10, NOW - 1_000)] }),
  );
  assert.equal(pastReset.eligible, false);
  assert.equal(pastReset.blockReason, 'stale-quota');
  assert.equal(pastReset.resetsAt, undefined);

  const nearLine = limitRow({
    harness: 'codex',
    observedAt: FRESH_AT,
    windows: [win(delegation().quotaShare - 2, RESET_1H)],
  });
  assert.equal(evalCodex(nearLine, [FRESH_AT - 1]).eligible, true);
  const filled = evalCodex(nearLine, [FRESH_AT]);
  assert.equal(filled.eligible, false);
  assert.equal(filled.blockReason, 'stale-quota');

  // Single login waits for later blocking window; across blocked logins, earliest recovery wins.
  const allBlocked = route({
    availability: { claude: availability().claude, codex: availability().codex },
    limits: [
      limitRow({
        harness: 'claude',
        observedAt: FRESH_AT,
        windows: [win(95, RESET_1H), win(92, RESET_1D, 'weekly')],
      }),
      limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(95, RESET_2H)] }),
    ],
  });
  assert.equal(allBlocked.blockReason, 'at-line');
  assert.equal(allBlocked.skipped.find((s) => s.login.provider === 'claude')?.resetsAt, RESET_1D);
  assert.equal(allBlocked.skipped.find((s) => s.login.provider === 'codex')?.resetsAt, RESET_2H);
  assert.equal(allBlocked.earliestResetsAt, RESET_2H);

  // Global pause blocks every login.
  const paused = route({
    paused: true,
    availability: { codex: availability().codex },
    limits: [limitRow({ harness: 'codex', observedAt: FRESH_AT })],
  });
  assert.equal(paused.blockReason, 'paused');

  // Unmetered login blocked without grant, admitted with grant.
  const unmeteredRow = limitRow({
    harness: 'codex',
    unavailable: 'no_plan_limits',
    windows: [],
  });
  assert.equal(
    route({
      delegation: delegation({ unmetered: false }),
      limits: [unmeteredRow],
      availability: { codex: availability().codex },
    }).blockReason,
    'unmetered',
  );
  assert.equal(
    route({
      delegation: delegation({ unmetered: true }),
      limits: [unmeteredRow],
      availability: { codex: availability().codex },
    }).candidates[0]?.usage,
    'unmetered',
  );
});

test('admitRouteCandidate integrates with BotService admission, rechecks policy, and returns blocking recovery reset', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(500_000);
  const directory = await tempHistory(t);
  const reset5h = 900_000;
  const resetWeekly = 5_000_000;

  let codexWeeklyPct = 40;
  let codexWeeklyReset: number | undefined = resetWeekly;
  let claudeReadHook: (() => Promise<void>) | undefined;

  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: async (provider) => {
      if (provider === 'codex') {
        return {
          meters: [
            { id: 'five', window: 'five_hour', usedPercent: 20, resetsAt: reset5h },
            {
              id: 'week',
              window: 'weekly',
              usedPercent: codexWeeklyPct,
              ...(codexWeeklyReset !== undefined ? { resetsAt: codexWeeklyReset } : {}),
            },
          ],
        };
      }
      if (provider === 'claude') {
        if (claudeReadHook) {
          const hook = claudeReadHook;
          claudeReadHook = undefined;
          await hook();
        }
        return {
          meters: [{ id: 'five', window: 'five_hour', usedPercent: 45, resetsAt: reset5h }],
        };
      }
      return { meters: [] };
    },
    emit: () => undefined,
  });
  t.after(() => usage.close());

  const limits = new HarnessLimits(
    usage,
    (p) => p === 'codex' || p === 'claude',
    () => false,
  );
  const service = await BotService.open(directory, () => {}, limits);
  const avail = { codex: availability().codex, claude: availability().claude };
  const routeFromService = (
    rows: readonly HarnessLimitRow[],
    kind: BotRouteInput['kind'] = 'review',
  ) =>
    routeWork({
      kind,
      depth: 'standard',
      delegation: service.readRecord().delegation,
      admittedAt: service.readRecord().admission.admittedAt,
      limits: rows,
      availability: avail,
      now: Date.now(),
    });

  const updateDelegation = async (changes: Partial<BotDelegationPolicy>) => {
    const current = service.readRecord().delegation;
    const { revision, ...policy } = current;
    await service.updateDelegation(revision, { ...policy, ...changes });
  };

  const admit = (
    kind: BotRouteInput['kind'],
    candidate: Parameters<typeof admitRouteCandidate>[0]['candidate'],
  ) => admitRouteCandidate({ service, kind, candidate });

  // Enable claudeShell so routeWork produces a Claude writer candidate, then revoke it before admission.
  await updateDelegation({ claudeShell: true });
  const firstRead = await limits.read(undefined, { immediate: true });
  const claudeWriter = routeFromService(firstRead.harnesses, 'implement').candidates.find(
    (c) => c.login.provider === 'claude',
  );
  assert.ok(claudeWriter);

  await updateDelegation({ claudeShell: false });
  const revokedShell = await admit('implement', claudeWriter);
  assert.equal(revokedShell.admitted, false);
  assert.equal(revokedShell.blockReason, 'claude-shell-disabled');
  // Refusal happened before quota admission, so Claude's sample was NOT consumed.
  assert.equal(service.readRecord().admission.admittedAt['claude'], undefined);

  // Disabling a login or changing pins between route and admission refuses without consuming the sample.
  const codexCandidate = routeFromService(firstRead.harnesses, 'review').candidates.find(
    (c) => c.login.provider === 'codex',
  );
  assert.ok(codexCandidate);

  await updateDelegation({ logins: [{ login: { provider: 'codex' }, enabled: false }] });
  const disabledResult = await admit('review', codexCandidate);
  assert.equal(disabledResult.admitted, false);
  assert.equal(disabledResult.blockReason, 'login-disabled');
  assert.equal(service.readRecord().admission.admittedAt['codex'], undefined);

  for (const pins of [
    [{ kind: 'review' as const, login: { provider: 'claude' as const } }],
    [{ kind: 'review' as const, login: { provider: 'codex' as const }, modelId: 'other-model' }],
    [
      {
        kind: 'review' as const,
        login: { provider: 'codex' as const },
        reasoningEffort: 'xhigh' as const,
      },
    ],
  ]) {
    await updateDelegation({ logins: [], pins });
    const pinRefused = await admit('review', codexCandidate);
    assert.equal(pinRefused.admitted, false);
    assert.equal(pinRefused.blockReason, 'not-pinned');
  }
  assert.equal(service.readRecord().admission.admittedAt['codex'], undefined);

  // Unproven adapter is refused at admission before touching quota.
  await updateDelegation({ pins: [] });
  const unprovenResult = await admit('implement', {
    login: { provider: 'droid' },
    modelId: DROID_NEON.id,
    reasoningEffort: 'high',
    pool: 'standard',
  });
  assert.equal(unprovenResult.admitted, false);
  assert.equal(unprovenResult.blockReason, 'adapter-unproven');

  // Revoking claudeShell while service.admit awaits a quota refresh still refuses launch.
  await updateDelegation({ claudeShell: true });
  claudeReadHook = async () => {
    await updateDelegation({ claudeShell: false });
  };
  t.mock.timers.tick(SAMPLE_MAX_AGE_MS + 5_000);
  const midFlightRevoked = await admit('implement', claudeWriter);
  assert.equal(midFlightRevoked.admitted, false);
  assert.equal(midFlightRevoked.blockReason, 'claude-shell-disabled');

  // One reading admits several turns while there is room under the line.
  t.mock.timers.tick(5_000);
  const freshRead = await limits.read(undefined, { immediate: true });
  const initial = routeFromService(freshRead.harnesses, 'review');
  assert.equal(initial.candidates[0]?.login.provider, 'codex');
  assert.equal(initial.candidates[0]?.resetsAt, reset5h);

  assert.deepEqual(await admit('review', initial.candidates[0]!), { admitted: true });
  assert.deepEqual(await admit('review', initial.candidates[0]!), { admitted: true });

  // Weekly crosses the stop line while 5h stays under: at-line refusal returns weekly recovery reset, NOT candidate's 5h reset.
  t.mock.timers.tick(SAMPLE_MAX_AGE_MS + 5_000);
  codexWeeklyPct = 95;
  const atLine = await admit('review', initial.candidates[0]!);
  assert.equal(atLine.admitted, false);
  assert.equal(atLine.blockReason, 'at-line');
  assert.equal(atLine.resetsAt, resetWeekly);

  // If the blocking weekly window has no reset timestamp, at-line refusal omits resetsAt instead of returning the 5h reset.
  t.mock.timers.tick(SAMPLE_MAX_AGE_MS + 5_000);
  codexWeeklyReset = undefined;
  const unknownRecovery = await admit('review', initial.candidates[0]!);
  assert.equal(unknownRecovery.admitted, false);
  assert.equal(unknownRecovery.blockReason, 'at-line');
  assert.equal(unknownRecovery.resetsAt, undefined);

  const altLogin: BotLogin = { provider: 'droid', droidProfile: 'alt' };
  assert.equal(loginKey(altLogin), 'droid:alt');
});
