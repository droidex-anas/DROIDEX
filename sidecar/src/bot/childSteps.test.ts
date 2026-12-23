import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { git } from '../gitWorktrees.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { allowBotChildStep } from './childSteps.js';

const levels = ['off', 'low', 'medium', 'high'] as const;
const branch = 'thread/bot-1';

test('a writer goes as far by itself as its autonomy, Git included, and never past a gate', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-steps-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'child');
  await git(dir, ['init', '--quiet', '-b', branch, cwd]);
  await symlink('/usr/local', join(cwd, 'out'));

  const own = { cwd, branch, pr: 'https://github.com/o/r/pull/42' };
  const allowedAt = (kind: 'exec' | 'edit', raw: object) => {
    const request = { appSessionId: 'child', requestId: 'r1', title: '', detail: '' };
    const approval: ProviderApprovalRequest = {
      request: { ...request, kind, canAlwaysAllow: false, raw: { cwd, ...raw } },
      confirmationType: kind,
    };
    return levels.filter((autonomy) => allowBotChildStep(approval, own, autonomy));
  };
  const edit = (path: string) =>
    allowedAt('edit', { toolName: 'Edit', input: { file_path: path } });
  assert.deepEqual(edit(join(cwd, 'src/a.ts')), ['low', 'medium', 'high']);
  assert.deepEqual(edit('/Users/someone/notes.txt'), ['high']);
  assert.deepEqual(edit(join(cwd, 'out', 'a.ts')), ['high']);

  for (const command of [
    'cat AGENTS.md; git status',
    'npm ci && npm test && git commit -am x',
    'git fetch origin && git rebase origin/main',
    'git push -u origin HEAD',
    `git push --force-with-lease origin ${branch}`,
    `{ git fetch; git push --force origin HEAD:${branch} 2>&1 | tail -3; } > push.log`,
    'git reset --hard origin/main',
    `git commit -m "$(cat <<'EOF'\nDon't merge by hand\n\nnpm publish\ngh pr merge 42\nEOF\n)"`,
    `rm -rf ${dir}/evidence /tmp/droidex-check && git status`,
    'gh pr create --fill && gh pr comment --body done',
    'gh pr comment 42 --body done',
    'gh api repos/o/r/pulls/42/comments/7/replies -f body=Fixed',
    'gh api graphql -f query="query { viewer { login } }"',
  ])
    assert.deepEqual(allowedAt('exec', { command }), ['medium', 'high'], command);

  for (const command of [
    'gh pr merge 42',
    'rm -rf /tmp',
    'rm -rf /tmp/*',
    'rm -rf /Users/someone/notes',
    'gh pr checks 42 --watch',
    'gh pr review 7 --approve',
    'gh pr comment 42 -R other/repo --body done',
    'gh api repos/o/r/pulls/7/reviews -f event=APPROVE',
    'npm publish',
    'git push origin HEAD:main',
    'git push --force origin HEAD:feature',
    'git -C /tmp/elsewhere reset --hard',
    'gh api graphql -f query="mutation { mergePullRequest }"',
  ])
    assert.deepEqual(allowedAt('exec', { command }), [], command);
});
