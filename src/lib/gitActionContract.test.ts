import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { checkoutGitBranch, gitFetch } from './git';
import {
  chatWorktreeName,
  isChatWorktreePath,
  prepareChatWorkingDirectory,
  resolveMainCheckout,
} from './chatWorkspace';
import {
  createPullRequest,
  detectPullRequest,
  listPullRequests,
  mergePullRequest,
  postPrComment,
} from './github';

// These wrappers promise one error contract: IPC-level rejections surface as
// structured failures, never as rejected promises. Simulate the desktop bridge
// by installing a fake window.droidex for the duration of each test.
type FakeApi = Record<string, (...args: unknown[]) => Promise<unknown>>;
const g = globalThis as { window?: { droidex?: FakeApi } };

function withBridge(api: FakeApi) {
  g.window = { droidex: api };
}

afterEach(() => {
  delete g.window;
});

test('action wrappers report no_dir, not_desktop, and IPC rejections as failed results, never rejecting', async () => {
  assert.deepEqual(await gitFetch(''), { ok: false, reason: 'no_dir' });
  assert.deepEqual(await checkoutGitBranch('/repo', { ref: 'main' }), {
    ok: false,
    reason: 'not_desktop',
  });
  assert.deepEqual(await mergePullRequest('/repo', 12, 'squash'), {
    ok: false,
    reason: 'not_desktop',
    message: 'Merging a pull request is available in the desktop app.',
  });
  const bridgeDown = () => Promise.reject(new Error('bridge down'));
  withBridge({
    gitCheckout: bridgeDown,
    githubCreatePr: bridgeDown,
    githubPostComment: bridgeDown,
    githubMergePr: bridgeDown,
  });
  assert.deepEqual(await checkoutGitBranch('/repo', { ref: 'main' }), {
    ok: false,
    reason: 'ipc_error',
  });
  assert.deepEqual(await createPullRequest('/repo', { title: 't' }), {
    ok: false,
    reason: 'error',
  });
  assert.deepEqual(await postPrComment('/repo', 12, 'hello'), { ok: false, reason: 'error' });
  assert.deepEqual(await mergePullRequest('/repo', 12, 'squash'), {
    ok: false,
    reason: 'error',
    message: 'Could not merge pull request',
  });
});

test('wrappers pass successful bridge answers through untouched', async () => {
  const result = { ok: true };
  const detected = { ok: true, pr: { number: 12, title: 'x' } };
  const listed = { ok: true, viewerLogin: 'octocat', prs: [] };
  withBridge({
    gitCheckout: () => Promise.resolve(result),
    githubDetectPr: () => Promise.resolve(detected),
    githubListPrs: () => Promise.resolve(listed),
  });
  assert.equal(await checkoutGitBranch('/repo', { ref: 'main' }), result);
  assert.equal(await detectPullRequest('/repo', 'feature/foo'), detected);
  assert.equal(await listPullRequests('/repo'), listed);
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

test('chat worktrees use concise task words with a unique suffix', () => {
  const examples = [
    ['Fix empty sidebar sessions', 'fix-empty-sidebar-fmwg0'],
    [
      'Why design mode chats are not allowed to have a separate worktree?',
      'design-mode-separate-worktree-fmwg0',
    ],
    ['I want u to make a better tool call design', 'tool-call-design-fmwg0'],
    ['Can u run this on a separate dev port for me?', 'run-separate-dev-port-fmwg0'],
    [
      'I am thinking of designing a very intuitive interface',
      'designing-intuitive-interface-fmwg0',
    ],
    ['Continue the design canvas integration work', 'design-canvas-integration-fmwg0'],
    ['✨ Theme polish ✨', 'theme-polish-fmwg0'],
  ];

  for (const [title, expected] of examples) {
    assert.equal(chatWorktreeName(title, 'c-msmufmwg-0'), expected);
  }
  assert.notEqual(
    chatWorktreeName('Fix empty sidebar sessions', 'c-msmufmwg-0'),
    chatWorktreeName('Fix empty sidebar sessions', 'c-msmufmwg-1'),
  );
  assert.equal(chatWorktreeName('I want you', 'c-msmufmwg-0'), 'chat-fmwg0');
  assert.equal(isChatWorktreePath('/repo/.worktrees/fix-empty-sidebar-fmwg0/droid-control'), true);
  assert.equal(isChatWorktreePath('C:\\repo\\.worktrees\\theme-polish-f401\\droid-control'), true);
  assert.equal(isChatWorktreePath('/repo/.worktrees/manual'), false);
});

test('main checkout selection waits when a linked checkout has no worktree snapshot', () => {
  assert.equal(
    resolveMainCheckout(
      {
        isRepo: true,
        repoRoot: '/repo/.worktrees/current',
        isLinkedWorktree: true,
      },
      [],
    ),
    null,
  );
  assert.deepEqual(
    resolveMainCheckout({ isRepo: true, repoRoot: '/repo', isLinkedWorktree: false }, [
      { path: '/repo', branch: 'main', isMain: true, bare: false },
    ]),
    { path: '/repo', branch: 'main' },
  );
});

test('local and folderless chat preparation keep their directory and never invoke Git', async () => {
  let gitCalls = 0;
  const unexpectedGitCall = () => {
    gitCalls += 1;
    return Promise.reject(new Error('local preparation invoked Git'));
  };
  withBridge({
    gitEnvironment: unexpectedGitCall,
    gitWorktrees: unexpectedGitCall,
    gitCreateWorktree: unexpectedGitCall,
  });
  assert.deepEqual(
    await prepareChatWorkingDirectory('/repo', {
      executionMode: 'local',
      name: 'chat-c-1',
    }),
    { ok: true, path: '/repo' },
  );
  assert.deepEqual(await prepareChatWorkingDirectory('', { executionMode: 'local', name: 'c-2' }), {
    ok: true,
    path: '',
  });
  assert.equal(gitCalls, 0);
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

test('detectPullRequest separates an authoritative empty answer from an IPC failure', async () => {
  // { ok: true, pr: null } may clear a previously shown PR, while { ok: false }
  // must keep the last-known PR in usePullRequest.
  assert.deepEqual(await detectPullRequest('/repo'), { ok: true, pr: null });
  withBridge({ githubDetectPr: () => Promise.resolve({ ok: true, pr: null }) });
  assert.deepEqual(await detectPullRequest(''), { ok: true, pr: null });
  withBridge({ githubDetectPr: () => Promise.reject(new Error('bridge down')) });
  assert.deepEqual(await detectPullRequest('/repo'), { ok: false, pr: null });
});

test('listPullRequests never reports an empty list it could not load', async () => {
  // An empty inbox and an unreachable bridge must stay distinguishable.
  assert.deepEqual(await listPullRequests('/repo'), {
    ok: false,
    reason: 'not_desktop',
    message: 'Pull requests are available in the desktop app.',
    viewerLogin: null,
    prs: [],
  });
  withBridge({ githubListPrs: () => Promise.resolve({ ok: true, viewerLogin: null, prs: [] }) });
  assert.equal((await listPullRequests('')).ok, false);
  withBridge({ githubListPrs: () => Promise.reject(new Error('bridge down')) });
  assert.deepEqual(await listPullRequests('/repo'), {
    ok: false,
    reason: 'error',
    viewerLogin: null,
    prs: [],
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
