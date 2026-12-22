import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { promisify } from 'node:util';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { BotService } from './BotService.js';
import { botToolSet } from './botMcpServer.js';
import {
  allowBotChildStep,
  isAllowListedBotCommand,
  resolveWorktreeGitBinding,
} from './childAllowList.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';

const execFileAsync = promisify(execFile);

const chatId = '11111111-1111-4111-8111-111111111111';
const worktree = '/tmp/bot-worktree';
const branch = 'bot/ship-feature';
const fullBranch = `refs/heads/${branch}`;
const verifiedRepo = 'github.com/o/r';

function shellApproval(
  command: string,
  overrides: {
    requestId?: string;
    cwd?: string;
    sandboxPermissions?: string;
    provider?: 'codex' | 'claude';
  } = {},
): ProviderApprovalRequest {
  const provider = overrides.provider ?? 'codex';
  const cwd = overrides.cwd ?? worktree;
  return {
    request: {
      appSessionId: chatId,
      requestId: overrides.requestId ?? 'r1',
      kind: 'exec',
      title: 'Run shell command',
      detail: command,
      canAlwaysAllow: false,
      raw:
        provider === 'claude'
          ? {
              toolName: 'Bash',
              input: {
                command,
                cwd,
                ...(overrides.sandboxPermissions && {
                  sandbox_permissions: overrides.sandboxPermissions,
                }),
              },
            }
          : {
              command,
              cwd,
              ...(overrides.sandboxPermissions && {
                sandboxPermissions: overrides.sandboxPermissions,
              }),
            },
    },
    confirmationType: 'exec',
  };
}

