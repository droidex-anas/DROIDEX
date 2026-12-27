import { PrimaryTurnState } from './PrimaryTurnState.js';
import assert from 'node:assert/strict';
import test from 'node:test';

import type { LiveSession } from './SessionLifecycle.js';
import {
  retirableSessions,
  SESSION_RUNTIME_IDLE_RETIREMENT_MS,
  SessionRuntimeRetirement,
  type SessionRetirementFacts,
  type SessionRuntimeRetirementDependencies,
} from './sessionRuntimeRetirement.js';
import { fakeProviderSession, FakeFactorySession } from './testing/fakeFactoryRuntime.js';
import { sessionSummary } from './testing/sessionSummaryFixture.js';

const IDLE_MS = SESSION_RUNTIME_IDLE_RETIREMENT_MS;

function facts(
  appSessionId: string,
  idleSince: number,
  patch: Partial<SessionRetirementFacts> = {},
): SessionRetirementFacts {
  return {
    appSessionId,
    idleSince,
    phase: 'paused',
    streaming: false,
    compacting: false,
    queuedSends: 0,
    interrupting: false,
    closing: false,
    coolingDown: false,
    onScreen: false,
    hasUnsettledChildren: false,
    hasOpenBrowser: false,
    hasPendingSettings: false,
    hasAgentProcesses: false,
    hasLiveVoice: false,
    hasAppQuestion: false,
    hasOpenQuestion: false,
    isHeld: false,
    ...patch,
  };
}

test('a session on screen, with work, unsaved intent, or a resource in use is never retirable', () => {
  const forever = 1_000 + IDLE_MS * 100;
  const blocked: [string, Partial<SessionRetirementFacts>][] = [
    ['on-screen', { onScreen: true }],
    ['mid-turn', { streaming: true }],
    ['taking-in-its-first-prompt', { phase: 'intake' }],
    ['compacting', { compacting: true }],
    ['queued-prompt', { queuedSends: 1 }],
    ['interrupting', { interrupting: true }],
    ['already-closing', { closing: true }],
    ['children-working', { hasUnsettledChildren: true }],
    ['browser-open', { hasOpenBrowser: true }],
    ['unapplied-model-choice', { hasPendingSettings: true }],
    ['agent-processes-running', { hasAgentProcesses: true }],
    ['asking-about-an-app', { hasAppQuestion: true }],
  ];

  for (const [label, patch] of blocked) {
    assert.deepEqual(
      retirableSessions([facts(label, 1_000, patch)], forever, IDLE_MS),
      [],
      `${label} must never be retired`,
    );
  }
});

interface OwnerHarness {
  owner: SessionRuntimeRetirement;
  retired: string[];
  errors: { appSessionId: string; message: string }[];
  live: Map<string, LiveSession>;
  clock: { now: number };
  // Reports these chats as the ones on screen, replacing the previous report.
  show(...appSessionIds: string[]): void;
  add(appSessionId: string, updatedAt: number, patch?: Partial<LiveSession>): LiveSession;
}

function liveSession(appSessionId: string, updatedAt: number): LiveSession {
  const summary = sessionSummary({ appSessionId, autonomy: 'off', streaming: false, updatedAt });
  const droid = new FakeFactorySession(appSessionId, {}, []);
  return {
    summary,
    session: fakeProviderSession(appSessionId, droid),
    droid,
    turn: new PrimaryTurnState(),
    autoCompacting: false,
    mcpServers: [],
    mcpConfigs: [],
  };
}

function ownerHarness(overrides: Partial<SessionRuntimeRetirementDependencies> = {}): OwnerHarness {
  const retired: string[] = [];
  const errors: { appSessionId: string; message: string }[] = [];
  const live = new Map<string, LiveSession>();
  let onScreen: ReadonlySet<string> | null = null;
  const clock = { now: 10_000 };
  const owner = new SessionRuntimeRetirement({
    liveSessions: () => [...live.values()],
    onScreenAppSessionIds: () => onScreen,
    hasUnsettledChildren: () => false,
    hasOpenBrowser: () => false,
    hasPendingSettings: () => false,
    hasAgentProcesses: () => false,
    hasOwnedProcesses: async () => false,
    hasLiveVoice: () => false,
    hasAppQuestion: () => false,
    hasOpenQuestion: () => false,
    retire: (appSessionId) => {
      retired.push(appSessionId);
      live.delete(appSessionId);
      return Promise.resolve();
    },
    emitError: (appSessionId, message) => errors.push({ appSessionId, message }),
    idleMs: IDLE_MS,
    now: () => clock.now,
    ...overrides,
  });
  return {
    owner,
    retired,
    errors,
    live,
    clock,
    show(...appSessionIds) {
      const previous = onScreen;
      onScreen = new Set(appSessionIds);
      owner.noteOnScreen(previous);
    },
    add(appSessionId, updatedAt, patch = {}) {
      const session = Object.assign(liveSession(appSessionId, updatedAt), patch);
      live.set(appSessionId, session);
      return session;
    },
  };
}

