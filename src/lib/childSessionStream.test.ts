import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChildSessionSummary } from '@droidex/protocol';
import type { ChildSessionActivity } from './childSessions';
import {
  boundChildStreamPreview,
  CHILD_STREAM_PHASE_LABEL,
  CHILD_STREAM_PREVIEW_MAX_CHARS,
  CHILD_STREAM_PREVIEW_MAX_LINES,
  childStreamPhase,
  childStreamPhaseLabel,
  childStreamSnapshot,
  projectChildStreamSnapshots,
  reuseChildStreamSnapshotMap,
  sameChildStreamSnapshot,
} from './childSessionStream';

function child(
  overrides: Partial<ChildSessionSummary> &
    Pick<ChildSessionSummary, 'childSessionId' | 'status'> = {
    childSessionId: 'child-a',
    status: 'running',
  },
): ChildSessionSummary {
  return {
    parentAppSessionId: 'parent',
    role: 'worker',
    modelId: 'droid-core',
    transcriptAvailable: true,
    spawnLink: { kind: 'tool-use', id: `tool-${overrides.childSessionId}` },
    startedAt: 1_000,
    streamFidelity: 'token',
    ...overrides,
  };
}

function activity(latest: ChildSessionActivity['latest']): ChildSessionActivity {
  return { status: 'running', startedAt: 1_000, latest };
}

test('boundChildStreamPreview keeps a fixed tail of lines and characters as an answer grows', () => {
  const lines = Array.from({ length: 40 }, (_, index) => `line ${String(index)} ${'x'.repeat(80)}`);
  const preview = boundChildStreamPreview(lines.join('\n'));
  assert.equal(preview.split('\n').length <= CHILD_STREAM_PREVIEW_MAX_LINES, true);
  assert.ok(preview.length <= CHILD_STREAM_PREVIEW_MAX_CHARS);
  assert.ok(preview.includes('line 39'));
  assert.equal(preview.includes('line 0'), false);

  let text = 'alpha\nbeta\ngamma';
  const first = boundChildStreamPreview(text);
  text += `${' more'.repeat(400)}\n${'z'.repeat(500)} omega`;
  const next = boundChildStreamPreview(text);
  assert.equal(next.split('\n').length, CHILD_STREAM_PREVIEW_MAX_LINES);
  assert.equal(first.split('\n').length, CHILD_STREAM_PREVIEW_MAX_LINES);
  assert.ok(next.length <= CHILD_STREAM_PREVIEW_MAX_CHARS);
  assert.ok(next.includes('omega'));
});

test('childStreamPhase maps each supervision state distinctly', () => {
  assert.equal(childStreamPhase({ queued: true, status: 'pending' }), 'queued');
  assert.equal(childStreamPhase({ status: 'pending' }), 'starting');
  assert.equal(childStreamPhase({ status: 'running' }), 'starting');
  assert.equal(childStreamPhase({ status: 'running', hasOutput: true }), 'streaming');
  assert.equal(childStreamPhase({ status: 'paused' }), 'awaiting_approval');
  assert.equal(childStreamPhase({ status: 'completed' }), 'settled');
  assert.equal(childStreamPhase({ status: 'failed' }), 'failed');
  assert.equal(childStreamPhase({ status: 'completed', isError: true }), 'failed');
  assert.equal(
    childStreamPhase({ status: 'paused', interruptReason: 'could not reconnect' }),
    'interrupted',
  );
  assert.equal(
    childStreamPhase({ status: 'completed', interruptReason: 'could not reconnect' }),
    'interrupted',
  );
});

test('childStreamSnapshot prefers live transcript text and stays bounded', () => {
  const snapshot = childStreamSnapshot(
    child({ childSessionId: 'writer', status: 'running' }),
    activity({
      kind: 'text',
      text: `${'paragraph\n'.repeat(20)}${'a'.repeat(400)} final token burst`,
    }),
  );
  assert.equal(snapshot.phase, 'streaming');
  assert.equal(snapshot.fidelity, 'token');
  assert.equal(snapshot.previewKind, 'markdown');
  assert.equal(snapshot.live, true);
  assert.ok(snapshot.preview.length <= CHILD_STREAM_PREVIEW_MAX_CHARS);
  assert.ok(snapshot.preview.includes('final token burst'));
});

