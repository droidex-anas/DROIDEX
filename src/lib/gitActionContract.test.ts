import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { prepareChatWorkingDirectory } from './chatWorkspace';
import { createPullRequest, mergePullRequest, postPrComment } from './github';

// Simulate the desktop bridge by installing a fake window.droidex for the
// duration of each test.
type FakeApi = Record<string, (...args: unknown[]) => Promise<unknown>>;
const g = globalThis as { window?: { droidex?: FakeApi } };

function withBridge(api: FakeApi) {
  g.window = { droidex: api };
}

afterEach(() => {
  delete g.window;
});

test('chat worktrees are created from the Git-owned main repository', async () => {
  let createArgs: unknown[] = [];
  withBridge({
    gitEnvironment: () =>
      Promise.resolve({ isRepo: true, repoRoot: '/repo/.worktrees/current', branch: 'feature' }),
    gitWorktrees: () =>
      Promise.resolve([
        { path: '/repo', isMain: true, bare: false },
        { path: '/repo/.worktrees/current', isMain: false, bare: false },
      ]),
    gitCreateWorktree: (...args) => {
      createArgs = args;
      return Promise.resolve({ ok: true, path: '/repo/.worktrees/chat-c-1' });
    },
  });

  const result = await prepareChatWorkingDirectory('/repo/.worktrees/current', {
    executionMode: 'worktree',
    base: 'origin/main',
    name: 'chat-c-1',
  });

  assert.deepEqual(createArgs, [
    '/repo',
    { detached: true, base: 'origin/main', name: 'chat-c-1' },
  ]);
  assert.deepEqual(result, { ok: true, path: '/repo/.worktrees/chat-c-1' });
});

test('chat worktrees default to the repository default remote ref', async () => {
  let createArgs: unknown[] = [];
  withBridge({
    gitEnvironment: () =>
      Promise.resolve({
        isRepo: true,
        repoRoot: '/repo',
        branch: 'feature',
        head: 'abc123',
        defaultRef: 'origin/main',
      }),
    gitWorktrees: () => Promise.resolve([{ path: '/repo', isMain: true, bare: false }]),
    gitCreateWorktree: (...args) => {
      createArgs = args;
      return Promise.resolve({ ok: true, path: '/repo/.worktrees/chat-c-1/repo' });
    },
  });

  await prepareChatWorkingDirectory('/repo', { executionMode: 'worktree', name: 'chat-c-1' });

  assert.deepEqual(createArgs, [
    '/repo',
    { detached: true, base: 'origin/main', name: 'chat-c-1' },
  ]);
});

test('persistent chat worktrees create an automatically named branch checkout', async () => {
  let createArgs: unknown[] = [];
  withBridge({
    gitEnvironment: () =>
      Promise.resolve({
        isRepo: true,
        repoRoot: '/repo',
        branch: 'feature',
        head: 'abc123',
        defaultRef: 'origin/main',
      }),
    gitWorktrees: () => Promise.resolve([{ path: '/repo', isMain: true, bare: false }]),
    gitCreateWorktree: (...args) => {
      createArgs = args;
      return Promise.resolve({
        ok: true,
        path: '/repo/.worktrees/fix-empty-sidebar-fmwg0',
        branch: 'fix-empty-sidebar-fmwg0',
      });
    },
  });

  const result = await prepareChatWorkingDirectory('/repo', {
    executionMode: 'persistent-worktree',
    name: 'fix-empty-sidebar-fmwg0',
  });

  assert.deepEqual(createArgs, [
    '/repo',
    { branch: 'fix-empty-sidebar-fmwg0', base: 'origin/main', newBranch: true },
  ]);
  assert.deepEqual(result, { ok: true, path: '/repo/.worktrees/fix-empty-sidebar-fmwg0' });
});

test('linked checkout preparation waits for the main worktree discovery', async () => {
  let createCalls = 0;
  withBridge({
    gitEnvironment: () =>
      Promise.resolve({
        isRepo: true,
        repoRoot: '/repo/.worktrees/current',
        isLinkedWorktree: true,
        branch: 'feature',
      }),
    gitWorktrees: () => Promise.resolve([]),
    gitCreateWorktree: () => {
      createCalls += 1;
      return Promise.resolve({ ok: true, path: '/wrong/chat' });
    },
  });

  const result = await prepareChatWorkingDirectory('/repo/.worktrees/current', {
    executionMode: 'worktree',
    name: 'chat-c-1',
  });

  assert.deepEqual(result, {
    ok: false,
    reason: 'worktree_discovery_pending',
    message: 'The repository worktrees are still loading. Try again.',
  });
  assert.equal(createCalls, 0);
});

test('chat worktree preparation rejects a successful response without a path', async () => {
  withBridge({
    gitEnvironment: () => Promise.resolve({ isRepo: true, repoRoot: '/repo', branch: 'main' }),
    gitWorktrees: () => Promise.resolve([{ path: '/repo', isMain: true, bare: false }]),
    gitCreateWorktree: () => Promise.resolve({ ok: true }),
  });

  const result = await prepareChatWorkingDirectory('/repo', {
    executionMode: 'worktree',
    name: 'chat-c-1',
  });

  assert.deepEqual(result, {
    ok: false,
    reason: 'worktree_create_failed',
    message: 'Git did not return the new worktree path.',
  });
});

test('writes refuse an empty directory instead of acting on the host process cwd', async () => {
  let merged = false;
  let commented = false;
  let created = false;
  withBridge({
    githubMergePr: () => {
      merged = true;
      return Promise.resolve({ ok: true });
    },
    githubPostComment: () => {
      commented = true;
      return Promise.resolve({ ok: true });
    },
    githubCreatePr: () => {
      created = true;
      return Promise.resolve({ ok: true });
    },
  });

  assert.equal((await mergePullRequest('', 12, 'squash')).ok, false);
  assert.equal((await postPrComment('', 12, 'hello')).ok, false);
  assert.equal((await createPullRequest('', { title: 't' })).ok, false);
  assert.equal(merged, false);
  assert.equal(commented, false);
  assert.equal(created, false);
});