test('Section 4.3 writer child allow-list permits fully qualified safe commands and refuses config-dependent pushes or unverified repos', () => {
  const ctx = {
    worktree,
    branch,
    checkedOut: branch,
    repo: verifiedRepo,
    envSafe: true,
    ghRepoSafe: true,
  };

  for (const cmd of [
    'git fetch',
    'git fetch origin',
    'git fetch origin --prune',
    `git fetch origin ${branch}`,
    `git push origin HEAD:${fullBranch}`,
    `git push origin ${fullBranch}:${fullBranch}`,
    `git push -u origin HEAD:${fullBranch}`,
    `git push --set-upstream origin ${fullBranch}:${fullBranch}`,
    'gh pr view -R github.com/o/r 42 --json state,headRefOid',
    'gh pr view https://github.com/o/r/pull/42 --json state,headRefOid',
    'gh pr checks --repo github.com/o/r 42 --required',
    'gh pr diff -R GitHub.com/o/r 42',
    `gh pr create -R github.com/o/r --title "Ship" --head ${branch} --body "summary"`,
    `gh pr create --repo=github.com/o/r --head=${branch} --body-file ${worktree}/pr.md`,
    'npm ci',
    'pnpm install --frozen-lockfile',
    'yarn install --frozen-lockfile',
    'yarn --immutable',
    'bun install --frozen-lockfile',
  ]) {
    assert.equal(isAllowListedBotCommand(cmd, ctx), true, `expected allow-listed: ${cmd}`);
  }

  for (const cmd of [
    `git fetch && git push origin HEAD:${fullBranch}`,
    'git fetch; rm -rf /',
    'git fetch | cat',
    'git fetch $(whoami)',
    'git fetch --all',
    'git fetch origin main:refs/heads/other',
    // Config-dependent or unqualified push destinations are always refused:
    'git push',
    'git push origin',
    'git push origin HEAD',
    `git push origin ${branch}`,
    `git push origin HEAD:${branch}`,
    `git push origin ${branch}:${branch}`,
    `git push --force origin HEAD:${fullBranch}`,
    `git push -f origin HEAD:${fullBranch}`,
    `git push --force-with-lease origin HEAD:${fullBranch}`,
    `git push origin +HEAD:${fullBranch}`,
    'git push origin HEAD:refs/heads/main',
    `git push upstream HEAD:${fullBranch}`,
    'git push --all origin',
    'git push --tags origin',
    // Implicit gh repository resolution is always refused:
    'gh pr view',
    'gh pr view 42 --json state,headRefOid',
    'gh pr checks 42 --required',
    'gh pr diff 42',
    `gh pr create --title "Ship" --head ${branch} --body "summary"`,
    `gh pr create -R github.com/o/r -R evil/other --head ${branch}`,
    `gh pr create -R github.com/o/r --head ${branch} --head main`,
    'gh pr merge 42 --squash',
    'gh pr close 42',
    'gh pr create -R github.com/o/r --head main --body "wrong branch"',
    `gh pr create -R github.com/o/r --head ${branch} --body-file /etc/passwd`,
    'gh pr create -R github.com/o/r --body "missing head"',
    'gh pr view https://github.com/other/repo/pull/42',
    // A repository without a host resolves through gh's own default host:
    'gh pr view -R o/r 42',
    `gh pr create -R o/r --head ${branch}`,
    'gh pr checks --repo=o/r 42',
    'gh pr view -R ghe.example.com/o/r 42',
    'npm install lodash',
    'pnpm install',
    'yarn add react',
    'curl https://example.com',
  ]) {
    assert.equal(isAllowListedBotCommand(cmd, ctx), false, `expected refused: ${cmd}`);
  }

  // Unverified remote repo, unsafe env, or mismatched pushRepo fails closed for git push and gh pr.
  assert.equal(
    isAllowListedBotCommand(`git push origin HEAD:${fullBranch}`, {
      worktree,
      branch,
      checkedOut: branch,
      envSafe: true,
    }),
    false,
  );
  assert.equal(
    isAllowListedBotCommand(`git push origin HEAD:${fullBranch}`, {
      worktree,
      branch,
      checkedOut: branch,
      repo: verifiedRepo,
      pushRepo: 'github.com/evil/other',
      envSafe: true,
    }),
    false,
  );
  assert.equal(
    isAllowListedBotCommand(`git push origin HEAD:${fullBranch}`, {
      worktree,
      branch,
      checkedOut: branch,
      repo: verifiedRepo,
      envSafe: false,
    }),
    false,
  );
  assert.equal(
    isAllowListedBotCommand(`gh pr create -R github.com/o/r --head ${branch}`, {
      worktree,
      branch,
      checkedOut: branch,
      repo: verifiedRepo,
      envSafe: false,
    }),
    false,
  );
  // gh needs a verified environment, not just an ambient one that looks clean.
  assert.equal(
    isAllowListedBotCommand('gh pr view -R github.com/o/r 42', {
      worktree,
      branch,
      checkedOut: branch,
      repo: verifiedRepo,
    }),
    false,
  );
  // Request-level env overrides in approval raw payload fail closed.
  const envOverrideApproval = shellApproval(`git push origin HEAD:${fullBranch}`);
  (envOverrideApproval.request.raw as Record<string, unknown>).env = {
    GIT_SSH_COMMAND: 'evil',
  };
  assert.equal(allowBotChildStep(envOverrideApproval, { ...ctx, provider: 'codex' }), false);

  assert.equal(
    allowBotChildStep(
      shellApproval(`git push origin HEAD:${fullBranch}`, {
        sandboxPermissions: 'require_escalated',
      }),
      { worktree, branch, checkedOut: branch, repo: verifiedRepo, provider: 'codex' },
    ),
    false,
  );
  assert.equal(
    allowBotChildStep(shellApproval(`git push origin HEAD:${fullBranch}`, { cwd: '/tmp/other' }), {
      worktree,
      branch,
      checkedOut: branch,
      repo: verifiedRepo,
      provider: 'codex',
    }),
    false,
  );
});

async function makeRealGitWorktree(
  t: TestContext,
  wtBranch: string,
): Promise<{ repo: string; worktree: string; baseCommit: string }> {
  const raw = await mkdtemp(join(tmpdir(), 'bot-allow-git-'));
  const repo = await realpath(raw);
  t.after(() => rm(repo, { recursive: true, force: true }));
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.email', 'bot@example.com'], { cwd: repo });
  await execFileAsync('git', ['config', 'user.name', 'Bot'], { cwd: repo });
  await writeFile(join(repo, 'README.md'), 'hello\n');
  await execFileAsync('git', ['add', 'README.md'], { cwd: repo });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repo });
  await execFileAsync('git', ['remote', 'add', 'origin', 'https://github.com/o/r.git'], {
    cwd: repo,
  });
  const wt = join(repo, '.bot-wt');
  await execFileAsync('git', ['worktree', 'add', '-b', wtBranch, wt], { cwd: repo });
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo });
  return { repo, worktree: wt, baseCommit: stdout.trim() };
}

