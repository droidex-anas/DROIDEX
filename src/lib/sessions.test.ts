import test from 'node:test';
import assert from 'node:assert';
import {
  activeSessionCwds,
  hasActiveSessionWork,
  sameSessionExceptTelemetry,
  sameSessionsExceptTelemetry,
  sessionIsLive,
  sessionIsUnread,
} from './sessions';
import type { BridgeFeature, SessionSummary } from '@droidex/protocol';

function session(over: Partial<SessionSummary>): SessionSummary {
  return { appSessionId: 'session', cwd: '', phase: 'completed', ...over } as SessionSummary;
}

function feature(over: Partial<BridgeFeature> = {}): BridgeFeature {
  return {
    id: 'feature',
    description: 'description',
    status: 'in_progress',
    skillName: 'implementation',
    preconditions: ['precondition'],
    expectedBehavior: ['expected'],
    verificationSteps: ['verify'],
    ...over,
  };
}

test('sameSessionsExceptTelemetry compares wire structure while ignoring telemetry', () => {
  const displayFeature = feature();
  const previousSession = session({
    title: 'same',
    features: [displayFeature],
    tokensIn: 100,
    tokensOut: 50,
    contextTokens: 1000,
    updatedAt: 2_000,
  });
  const telemetryOnlyNext = session({
    title: 'same',
    features: [
      {
        ...displayFeature,
        preconditions: [...displayFeature.preconditions],
        expectedBehavior: [...displayFeature.expectedBehavior],
        verificationSteps: [...displayFeature.verificationSteps],
      },
    ],
    tokensIn: 200,
    tokensOut: 75,
    contextTokens: 1200,
    contextRemainingTokens: 800,
    contextAccuracy: 'exact',
    contextUpdatedAt: '2026-12-05T00:00:00.000Z',
    maxContextTokens: 200_000,
    updatedAt: 2_000,
  });
  const previous = { one: previousSession };
  const next = { one: telemetryOnlyNext };

  assert.equal(sameSessionsExceptTelemetry(previous, next), true);
  assert.equal(sameSessionsExceptTelemetry(previous, next), true);
  assert.equal(sameSessionsExceptTelemetry(next, previous), true);

  const displayChanged = { one: { ...telemetryOnlyNext, title: 'changed' } };
  assert.equal(sameSessionsExceptTelemetry(previous, displayChanged), false);
  assert.equal(sameSessionsExceptTelemetry(previous, displayChanged), false);
});

test('sameSessionsExceptTelemetry requires the same session ids', () => {
  assert.equal(sameSessionsExceptTelemetry({ one: undefined }, { one: undefined }), true);
  assert.equal(sameSessionsExceptTelemetry({ one: undefined }, { two: undefined }), false);
  assert.equal(sameSessionsExceptTelemetry({ one: undefined }, {}), false);
  assert.equal(sameSessionsExceptTelemetry({}, { one: undefined }), false);
});

test('sameSessionExceptTelemetry preserves missing versus undefined key semantics', () => {
  const base = session({ title: 'same', features: [] });
  assert.equal(sameSessionExceptTelemetry(base, { ...base, interruptReason: undefined }), true);
  assert.equal(sameSessionExceptTelemetry({ ...base, interruptReason: undefined }, base), true);
  assert.equal(sameSessionExceptTelemetry(base, { ...base, interruptReason: 'lost' }), false);

  const missingNestedKey = session({ features: [feature()] });
  const undefinedNestedKey = session({ features: [feature({ fulfills: undefined })] });
  assert.equal(sameSessionExceptTelemetry(missingNestedKey, undefinedNestedKey), false);
  assert.equal(sameSessionExceptTelemetry(undefinedNestedKey, missingNestedKey), false);
});

test('sessionIsLive treats terminal and awaiting phases as not live', () => {
  assert.equal(sessionIsLive({ phase: 'completed' }), false);
  assert.equal(sessionIsLive({ phase: 'paused' }), false);
  assert.equal(sessionIsLive({ phase: 'awaiting_plan_approval' }), false);
  // streaming wins over a non-terminal, not-clearly-active phase
  assert.equal(sessionIsLive({ phase: 'running', streaming: true }), true);
  assert.equal(sessionIsLive({ phase: 'running', streaming: false }), false);
  // a completed session is never live even while a stale streaming flag lingers
  assert.equal(sessionIsLive({ phase: 'completed', streaming: true }), false);
  // phase fallback only applies when the streaming flag is absent
  assert.equal(sessionIsLive({ phase: 'orchestrator_turn' }), true);
  // regression: a settled mission turn keeps phase 'planning' with
  // streaming=false — it must read as idle or queued prompts never drain
  assert.equal(sessionIsLive({ phase: 'planning', streaming: false }), false);
  assert.equal(sessionIsLive({ phase: 'orchestrator_turn', streaming: false }), false);
  assert.equal(sessionIsLive({ phase: 'initializing', streaming: false }), false);
});

