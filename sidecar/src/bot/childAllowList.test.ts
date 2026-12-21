import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { createInteractionsHarness } from '../testing/sessionInteractionsSupport.js';
import { BotService } from './BotService.js';
import { botToolSet } from './botMcpServer.js';
import { allowBotChildStep, isAllowListedBotCommand } from './childAllowList.js';
import { BotDecisions, type BotInteractionPort } from './decisions.js';

const chatId = '11111111-1111-4111-8111-111111111111';
const worktree = '/tmp/bot-worktree';
const branch = 'bot/ship-feature';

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

test('Section 4.3 writer child allow-list permits safe git/gh/lockfile commands and refuses unsafe forms', () => {
  const ctx = { worktree, branch };

  for (const cmd of [
    'git fetch',
    'git fetch origin',
    'git fetch origin --prune',
    `git fetch origin ${branch}`,
    `git push origin ${branch}`,
    `git push -u origin ${branch}`,
    `git push --set-upstream origin ${branch}`,
    'gh pr view',
    'gh pr view 42 --json state,headRefOid',
    'gh pr checks 42 --required',
    'gh pr diff 42',
    `gh pr create --title "Ship" --head ${branch} --body "summary"`,
    `gh pr create --head=${branch} --body-file ${worktree}/pr.md`,
    'npm ci',
    'pnpm install --frozen-lockfile',
    'yarn install --frozen-lockfile',
    'yarn --immutable',
    'bun install --frozen-lockfile',
  ]) {
    assert.equal(isAllowListedBotCommand(cmd, ctx), true, `expected allow-listed: ${cmd}`);
  }

  for (const cmd of [
    `git fetch && git push origin ${branch}`,
    'git fetch; rm -rf /',
    'git fetch | cat',
    'git fetch $(whoami)',
    'git fetch origin main:refs/heads/other',
    `git push --force origin ${branch}`,
    `git push -f origin ${branch}`,
    `git push --force-with-lease origin ${branch}`,
    `git push origin +${branch}`,
    'git push origin main',
    `git push upstream ${branch}`,
    'git push --all origin',
    'git push --tags origin',
    'git push',
    'gh pr merge 42 --squash',
    'gh pr close 42',
    'gh pr create --head main --body "wrong branch"',
    `gh pr create --head ${branch} --body-file /etc/passwd`,
    'gh pr create --body "missing head"',
    'npm install lodash',
    'pnpm install',
    'yarn add react',
    'curl https://example.com',
  ]) {
    assert.equal(isAllowListedBotCommand(cmd, ctx), false, `expected refused: ${cmd}`);
  }

  assert.equal(
    allowBotChildStep(
      shellApproval(`git push origin ${branch}`, { sandboxPermissions: 'require_escalated' }),
      { worktree, branch, provider: 'codex' },
    ),
    false,
  );
  assert.equal(
    allowBotChildStep(shellApproval(`git push origin ${branch}`, { cwd: '/tmp/other' }), {
      worktree,
      branch,
      provider: 'codex',
    }),
    false,
  );
});

async function seededBot(t: TestContext, kind: 'implement' | 'investigate' = 'implement') {
  const dir = await mkdtemp(join(tmpdir(), 'bot-allow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const service = await BotService.open(dir, () => undefined);
  const { revision, ...delegation } = service.readRecord().delegation;
  await service.updateDelegation(revision, {
    ...delegation,
    workspaces: [worktree],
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
      workspaceGrant: worktree,
      policyRevision: service.readRecord().delegation.revision,
      depth: 'standard',
      brief: 'Implement',
      doneWhen: 'Green',
      route: 'auto',
      manifest: botToolSet(kind === 'implement' ? 'writer' : 'reader'),
      settings: { login: { provider: 'codex' }, modelId: 'gpt-5', reasoningEffort: 'medium' },
      workspace: { root: worktree, cwd: worktree, branch, baseCommit: 'abc123' },
      epoch: 1,
      prompt: 'Implement',
    },
    () => undefined,
  );
  return service;
}

test('SessionInteractions allows allow-listed writer commands once with no decision, escalates non-allow-listed ones, and labels unknown ones cannot be checked', async (t) => {
  const service = await seededBot(t, 'implement');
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
  live.summary.cwd = worktree;
  live.summary.botTools = botToolSet('writer');
  h.interactions.allowBotStep = (chat, approval) => decisions.allowStep(chat, approval);
  h.interactions.consumeBotGrant = (chat, approval) => decisions.consumeGrant(chat, approval);

  // Allow-listed own-branch push proceeds once with no approval.requested event.
  const allowedOutcome = await h.interactions
    .interactionsFor({ id: chatId })
    .requestApproval(shellApproval(`git push origin ${branch}`, { requestId: 'r-allow' }));
  assert.equal(allowedOutcome, 'proceed_once');
  assert.deepEqual(h.emitted, []);

  // Force push is NOT allow-listed -> opens a Bot decision with gate = 'merge-to-main'.
  const forceReq = shellApproval(`git push --force origin ${branch}`, { requestId: 'r-force' });
  approvals.set('r-force', forceReq);
  await decisions.approvalRequested(chatId, 'r-force');

  // Unrecognized command -> opens a Bot decision labelled "(cannot be checked)".
  const unknownReq = shellApproval('curl https://example.com', { requestId: 'r-unknown' });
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
    `git push --force origin ${branch}`,
  );
  assert.equal(unknownDec?.gate, undefined);
  assert.match(
    unknownDec?.subject.kind === 'native-permission' ? unknownDec.subject.target : '',
    /\(cannot be checked\)$/,
  );

  // Read-only child never passes allowStep.
  const readerService = await seededBot(t, 'investigate');
  const readerDecisions = new BotDecisions(readerService, port, 1);
  assert.equal(
    readerDecisions.allowStep(chatId, shellApproval(`git push origin ${branch}`)),
    false,
  );
});
