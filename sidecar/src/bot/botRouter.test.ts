import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type {
  BotLogin,
  DroidProfile,
  ModelInfo,
  ProviderKind,
  ProviderReadiness,
} from '@droidex/protocol';
import { AccountUsage } from '../providers/accountUsage.js';
import { STANDARD_POOL, type AfterStandard } from '../providers/droid/factoryUsage.js';
import { HarnessLimits, type HarnessLimitRow } from '../providers/harnessLimits.js';
import { BotService } from './BotService.js';
import {
  BOT_QUOTA_SAMPLE_MAX_AGE_MS,
  DEFAULT_BOT_ADAPTER_CAPABILITIES,
  admitRouteCandidate,
  botHarnessRoles,
  botLoginKey,
  botRoleForChildKind,
  droidModelPool,
  effortForDepth,
  evaluateLoginQuota,
  isBotRoleEnabled,
  routeWork,
  selectDefaultHome,
  type BotAdapterCapabilityRegistry,
  type BotDelegationPolicy,
  type BotProviderAvailability,
  type BotRouteBlockReason,
  type BotRouteInput,
} from './botRouter.js';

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
  isDefault = false,
): ModelInfo => ({
  id,
  displayName,
  provider,
  isCustom: false,
  ...(isDefault ? { isDefault: true } : {}),
  supportedReasoningEfforts: efforts,
  defaultReasoningEffort: defaultEffort,
});

const CLAUDE_OPUS = model(
  'claude-opus-5-5',
  'Claude Opus 5.5',
  'anthropic',
  ['low', 'medium', 'high', 'xhigh', 'max'],
  'high',
  true,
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
  true,
);
const DROID_NEON = model(
  'gemini-4-neon',
  'Gemini 4 Neon',
  'google',
  ['low', 'medium', 'high'],
  'high',
  true,
);
const DROID_CORE = model(
  'droid-core',
  'Droid Core',
  'factory',
  ['low', 'medium', 'high'],
  'medium',
);
const DROID_KIMI_CORE = model(
  'kimi-k2.7-code',
  'Kimi K2.7 Code (Droid Core)',
  'factory',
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
    models: [DROID_NEON, DROID_CORE, DROID_KIMI_CORE],
  },
  ...overrides,
});

const capabilitiesWith = (providers: readonly ProviderKind[]): BotAdapterCapabilityRegistry => {
  const next: Record<ProviderKind, BotAdapterCapabilityRegistry[ProviderKind]> = {
    ...DEFAULT_BOT_ADAPTER_CAPABILITIES,
  };
  for (const p of providers) {
    next[p] = {
      home: { proven: true, scope: `${p} home proven` },
      reader: { proven: true, scope: `${p} reader proven` },
      writer: { proven: true, scope: `${p} writer proven` },
    };
  }
  return next;
};

const route = (overrides: Partial<BotRouteInput> & Pick<BotRouteInput, 'limits'>) =>
  routeWork({
    kind: 'review',
    depth: 'standard',
    delegation: delegation(),
    availability: availability(),
    now: NOW,
    ...overrides,
  });

