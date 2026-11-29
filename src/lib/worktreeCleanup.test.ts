import assert from 'node:assert/strict';
import test from 'node:test';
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
