import assert from 'node:assert';
import test from 'node:test';
import type { SessionSummary } from '@droidex/protocol';
import type { GitWorktree } from '../types/vcs';
import {
  linkedSessionsForWorktree,
  temporaryWorktreeCandidates,
  uniqueWorktreeRepositories,
  worktreeChatStatus,
} from './worktreeSettings';
import { sessionSummary } from '../test/sessionSummary';

const session = (
  appSessionId: string,
  cwd: string,
  overrides: Partial<Pick<SessionSummary, 'phase' | 'streaming' | 'updatedAt'>> = {},
) =>
  sessionSummary(appSessionId, {
    cwd,
    phase: overrides.phase ?? 'completed',
    streaming: overrides.streaming,
    updatedAt: overrides.updatedAt ?? 1,
  });

function worktree(path: string, isMain = false, overrides: Partial<GitWorktree> = {}): GitWorktree {
  return {
    path,
    head: null,
    branch: null,
    bare: false,
    detached: false,
    locked: false,
    isMain,
    isCurrent: false,
    ...overrides,
  };
}

test('uniqueWorktreeRepositories groups duplicate workspace entries under the main checkout', () => {
  const repositoryWorktrees = [worktree('/repo', true), worktree('/repo/.worktrees/feature')];
  const grouped = uniqueWorktreeRepositories([
    { cwd: '/repo', worktrees: repositoryWorktrees },
    { cwd: '/repo/.worktrees/feature', worktrees: repositoryWorktrees },
    { cwd: '/other', worktrees: [worktree('/other', true), worktree('/other/wt')] },
  ]);

  assert.deepEqual(
    grouped.map((repository) => repository.root),
    ['/repo', '/other'],
  );
});

test('linkedSessionsForWorktree matches exact and nested chat paths without prefix collisions', () => {
  const worktrees = [
    worktree('/repo', true),
    worktree('/repo/.worktrees/feature'),
    worktree('/repo/.worktrees/feature/nested'),
  ];
  const sessions = [
    session('exact', '/repo/.worktrees/feature', { updatedAt: 2 }),
    session('nested', '/repo/.worktrees/feature/packages/app', { updatedAt: 3 }),
    session('deeper-worktree', '/repo/.worktrees/feature/nested', { updatedAt: 6 }),
    session('prefix', '/repo/.worktrees/feature-old', { updatedAt: 4 }),
    session('main', '/repo', { updatedAt: 5 }),
  ];
  const linked = linkedSessionsForWorktree('/repo/.worktrees/feature', worktrees, sessions);

  assert.deepEqual(
    linked.map((candidate) => candidate.appSessionId),
    ['nested', 'exact'],
  );
  assert.deepEqual(
    linkedSessionsForWorktree('/repo', worktrees, sessions).map(
      (candidate) => candidate.appSessionId,
    ),
    ['main', 'prefix'],
  );
});

test('temporaryWorktreeCandidates only selects unused DROIDEX chat checkouts', () => {
  const chatPath = '/repo/.worktrees/fix-empty-sidebar-fmwg0/droid-control';
  const repositories = [
    {
      root: '/repo',
      worktrees: [
        worktree('/repo', true),
        worktree(chatPath, false, { detached: true, droidexTemporary: true }),
        worktree('/repo/.worktrees/user-shaped/droid-control', false, { detached: true }),
        worktree('/repo/.worktrees/manual', false, { detached: true }),
        worktree('/repo/.worktrees/branch-backed', false, { branch: 'feature' }),
        worktree('/repo/.worktrees/locked-fmwg0/droid-control', false, {
          detached: true,
          locked: true,
        }),
      ],
    },
  ];

  assert.deepEqual(temporaryWorktreeCandidates(repositories, []), [
    { repositoryRoot: '/repo', path: chatPath },
  ]);
  assert.deepEqual(temporaryWorktreeCandidates(repositories, [chatPath]), []);
});

test('worktreeChatStatus distinguishes the open chat, background work, and idle history', () => {
  assert.equal(worktreeChatStatus(session('open', '/repo'), 'open'), 'open');
  assert.equal(
    worktreeChatStatus(session('working', '/repo', { phase: 'orchestrator_turn' }), null),
    'working',
  );
  assert.equal(worktreeChatStatus(session('idle', '/repo', { phase: 'completed' }), null), 'idle');
});
