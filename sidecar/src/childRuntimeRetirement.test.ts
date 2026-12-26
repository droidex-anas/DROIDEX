import assert from 'node:assert/strict';
import test from 'node:test';

import {
  childStateFromRecord,
  type ChildSessionState,
  type ParentChildSessions,
} from './ChildSessionState.js';
import type { PersistedChildSession } from './history.js';
import { parentHasUnsettledChildren, retirableChildRuntimes } from './childRuntimeRetirement.js';
import { FakeFactorySession } from './testing/fakeFactoryRuntime.js';

const IDLE_MS = 300_000;
const nothingUndelivered = () => false;

function record(childSessionId: string): PersistedChildSession {
  return {
    parentAppSessionId: 'parent',
    childSessionId,
    providerSessionId: `provider-${childSessionId}`,
    role: 'worker',
    status: 'paused',
    modelId: 'model-default',
    transcriptAvailable: true,
    updatedAt: 1,
  };
}

function liveChild(
  childSessionId: string,
  lastUsedAt: number,
  patch: Partial<ChildSessionState> = {},
): ChildSessionState {
  const child = childStateFromRecord(record(childSessionId));
  child.runtime = {
    session: new FakeFactorySession(`provider-${childSessionId}`, {}, []),
    generation: 1,
    lastUsedAt,
  };
  return Object.assign(child, patch);
}

function parentOf(...children: ChildSessionState[]): ParentChildSessions {
  return {
    parentAppSessionId: 'parent',
    generation: 1,
    lease: {
      turn: { closeMode: undefined },
      summary: {} as ParentChildSessions['lease']['summary'],
      droid: new FakeFactorySession('parent-provider', {}, []),
      mcpConfigs: [],
    },
    children: new Map(children.map((child) => [child.identity.childSessionId, child])),
    spawnChildren: new Map(),
    settledSinceWake: new Map(),
    pendingSpawns: new Map(),
    openAttempts: new Map(),
    reservedOpenSlots: new Set(),
    runtimeQueue: [],
    closing: false,
  };
}

const retirableIds = (parent: ParentChildSessions, now: number): string[] =>
  retirableChildRuntimes([parent], now, IDLE_MS, nothingUndelivered).map(
    ({ child }) => child.identity.childSessionId,
  );

test('a child with work in flight is never retirable, however long it sits', () => {
  const forever = 1_000 + IDLE_MS * 100;
  const busy: [string, Partial<ChildSessionState>][] = [
    ['streaming', { turn: { ...childStateFromRecord(record('x')).turn, phase: 'streaming' } }],
    ['compacting', { turn: { ...childStateFromRecord(record('x')).turn, autoCompacting: true } }],
    [
      'pending-send',
      { turn: { ...childStateFromRecord(record('x')).turn, pendingSends: ['queued'] } },
    ],
    ['interrupting', { turn: { ...childStateFromRecord(record('x')).turn, interrupting: true } }],
    ['parent-reports-running', { status: 'running' }],
    ['closing-itself', { closeWhenIdle: true }],
    ['queued-for-capacity', { queued: true }],
    ['mid-mutation', { mutationTail: Promise.resolve() }],
  ];

  for (const [label, patch] of busy) {
    const parent = parentOf(liveChild(label, 1_000, patch));
    assert.deepEqual(retirableIds(parent, forever), [], `${label} must never be retired`);
  }
});

const openAttempt = {
  settled: Promise.resolve(),
  settle: () => undefined,
  cancelled: Promise.resolve(),
  cancel: () => undefined,
  isCancelled: false,
};

test('a child without a runtime, mid-open, or under a closing parent is never retired', () => {
  const noRuntime = childStateFromRecord(record('cold'));
  const opening = liveChild('opening', 1_000);
  const parent = parentOf(noRuntime, opening);
  parent.openAttempts.set('opening', openAttempt);
  assert.deepEqual(retirableIds(parent, 1_000 + IDLE_MS), []);

  const closing = parentOf(liveChild('settled', 1_000));
  closing.closing = true;
  assert.deepEqual(retirableIds(closing, 1_000 + IDLE_MS), []);
});

test('a parent is unsettled while anything in its child subtree is still in flight', () => {
  const settled = liveChild('settled', 1_000);
  assert.equal(parentHasUnsettledChildren(undefined, nothingUndelivered), false);
  assert.equal(parentHasUnsettledChildren(parentOf(settled), nothingUndelivered), false);

  const inFlight: Array<[string, (parent: ParentChildSessions) => void]> = [
    [
      'pending spawn',
      (p) => p.pendingSpawns.set('spawn', { parentAppSessionId: 'parent', role: 'worker' }),
    ],
    ['open attempt', (p) => p.openAttempts.set('settled', openAttempt)],
    ['reserved slot', (p) => p.reservedOpenSlots.add('other')],
    ['queued runtime', (p) => (p.runtimeQueue = ['other'])],
  ];
  for (const [label, mark] of inFlight) {
    const parent = parentOf(settled);
    mark(parent);
    assert.equal(parentHasUnsettledChildren(parent, nothingUndelivered), true, label);
  }
  const working = parentOf(liveChild('working', 1_000, { status: 'running' }));
  assert.equal(parentHasUnsettledChildren(working, nothingUndelivered), true);
  assert.equal(
    parentHasUnsettledChildren(
      parentOf(settled),
      (child) => child.identity.childSessionId === 'settled',
    ),
    true,
  );
});
