import assert from 'node:assert/strict';
import test from 'node:test';

import type { ProcessRecord } from './processes/processTree.js';
import { fastForward } from './testing/fastForward.js';
import {
  chatCommand,
  createSessionManagerTestContext,
  errorEvents,
  providerCloses,
  type SessionManagerTestContext,
} from './testing/sessionManagerTestContext.js';

// Temporary worktree removal and cwd reanchoring as the manager composes them:
// which runtimes cleanup may release, and which checkouts it must not move.

const focusElsewhere = (h: SessionManagerTestContext): Promise<void> =>
  h.handle({
    type: 'app.backgroundWork',
    tier: 'interactive',
    focusedAppSessionId: 'other',
    visibleAppSessionIds: ['other'],
  });

test('temporary cleanup keeps runtime ownership when screen state is unknown and leaves other opens available', async () => {
  const h = createSessionManagerTestContext();
  try {
    await h.create({ ...chatCommand('warm-cleanup'), cwd: '/repo/wt', goal: '' });
    const closesBefore = providerCloses(h).length;
    await h.handle({
      type: 'sessions.worktreeRemoval.remove',
      requestId: 'cleanup',
      fromCwd: '/repo/wt',
      repositoryRoot: '/repo',
      budgetMs: 10_000,
    });
    assert.ok(
      h.events.some(
        (event) =>
          event.type === 'sessions.worktreeRemoved' &&
          event.requestId === 'cleanup' &&
          event.result.status === 'skipped',
      ),
    );
    assert.equal(providerCloses(h).length, closesBefore);
    await h.create({ ...chatCommand('other-cleanup'), cwd: '/other', goal: '' });
    assert.equal(h.runtime.createCalls.length, 2);
  } finally {
    await h.dispose();
  }
});

test('temporary cleanup releases a settled offscreen runtime while attempting removal', async () => {
  const h = createSessionManagerTestContext();
  try {
    await h.create({ ...chatCommand('cleanup-release'), cwd: '/repo/wt' });
    const created = h.events.find(
      (event) => event.type === 'session.created' && event.clientRef === 'cleanup-release',
    );
    assert.ok(created?.type === 'session.created');
    await h.waitForIdle();
    await focusElsewhere(h);

    await h.handle({
      type: 'sessions.worktreeRemoval.remove',
      requestId: 'cleanup-release-runtime',
      fromCwd: '/repo/wt',
      repositoryRoot: '/repo',
      budgetMs: 10_000,
    });

    assert.deepEqual(providerCloses(h), [created.session.providerSessionId]);
  } finally {
    await h.dispose();
  }
});

test('a main-checkout chat cannot reanchor a checkout used by its server', async (t) => {
  let table: ProcessRecord[] = [
    { pid: 600, ppid: 1, startedAt: 0, command: 'droid' },
    { pid: 700, ppid: 600, startedAt: 0, command: 'node server.js' },
  ];
  const h = createSessionManagerTestContext({
    agentProcessHost: {
      listProcesses: async () => [...table],
      listWorkingDirectories: async () => new Map([[700, '/repo/wt']]),
      listListeningPorts: async () => new Map(),
      kill: (pid) => {
        table = table.filter((row) => row.pid !== pid);
      },
    },
  });
  try {
    h.runtime.processIds.set('provider-1', 600);
    await h.create({ ...chatCommand('main-server'), cwd: '/repo' });
    assert.equal(h.runtime.createCalls.length, 1, JSON.stringify(errorEvents(h.events)));
    await h.waitForIdle();
    await h.handle({
      type: 'sessions.reanchorCwd',
      requestId: 'server-checkout',
      fromCwd: '/repo/wt',
      toCwd: '/repo',
    });
    const result = h.events.find(
      (event) => event.type === 'sessions.cwdReanchored' && event.requestId === 'server-checkout',
    );
    assert.ok(result?.type === 'sessions.cwdReanchored');
    assert.equal(result.ok, false);
    assert.deepEqual(providerCloses(h), []);
  } finally {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    await fastForward(t, h.dispose());
  }
});
