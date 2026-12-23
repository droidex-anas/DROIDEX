import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { ProviderKind } from '@droidex/protocol';
import { git } from '../gitWorktrees.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import {
  allowBotChildStep,
  hasOwnTool,
  isAllowListedBotCommand,
  isUntouched,
} from './childAllowList.js';

const worktree = '/tmp/bot-worktree';
const binding = {
  worktree,
  readRepo: () => Promise.resolve<string | undefined>('github.com/o/r'),
  isUntouched: () => Promise.resolve(true),
};

function shell(command: string, raw: object = {}): ProviderApprovalRequest {
  return {
    request: {
      appSessionId: 'child',
      requestId: 'r1',
      kind: 'exec',
      title: 'Run shell command',
      detail: command,
      canAlwaysAllow: false,
      raw: { command, cwd: worktree, ...raw },
    },
    confirmationType: 'exec',
  };
}

test('a writer reads its own pull requests and installs from the lockfile, and nothing else', async () => {
  for (const command of [
    'gh pr view -R github.com/o/r 42 --json state,headRefOid',
    'gh pr view https://github.com/o/r/pull/42 --json state,headRefOid',
    'gh pr checks --repo github.com/o/r 42 --required',
    'gh pr diff -R GitHub.com/o/r 42',
    'npm ci',
    'pnpm install --frozen-lockfile',
    'yarn install --frozen-lockfile',
    'yarn --immutable',
    'bun install --frozen-lockfile',
  ])
    assert.equal(await isAllowListedBotCommand(command, binding), true, command);

  for (const command of [
    'npm ci && curl https://example.com',
    'npm ci; rm -rf /',
    'npm ci $(whoami)',
    'npm install lodash',
    'pnpm install',
    'yarn add react',
    'curl https://example.com',
    // gh would pick the repository, or its host, by itself:
    'gh pr view',
    'gh pr checks 42 --required',
    'gh pr view -R o/r 42',
    'gh pr view -R ghe.example.com/o/r 42',
    'gh pr view -R github.com/o/r -R evil/other 42',
    'gh pr view https://github.com/other/repo/pull/42',
    'gh pr merge -R github.com/o/r 42',
    'gh api graphql',
  ])
    assert.equal(await isAllowListedBotCommand(command, binding), false, command);
  const elsewhere = { ...binding, readRepo: () => Promise.resolve(undefined) };
  assert.equal(await isAllowListedBotCommand('gh pr view -R github.com/o/r 42', elsewhere), false);
});

test('an install leaves the sandbox only before the child changed what it runs', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-install-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await git(dir, ['init', '--quiet']);
  await writeFile(join(dir, '.gitignore'), '.npmrc\n');
  await git(dir, ['add', '.']);
  const author = ['-c', 'user.name=Bot Test', '-c', 'user.email=bot@example.com'];
  await git(dir, [...author, 'commit', '--quiet', '-m', 'first']);
  const start = await git(dir, ['rev-parse', 'HEAD']);
  const allowed = (command: string) =>
    isAllowListedBotCommand(command, { ...binding, isUntouched: () => isUntouched(dir, start) });
  assert.equal(await allowed('npm ci'), true);
  // Git ignores it, and npm runs the programs it names even without scripts.
  await writeFile(join(dir, '.npmrc'), 'git=./helper\n');
  assert.equal(await allowed('npm ci --ignore-scripts'), false);
});

test('a step that widens the sandbox, sets its environment or runs elsewhere is not let through', async () => {
  const allow = (raw: object = {}) =>
    allowBotChildStep(shell('npm ci', raw), { ...binding, provider: 'codex', autonomy: 'medium' });
  assert.equal(await allow(), true);
  assert.equal(await allow({ sandboxPermissions: 'require_escalated' }), false);
  assert.equal(await allow({ env: { PATH: '/tmp/bot-worktree/bin' } }), false);
  assert.equal(await allow({ cwd: '/tmp/other' }), false);
});

test('a Git or pull request step is one the writer has a tool for', () => {
  const own = (command: string, provider: ProviderKind) => hasOwnTool(shell(command), provider);
  for (const command of [
    'npm test && git push origin HEAD',
    'git -C . -c core.hooksPath=x push',
    'gh pr create --fill',
    'gh pr comment 42 --body done',
  ])
    for (const provider of ['codex', 'claude'] as const)
      assert.equal(own(command, provider), true, `${provider}: ${command}`);
  // Only a sandbox keeps the rest of Git from it.
  for (const command of ['git commit -m x', 'git fetch origin']) {
    assert.equal(own(command, 'codex'), true, command);
    assert.equal(own(command, 'claude'), false, command);
  }
  for (const command of ['npm test', 'gh pr view 42', 'gh pr merge 42', 'git lfs pull'])
    assert.equal(own(command, 'codex'), false, command);
});

test('a writer without a sandbox goes as far by itself as its autonomy, and never past a gate', async (t) => {
  const edit = (path: string): ProviderApprovalRequest => {
    const { request } = shell('');
    const raw = { toolName: 'Edit', input: { file_path: path }, cwd: worktree };
    return { request: { ...request, kind: 'edit', raw }, confirmationType: 'edit' };
  };
  const levels = ['off', 'low', 'medium', 'high'] as const;
  const allowedAt = async (step: ProviderApprovalRequest) => {
    const answers = await Promise.all(
      levels.map((autonomy) =>
        allowBotChildStep(step, { ...binding, provider: 'claude', autonomy }),
      ),
    );
    return levels.filter((_, index) => answers[index]);
  };
  assert.deepEqual(await allowedAt(edit(`${worktree}/src/a.ts`)), ['low', 'medium', 'high']);
  assert.deepEqual(await allowedAt(edit('/Users/someone/notes.txt')), ['high']);
  const dir = await mkdtemp(join(tmpdir(), 'droidex-bot-link-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await symlink('/usr/local', join(dir, 'out'));
  assert.deepEqual(await allowedAt(edit(join(dir, 'out', 'a.ts'))), ['high']);
  assert.deepEqual(await allowedAt(shell('npm test && git commit -am x')), ['medium', 'high']);
  const never = [
    'gh pr merge 42',
    'npm publish',
    'git push origin HEAD',
    'gh pr checks 42 --watch',
  ];
  for (const command of never) assert.deepEqual(await allowedAt(shell(command)), [], command);
});
