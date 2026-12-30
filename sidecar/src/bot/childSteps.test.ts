import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { git } from '../gitWorktrees.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { AGENT_PASSES, allowedMerges } from './childSteps.js';

const levels = ['off', 'low', 'medium', 'high'] as const;
const branch = 'thread/bot-1';

/** The levels at which the step of the chat whose files are `own` runs without waiting. */
type Own = Parameters<typeof allowedMerges>[1];

function step(own: Own, kind: 'exec' | 'edit', raw: object): ProviderApprovalRequest {
  const request = { appSessionId: 'chat', requestId: 'r1', title: '', detail: '' };
  return {
    request: { ...request, kind, canAlwaysAllow: false, raw: { cwd: own.cwd, ...raw } },
    confirmationType: kind,
  };
}

function allowedAt(own: Own, kind: 'exec' | 'edit', raw: object) {
  const approval = step(own, kind, raw);
  return levels.filter((autonomy) => allowedMerges(approval, own, autonomy)?.length === 0);
}

test("Home's folder is its own, and what lies beside it is not", (t) => {
  // Outside the temporary folders, which are Home's to write in too.
  process.env.DROIDEX_USER_DATA_DIR = '/Users/someone/droidex';
  t.after(() => delete process.env.DROIDEX_USER_DATA_DIR);
  const cwd = '/Users/someone/droidex/bot/home/scout';
  const runs = (kind: 'exec' | 'edit', raw: object) =>
    allowedAt({ cwd }, kind, raw).includes('medium');
  const edits = (path: string) => runs('edit', { toolName: 'Edit', input: { file_path: path } });
  assert.equal(edits(`${cwd}/notes.md`), true);
  assert.equal(runs('exec', { command: 'rm -rf drafts' }), true);
  for (const beside of ['../other', '../../codex-home']) {
    assert.equal(edits(`${beside}/auth.json`), false, beside);
    assert.equal(runs('exec', { command: `rm -rf ${beside}` }), false, beside);
  }
});

test('a writer goes as far by itself as its autonomy, Git included, and never past a gate', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-steps-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, 'child');
  await git(dir, ['init', '--quiet', '-b', branch, cwd]);
  await symlink('/usr/local', join(cwd, 'out'));

  const own = { cwd, branch, passes: AGENT_PASSES };
  const edit = (path: string) =>
    allowedAt(own, 'edit', { toolName: 'Edit', input: { file_path: path } });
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
    `git push origin --delete ${branch}`,
    `git commit -m "$(cat <<'EOF'\nDon't merge by hand\n\nnpm publish\ngh pr merge 42\nEOF\n)"`,
    `rm -rf ${dir}/evidence /tmp/droidex-check && git status`,
    'gh pr create --fill && gh pr comment --body done',
    'gh pr comment 42 --body done',
    'gh api repos/o/r/pulls/42/comments/7/replies -f body=Fixed',
    'gh api graphql -f query="query { viewer { login } }"',
    'gh pr review 7 --approve',
    'gh pr comment 42 -R other/repo --body done',
    'npm publish',
    'git push --force origin HEAD:feature',
    'gh api -X PATCH repos/o/r/pulls/42 -f base=integration',
    'gh api -X PUT repos/o/r/contents/notes.md -f branch=feature -f content=eA',
    'gh api -X POST repos/o/r/merges -f base=integration -f head=topic',
    `gh api graphql -F pr=42 -f query='mutation($pr: ID!) { addComment(input: {subjectId: $pr}) { clientMutationId } }'`,
    'curl -X POST https://api.example.com/deploys -d @body.json',
  ])
    assert.deepEqual(allowedAt(own, 'exec', { command }), ['medium', 'high'], command);

  for (const command of [
    'gh pr merge 42',
    'rm -rf /tmp',
    'rm -rf /tmp/*',
    'rm -rf /Users/someone/notes',
    'gh pr checks 42 --watch',
    'git push origin HEAD:main',
    'git push --force origin HEAD:main',
    'git push origin :main',
    'npm publish && git push origin main',
    `git push origin --delete ${branch} feature`,
    'git branch -D feature',
    'git -C /tmp/elsewhere reset --hard',
    'gh api graphql -f query="mutation { mergePullRequest }"',
    'git push -f origin HEAD:heads/main',
    "git push -f origin 'refs/heads/*:refs/heads/*'",
    'git push origin --delete heads/main',
    'gh api graphql -F query=@merge.graphql',
    'gh api graphql --input body.json',
    'gh api graphql -f query="$(cat merge.graphql)"',
    'curl https://api.github.com/graphql -d @merge.json',
    'curl -X PUT api.github.com/repos/o/r/pulls/7/merge/',
    'curl -X PUT --url=https://api.github.com/repos/o/r/pulls/7/merge',
    'curl -X PUT "$GITHUB_API/repos/o/r/pulls/7/merge"',
    'gh api -X PUT repos/o/r/contents/notes.md -f content=eA',
    'gh api -X POST repos/o/r/merges -f base=main -f head=topic',
  ])
    assert.deepEqual(allowedAt(own, 'exec', { command }), [], command);

  // The base is looked up before the command runs, so one that changes it first is no answer.
  for (const change of [
    `curl -X PATCH https://api.github.com/repos/o/r/pulls/7 -d '{"base":"main"}'`,
    `gh api graphql -f query='mutation { updatePullRequest(input: {baseRefName: "main"}) { clientMutationId } }'`,
  ]) {
    assert.deepEqual(allowedAt(own, 'exec', { command: change }), ['medium', 'high'], change);
    const command = `${change} && gh pr merge 7`;
    assert.equal(allowedMerges(step(own, 'exec', { command }), own, 'high'), undefined, command);
  }
});

test('outside Git a delete waits for the user, in the folder and beside it, but not in a temporary one', async () => {
  const folder = '/Users/someone/notes';
  const allowed = (cwd: string, command: string) => allowedAt({ cwd }, 'exec', { command });
  for (const command of [
    'rm old.txt',
    `rm -rf ${folder}/drafts`,
    'rm -rf ../photos/2020',
    "find . -name '*.tmp' | xargs rm",
    'rsync -a --delete ../new/ ./',
  ])
    assert.deepEqual(allowed(folder, command), [], command);
  assert.deepEqual(allowed(folder, 'mv old.txt archive.txt'), ['medium', 'high']);
  assert.deepEqual(allowed(join(await realpath(tmpdir()), 'site'), 'rm old.txt'), [
    'medium',
    'high',
  ]);
});
