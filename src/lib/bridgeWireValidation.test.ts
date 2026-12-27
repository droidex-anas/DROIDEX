import assert from 'node:assert/strict';
import test from 'node:test';

import { isServerEvent } from '@droidex/protocol/wire';

function assertAccepted(event: unknown): void {
  assert.equal(isServerEvent(event), true, JSON.stringify(event));
}

function assertRejected(event: unknown): void {
  assert.equal(isServerEvent(event), false, JSON.stringify(event));
}

test('interaction wire validation preserves rich questions and approval eligibility', () => {
  const request = {
    appSessionId: 'app',
    requestId: 'approval',
    kind: 'edit',
    title: 'Update file',
    detail: '/a.ts',
    diff: '-old\n+new',
    canAlwaysAllow: false,
    raw: {},
  };
  assertAccepted({ type: 'approval.requested', request });
  assertRejected({
    type: 'approval.requested',
    request: { ...request, canAlwaysAllow: undefined },
  });
  assertRejected({
    type: 'approval.requested',
    request: { ...request, kind: 'unknown-permission' },
  });
  const question = {
    appSessionId: 'app',
    requestId: 'question',
    questions: [
      {
        index: 0,
        question: 'Choose',
        header: 'Features',
        multiSelect: true,
        options: [{ label: 'Search', description: 'Find records' }],
      },
    ],
  };
  assertAccepted({ type: 'question.requested', question });
  assertRejected({
    type: 'question.requested',
    question: { ...question, questions: [{ ...question.questions[0], options: ['Search'] }] },
  });
  const settled = { type: 'interaction.cancelled', appSessionId: 'app', requestId: 'approval' };
  assertAccepted(settled);
  assertAccepted({ ...settled, answeredByUser: true });
  assertRejected({ ...settled, answeredByUser: 'true' });
});

test('session.processes events reject pids that are not real process ids', () => {
  const process = {
    pid: 123,
    name: 'ripgrep',
    command: 'rg foo',
    originCommand: 'rg foo &',
    startedAt: 1,
    ports: [],
  };
  const sessionProcesses = (entry: unknown) => ({
    type: 'session.processes',
    appSessionId: 'app-1',
    processes: [entry],
  });
  assertAccepted(sessionProcesses(process));
  // pid feeds session.processes.stop, so a non-integer or out-of-range number
  // must not reach the reducer.
  for (const pid of ['not-a-number', 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assertRejected(sessionProcesses({ ...process, pid }));
  }
});
