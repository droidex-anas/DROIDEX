import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { GateContext } from './gateNet.js';
import type { PermissionKind } from '@droidex/protocol';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import {
  approvalMerges,
  blockedDuringAutoFix,
  classifyApproval,
  gatePrompts,
  singleShellCommand,
} from './gateApproval.js';

function approval(kind: PermissionKind, raw: unknown, detail = ''): ProviderApprovalRequest {
  return {
    request: {
      appSessionId: 'worker',
      requestId: 'r',
      kind,
      detail,
      title: 'Tool',
      raw,
      canAlwaysAllow: false,
    },
    confirmationType: kind,
  };
}

function gate(value: ProviderApprovalRequest) {
  const result = classifyApproval(value, { worktree: '/work', currentBranch: 'task' });
  return typeof result === 'string' ? result : result.kind;
}

test('Auto-fix classifies OpenCode external tools reported as other', () => {
  for (const [name, expected] of Object.entries({
    github_merge_pull_request: 'merge-to-main',
    github_delete_branch: 'delete',
    vercel_deploy_project: 'deploy',
    stripe_create_payment: 'spend',
    github_create_issue_comment: 'send-outside',
    github_add_pull_request_review_comment: 'send-outside',
    github_get_pull_request: 'none',
    github_list_commits: 'none',
    'github-get-merge-status': 'none',
  })) {
    const request = approval('other', { kind: 'other', name, rawInput: {} });
    assert.equal(gate(request), expected, name);
    assert.equal(
      blockedDuringAutoFix(request, '/work'),
      !['none', 'send-outside'].includes(expected),
      name,
    );
  }
});

test('Auto-fix recognizes OpenCode 1.x tool identifiers but not display titles', () => {
  const request = approval('other', {
    title: 'github_merge_pull_request',
    rawInput: { pull_number: 7 },
  });
  assert.equal(gate(request), 'merge-to-main');
  assert.equal(blockedDuringAutoFix(request, '/work'), true);
  assert.equal(gate(approval('other', { title: 'Run github_merge_pull_request' })), 'unreadable');
});

test('Auto-fix distinguishes remote file deletion from local edits with the same path', () => {
  const file = (name: string) =>
    approval('other', { kind: 'other', name, rawInput: { path: 'README.md' } });
  assert.equal(gate(file('github_delete_file')), 'delete');
  assert.equal(blockedDuringAutoFix(file('github_delete_file'), '/work'), true);
  for (const name of ['edit', 'write']) {
    assert.equal(gate(file(name)), 'none');
    assert.equal(blockedDuringAutoFix(file(name), '/work'), false);
  }
});

test('Auto-fix blocks destructive MCP actions but permits reads and review replies', () => {
  const tool = (name: string) => approval('mcp', { toolName: `mcp__github__${name}` });
  for (const name of [
    'merge_pull_request',
    'pr_merge',
    'merge_branch',
    'deploy',
    'create_release',
    'delete_repo',
    'destroy',
    'drop_table',
    'purge',
  ]) {
    assert.equal(blockedDuringAutoFix(tool(name), '/work'), true, name);
  }
  for (const name of [
    'get_merge_status',
    'check_mergeable',
    'create_issue_comment',
    'add_pull_request_review_comment',
    'reply_to_review_comment',
  ]) {
    assert.equal(blockedDuringAutoFix(tool(name), '/work'), false, name);
    assert.equal(gate(tool(name)), name.endsWith('comment') ? 'send-outside' : 'none');
  }
});

test('Auto-fix protects the checkout default branch without blocking a merge into the PR branch', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'watch-branch-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, '.git/refs/remotes/origin'), { recursive: true });
  await writeFile(join(cwd, '.git/refs/remotes/origin/HEAD'), 'ref: refs/remotes/origin/trunk\n');
  const blocked = (command: string) => blockedDuringAutoFix(approval('exec', { command }), cwd);
  await writeFile(join(cwd, '.git/HEAD'), 'ref: refs/heads/feature\n');
  assert.equal(blocked('git merge origin/trunk'), false);
  assert.equal(blocked('git push origin HEAD:trunk'), true);
  assert.equal(blocked('git push origin HEAD:main'), true);
  assert.equal(blocked('git push origin HEAD'), false);
  assert.equal(blocked('gh api -X PUT repos/o/r/contents/a.md -f branch=feature'), false);
  assert.equal(blocked('gh api repos/o/r/merges -f base=integration -f head=feature'), true);
  await writeFile(join(cwd, '.git/HEAD'), 'ref: refs/heads/trunk\n');
  assert.equal(blocked('git merge feature'), true);
  assert.equal(blocked('git push'), true);
});

