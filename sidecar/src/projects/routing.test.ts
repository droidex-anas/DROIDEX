import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderKind } from '@droidex/protocol';
import { harnessNames } from '../providers/providerKind.js';
import { parsePlan, parseTeam, type Parsed } from './formats.js';
import { routeTask } from './routing.js';

type Input = Parameters<typeof routeTask>[0];
type Limit = Input['limits'][number];
const early = '2026-11-12T05:10:00.000Z';
const next = '2026-11-12T06:10:00.000Z';
const late = '2026-11-13T09:00:00.000Z';

function parsed<T>(result: Parsed<T>) {
  if (!result.ok) assert.fail(result.problems.join('\n'));
  return result.value;
}

const plan = parsed(
  parsePlan(`# PLAN
goal: Publish a release
## T1: Build the app
owner: builder
harness: claude
order: 1
done when: tests pass
assumptions: none
## T2: Review the app
owner: reviewer
harness: codex
reviews: T1
order: 2
done when: review posted
assumptions: none
## T3: Draft NOTES for the release, including fixes
owner: Writer
harness: droid
order: 1
done when: notes are ready
assumptions: none
`),
);

function team(lines = '') {
  return parsed(parseTeam(`# TEAM\n## Rules\n## Decisions\n## Routing\n${lines}`));
}

const availability: Input['availability'] = {
  claude: { readiness: 'ready', defaultModel: 'claude-opus-5-5' },
  codex: { readiness: 'ready', defaultModel: 'gpt-6.1-sol' },
  droid: { readiness: 'ready', defaultModel: 'gpt-6-luna' },
  opencode: { readiness: 'ready', defaultModel: 'unlisted' },
  devin: { readiness: 'ready', defaultModel: 'auto', freeModel: true },
  grok: { readiness: 'ready', defaultModel: 'grok-4.7' },
  copilot: { readiness: 'ready', defaultModel: 'auto' },
};

function row(harness: ProviderKind, fields: Partial<Limit> = {}): Limit {
  return {
    harness,
    label: harness === 'droid' ? 'Main' : harnessNames[harness],
    profile: harness === 'droid' ? 'main' : null,
    signed_in: true,
    usage: 'unknown',
    state: 'unknown',
    five_hour_used_pct: null,
    five_hour_resets_at: null,
    weekly_used_pct: null,
    weekly_resets_at: null,
    windows: [],
    extra: null,
    note: null,
    ...fields,
  };
}

function room(harness: ProviderKind, used: number, reset: string | null = null) {
  return row(harness, {
    usage: 'known',
    state: 'room',
    five_hour_used_pct: used,
    five_hour_resets_at: reset,
  });
}

function route(limits: Limit[], overrides: Partial<Input> = {}) {
  const result = routeTask({
    taskId: 'T3',
    plan,
    team: team(),
    limits,
    availability,
    ...overrides,
  });
  for (const { reason } of result.options) assert.ok(Array.from(reason).length <= 40, reason);
  return result;
}

test('matches owner or all title words, keeping the first mention across applicable lines', () => {
  const result = route(
    [room('claude', 36, early), room('codex', 60, late), row('devin'), row('opencode')],
    {
      team: team(`- write: claude
- note: claude
- release checklist: claude
- WRITER: codex, opencode
- Release notes: devin, codex`),
    },
  );
  assert.equal(result.task, 'T3');
  assert.equal(result.kind, 'Writer');
  assert.deepEqual(
    result.options.map(({ harness }) => harness),
    ['codex', 'opencode', 'devin', 'claude'],
  );
  assert.deepEqual(result.options[0], {
    rank: 1,
    harness: 'codex',
    profile: null,
    model: 'gpt-6.1-sol',
    reason: 'Codex (TEAM.md prefers it, 40% left)',
    usage: 'known',
    left_pct: 40,
    resets_at: late,
    cost: 'medium',
  });
});

test('matches C++ and C# as distinct title words', () => {
  for (const [language, expected] of [
    ['C#', ['claude', 'codex', 'opencode']],
    ['C++', ['opencode', 'codex', 'claude']],
  ] as const) {
    const result = route([row('opencode'), row('claude'), room('codex', 10)], {
      plan: {
        ...plan,
        tasks: plan.tasks.map((task) =>
          task.id === 'T3' ? { ...task, title: `Fix the ${language} parser` } : task,
        ),
      },
      team: team('- C++: opencode\n- C#: claude'),
    });
    assert.deepEqual(
      result.options.map(({ harness }) => harness),
      expected,
    );
  }
});

