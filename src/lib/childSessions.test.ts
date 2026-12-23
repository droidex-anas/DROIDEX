import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChildAccess, ChildSessionInfo } from '../hooks/storeChildSession';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  agentsOfSpawn,
  childSessionIdForFeature,
  childSessionLabel,
  childSelectionForFeature,
  childSessionMeta,
  childRuntimeSubmitTarget,
  commitChildPromptAfterBaseline,
  childSessionIsLive,
  isPendingChildPlaceholder,
  orderedChildSessions,
  shouldOpenSelectedChild,
  spawnedChildSessions,
  transcriptForVisibleSession,
  visibleSessionCanCompact,
  visibleSessionIsPending,
  visibleSessionTarget,
  type VisibleSessionTarget,
} from './childSessions';
import { mergeChildSessionSpawn } from './childSessionEvents';
import { childSessionInfo } from './tools';
import { childSummary } from '../test/childSummary';

function ev(
  p: Partial<TranscriptEvent> &
    Pick<TranscriptEvent, 'id' | 'sourceSessionId' | 'role' | 'ts' | 'kind'>,
): TranscriptEvent {
  return { appSessionId: 'app-1', ...p } as TranscriptEvent;
}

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

const spawn = (toolArgs: Record<string, unknown>): TranscriptEvent =>
  ev({
    id: 's',
    sourceSessionId: 'orc',
    role: 'primary',
    ts: 1,
    kind: 'tool_call',
    toolName: 'Task',
    toolArgs,
  });

test('a spawn finds only the agents its own call started', () => {
  const agent = (childSessionId: string, id: string) =>
    child({ childSessionId, label: 'same label', spawnLink: { kind: 'tool-use', id } });
  const spawnEvent = spawn({ subagent_type: 'explorer' });
  const agents = [agent('a', 'tool-1'), agent('b', 'tool-1'), agent('c', spawnEvent.id)];
  const idsOf = (event: TranscriptEvent) =>
    agentsOfSpawn(event, agents).map((entry) => entry.childSessionId);

  assert.deepEqual(idsOf({ ...spawnEvent, toolUseId: 'tool-1' }), ['a', 'b']);
  // A call without a tool-use id is named by its own event.
  assert.deepEqual(idsOf(spawnEvent), ['c']);
  assert.deepEqual(idsOf({ ...spawnEvent, toolUseId: 'tool-2' }), []);
});

test('mergeChildSessionSpawn combines label and description deltas in either order', () => {
  const merged = { label: 'worker', description: 'fix the bug' };
  const label = spawn({ subagent_type: 'worker' });
  const description = spawn({ description: 'fix the bug' });
  assert.deepEqual(childSessionInfo(mergeChildSessionSpawn(label, description).toolArgs), merged);
  assert.deepEqual(childSessionInfo(mergeChildSessionSpawn(description, label).toolArgs), merged);
  // Latest args that already carry both fields win as they are.
  const next = spawn({ subagent_type: 'worker', description: 'do X' });
  assert.deepEqual(childSessionInfo(mergeChildSessionSpawn(label, next).toolArgs), {
    label: 'worker',
    description: 'do X',
  });
});

test('a spawn is timed from its first delta, not from the last one to stream in', () => {
  const first = spawn({ subagent_type: 'worker' });
  // Deltas of one spawn can stream over a second or more; timing the row from
  // the last of them would start it late and shorten the card's total.
  const late = { ...spawn({ description: 'do X' }), id: 'late', ts: 4_000 };
  assert.equal(mergeChildSessionSpawn(first, late).ts, first.ts);
  // Both merge paths preserve it: this one needs no arg rebuild at all.
  assert.equal(
    mergeChildSessionSpawn(first, { ...late, toolArgs: { subagent_type: 'worker' } }).ts,
    first.ts,
  );
});

test('feature child selection only targets exact registered children', () => {
  const worker = child({ parentAppSessionId: 'mission-parent', childSessionId: 'worker-a' });
  const progress = [
    {
      id: 'progress-a',
      timestamp: '2026-07-30T00:00:00.000Z',
      type: 'worker_started' as const,
      title: 'Feature A worker',
      featureId: 'feature-a',
      workerChildSessionId: 'worker-a',
    },
    {
      id: 'progress-b',
      timestamp: '2026-07-30T00:00:01.000Z',
      type: 'worker_started' as const,
      title: 'Feature B worker',
      featureId: 'feature-b',
      workerChildSessionId: 'missing-worker-b',
    },
  ];

  assert.equal(childSelectionForFeature(progress, [worker], 'feature-a'), 'worker-a');
  assert.equal(childSelectionForFeature(progress, [worker], 'feature-b'), null);
  assert.equal(childSelectionForFeature(progress, [worker], 'feature-without-progress'), null);
});

test('child ordering gives unlabeled siblings one stable label across surfaces', () => {
  const later = child({ childSessionId: 'worker-later', startedAt: 20 });
  const earlier = child({ childSessionId: 'worker-earlier', startedAt: 10 });

  const ordered = orderedChildSessions([later, earlier]);
  assert.deepEqual(
    ordered.map((childSession, index) => [
      childSession.childSessionId,
      childSessionLabel(childSession, index),
    ]),
    [
      ['worker-earlier', 'Worker 1'],
      ['worker-later', 'Worker 2'],
    ],
  );
});