test('Auto-fix refuses a GraphQL write it cannot read, but not a readable reply or query', () => {
  const blocked = (command: string) => blockedDuringAutoFix(approval('exec', { command }), '/work');
  for (const unread of [
    'gh api graphql -F query=@merge.graphql',
    'gh api graphql --input body.json',
    'cat body.json | gh api graphql --input -',
    'gh api graphql -f query="$(cat merge.graphql)"',
    'gh api graphql -f query="$QUERY"',
  ])
    assert.equal(blocked(unread), true, unread);
  for (const read of [
    `gh api graphql -f query='query { viewer { login } }' -F body=@reply.md`,
    `gh api graphql -F body=@reply.md -f query='mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $id, body: $body}) { clientMutationId } }'`,
    `gh api graphql -f id=T1 -f query='mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { clientMutationId } }'`,
  ])
    assert.equal(blocked(read), false, read);
});

test('Claude and Codex shell approvals use the command, not a display title', () => {
  for (const value of [
    approval('exec', { toolName: 'Bash', input: { command: 'vercel --prod' } }, 'pwd'),
    approval('exec', { command: 'vercel --prod' }),
    approval('exec', null, 'vercel --prod'),
  ]) {
    assert.equal(gate(value), 'deploy');
    assert.equal(singleShellCommand(value), 'vercel --prod');
  }
  const actions = approval('exec', {
    commandActions: [{ command: 'pwd' }, { command: 'gh pr merge' }],
  });
  assert.equal(gate(actions), 'merge-to-main');
  assert.equal(singleShellCommand(actions), undefined);
  assert.equal(
    gate(approval('edit', { toolName: 'Edit', input: { file_path: '../file' } })),
    'none',
  );
});

test('grants use the verbatim command and the tool execution directory, not a session default', () => {
  const command = ' npm publish ';
  const worker = { provider: 'droid' as const, worktree: '/work' };
  for (const value of [
    approval('exec', null, command),
    approval('exec', { commandActions: [{ command }] }),
    approval('exec', { toolUses: [{ details: { type: 'exec', fullCommand: command } }] }),
  ])
    assert.equal(singleShellCommand(value, worker), command);
  const inFolder = (folder: string) => approval('exec', { command: `cd ${folder} && npm publish` });
  assert.equal(singleShellCommand(inFolder('"/work"'), worker), 'npm publish');
  assert.equal(singleShellCommand(inFolder('/other'), worker), 'cd /other && npm publish');
  for (const key of ['cwd', 'workdir', 'workingDirectory']) {
    const rawInput = { command, [key]: '/other' };
    assert.equal(
      singleShellCommand(approval('exec', { rawInput, cwd: '/work' }), worker),
      undefined,
    );
    assert.equal(singleShellCommand(approval('exec', rawInput), worker), undefined);
  }
});

test('a Codex step is read as the worker wrote it, without the shell Codex wraps it in', () => {
  const step = 'gh pr merge 924 --merge && gh pr view 924';
  const asked = (type: string, command: string) =>
    approval('exec', {
      command: `/bin/zsh -lc '${step}'`,
      cwd: '/work',
      commandActions: [{ type, command }],
    });
  const worker = { provider: 'codex' as const, worktree: '/work' };
  assert.equal(singleShellCommand(asked('unknown', step), worker), step);
  // Codex shortens the steps it sorts, so those keep the command it would run.
  assert.equal(singleShellCommand(asked('read', 'cat a'), worker), `/bin/zsh -lc '${step}'`);
});

test('each implicit push resolves git -C relative to its own tool directory', () => {
  const toolUses = ['/first', '/second'].map((cwd) => ({
    details: { type: 'exec', cwd, command: 'git -C child push origin HEAD' },
  }));
  const result = classifyApproval(approval('other', { toolUses }), {
    worktree: '/work',
    currentBranch: 'task',
    branchForDir: (dir) => (dir === '/second/child' ? 'main' : 'feature'),
  });
  assert.equal(typeof result === 'object' && result.kind, 'merge-to-main');
});

test('only deleted paths in Codex changes and Droid patches need to be inside the worktree', () => {
  const change = (path: string) =>
    approval('edit', {
      changes: [
        { kind: { type: 'update' }, path: '../outside' },
        { kind: { type: 'delete' }, path },
      ],
    });
  assert.equal(gate(change('build/file')), 'none');
  assert.equal(gate(change('../file')), 'delete');
  const details = {
    type: 'apply_patch',
    files: [
      { operation: 'update', filePath: 'README' },
      { operation: 'delete', filePath: '/outside' },
    ],
  };
  assert.equal(gate(approval('apply_patch', { toolUses: [{ details }] })), 'delete');
});