test('allows 80% over five hours and 89% weekly, including a weekly-only account', () => {
  const result = route([
    room('codex', 80, late),
    row('claude', { usage: 'known', state: 'room', weekly_used_pct: 89, weekly_resets_at: early }),
  ]);
  assert.deepEqual(
    result.options.map(({ harness, left_pct, resets_at }) => [harness, left_pct, resets_at]),
    [
      ['claude', 11, early],
      ['codex', 20, late],
    ],
  );
});

test('skips above 80% over five hours or at 90% weekly even when preferred, citing the blocking reset', () => {
  const result = route(
    [
      { ...room('codex', 81, early), state: 'near', weekly_used_pct: 89, weekly_resets_at: late },
      { ...room('claude', 20, early), state: 'near', weekly_used_pct: 90 },
      { ...room('droid', 100), state: 'over' },
    ],
    {
      team: team('- writer: codex, claude'),
    },
  );
  assert.deepEqual(result.options, []);
  const reset = new Date(early).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  assert.deepEqual(result.skipped, [
    { harness: 'codex', reason: `Codex (81% used, resets ${reset})` },
    { harness: 'claude', reason: 'Claude Code (90% used)' },
    { harness: 'droid', reason: 'Droid (100% used)' },
  ]);
});

test('orders by the soonest known reset regardless of which window has least room', () => {
  const result = route([
    row('opencode'),
    row('devin'),
    room('droid', 0),
    { ...room('codex', 10, early), weekly_used_pct: 70, weekly_resets_at: late },
    { ...room('claude', 30, late), weekly_used_pct: 20, weekly_resets_at: next },
  ]);
  assert.deepEqual(
    result.options.map(({ reason, resets_at }) => [reason, resets_at]),
    [
      ['Codex (30% left)', early],
      ['Claude Code (70% left)', next],
      ['Droid (100% left)', null],
      ['Devin (usage unknown, free model)', null],
      ['OpenCode (usage unknown)', null],
    ],
  );
  assert.equal(result.options[4].usage, 'unknown');
  assert.deepEqual(
    result.options.map(({ left_pct }) => left_pct),
    [30, 70, 100, null, null],
  );
});

test('on reset ties, prefers cheaper models before considering room', () => {
  const tied = route([
    room('claude', 20, early),
    room('droid', 30, early),
    { ...room('droid', 25, early), profile: 'alt', label: 'Alt' },
  ]);
  assert.deepEqual(
    tied.options.map(({ harness, profile }) => [harness, profile]),
    [
      ['droid', 'alt'],
      ['droid', 'main'],
      ['claude', null],
    ],
  );
});

test('on reset and input rate ties, prefers cheaper output before considering room', () => {
  const result = route([room('codex', 10, early), room('claude', 20, early)], {
    availability: {
      ...availability,
      codex: { readiness: 'ready', defaultModel: 'gpt-5.6-terra' },
      claude: { readiness: 'ready', defaultModel: 'claude-sonnet-5' },
    },
  });
  assert.deepEqual(
    result.options.map(({ harness }) => harness),
    ['claude', 'codex'],
  );
});

test('prices provider prefixes and bracket suffixes without changing launch IDs', () => {
  const result = route([row('opencode'), row('claude'), row('codex')], {
    availability: {
      ...availability,
      opencode: { readiness: 'ready', defaultModel: 'openai/gpt-6.1-sol' },
      claude: { readiness: 'ready', defaultModel: 'claude-sonnet-5[1m]' },
      codex: { readiness: 'ready', defaultModel: 'openai/gpt-6.1-sol[preview]' },
    },
  });
  assert.deepEqual(
    result.options.map(({ model, cost }) => [model, cost]),
    [
      ['openai/gpt-6.1-sol', 'medium'],
      ['claude-sonnet-5[1m]', 'medium'],
      ['openai/gpt-6.1-sol[preview]', 'medium'],
    ],
  );
});

test('uses the latest catalog rate inside a cost bucket and ranks explicit free before paid and unpriced', () => {
  const result = route(
    [
      room('opencode', 10),
      room('claude', 10),
      room('codex', 10),
      room('droid', 20),
      room('devin', 30),
    ],
    {
      availability: {
        ...availability,
        codex: { readiness: 'ready', defaultModel: 'gpt-5.6-luna' },
        devin: { readiness: 'ready', defaultModel: 'gpt-6-astra', freeModel: true },
      },
    },
  );
  assert.deepEqual(
    result.options.map(({ harness, cost }) => [harness, cost]),
    [
      ['devin', 'free'],
      ['droid', 'low'],
      ['codex', 'low'],
      ['claude', 'high'],
      ['opencode', 'unknown'],
    ],
  );
});