test('declared fidelity reaches the snapshot and state and tool previews stay plain', () => {
  const token = childStreamSnapshot(
    child({ childSessionId: 'token', status: 'running', streamFidelity: 'token' }),
    activity({ kind: 'text', text: 'delta' }),
  );
  const state = childStreamSnapshot(
    child({
      childSessionId: 'polled',
      status: 'running',
      streamFidelity: 'state',
      activity: { phase: 'Running', preview: 'poll lump' },
    }),
    activity({ kind: 'text', text: 'looks like a token' }),
  );
  const tool = childStreamSnapshot(
    child({ childSessionId: 'tools', status: 'running', streamFidelity: 'tool' }),
    activity({ kind: 'tool_call', toolName: 'ApplyPatch', text: 'editing file' }),
  );
  assert.deepEqual([token.fidelity, state.fidelity, tool.fidelity], ['token', 'state', 'tool']);
  assert.equal(state.previewKind, 'plain');
  assert.equal(state.preview, 'poll lump');
  assert.equal(state.step, 'Running');
  assert.equal(tool.previewKind, 'plain');
});

test('a polled child stays plain and its own status controls phase and live state', () => {
  const polled = child({
    childSessionId: 'task',
    status: 'running',
    streamFidelity: 'state',
    activity: { phase: 'Running', preview: 'unchanged between polls' },
  });
  const withText = childStreamSnapshot(
    polled,
    activity({ kind: 'text', text: 'transcript text between polls' }),
  );
  const withOutputOnly = childStreamSnapshot(polled, { status: 'running', startedAt: 1_000 });
  assert.equal(withText.phase, 'streaming');
  assert.equal(withOutputOnly.phase, 'streaming');
  assert.equal(withText.previewKind, 'plain');
  assert.equal(withOutputOnly.previewKind, 'plain');
  assert.equal(childStreamSnapshot(polled, { status: 'completed' }).live, true);
  assert.equal(
    childStreamSnapshot({ ...polled, status: 'failed' }, { status: 'running' }).phase,
    'failed',
  );
});

test('projectChildStreamSnapshots reuses unchanged sibling identities', () => {
  const children = [
    child({ childSessionId: 'a', status: 'running' }),
    child({ childSessionId: 'b', status: 'running' }),
    child({ childSessionId: 'c', status: 'running' }),
    child({ childSessionId: 'd', status: 'pending', queued: true }),
  ];
  const activityFor =
    (text: Partial<Record<string, string>>) =>
    (session: ChildSessionSummary): ChildSessionActivity => ({
      status: session.status,
      startedAt: session.startedAt,
      latest: text[session.childSessionId]
        ? { kind: 'text', text: text[session.childSessionId] }
        : undefined,
    });

  const first = projectChildStreamSnapshots(children, activityFor({ a: 'one', b: 'two' }));
  const second = projectChildStreamSnapshots(
    children,
    activityFor({ a: 'one more', b: 'two' }),
    undefined,
    first,
  );

  assert.equal(second.get('a') === first.get('a'), false);
  assert.equal(second.get('b'), first.get('b'));
  assert.equal(second.get('c'), first.get('c'));
  assert.equal(second.get('d'), first.get('d'));
  assert.equal(sameChildStreamSnapshot(first.get('b'), second.get('b')!), true);
  assert.equal(reuseChildStreamSnapshotMap(first, first), first);
});

test('boundChildStreamPreview preserves line caps across sparse huge lines', () => {
  const threeLineCap = Math.floor(
    (CHILD_STREAM_PREVIEW_MAX_CHARS - (CHILD_STREAM_PREVIEW_MAX_LINES - 1)) /
      CHILD_STREAM_PREVIEW_MAX_LINES,
  );
  const longMiddle = 'm'.repeat(1_000);
  const longLine = 'x'.repeat(1_000);

  assert.equal(boundChildStreamPreview(longLine), longLine.slice(-CHILD_STREAM_PREVIEW_MAX_CHARS));
  assert.equal(
    boundChildStreamPreview(`first\nsecond\n${longLine}`),
    `first\nsecond\n${longLine.slice(-threeLineCap)}`,
  );
  assert.equal(
    boundChildStreamPreview(`alpha\n${longMiddle}\nomega`),
    `alpha\n${longMiddle.slice(-threeLineCap)}\nomega`,
  );
  assert.equal(
    boundChildStreamPreview(`alpha\n${longMiddle}\n${'o'.repeat(200)}`),
    `alpha\n${longMiddle.slice(-threeLineCap)}\n${'o'.repeat(200).slice(-threeLineCap)}`,
  );
});