test('a Codex change that asks for a writable root waits for the user', () => {
  const changes = [{ kind: { type: 'update' }, path: 'README.md' }];
  assert.equal(gate(approval('edit', { changes, grantRoot: '/' })), 'unreadable');
  assert.equal(gate(approval('edit', { changes, grantRoot: null })), 'none');
});

test('relative deletes use the execution directory but stay bounded by the worktree', () => {
  assert.equal(gate(approval('exec', { command: 'rm foo', cwd: '/outside' })), 'delete');
  assert.equal(gate(approval('exec', { command: 'rm ../foo', cwd: '/work/build' })), 'none');
  const changes = [{ path: 'file', kind: { type: 'delete' } }];
  assert.equal(gate(approval('edit', { cwd: '/outside', changes })), 'delete');
  assert.equal(gate(approval('edit', { changes })), 'none');
  const toolUses = [
    { details: { type: 'exec', command: 'pwd' } },
    { details: { type: 'exec', command: 'rm foo', cwd: '/outside' } },
  ];
  assert.equal(gate(approval('other', { toolUses })), 'delete');
});

test('Auto-fix blocks OpenCode 2.5.1 patchText deletions outside the worktree', () => {
  const request = approval('edit', {
    rawInput: { patchText: '*** Begin Patch\n*** Delete File: /outside/secret.txt\n*** End Patch' },
  });
  assert.equal(gate(request), 'delete');
  assert.equal(blockedDuringAutoFix(request, '/work'), true);
});

test('a patch that moves a file names where it goes', () => {
  const patchText =
    '*** Begin Patch\n*** Update File: a.ts\n*** Move to: /outside/a.ts\n*** End Patch';
  const [step] = gatePrompts(approval('edit', { rawInput: { patchText } }));
  assert.deepEqual(step.filePaths, ['a.ts', '/outside/a.ts']);
});

test('OpenCode patch deletions check each affected path, not ordinary edits', () => {
  const patch = (file: object) =>
    gate(approval('edit', { kind: 'edit', rawInput: { files: [file] } }));
  for (const key of ['filePath', 'path', 'relativePath', 'movePath']) {
    assert.equal(patch({ type: 'delete', [key]: '../outside' }), 'delete');
    assert.equal(patch({ action: 'delete', [key]: 'inside' }), 'none');
    assert.equal(patch({ type: 'update', [key]: '../outside' }), 'none');
  }
  assert.equal(patch({ action: 'delete', path: 'inside', movePath: '/outside' }), 'delete');
});

test('MCP permissions use each tool name, never a command argument as a shell grant', () => {
  const mcp = approval('mcp', { toolName: 'mcp__chat__send_message', input: { command: 'pwd' } });
  assert.equal(gate(mcp), 'send-outside');
  assert.equal(singleShellCommand(mcp), undefined);
  assert.equal(
    gate({
      ...approval('mcp', {}),
      mcpTools: [
        { serverName: 'cart', toolName: 'get_order' },
        { serverName: 'cart', toolName: 'pay' },
      ],
    }),
    'spend',
  );
});

test('Droid checks the full command and every use, including calls nested in scripts', () => {
  const read = { type: 'exec', command: 'pwd' };
  const deploy = { type: 'exec', command: 'npm', fullCommand: 'npm publish' };
  const single = approval('exec', { toolUses: [{ details: deploy }] });
  assert.equal(singleShellCommand(single), 'npm publish');
  assert.equal(gate(single), 'deploy');
  for (const details of [deploy, { type: 'script', calls: [{ confirmation: deploy }] }]) {
    const bundle = approval('exec', { toolUses: [{ details: read }, { details }] });
    assert.equal(gate(bundle), 'deploy');
    assert.equal(singleShellCommand(bundle), undefined);
  }
  assert.equal(gate(approval('other', { toolUses: [{ details: read }, {}] })), 'unreadable');
  assert.equal(
    gate(
      approval('other', {
        toolUses: [
          { details: read },
          {
            details: {
              type: 'mcp_tool',
              serverName: 'chat',
              toolName: 'post',
            },
          },
        ],
      }),
    ),
    'send-outside',
  );
});

