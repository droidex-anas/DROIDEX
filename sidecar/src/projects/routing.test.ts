import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderKind } from '@droidex/protocol';
import { harnessNames } from '../providers/providerKind.js';
import { parsePlan, parseTeam, type Parsed } from './formats.js';
import { classifyModelCost, routeTask } from './routing.js';

type Input = Parameters<typeof routeTask>[0];
type Limit = Input['limits'][number];
const early = '2026-11-12T05:10:00.000Z';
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

const availability = {
  claude: { installed: true, defaultModel: 'claude-opus-5-5' },
  codex: { installed: true, defaultModel: 'gpt-6.1-sol' },
  droid: { installed: true, defaultModel: 'gpt-6-luna' },
  opencode: { installed: true, defaultModel: 'unlisted' },
  devin: { installed: true, defaultModel: 'auto', freeModel: true },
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
      formatResetTime: (iso) => (iso === early ? '5:10 AM' : '9:00 AM'),
    },
  );
  assert.deepEqual(result.options, []);
  assert.deepEqual(result.skipped, [
    { harness: 'codex', reason: 'Codex (81% used, resets 5:10 AM)' },
    { harness: 'claude', reason: 'Claude Code (90% used)' },
    { harness: 'droid', reason: 'Droid (100% used)' },
  ]);
});

test('orders by the most used window’s reset, then room, then undated room, then unknown usage', () => {
  const result = route([
    row('opencode'),
    row('devin'),
    room('droid', 0),
    { ...room('codex', 10, early), weekly_used_pct: 70, weekly_resets_at: late },
    { ...room('claude', 20, late), weekly_used_pct: 20, weekly_resets_at: early },
  ]);
  assert.deepEqual(
    result.options.map(({ reason }) => reason),
    [
      'Claude Code (80% left)',
      'Codex (30% left)',
      'Droid (100% left)',
      'Devin (usage unknown, free model)',
      'OpenCode (usage unknown)',
    ],
  );
  assert.equal(result.options[4].usage, 'unknown');
  assert.equal(result.options[4].left_pct, null);
  assert.equal(result.options[4].resets_at, null);
  const tied = route([room('droid', 30, early), room('claude', 20, early)]);
  assert.deepEqual(
    tied.options.map(({ harness }) => harness),
    ['claude', 'droid'],
  );
});

test('uses the latest catalog rate inside a cost bucket and ranks explicit free before paid and unpriced', () => {
  assert.deepEqual(classifyModelCost('gpt-5.6-luna'), {
    cost: 'low',
    inputMicrousdPerMtok: 200_000,
  });
  const result = route([row('opencode'), row('claude'), row('codex'), row('droid'), row('devin')], {
    availability: {
      ...availability,
      codex: { installed: true, defaultModel: 'gpt-5.6-luna' },
      devin: { installed: true, defaultModel: 'gpt-6-astra', freeModel: true },
    },
  });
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
    { availability: { ...availability, opencode: { ...availability.opencode, installed: false } } },
  );
  assert.deepEqual(result.skipped, [
    { harness: 'opencode', reason: 'OpenCode (not installed)' },
    { harness: 'devin', reason: 'Devin (not signed in)' },
    { harness: 'droid', reason: 'Droid Main (not signed in)' },
    { harness: 'droid', reason: 'Droid Alt (not signed in)' },
  ]);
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