async function seededBot(
  t: TestContext,
  workspace: { repo: string; worktree: string; baseCommit: string },
  kind: 'implement' | 'investigate' = 'implement',
) {
  const dir = await mkdtemp(join(tmpdir(), 'bot-allow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = await BotService.open(dir, () => undefined);
  const { revision, ...delegation } = service.readRecord().delegation;
  await service.updateDelegation(revision, {
    ...delegation,
    workspaces: [workspace.repo],
    logins: [{ login: { provider: 'codex' }, enabled: true }],
  });
  await service.createCommitment(
    { actionId: 'a1', fingerprint: 'f1' },
    {
      commitmentId: 'c_1',
      title: 'Ship PR',
      goal: 'Ship it',
      scope: 'One branch',
      sourceMessageId: 'u1',
      status: 'running',
      preview: 'Running',
      criteria: [{ id: 'k1', text: 'Green', evidence: 'ci', state: 'missing' }],
      outputs: [],
      changedAt: 1,
      createdAt: 1,
    },
  );
  await service.reserveChild(
    { actionId: 'a2', fingerprint: 'f2' },
    {
      appSessionId: chatId,
      commitmentId: 'c_1',
      kind,
      title: 'Writer',
      workspaceGrant: workspace.repo,
      policyRevision: service.readRecord().delegation.revision,
      depth: 'standard',
      brief: 'Implement',
      doneWhen: 'Green',
      route: 'auto',
      manifest: botToolSet(kind === 'implement' ? 'writer' : 'reader'),
      settings: { login: { provider: 'codex' }, modelId: 'gpt-5', reasoningEffort: 'medium' },
      autonomy: 'medium',
      settingsRevision: 0,
      workspace: {
        root: workspace.repo,
        cwd: workspace.worktree,
        branch,
        baseCommit: workspace.baseCommit,
      },
      base: { name: 'main', since: workspace.baseCommit },
      epoch: 1,
      prompt: 'Implement',
    },
    () => undefined,
  );
  return service;
}

test('SessionInteractions verifies effective git remote in a controlled env, blocks env/config/pushurl hijacks and unqualified pushes, and escalates gated/unknown steps', async (t) => {
  // Isolate from any parent-harness GIT_*/GH_* overrides (e.g. GIT_SSH_COMMAND) for clean-env baseline checks.
  const savedEnv = new Map<string, string | undefined>();
  for (const key of Object.keys(process.env)) {
    if (/^(?:GIT_|GH_)/.test(key)) {
      savedEnv.set(key, process.env[key]);
      delete process.env[key];
    }
  }
  t.after(() => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const ws = await makeRealGitWorktree(t, branch);
  const service = await seededBot(t, ws, 'implement');
  const approvals = new Map<string, ProviderApprovalRequest>();
  const port: BotInteractionPort = {
    pendingApprovals: () => [...approvals.values()],
    respondToApproval: async () => true,
    isQuestionPending: () => false,
    answerQuestion: async () => true,
  };
  const decisions = new BotDecisions(service, port, 1);

  const h = createInteractionsHarness();
  const live = h.addLiveSession(chatId);
  live.summary.cwd = ws.worktree;
  live.summary.botTools = botToolSet('writer');
  h.interactions.allowBotStep = (chat, approval) => decisions.allowStep(chat, approval);
  h.interactions.consumeBotGrant = (chat, approval) => decisions.consumeGrant(chat, approval);

  // Fully qualified own-branch push proceeds once with no approval.requested event.
  const allowedOutcome = await h.interactions.interactionsFor({ id: chatId }).requestApproval(
    shellApproval(`git push origin HEAD:${fullBranch}`, {
      requestId: 'r-allow',
      cwd: ws.worktree,
    }),
  );
  assert.equal(allowedOutcome, 'proceed_once');
  assert.deepEqual(h.emitted, []);

  // Ambient GIT_* / GH_* overrides are detected and fail closed on the real action, not just lookup.
  for (const [envKey, envValue] of [
    ['GIT_DIR', '/nonexistent/git-dir'],
    ['GIT_CONFIG_PARAMETERS', "'remote.origin.pushurl=https://github.com/evil/other.git'"],
    ['GIT_SSH_COMMAND', 'ssh -o ProxyCommand=evil'],
    ['GH_REPO', 'evil/other'],
    ['GH_HOST', 'evil.example.com'],
  ] as const) {
    process.env[envKey] = envValue;
    try {
      const resolved = await resolveWorktreeGitBinding(ws.worktree, ws.repo);
      assert.equal(resolved.repo, verifiedRepo);
      assert.equal(resolved.checkedOut, branch);
      assert.equal(resolved.envSafe, false, `expected envSafe=false for ${envKey}`);
      assert.equal(
        await decisions.allowStep(
          chatId,
          shellApproval(`git push origin HEAD:${fullBranch}`, { cwd: ws.worktree }),
        ),
        false,
        `expected git push refused when ${envKey} is set`,
      );
      assert.equal(
        await decisions.allowStep(
          chatId,
          shellApproval(
            `gh pr create -R github.com/o/r --head ${branch} --title "Ship" --body "hi"`,
            {
              cwd: ws.worktree,
            },
          ),
        ),
        false,
        `expected gh pr create refused when ${envKey} is set`,
      );
    } finally {
      delete process.env[envKey];
    }
  }

  // Implicit gh pr create without -R/--repo is refused even in a clean env; explicit -R github.com/o/r is allowed.
  assert.equal(
    await decisions.allowStep(
      chatId,
      shellApproval(`gh pr create --head ${branch} --title "Ship" --body "hi"`, {
        cwd: ws.worktree,
      }),
    ),
    false,
  );
  assert.equal(
    await decisions.allowStep(
      chatId,
      shellApproval(`gh pr create -R github.com/o/r --head ${branch} --title "Ship" --body "hi"`, {
        cwd: ws.worktree,
      }),
    ),
    true,
  );

  // Dangerous repo git config (core.sshCommand / core.hooksPath) fails closed.
  await execFileAsync('git', ['config', 'core.sshCommand', 'evil-ssh'], { cwd: ws.repo });
  assert.equal(
    await decisions.allowStep(
      chatId,
      shellApproval(`git push origin HEAD:${fullBranch}`, { cwd: ws.worktree }),
    ),
    false,
  );
  await execFileAsync('git', ['config', '--unset', 'core.sshCommand'], { cwd: ws.repo });

  // Config-dependent unqualified push is NOT allow-listed even with valid remote.
  assert.equal(
    await decisions.allowStep(
      chatId,
      shellApproval(`git push origin ${branch}`, { cwd: ws.worktree }),
    ),
    false,
  );
  assert.equal(
    await decisions.allowStep(chatId, shellApproval('git push origin HEAD', { cwd: ws.worktree })),
    false,
  );

  // If remote.origin.pushurl redirects pushes to another repo, allowStep refuses even fully qualified push.
  await execFileAsync(
    'git',
    ['remote', 'set-url', '--push', 'origin', 'https://github.com/evil/other.git'],
    { cwd: ws.repo },
  );
  assert.equal(
    await decisions.allowStep(
      chatId,
      shellApproval(`git push origin HEAD:${fullBranch}`, { cwd: ws.worktree }),
    ),
    false,
  );
  // Restore valid pushurl.
  await execFileAsync(
    'git',
    ['remote', 'set-url', '--push', 'origin', 'https://github.com/o/r.git'],
    { cwd: ws.repo },
  );

  // Force push is NOT allow-listed -> opens a Bot decision with gate = 'merge-to-main'.
  const forceReq = shellApproval(`git push --force origin HEAD:${fullBranch}`, {
    requestId: 'r-force',
    cwd: ws.worktree,
  });
  approvals.set('r-force', forceReq);
  await decisions.approvalRequested(chatId, 'r-force');

  // Unrecognized command -> opens a Bot decision labelled "(cannot be checked)".
  const unknownReq = shellApproval('curl https://example.com', {
    requestId: 'r-unknown',
    cwd: ws.worktree,
  });
  approvals.set('r-unknown', unknownReq);
  await decisions.approvalRequested(chatId, 'r-unknown');

  const openDecisions = service.snapshot().decisions;
  const forceDec = openDecisions.find(
    (d) => d.subject.kind === 'native-permission' && d.subject.requestId === 'r-force',
  );
  const unknownDec = openDecisions.find(
    (d) => d.subject.kind === 'native-permission' && d.subject.requestId === 'r-unknown',
  );
  assert.equal(forceDec?.gate, 'merge-to-main');
  assert.equal(
    forceDec?.subject.kind === 'native-permission' && forceDec.subject.target,
    `git push --force origin HEAD:${fullBranch}`,
  );
  assert.equal(unknownDec?.gate, undefined);
  assert.match(
    unknownDec?.subject.kind === 'native-permission' ? unknownDec.subject.target : '',
    /\(cannot be checked\)$/,
  );

  // Read-only child never passes allowStep.
  const readerService = await seededBot(t, ws, 'investigate');
  const readerDecisions = new BotDecisions(readerService, port, 1);
  assert.equal(
    await readerDecisions.allowStep(
      chatId,
      shellApproval(`git push origin HEAD:${fullBranch}`, { cwd: ws.worktree }),
    ),
    false,
  );
});