async function tempHistory(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-router-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('default capability matrix gates unproven adapters and Claude writer grant', () => {
  assert.equal(botRoleForChildKind('implement'), 'writer');
  assert.equal(botRoleForChildKind('review'), 'reader');
  assert.equal(botRoleForChildKind('investigate'), 'reader');
  assert.equal(botRoleForChildKind('write'), 'reader');

  const off = delegation({ claudeShell: false });
  assert.equal(isBotRoleEnabled('codex', 'writer', off).enabled, true);
  assert.equal(isBotRoleEnabled('claude', 'reader', off).enabled, true);
  const claudeWriterOff = isBotRoleEnabled('claude', 'writer', off);
  assert.equal(claudeWriterOff.enabled, false);
  assert.equal(claudeWriterOff.blockReason, 'claude-shell-disabled');

  for (const provider of ['droid', 'opencode', 'devin'] as const) {
    const check = isBotRoleEnabled(provider, 'reader', off);
    assert.equal(check.enabled, false);
    assert.equal(check.blockReason, 'adapter-unproven');
  }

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
  assert.deepEqual(
    result.candidates.map((c) => c.login.provider),
    ['codex'],
  );
  const expectedSkipped: Record<string, BotRouteBlockReason> = {
    claude: 'claude-shell-disabled',
    droid: 'adapter-unproven',
  };
  for (const [provider, reason] of Object.entries(expectedSkipped)) {
    assert.equal(result.skipped.find((s) => s.login.provider === provider)?.blockReason, reason);
  }
});

test('selectDefaultHome picks Codex then Claude Code among proven signed-in harnesses', () => {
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

  assert.equal(
    selectDefaultHome({
      delegation: delegation(),
      limits: [limitRow({ harness: 'droid', observedAt: FRESH_AT })],
      availability: { droid: avail.droid },
    }),
    undefined,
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
  assert.deepEqual(
    disabled.candidates.map((c) => c.login.provider),
    ['claude'],
  );
  assert.equal(
    disabled.skipped.find((s) => s.login.provider === 'codex')?.blockReason,
    'login-disabled',
  );
});

test('ranking honors prefer, independent review harness, work-kind preferences, continuity, headroom, reset, and spread', () => {
  const twoHarnesses = [
    limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(10, RESET_1H)] }),
    limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(45, RESET_2H)] }),
  ];

  // Independent review harness via authorHarness and via natural-language prefer.
  const review = route({ depth: 'deep', authorHarness: 'codex', limits: twoHarnesses });
  assert.deepEqual(
    review.candidates.map((c) => c.login.provider),
    ['claude', 'codex'],
  );
  assert.equal(review.candidates[0]?.reasoningEffort, 'xhigh');

  const preferAvoid = route({ prefer: 'different from codex', limits: twoHarnesses });
  assert.deepEqual(
    preferAvoid.candidates.map((c) => c.login.provider),
    ['claude', 'codex'],
  );

  // Work-kind preference orders harnesses before headroom.
  const kindPrefs = route({
    kind: 'implement',
    workKindPreferences: { implement: ['claude', 'codex'] },
    delegation: delegation({ claudeShell: true }),
    limits: twoHarnesses,
  });
  assert.deepEqual(
    kindPrefs.candidates.map((c) => c.login.provider),
    ['claude', 'codex'],
  );

  // Continuity -> headroom -> earliest reset -> active spread, capped at 5 candidates.
  const ordered = route({
    kind: 'investigate',
    delegation: delegation({ unmetered: true }),
    continuityLogins: [{ provider: 'droid', droidProfile: 'alt2' }],
    activeCounts: new Map([
      ['codex', 2],
      ['claude', 0],
    ]),
    limits: [
      limitRow({
        harness: 'droid',
        profile: 'alt2',
        observedAt: FRESH_AT,
        windows: [win(70, RESET_1D, 'five_hour', STANDARD_POOL)],
      }),
      limitRow({
        harness: 'droid',
        profile: 'alt',
        observedAt: FRESH_AT,
        windows: [win(15, RESET_1D, 'five_hour', STANDARD_POOL)],
      }),
      limitRow({
        harness: 'droid',
        profile: 'main',
        observedAt: FRESH_AT,
        windows: [win(40, RESET_1D, 'five_hour', STANDARD_POOL)],
      }),
      limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(40, RESET_1H)] }),
      limitRow({ harness: 'claude', observedAt: FRESH_AT, windows: [win(40, RESET_1H)] }),
      limitRow({ harness: 'opencode', unavailable: 'no_plan_limits', windows: [] }),
    ],
    availability: availability({
      opencode: {
        readiness: 'ready',
        defaultModelId: 'oc-1',
        models: [{ id: 'oc-1', displayName: 'OC-1', isCustom: false }],
      },
    }),
    capabilities: capabilitiesWith(['droid', 'opencode']),
  });
  assert.deepEqual(
    ordered.candidates.map((c) => botLoginKey(c.login)),
    ['droid:alt2', 'droid:alt', 'claude', 'codex', 'droid'],
  );
  assert.deepEqual(
    ordered.candidates.map((c) => c.rank),
    [1, 2, 3, 4, 5],
  );
});

