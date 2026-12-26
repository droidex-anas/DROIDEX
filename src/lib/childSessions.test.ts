import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChildAccess, ChildSessionInfo } from '../hooks/storeChildSession';
import {
  childRuntimeSubmitTarget,
  commitChildPromptAfterBaseline,
  visibleSessionCanCompact,
  visibleSessionIsPending,
  visibleSessionTarget,
  type VisibleSessionTarget,
} from './childSessions';
import { childSummary } from '../test/childSummary';

const child = (overrides: Partial<ChildSessionInfo> = {}): ChildSessionInfo =>
  childSummary('parent-a', 'child-a', { status: 'running', ...overrides });

const selection = { parentAppSessionId: 'parent-a', childSessionId: 'child-a' };

/** The visible target for parent-a/child-a with the given child and access. */
function childTarget(summary: ChildSessionInfo, access?: ChildAccess) {
  return visibleSessionTarget(
    'parent-a',
    selection,
    { 'parent-a': { 'child-a': summary } },
    access ? { 'parent-a': { 'child-a': access } } : {},
  );
}

function readyAccess(runtimeGeneration: number): ChildAccess {
  return { state: 'ready', requestId: 'ready', runtimeGeneration };
}

/** A git baseline the test releases by hand, to race state changes against it. */
function heldBaseline() {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait: () => promise, release };
}

test('visible child actionability is exact and readiness-gated', () => {
  const running = child();
  const children = {
    'parent-a': { 'child-a': running },
    'parent-b': { 'child-a': { ...running, parentAppSessionId: 'parent-b' } },
  };
  const ready = visibleSessionTarget('parent-a', selection, children, {
    'parent-a': { 'child-a': { state: 'ready', requestId: 'request-a', runtimeGeneration: 4 } },
  });
  assert.equal(ready.kind, 'child');
  if (ready.kind !== 'child') assert.fail('expected exact child target');
  assert.equal(ready.child.parentAppSessionId, 'parent-a');
  assert.equal(ready.canSend, true);
  assert.equal(ready.canInterrupt, true);
  assert.equal(ready.settingsReadiness, 'ready');

  const wrongParent = visibleSessionTarget('parent-b', selection, children, {});
  assert.deepEqual(wrongParent, { kind: 'primary' });
});

test('visible pending state never inherits liveness across the parent-child boundary', () => {
  const readyChild = childTarget(child(), readyAccess(2));
  const historicalChild = childTarget(child(), { state: 'history', requestId: 'history' });

  assert.equal(visibleSessionIsPending(readyChild, false, null), true);
  assert.equal(visibleSessionIsPending(historicalChild, true, 'primary'), false);
  assert.equal(visibleSessionIsPending({ kind: 'primary' }, true, 'primary'), true);
  assert.equal(visibleSessionIsPending({ kind: 'primary' }, true, 'child-a'), false);
  assert.equal(visibleSessionCanCompact(readyChild), false);
  assert.equal(visibleSessionCanCompact(historicalChild), false);
  assert.equal(visibleSessionCanCompact({ kind: 'primary' }), true);
});

type BaselineChange = {
  target?: VisibleSessionTarget;
  composerRevision?: number;
  canCommit?: boolean;
};

/** Starts a child prompt commit on runtime 7, applies `change` while the git baseline is held, then releases it. */
async function commitAcrossBaseline(change: BaselineChange) {
  const captured = childRuntimeSubmitTarget(childTarget(child(), readyAccess(7)));
  assert.ok(captured);
  let current: Required<BaselineChange> = {
    target: childTarget(child(), readyAccess(7)),
    composerRevision: 1,
    canCommit: true,
  };
  const baseline = heldBaseline();
  const effects: string[] = [];
  const committed = commitChildPromptAfterBaseline({
    capturedTarget: captured,
    capturedComposerRevision: 1,
    waitForBaseline: baseline.wait,
    currentTarget: () => current.target,
    currentComposerRevision: () => current.composerRevision,
    canCommit: () => current.canCommit,
    pin: async () => {
      effects.push('pin');
      return true;
    },
    appendTranscript: () => effects.push('append'),
    resetComposer: () => effects.push('reset'),
    sendCommand: () => effects.push('send'),
  });
  current = { ...current, ...change };
  baseline.release();
  return { committed: await committed, effects };
}

test('child prompt commit drops every effect when the runtime closes, is replaced, or an update starts', async () => {
  const changes: Array<[string, BaselineChange]> = [
    ['runtime closed', { target: childTarget(child(), { state: 'closed', requestId: null }) }],
    ['replacement runtime of the same child', { target: childTarget(child(), readyAccess(8)) }],
    ['update started', { canCommit: false }],
  ];
  for (const [label, change] of changes) {
    assert.deepEqual(await commitAcrossBaseline(change), { committed: false, effects: [] }, label);
  }
});

test('child prompt commit preserves a composer revised during git baseline', async () => {
  assert.deepEqual(await commitAcrossBaseline({ composerRevision: 3 }), {
    committed: true,
    effects: ['pin', 'append', 'send'],
  });
});

/** Starts a child prompt commit, applies `change` while its attachment pin is held, then releases it. */
async function commitAcrossPin(change: BaselineChange) {
  const captured = childRuntimeSubmitTarget(childTarget(child(), readyAccess(7)));
  assert.ok(captured);
  let current: Required<BaselineChange> = {
    target: childTarget(child(), readyAccess(7)),
    composerRevision: 1,
    canCommit: true,
  };
  let startPin = (): void => undefined;
  const pinStarted = new Promise<void>((resolve) => {
    startPin = resolve;
  });
  let releasePin = (): void => undefined;
  const pin = new Promise<boolean>((resolve) => {
    releasePin = () => resolve(true);
  });
  const effects: string[] = [];
  const committed = commitChildPromptAfterBaseline({
    capturedTarget: captured,
    capturedComposerRevision: 1,
    waitForBaseline: async () => undefined,
    currentTarget: () => current.target,
    currentComposerRevision: () => current.composerRevision,
    canCommit: () => current.canCommit,
    pin: () => {
      effects.push('pin');
      startPin();
      return pin;
    },
    appendTranscript: () => effects.push('append'),
    resetComposer: () => effects.push('reset'),
    sendCommand: () => effects.push('send'),
  });
  await pinStarted;
  current = { ...current, ...change };
  releasePin();
  return { committed: await committed, effects };
}

test('child prompt commit revalidates the child target and commit gate after pinning', async () => {
  const otherChild = child({ childSessionId: 'child-b' });
  const otherChildTarget = visibleSessionTarget(
    'parent-a',
    { parentAppSessionId: 'parent-a', childSessionId: 'child-b' },
    { 'parent-a': { 'child-b': otherChild } },
    { 'parent-a': { 'child-b': readyAccess(7) } },
  );
  const changes: Array<[string, BaselineChange]> = [
    ['another child selected', { target: otherChildTarget }],
    ['update started', { canCommit: false }],
  ];
  for (const [label, change] of changes) {
    assert.deepEqual(await commitAcrossPin(change), { committed: false, effects: ['pin'] }, label);
  }
});
