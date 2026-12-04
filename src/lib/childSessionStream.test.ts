import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChildSessionSummary } from '@droidex/protocol';
import type { ChildSessionActivity } from './childSessions';
import {
  childStreamPhaseLabel,
  childStreamSnapshot,
  projectChildStreamSnapshots,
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

test('child stream previews keep a fixed tail of lines and characters as an answer grows', () => {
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
  assert.ok(snapshot.preview.split('\n').length <= 3);
  assert.ok(snapshot.preview.length <= 280);
  assert.ok(snapshot.preview.includes('final token burst'));
  assert.equal(snapshot.preview.includes('paragraph\nparagraph\nparagraph\nparagraph'), false);

  const overlong = childStreamSnapshot(
    child({ childSessionId: 'overlong', status: 'running' }),
    activity({ kind: 'text', text: Array.from({ length: 3 }, () => 'x'.repeat(200)).join('\n') }),
  );
  assert.equal(overlong.preview.split('\n').length, 3);
  assert.ok(overlong.preview.length <= 280);
});

test('child stream snapshots map supervision states through their public projection', () => {
  const cases = [
    ['queued', child({ childSessionId: 'queued', status: 'pending', queued: true }), undefined],
    ['starting', child({ childSessionId: 'pending', status: 'pending' }), undefined],
    ['starting', child({ childSessionId: 'silent', status: 'running' }), undefined],
    [
      'streaming',
      child({ childSessionId: 'output', status: 'running' }),
      activity({ kind: 'text', text: 'output' }),
    ],
    ['awaiting_approval', child({ childSessionId: 'paused', status: 'paused' }), undefined],
    ['settled', child({ childSessionId: 'done', status: 'completed' }), undefined],
    ['failed', child({ childSessionId: 'failed', status: 'failed' }), undefined],
    [
      'failed',
      child({ childSessionId: 'errored', status: 'completed' }),
      activity({ kind: 'error', text: 'failed', isError: true }),
    ],
    ['interrupted', child({ childSessionId: 'interrupt-paused', status: 'paused' }), undefined],
    ['interrupted', child({ childSessionId: 'interrupt-done', status: 'completed' }), undefined],
  ] as const;

  for (const [expected, session, sessionActivity] of cases) {
    const interruptReason = expected === 'interrupted' ? 'could not reconnect' : undefined;
    const snapshot = childStreamSnapshot(session, sessionActivity, interruptReason);
    assert.equal(snapshot.phase, expected, session.childSessionId);
    assert.equal(snapshot.live, expected === 'starting' || expected === 'streaming');
  }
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
  assert.equal(
    projectChildStreamSnapshots(
      children,
      activityFor({ a: 'one more', b: 'two' }),
      undefined,
      second,
    ),
    second,
  );
});

test('phase labels only vary presentation by stream fidelity', () => {
  assert.equal(childStreamPhaseLabel('streaming', 'token'), 'Streaming');
  assert.equal(childStreamPhaseLabel('streaming', 'tool'), 'Working');
  assert.equal(childStreamPhaseLabel('streaming', 'state'), 'Working');
  assert.equal(childStreamPhaseLabel('queued', 'state'), 'Queued');
});

test('interruptReason maps a paused child to interrupted without making it live', () => {
  const snapshot = childStreamSnapshot(
    child({ childSessionId: 'paused', status: 'paused' }),
    { status: 'paused', startedAt: 1_000 },
    'Turn interrupted because the runtime could not reconnect.',
  );
  assert.equal(snapshot.phase, 'interrupted');
  assert.equal(snapshot.live, false);
});