test('cleanup rechecks runtime ownership after fresh process discovery yields', async () => {
  let finish!: (hasWork: boolean) => void;
  const discovery = new Promise<boolean>((resolve) => {
    finish = resolve;
  });
  const h = ownerHarness({ hasOwnedProcesses: () => discovery });
  const original = h.add('session', 1_000);
  h.show();
  try {
    const releasing = h.owner.releaseIfRetirable('session');
    original.turn.beginTypedTurn();
    finish(false);
    assert.equal(await releasing, false);
    assert.deepEqual(h.retired, []);
  } finally {
    h.owner.stop();
  }
});

test('only one settled off-screen runtime stays warm, longest idle released first', async () => {
  const h = ownerHarness();
  try {
    h.add('newest', 4_000);
    h.add('oldest', 1_000);
    h.add('second', 2_000);
    h.add('third', 3_000);
    h.add('visible', 0);
    h.add('working', 0).turn.beginTypedTurn();
    h.show('visible');

    assert.equal(h.owner.armedFor(), h.clock.now, 'exceeding the cap arms an immediate sweep');
    await h.owner.sweep();
    assert.deepEqual(h.retired, ['oldest', 'second', 'third']);

    h.clock.now = 4_000 + IDLE_MS - 1;
    await h.owner.sweep();
    assert.deepEqual(
      h.retired,
      ['oldest', 'second', 'third'],
      'the remaining runtime keeps its idle budget',
    );

    h.clock.now = 4_000 + IDLE_MS;
    await h.owner.sweep();
    assert.deepEqual(h.retired, ['oldest', 'second', 'third', 'newest']);
    assert.deepEqual([...h.live.keys()], ['visible', 'working']);
  } finally {
    h.owner.stop();
  }
});

test('a session reopened for a message is not closed again before its turn begins', async () => {
  const h = ownerHarness();
  h.add('newest', 4_000);
  h.add('reopened', 1_000);
  h.show();
  let arrive = (): void => undefined;
  const delivered = h.owner.holding(
    'reopened',
    () => new Promise<void>((resolve) => (arrive = resolve)),
  );
  await h.owner.sweep();
  assert.deepEqual(h.retired, []);
  arrive();
  await delivered;
  await h.owner.sweep();
  assert.deepEqual(h.retired, ['reopened']);
  h.owner.stop();
});

test('an over-cap set of cooling-down runtimes waits for retry even past the idle budget', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let failRelease = true;
  const h = ownerHarness({
    retire: (appSessionId) => {
      if (failRelease) return Promise.reject(new Error('flush failed'));
      h.retired.push(appSessionId);
      h.live.delete(appSessionId);
      return Promise.resolve();
    },
  });
  try {
    h.add('oldest', 1_000);
    h.add('second', 2_000);
    h.add('third', 3_000);
    h.add('newest', 4_000);
    h.clock.now = IDLE_MS;
    h.show();
    const retryAt = h.clock.now + 5 * 60_000;

    for (let attempt = 0; attempt < 4; attempt++) await h.owner.sweep();
    assert.equal(h.errors.length, 4);
    assert.equal(h.live.size, 4);
    assert.equal(h.owner.armedFor(), retryAt, 'cooldowns must not arm an immediate sweep');

    h.clock.now = retryAt - 1;
    await h.owner.sweep();
    assert.equal(h.errors.length, 4, 'passing the idle budget must not bypass cooldown');
    assert.deepEqual(h.retired, []);
    assert.equal(h.owner.armedFor(), retryAt);

    failRelease = false;
    h.clock.now = retryAt;
    await h.owner.sweep();
    assert.deepEqual(h.retired, ['oldest', 'second', 'third', 'newest']);
    assert.equal(h.live.size, 0);
    assert.equal(h.owner.armedFor(), undefined);
  } finally {
    h.owner.stop();
  }
});

test('nothing is retirable until the renderer has reported what is on screen', async () => {
  const h = ownerHarness();
  h.add('background', 0);
  h.clock.now = IDLE_MS * 10;

  await h.owner.sweep();
  assert.deepEqual(h.retired, []);

  h.show('other');
  await h.owner.sweep();
  assert.deepEqual(h.retired, ['background']);
});