test('Droid Standard to Core fallback honors afterStandard, shared windows, pins, and extraUsage', () => {
  const caps = capabilitiesWith(['droid']);
  const droidOnly = { droid: availability().droid };
  const routeDroid = (overrides: Partial<BotRouteInput> & Pick<BotRouteInput, 'limits'>) =>
    route({ availability: droidOnly, capabilities: caps, ...overrides });

  assert.equal(droidModelPool(DROID_CORE), 'core');
  assert.equal(droidModelPool(DROID_KIMI_CORE), 'core');
  assert.equal(droidModelPool(DROID_NEON), 'standard');
  assert.equal(droidModelPool(DROID_NEON, [DROID_NEON.id]), 'core');

  // Main falls back to Core while Alt stays on Standard and ranks ahead.
  const fallback = routeDroid({
    limits: [
      limitRow({
        harness: 'droid',
        profile: 'main',
        observedAt: FRESH_AT,
        afterStandard: 'droid_core',
        windows: [
          win(100, RESET_2H, 'weekly', STANDARD_POOL),
          win(15, RESET_1D, 'weekly', 'Droid Core'),
        ],
      }),
      limitRow({
        harness: 'droid',
        profile: 'alt',
        observedAt: FRESH_AT,
        afterStandard: 'droid_core',
        windows: [
          win(55, RESET_1D, 'weekly', STANDARD_POOL),
          win(10, RESET_1D, 'weekly', 'Droid Core'),
        ],
      }),
    ],
  });
  assert.equal(botLoginKey(fallback.candidates[0]!.login), 'droid:alt');
  assert.equal(fallback.candidates[0]?.pool, 'standard');
  assert.equal(botLoginKey(fallback.candidates[1]!.login), 'droid');
  assert.equal(fallback.candidates[1]?.pool, 'core');
  assert.equal(fallback.candidates[1]?.fallbackFrom, 'standard');
  assert.equal(fallback.candidates[1]?.modelId, DROID_CORE.id);

  // afterStandard: refused blocks without Core fallback.
  const refused = routeDroid({
    limits: [
      limitRow({
        harness: 'droid',
        observedAt: FRESH_AT,
        afterStandard: 'refused',
        windows: [
          win(100, RESET_2H, 'weekly', STANDARD_POOL),
          win(10, RESET_1D, 'weekly', 'Droid Core'),
        ],
      }),
    ],
  });
  assert.equal(refused.candidates.length, 0);
  assert.equal(refused.blockReason, 'at-line');
  assert.equal(refused.earliestResetsAt, RESET_2H);

  // Pinned Standard model is never swapped to Core.
  const pinnedStandard = routeDroid({
    delegation: delegation({
      pins: [{ kind: 'review', login: { provider: 'droid' }, modelId: DROID_NEON.id }],
    }),
    limits: [
      limitRow({
        harness: 'droid',
        observedAt: FRESH_AT,
        afterStandard: 'droid_core',
        windows: [
          win(100, RESET_2H, 'weekly', STANDARD_POOL),
          win(10, RESET_1D, 'weekly', 'Droid Core'),
        ],
      }),
    ],
  });
  assert.equal(pinnedStandard.candidates.length, 0);
  assert.equal(pinnedStandard.blockReason, 'at-line');

  // Shared account window blocks both Standard and Core; independent blocked pools report earliest reset.
  const sharedBlocked = routeDroid({
    limits: [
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
    ],
  });
  assert.equal(sharedBlocked.candidates.length, 0);
  assert.equal(sharedBlocked.earliestResetsAt, RESET_1D);

  const bothBlocked = routeDroid({
    limits: [
      limitRow({
        harness: 'droid',
        observedAt: FRESH_AT,
        afterStandard: 'droid_core',
        windows: [
          win(100, RESET_1D, 'weekly', STANDARD_POOL),
          win(95, RESET_1H, 'five_hour', 'Droid Core'),
        ],
      }),
    ],
  });
  assert.equal(bothBlocked.candidates.length, 0);
  assert.equal(bothBlocked.earliestResetsAt, RESET_1H);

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
  const extraOff = routeDroid({
    delegation: delegation({ extraUsage: false }),
    limits: [extraRow],
  });
  assert.equal(extraOff.blockReason, 'extra-usage-disabled');
  assert.equal(extraOff.earliestResetsAt, RESET_2H);

  const extraOn = routeDroid({ delegation: delegation({ extraUsage: true }), limits: [extraRow] });
  assert.equal(extraOn.candidates[0]?.usesExtraUsage, true);
  assert.equal(extraOn.candidates[0]?.headroomPercent, 70);
});