test('keeps builder and reviewer apart whichever task is being routed', () => {
  const limits = [row('claude'), row('codex')];
  assert.deepEqual(route(limits, { taskId: 'T2' }).skipped, [
    { harness: 'claude', reason: 'Claude Code (builds T1, which this reviews)' },
  ]);
  assert.deepEqual(route(limits, { taskId: 'T1' }).skipped, [
    { harness: 'codex', reason: 'Codex (reviews this task in T2)' },
  ]);
});

test('distinguishes missing installations from missing sign-ins and labels skipped profiles', () => {
  const result = route(
    [
      row('opencode', { signed_in: false }),
      row('devin', { signed_in: false }),
      row('droid', { signed_in: false }),
      row('droid', { profile: 'alt', label: 'Alt', signed_in: false }),
    ],
    {
      availability: {
        ...availability,
        opencode: { ...availability.opencode, readiness: 'missing' },
      },
    },
  );
  assert.deepEqual(result.skipped, [
    { harness: 'opencode', reason: 'OpenCode (not installed)' },
    { harness: 'devin', reason: 'Devin (not signed in)' },
    { harness: 'droid', reason: 'Droid Main (not signed in)' },
    { harness: 'droid', reason: 'Droid Alt (not signed in)' },
  ]);
});

test('a pending probe is not a failed sign-in, and renewal is specific to the Droid login', () => {
  const result = route(
    [
      row('codex', { signed_in: false }),
      row('droid', { signed_in: false }),
      row('droid', { profile: 'alt', label: 'Alt', signed_in: false }),
      room('claude', 30),
    ],
    {
      availability: {
        ...availability,
        codex: { readiness: undefined },
        droid: { ...availability.droid, renewableLogins: new Set(['alt']) },
      },
    },
  );
  assert.deepEqual(result.skipped, [
    { harness: 'codex', reason: 'Codex (status still loading)' },
    { harness: 'droid', reason: 'Droid Main (not signed in)' },
  ]);
  assert.deepEqual(
    result.options.map(({ profile, usage, left_pct }) => [profile, usage, left_pct]),
    [
      [null, 'known', 70],
      ['alt', 'unknown', null],
    ],
  );
});

test('uses each profile’s own model and cost, and never ranks a missing model', () => {
  const result = route(
    [row('droid'), row('droid', { profile: 'alt', label: 'Alt' }), row('codex')],
    {
      availability: {
        ...availability,
        droid: {
          ...availability.droid,
          profileModels: new Map([['alt', { defaultModel: 'alt-only', freeModel: true }]]),
        },
        codex: { readiness: 'ready', defaultModel: '' },
      },
    },
  );
  assert.deepEqual(
    result.options.map(({ profile, model, cost }) => [profile, model, cost]),
    [
      ['alt', 'alt-only', 'free'],
      ['main', 'gpt-6-luna', 'low'],
    ],
  );
  assert.deepEqual(result.skipped, [{ harness: 'codex', reason: 'Codex (no models available)' }]);
});

test('ranks Droid profiles separately and caps the ranked list after considering every row', () => {
  const result = route([
    row('opencode'),
    row('devin'),
    room('droid', 10),
    room('codex', 30),
    room('claude', 45),
    { ...room('droid', 36, early), profile: 'alt', label: 'Alt' },
  ]);
  assert.deepEqual(
    result.options.map(({ rank, harness, profile }) => [rank, harness, profile]),
    [
      [1, 'droid', 'alt'],
      [2, 'droid', 'main'],
      [3, 'codex', null],
      [4, 'claude', null],
      [5, 'devin', null],
    ],
  );
  assert.equal(result.options[0].reason, 'Droid Alt (64% left)');
});

test('shortens long profile labels by code point without cutting off the usage', () => {
  const label = '𐐀'.repeat(50);
  const result = route([{ ...room('droid', 36), profile: 'alt', label }], {
    team: team('- writer: droid'),
  });
  assert.match(result.options[0].reason, /^Droid 𐐀+… \(64% left\)$/u);
});

test('refuses a task missing from the plan', () => {
  assert.throws(() => route([], { taskId: 'T7' }), { message: 'T7 is not in PLAN.md.' });
});