test('capacity release chooses the oldest safe runtime and excludes the delivery target', async () => {
  const h = ownerHarness();
  h.add('delivery-target', 0);
  h.add('newer', 3_000);
  h.add('oldest', 1_000);
  h.add('focused', 500);
  h.show('focused');

  assert.equal(await h.owner.releaseOldestForCapacity('delivery-target'), true);
  assert.deepEqual(h.retired, ['oldest']);
  assert.equal(await h.owner.releaseOldestForCapacity('delivery-target'), true);
  assert.deepEqual(h.retired, ['oldest', 'newer']);
});

test('overlapping retirement sweeps wait for the same pending close', async () => {
  let finishClose = (): void => undefined;
  let markStarted = (): void => undefined;
  const closeStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const h = ownerHarness({
    retire: (id) => {
      h.retired.push(id);
      h.live.delete(id);
      markStarted();
      return new Promise<void>((resolve) => {
        finishClose = resolve;
      });
    },
  });
  h.add('pending-close', 0);
  h.show('elsewhere');
  h.clock.now = IDLE_MS * 10;
  try {
    const first = h.owner.sweep();
    let finished = false;
    const second = h.owner.sweep().then(() => {
      finished = true;
    });
    await closeStarted;
    assert.equal(finished, false, 'an empty live set does not mean cleanup has finished');
    finishClose();
    await Promise.all([first, second]);
    assert.equal(finished, true);
    assert.deepEqual(h.retired, ['pending-close']);
  } finally {
    finishClose();
    h.owner.stop();
  }
});

test('a failed release is reported and does not stop the rest of the sweep', async () => {
  const h = ownerHarness({
    retire: (appSessionId) => {
      if (appSessionId === 'broken') return Promise.reject(new Error('flush failed'));
      h.retired.push(appSessionId);
      return Promise.resolve();
    },
  });
  h.add('broken', 0);
  h.add('fine', 0);
  h.show('elsewhere');
  h.clock.now = IDLE_MS * 10;

  await h.owner.sweep();
  assert.deepEqual(h.errors, [
    {
      appSessionId: 'broken',
      message: "Could not release this session's idle runtime: flush failed",
    },
  ]);
  assert.deepEqual(h.retired, ['fine']);
});

test('automatic sweep and capacity release check fresh process ownership and revalidate before retiring', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const owned = new Set<string>(['unpublished-server']);
  let probeGate: { resolve: (hasWork: boolean) => void } | undefined;
  const h = ownerHarness({
    hasAgentProcesses: () => false,
    hasOwnedProcesses: (appSessionId) => {
      if (appSessionId === 'raced-turn') {
        return new Promise<boolean>((resolve) => {
          probeGate = { resolve };
        });
      }
      return Promise.resolve(owned.has(appSessionId));
    },
  });
  try {
    h.add('unpublished-server', 1_000);
    h.add('safe-second', 2_000);
    h.add('safe-third', 3_000);
    h.show('visible');

    // Capacity release skips the oldest session owning unpublished work and retires the next safe one.
    assert.equal(await h.owner.releaseOldestForCapacity('delivery-target'), true);
    assert.deepEqual(h.retired, ['safe-second']);
    assert.equal(h.live.has('unpublished-server'), true);

    // An idle sweep past the budget defers the session with owned work on a bounded retry instead of spinning.
    h.clock.now = 1_000 + IDLE_MS + 20_000;
    await h.owner.sweep();
    assert.deepEqual(h.retired, ['safe-second', 'safe-third']);
    assert.equal(h.live.has('unpublished-server'), true);
    assert.equal(h.owner.armedFor(), h.clock.now + 10_000);

    // Once the process exits and the retry window passes, the sweep retires it.
    owned.clear();
    h.clock.now += 10_000;
    await h.owner.sweep();
    assert.deepEqual(h.retired, ['safe-second', 'safe-third', 'unpublished-server']);

    // A turn starting while fresh ownership discovery awaits cancels retirement of that session.
    const raced = h.add('raced-turn', 0);
    const sweeping = h.owner.sweep();
    await Promise.resolve();
    raced.turn.beginTypedTurn();
    probeGate?.resolve(false);
    await sweeping;
    assert.equal(h.live.has('raced-turn'), true);
    assert.deepEqual(h.retired, ['safe-second', 'safe-third', 'unpublished-server']);
  } finally {
    h.owner.stop();
  }
});