test('sessionIsUnread flags only newer settled activity on background sessions', () => {
  const row = (over: Partial<SessionSummary>) => ({
    appSessionId: 'sess',
    phase: 'running',
    updatedAt: 2_000,
    ...over,
  });
  // newer finished activity after the last open reads as unread
  assert.equal(sessionIsUnread(row({}), null, 1_000), true);
  // nothing newer since the last open
  assert.equal(sessionIsUnread(row({}), null, 2_000), false);
  // never opened sessions default to their own updatedAt and are not unread
  assert.equal(sessionIsUnread(row({}), null, undefined), false);
  // the session currently on screen is always considered read
  assert.equal(sessionIsUnread(row({}), 'sess', 1_000), false);
  // a turn in flight shows the working indicator instead of the unread marker
  assert.equal(sessionIsUnread(row({ streaming: true }), null, 1_000), false);
  assert.equal(sessionIsUnread(row({ phase: 'orchestrator_turn' }), null, 1_000), false);
  // a settled session with the same flag pattern is unread again
  assert.equal(sessionIsUnread(row({ streaming: false }), null, 1_000), true);
});

test('activeSessionCwds includes the draft, chats on screen, and live sessions only', () => {
  const sessions = [
    session({ appSessionId: 'active', cwd: '/repo/a', phase: 'completed' }),
    session({ appSessionId: 'live', cwd: '/repo/b', phase: 'orchestrator_turn' }),
    session({ appSessionId: 'idle', cwd: '/repo/c', phase: 'completed' }),
    session({ appSessionId: 'nocwd', cwd: '', phase: 'orchestrator_turn' }),
    session({ appSessionId: 'tile', cwd: '/repo/d', phase: 'completed' }),
  ];
  const cwds = activeSessionCwds({
    sessions,
    selectedAppSessionIds: ['active', 'tile'],
    draftCwd: '/repo/draft',
  });
  assert.deepEqual(cwds.sort(), ['/repo/a', '/repo/b', '/repo/d', '/repo/draft']);
  // an idle historical chat does not pin its worktree
  assert.equal(cwds.includes('/repo/c'), false);
});

test('activeSessionCwds pins live child workers and embedded terminals, not historical status', () => {
  const sessions = [
    session({ appSessionId: 'idle', cwd: '/repo/idle', phase: 'completed' }),
    session({ appSessionId: 'done', cwd: '/repo/done', phase: 'completed' }),
  ];
  const cwds = activeSessionCwds({
    sessions,
    selectedAppSessionIds: [],
    childSessions: {
      idle: [{ status: 'completed' }, { status: 'running' }],
      done: [{ status: 'completed' }, { status: 'paused' }],
    },
    childRuntime: {
      idle: {
        1: { available: true },
      },
    },
  });
  // the worker is still running in the idle session's cwd, so it must stay pinned
  assert.equal(cwds.includes('/repo/idle'), true);
  // no running worker (only completed/paused) leaves the worktree removable
  assert.equal(cwds.includes('/repo/done'), false);

  // A historical running status without a live child runtime pins nothing.
  const historical = activeSessionCwds({
    sessions: [session({ appSessionId: 'closed', cwd: '/repo/closed', phase: 'completed' })],
    selectedAppSessionIds: [],
    childSessions: { closed: { child: { status: 'running' } } },
  });
  assert.deepEqual(historical, []);

  const terminal = activeSessionCwds({
    sessions: [],
    selectedAppSessionIds: [],
    pinnedCwds: ['/repo/terminal'],
  });
  assert.deepEqual(terminal, ['/repo/terminal']);
});

test('update restart protection counts primary turns and live child runtimes as active work', () => {
  const idle = {
    sessions: { parent: session({ phase: 'completed', streaming: false }) },
    childSessions: { parent: { worker: { status: 'running' as const } } },
    childRuntime: { parent: { worker: { available: false } } },
  };
  assert.equal(hasActiveSessionWork(idle), false);
  assert.equal(hasActiveSessionWork({ ...idle }), false);
  assert.equal(
    hasActiveSessionWork({
      ...idle,
      sessions: { parent: session({ phase: 'running', streaming: true }) },
    }),
    true,
  );
  const liveChild = { ...idle, childRuntime: { parent: { worker: { available: true } } } };
  assert.equal(hasActiveSessionWork(liveChild), true);
  assert.equal(
    hasActiveSessionWork({
      ...liveChild,
      childSessions: { parent: { worker: { status: 'completed' } } },
    }),
    false,
  );
  assert.equal(hasActiveSessionWork(idle), false);
  // A running child status with no runtime entry at all is not active work.
  assert.equal(hasActiveSessionWork({ ...idle, childRuntime: {} }), false);
});