test('a spawn stands in for its agent only until the harness reports on it', () => {
  const spawnEvent = {
    ...spawn({ subagent_type: 'explorer', description: 'read the code' }),
    toolUseId: 'tool-a',
  };
  const registered = child({ spawnLink: { kind: 'tool-use', id: 'tool-a' } });
  const elsewhere = child({ childSessionId: 'child-old' });

  const pending = spawnedChildSessions([spawnEvent], [elsewhere]);
  assert.equal(pending.length, 2);
  // An agent whose spawn is outside the loaded transcript is kept too.
  assert.equal(pending[0].childSessionId, 'child-old');
  assert.equal(pending[1].label, 'read the code');
  assert.equal(pending[1].status, 'pending');
  assert.ok(isPendingChildPlaceholder(pending[1]));

  assert.deepEqual(spawnedChildSessions([spawnEvent], [registered]), [registered]);
});

test('a queued agent is not live', () => {
  assert.equal(childSessionIsLive(child({ queued: true }), { available: true }), false);
  assert.equal(childSessionIsLive(child(), { available: true }), true);
});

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

test('completed and historical children stay selected while actions are disabled', () => {
  const completed = child({ status: 'completed' });

  for (const access of [readyAccess(2), { state: 'history' as const, requestId: 'history' }]) {
    const target = childTarget(completed, access);
    assert.equal(target.kind, 'child');
    if (target.kind !== 'child') assert.fail('expected selected child target');
    assert.equal(target.childSessionId, 'child-a');
    assert.equal(target.canSend, false);
    assert.equal(target.canInterrupt, false);
    assert.equal(target.settingsReadiness, 'failed');
  }

  const beforeHistorySettlement = childTarget(completed);
  assert.equal(beforeHistorySettlement.kind, 'child');
  if (beforeHistorySettlement.kind !== 'child') assert.fail('expected selected child target');
  assert.equal(beforeHistorySettlement.settingsReadiness, 'failed');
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

test('primary and exact child transcripts remain isolated while switching', () => {
  const text = (id: string, sourceSessionId: string, ts: number) =>
    ev({
      id,
      sourceSessionId,
      role: sourceSessionId.startsWith('child') ? 'worker' : 'primary',
      ts,
      kind: 'text',
      text: id,
    });
  const transcript = [
    { ...text('user', 'user', 1), author: 'user' as const },
    text('primary', 'parent-a', 2),
    text('child-a', 'child-a', 3),
    text('child-b', 'child-b', 4),
  ];

  assert.deepEqual(
    transcriptForVisibleSession(transcript, null).map((event) => event.id),
    ['user', 'primary'],
  );
  assert.deepEqual(
    transcriptForVisibleSession(transcript, 'child-a').map((event) => event.id),
    ['child-a'],
  );
  assert.deepEqual(
    transcriptForVisibleSession(transcript, 'child-b').map((event) => event.id),
    ['child-b'],
  );
});

test('only an unopened child opens itself', () => {
  const cases: Array<[ChildAccess | undefined, boolean]> = [
    [undefined, true],
    [{ state: 'opening', requestId: 'request-a' }, false],
    [{ state: 'ready', requestId: 'request-a', runtimeGeneration: 2 }, false],
    [{ state: 'history', requestId: 'request-a' }, false],
    [{ state: 'failed', requestId: 'request-a' }, false],
    [{ state: 'closed', requestId: null }, false],
  ];
  for (const [access, opens] of cases)
    assert.equal(shouldOpenSelectedChild(access), opens, access?.state ?? 'no access');
});

test('feature navigation uses only the latest exact progress child link', () => {
  const progress = [
    { featureId: 'feature-a', workerChildSessionId: 'worker-a' },
    { featureId: 'feature-b', workerChildSessionId: 'worker-b' },
    { featureId: 'feature-a', workerChildSessionId: 'worker-a-2' },
    { featureId: 'feature-c' },
  ].map((entry, index) => ({
    type: 'worker_started' as const,
    timestamp: `2026-07-29T10:0${index}:00.000Z`,
    ...entry,
  }));

  assert.equal(childSessionIdForFeature(progress, 'feature-a'), 'worker-a-2');
  assert.equal(childSessionIdForFeature(progress, 'feature-c'), undefined);
});

test('child metadata shows provider-managed autonomy unless the runtime confirmed one', () => {
  const first = child({ childSessionId: 'worker-a', modelId: 'model-a', reasoningEffort: 'high' });
  const second = {
    ...first,
    childSessionId: 'worker-b',
    status: 'completed' as const,
    transcriptAvailable: false,
  };

  // Without a live runtime confirmation the child shows "provider managed",
  // never a parent or guessed autonomy value.
  assert.equal(
    childSessionMeta(first, 'running', 'Model A'),
    'worker · working · Model A · high · provider managed · transcript',
  );
  assert.equal(
    childSessionMeta(second, 'completed', 'Model A'),
    'worker · done · Model A · high · provider managed · no transcript',
  );
  assert.equal(
    childSessionMeta({ ...first, autonomy: 'low' as const }, 'running', 'Model A'),
    'worker · working · Model A · high · low autonomy · transcript',
  );
});
