import assert from 'node:assert/strict';
import test from 'node:test';
import type { ClientCommand, ServerEvent } from '@droidex/protocol';
import { bridge } from './bridge';
import { removeTemporaryWorktree } from './worktreeCleanup';

const candidate = { path: '/repo/.worktrees/finished-abc12/repo', repositoryRoot: '/repo' };

test('a chat or preference change during renderer safety checks prevents cleanup dispatch', async () => {
  const globals = globalThis as { window?: { droidex?: Record<string, () => Promise<unknown>> } };
  const originalSend = bridge.sendIfConnected;
  let sent = false;
  bridge.sendIfConnected = () => {
    sent = true;
    return false;
  };
  try {
    for (const change of ['chat', 'preference'] as const) {
      let finish!: () => void;
      const checking = new Promise<void>((resolve) => {
        finish = resolve;
      });
      globals.window = {
        droidex: {
          gitWorktrees: async () => [
            { path: '/repo', isMain: true },
            { path: candidate.path, detached: true, droidexTemporary: true },
          ],
          gitWorktreeCleanupSafety: async () => {
            await checking;
            return { clean: true, integrated: true, ignoredFiles: 'none' };
          },
        },
      };
      let active = false;
      let enabled = true;
      const result = removeTemporaryWorktree(
        candidate,
        () => (active ? [candidate.path] : []),
        () => () => {},
        () => enabled,
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (change === 'chat') active = true;
      else enabled = false;
      finish();
      assert.equal(await result, 'skipped');
      assert.equal(sent, false);
    }
  } finally {
    delete globals.window;
    bridge.sendIfConnected = originalSend;
  }
});

test('a checkout claim after dispatch cancels cleanup and waits for sidecar settlement', async () => {
  const globals = globalThis as { window?: { droidex?: Record<string, () => Promise<unknown>> } };
  const originalSend = bridge.sendIfConnected;
  const originalSubscribe = bridge.subscribe;
  const sent: ClientCommand[] = [];
  let emit!: (event: ServerEvent) => void;
  let changed!: () => void;
  let active = false;
  let watching = false;
  let dispatch!: () => void;
  const dispatched = new Promise<void>((resolve) => {
    dispatch = resolve;
  });
  bridge.sendIfConnected = (command) => {
    sent.push(command);
    if (command.type === 'sessions.worktreeRemoval.remove') dispatch();
    return true;
  };
  bridge.subscribe = (listener) => {
    emit = listener;
    return () => {};
  };
  globals.window = {
    droidex: {
      gitWorktrees: async () => [
        { path: '/repo', isMain: true },
        { path: candidate.path, detached: true, droidexTemporary: true },
      ],
      gitWorktreeCleanupSafety: async () => ({
        clean: true,
        integrated: true,
        ignoredFiles: 'none',
      }),
    },
  };
  try {
    const removal = removeTemporaryWorktree(
      candidate,
      () => (active ? [candidate.path] : []),
      (listener) => {
        changed = listener;
        watching = true;
        return () => {
          watching = false;
        };
      },
    );
    await dispatched;
    const command = sent[0];
    assert.ok(command?.type === 'sessions.worktreeRemoval.remove');
    active = true; // A draft or utility terminal now targets this checkout.
    changed();
    assert.deepEqual(sent[1], {
      type: 'sessions.worktreeRemoval.cancel',
      requestId: command.requestId,
    });
    // Cancellation can lose to committed Git removal; the sidecar owns the result.
    emit({
      type: 'sessions.worktreeRemoved',
      requestId: command.requestId,
      result: { status: 'removed' },
    });
    assert.equal(await removal, 'removed');
    assert.equal(watching, false);
  } finally {
    delete globals.window;
    bridge.sendIfConnected = originalSend;
    bridge.subscribe = originalSubscribe;
  }
});

test('an external cancellation after dispatch reaches the sidecar without a store change', async () => {
  const globals = globalThis as { window?: { droidex?: Record<string, () => Promise<unknown>> } };
  const originalSend = bridge.sendIfConnected;
  const originalSubscribe = bridge.subscribe;
  const sent: ClientCommand[] = [];
  let emit!: (event: ServerEvent) => void;
  let dispatch!: () => void;
  const dispatched = new Promise<void>((resolve) => {
    dispatch = resolve;
  });
  bridge.sendIfConnected = (command) => {
    sent.push(command);
    if (command.type === 'sessions.worktreeRemoval.remove') dispatch();
    return true;
  };
  bridge.subscribe = (listener) => {
    emit = listener;
    return () => {};
  };
  globals.window = {
    droidex: {
      gitWorktrees: async () => [
        { path: '/repo', isMain: true },
        { path: candidate.path, detached: true, droidexTemporary: true },
      ],
      gitWorktreeCleanupSafety: async () => ({
        clean: true,
        integrated: true,
        ignoredFiles: 'none',
      }),
    },
  };
  try {
    const interrupt = new AbortController();
    const removal = removeTemporaryWorktree(
      candidate,
      () => [],
      () => () => {},
      () => true,
      interrupt.signal,
    );
    await dispatched;
    interrupt.abort();
    const command = sent[0];
    assert.ok(command?.type === 'sessions.worktreeRemoval.remove');
    assert.deepEqual(sent[1], {
      type: 'sessions.worktreeRemoval.cancel',
      requestId: command.requestId,
    });
    emit({
      type: 'sessions.worktreeRemoved',
      requestId: command.requestId,
      result: { status: 'skipped' },
    });
    assert.equal(await removal, 'skipped');
  } finally {
    delete globals.window;
    bridge.sendIfConnected = originalSend;
    bridge.subscribe = originalSubscribe;
  }
});
