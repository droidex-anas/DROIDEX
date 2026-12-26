import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionSummary } from '@droidex/protocol';
import { collectFinishedSessions } from './finishNotifications';
import { sessionSummary } from '../test/sessionSummary';

const session = (over: Partial<SessionSummary> = {}) =>
  sessionSummary('s1', { title: 'Refactor notifications', workspaceKind: 'none', ...over });

test('collectFinishedSessions only emits working→idle edges', () => {
  const live = session({
    appSessionId: 'live',
    phase: 'running',
    streaming: true,
  });
  // streaming=false is authoritative even when phase stays in-flight (#88).
  const done = session({ appSessionId: 'done', phase: 'running', streaming: false });
  const stickyPlan = session({
    appSessionId: 'mission',
    phase: 'planning',
    streaming: false,
  });
  const idle = session({ appSessionId: 'idle', phase: 'completed', streaming: false });

  const first = collectFinishedSessions({
    sessions: { live, done, stickyPlan, idle },
    previouslyWorking: new Set(['live', 'done', 'mission']),
  });
  assert.deepEqual(first.finished.map((s) => s.appSessionId).sort(), ['done', 'mission']);
  assert.deepEqual([...first.stillWorking], ['live']);

  const cold = collectFinishedSessions({
    sessions: { idle },
    previouslyWorking: new Set(),
  });
  assert.equal(cold.finished.length, 0);
});