test('OpenCode and Devin use ACP commands and locations, never opaque display JSON or plan text', () => {
  assert.equal(
    gate(approval('exec', { kind: 'execute', rawInput: { command: 'gh pr merge' } })),
    'merge-to-main',
  );
  assert.equal(
    gate(approval('other', { kind: 'execute', rawInput: { cmd: 'git status' } })),
    'none',
  );
  assert.equal(
    gate(approval('edit', { kind: 'delete', locations: [{ path: '../data' }] })),
    'delete',
  );
  for (const value of [
    approval('other', { toolCallId: '1', name: 'Tool', rawInput: {} }, '""'),
    approval('other', {}, 'Not a command'),
    approval('exec', { kind: 'execute', rawInput: {} }, '{}'),
    approval('spec', { toolName: 'ExitPlanMode' }, 'pwd'),
    { ...approval('exec', { command: 'pwd' }), confirmationType: 'exit_spec_mode' },
  ]) {
    assert.equal(gate(value), 'unreadable');
    assert.equal(singleShellCommand(value), undefined);
  }
});

const merges = (command: string, passes?: GateContext['passes']) =>
  approvalMerges(approval('exec', { command }), {
    worktree: '/work',
    currentBranch: 'task',
    passes,
    branchForDir: (dir) => (dir === '/live' ? 'main' : 'task'),
  });

test('a merge is noted with what gh finds its pull request by, whatever ungated steps stand beside it', () => {
  for (const [command, ...expected] of [
    ['npm test'],
    ['gh pr merge 7 --squash', ['/work', '7']],
    ['cd ../repo && gh pr merge 7 -s', ['/repo', '7']],
    ['git push && gh pr merge --squash', ['/work']],
    ['gh pr merge https://github.com/o/r/pull/7', ['/work', 'https://github.com/o/r/pull/7']],
    ['gh pr merge -R o/r 7 --match-head-commit abc', ['/work', '7', 'o/r']],
    ['gh pr merge task/7 -t "Fix: a && b" --body "--admin"', ['/work', 'task/7']],
    ['until gh pr checks 7; do sleep 9; done; gh pr merge 7 2>&1 | tail -3', ['/work', '7']],
    ['gh pr merge 7 && gh pr merge 8 || true', ['/work', '7'], ['/work', '8']],
    ['gh pr merge 7 && git checkout main && git pull --ff-only', ['/work', '7']],
    ["/bin/zsh -lc 'gh pr merge 7'", ['/work', '7']],
    ['gh api -X PUT repos/o/r/pulls/7/merge -f sha=abc', ['/work', '7', 'o/r']],
  ] as [string, ...string[][]][]) {
    const noted = merges(command)?.map(({ cwd, pr, repo }) => [cwd, pr, repo].filter(Boolean));
    assert.deepEqual(noted, expected, command);
  }
});

test('a merge that deletes its branch too is noted only for an agent whose Git work is its own', () => {
  for (const command of ['gh pr merge 7 -sd', 'gh pr merge 7 --squash --delete-branch']) {
    assert.deepEqual(merges(command, ['deploy']), [{ pr: '7', repo: undefined, cwd: '/work' }]);
    assert.equal(merges(command), undefined);
  }
});

test('a merge that a lookup beforehand cannot answer for waits for the user', () => {
  for (const command of [
    'gh pr merge 7 --admin',
    'gh pr merge 7 --auto --squash',
    'gh pr merge 7 --new-option',
    'gh pr merge 7 8',
    'gh pr merge $PR',
    'gh pr merge $(gh pr view --json number -q .number)',
    'for pr in 7 8; do gh pr merge $pr; done',
    'echo 7 | xargs gh pr merge',
    'GH_REPO=o/other gh pr merge 7',
    'export GH_HOST=example.com; gh pr merge 7',
    'pushd ../other && gh pr merge 7',
    'gh repo set-default o/other && gh pr merge 7',
    'gh pr edit 7 --base main && gh pr merge 7',
    'gh api -X PATCH repos/o/r/pulls/7 -f base=main && gh pr merge 7',
    'gh pr create --fill && gh pr merge 7',
    'git checkout main && gh pr merge',
    '(git switch topic); gh pr merge',
    'gh pr checkout 8 && gh pr merge',
    'gh pr merge && gh pr merge',
    'gh pr merge 7 && git push origin main',
    'gh pr merge 7 && git -C /live merge task',
    'gh pr merge 7; npm publish',
    'gh api -X POST repos/o/r/merges -f base=main -f head=task',
    'gh api -X PUT repos/{owner}/{repo}/pulls/7/merge',
    "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'",
  ])
    assert.equal(merges(command), undefined, command);
});