test('boundChildStreamPreview includes newline separators in the character budget', () => {
  const line = 'x'.repeat(CHILD_STREAM_PREVIEW_MAX_CHARS);
  const preview = boundChildStreamPreview(`${line}\n${line}\n${line}`);
  assert.ok(preview.length <= CHILD_STREAM_PREVIEW_MAX_CHARS);
  assert.equal((preview.match(/\n/g) ?? []).length, CHILD_STREAM_PREVIEW_MAX_LINES - 1);
});

test('boundChildStreamPreview preserves trimming and empty-line semantics', () => {
  assert.equal(boundChildStreamPreview(' \n\t'), '');
  assert.equal(boundChildStreamPreview('alpha\n\nomega   \n\t'), 'alpha\n\nomega');
  assert.equal(boundChildStreamPreview('alpha\nbeta   \n\t'), 'alpha\nbeta');
});

test('projectChildStreamSnapshots reuses only unchanged immutable inputs', () => {
  const stableChild = child({ childSessionId: 'cached', status: 'running' });
  const stableActivity = activity({ kind: 'text', text: 'stable' });
  const first = projectChildStreamSnapshots([stableChild], () => stableActivity);
  const second = projectChildStreamSnapshots([stableChild], () => stableActivity);
  assert.equal(second.get('cached'), first.get('cached'));

  const interruptibleChild = child({ childSessionId: 'interruptible', status: 'paused' });
  const interruptibleActivity = activity({ kind: 'text', text: 'stable' });
  const beforeInterrupt = projectChildStreamSnapshots(
    [interruptibleChild],
    () => interruptibleActivity,
  );
  const interrupted = projectChildStreamSnapshots(
    [interruptibleChild],
    () => interruptibleActivity,
    'runtime lost',
  );
  assert.equal(beforeInterrupt.get('interruptible')?.phase, 'awaiting_approval');
  assert.equal(interrupted.get('interruptible')?.phase, 'interrupted');

  const updatedActivity = activity({ kind: 'text', text: 'stable with more output' });
  const updated = projectChildStreamSnapshots([stableChild], () => updatedActivity);
  assert.equal(updated.get('cached')?.preview.includes('more output'), true);
  assert.notEqual(updated.get('cached'), first.get('cached'));

  const replacementChild = { ...stableChild, status: 'completed' as const };
  const settled = projectChildStreamSnapshots([replacementChild], () => stableActivity);
  assert.equal(settled.get('cached')?.phase, 'settled');
  assert.notEqual(settled.get('cached'), first.get('cached'));
});

test('phase labels stay the product words and only presentation varies by fidelity', () => {
  assert.equal(CHILD_STREAM_PHASE_LABEL.queued, 'Queued');
  assert.equal(CHILD_STREAM_PHASE_LABEL.interrupted, 'Interrupted');
  assert.equal(CHILD_STREAM_PHASE_LABEL.awaiting_approval, 'Awaiting approval');
  assert.equal(childStreamPhaseLabel('streaming', 'token'), 'Streaming');
  assert.equal(childStreamPhaseLabel('streaming', 'tool'), 'Working');
  assert.equal(childStreamPhaseLabel('streaming', 'state'), 'Working');
  assert.equal(childStreamPhaseLabel('queued', 'state'), 'Queued');
});

test('interruptReason on a paused child is interrupted, not a fabricated progress state', () => {
  const snapshot = childStreamSnapshot(
    child({ childSessionId: 'paused', status: 'paused' }),
    { status: 'paused', startedAt: 1_000 },
    'Turn interrupted because the runtime could not reconnect.',
  );
  assert.equal(snapshot.phase, 'interrupted');
  assert.equal(snapshot.live, false);
});