test('refuses stale quota samples, consumed admissions, pause, and unmetered without grant, returning earliest resetsAt', () => {
  const policy = delegation();

  const expired = evaluateLoginQuota({
    row: limitRow({
      harness: 'codex',
      observedAt: NOW - BOT_QUOTA_SAMPLE_MAX_AGE_MS,
      windows: [win(10, RESET_1H)],
    }),
    pool: 'standard',
    delegation: policy,
    lastAdmittedAt: undefined,
    now: NOW,
  });
  assert.equal(expired.eligible, false);
  assert.equal(expired.blockReason, 'stale-quota');

  const pastReset = evaluateLoginQuota({
    row: limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(10, NOW - 1_000)] }),
    pool: 'standard',
    delegation: policy,
    lastAdmittedAt: undefined,
    now: NOW,
  });
  assert.equal(pastReset.eligible, false);
  assert.equal(pastReset.blockReason, 'stale-quota');
  assert.equal(pastReset.resetsAt, undefined);

  const consumed = evaluateLoginQuota({
    row: limitRow({ harness: 'codex', observedAt: FRESH_AT, windows: [win(10, RESET_1H)] }),
    pool: 'standard',
    delegation: policy,
    lastAdmittedAt: FRESH_AT,
    now: NOW,
  });
  assert.equal(consumed.eligible, false);
  assert.equal(consumed.blockReason, 'admission-consumed');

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

  // Unmetered harness blocked without grant, admitted with grant.
  const unmeteredAvail: Partial<Record<ProviderKind, BotProviderAvailability>> = {
    opencode: {
      readiness: 'ready' as ProviderReadiness,
      defaultModelId: 'oc-1',
      models: [{ id: 'oc-1', displayName: 'OC-1', isCustom: false }],
    },
  };
  const unmeteredRow = limitRow({
    harness: 'opencode',
    unavailable: 'no_plan_limits',
    windows: [],
  });
  assert.equal(
    route({
      delegation: delegation({ unmetered: false }),
      limits: [unmeteredRow],
      availability: unmeteredAvail,
      capabilities: capabilitiesWith(['opencode']),
    }).blockReason,
    'unmetered',
  );
  assert.equal(
    route({
      delegation: delegation({ unmetered: true }),
      limits: [unmeteredRow],
      availability: unmeteredAvail,
      capabilities: capabilitiesWith(['opencode']),
    }).candidates[0]?.usage,
    'unmetered',
  );
});

test('admitRouteCandidate integrates with BotService admission and prevents double-spend on one sample', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.setTime(500_000);
  const directory = await tempHistory(t);
  const resetsAt = 900_000;

  const usage = new AccountUsage({
    liveSession: () => undefined,
    readWithoutSession: (provider) => {
      if (provider === 'codex') {
        return Promise.resolve({
          meters: [{ id: 'five', window: 'five_hour', usedPercent: 20, resetsAt }],
        });
      }
      if (provider === 'claude') {
        return Promise.resolve({
          meters: [{ id: 'five', window: 'five_hour', usedPercent: 45, resetsAt }],
        });
      }
      return Promise.resolve({ meters: [] });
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
  const routeFromService = (rows: readonly HarnessLimitRow[]) =>
    routeWork({
      kind: 'review',
      depth: 'standard',
      delegation: service.readRecord().delegation,
      lastAdmittedAt: service.readRecord().admission.lastAdmittedAt,
      limits: rows,
      availability: avail,
      now: Date.now(),
    });

  const firstRead = await limits.read(undefined, { immediate: true });
  const initial = routeFromService(firstRead.harnesses);
  assert.deepEqual(
    initial.candidates.map((c) => c.login.provider),
    ['codex', 'claude'],
  );

  assert.deepEqual(await admitRouteCandidate(service, initial.candidates[0]!, Date.now()), {
    admitted: true,
  });

  // Immediate reuse of the same sample fails closed as admission-consumed.
  const second = await admitRouteCandidate(service, initial.candidates[0]!, Date.now());
  assert.equal(second.admitted, false);
  assert.equal(second.blockReason, 'admission-consumed');

  // Re-routing against BotService's persisted lastAdmittedAt skips Codex and promotes Claude.
  const rerouted = routeFromService(firstRead.harnesses);
  assert.deepEqual(
    rerouted.candidates.map((c) => c.login.provider),
    ['claude'],
  );
  assert.equal(
    rerouted.skipped.find((s) => s.login.provider === 'codex')?.blockReason,
    'admission-consumed',
  );

  // Fresh sample past lastAdmittedAt re-enables Codex.
  t.mock.timers.tick(5_000);
  const refreshed = await limits.read(undefined, { immediate: true });
  const afterRefresh = routeFromService(refreshed.harnesses);
  assert.equal(afterRefresh.candidates[0]?.login.provider, 'codex');
  assert.deepEqual(await admitRouteCandidate(service, afterRefresh.candidates[0]!, Date.now()), {
    admitted: true,
  });

  const altLogin: BotLogin = { provider: 'droid', droidProfile: 'alt' };
  assert.equal(botLoginKey(altLogin), 'droid:alt');
});
