import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import type { GhRunner } from '../pullRequests/prSnapshot.js';
import { botToolSet } from './botMcpServer.js';
import { BotService } from './BotService.js';
import { BotStore, type BotChildLaunch, type BotIntent } from './botStore.js';
import { codexWithoutLimits } from './childLaunchTestSupport.js';
import type { BotInteractionPort } from './decisions.js';

export const chat = '11111111-1111-4111-8111-111111111111';
export const child: BotChildLaunch = {
  appSessionId: chat,
  commitmentId: 'c_ship',
  kind: 'implement',
  depth: 'standard',
  route: 'auto',
  brief: 'Merge the release PR once it is green.',
  doneWhen: 'PR 7 is merged.',
  settings: { login: { provider: 'codex' }, modelId: 'gpt-x' },
  autonomy: 'medium',
  settingsRevision: 0,
  manifest: botToolSet('writer'),
  workspaceGrant: '/repo',
  policyRevision: 0,
  epoch: 0,
  workspace: { root: '/repo', cwd: '/repo/.bot/ship', branch: 'bot/ship', baseCommit: 'abc123' },
  base: { name: 'main', since: 'abc123' },
  title: 'Ship',
  prompt: 'Ship it',
};

export const noMerge = () => Promise.reject(new Error('Nothing here merges.'));

/** GitHub, where pull request 7 goes into an integration branch and every other into the default branch. */
export const github: GhRunner = (args) => {
  if (args[0] === 'pr')
    return Promise.resolve(`https://github.com/o/r/pull/${String(args.at(-1))}`);
  const base = args.includes('repos/o/r/pulls/7') ? 'integration/bot' : 'main';
  return Promise.resolve(JSON.stringify([base, 'main', 'task']));
};

export const shell = (requestId: string, command: string, cwd = child.workspace.cwd) =>
  ({
    request: {
      appSessionId: chat,
      requestId,
      kind: 'exec',
      title: 'Run',
      detail: command,
      raw: { command, cwd },
      canAlwaysAllow: false,
    },
    confirmationType: 'exec',
  }) satisfies ProviderApprovalRequest;

/** The child's live requests, as SessionInteractions holds them for one run. */
export function interactions() {
  const approvals = new Map<string, ProviderApprovalRequest>();
  const questions = new Set<string>();
  const responses: string[] = [];
  const answeredWith: string[] = [];
  let failing = false;
  const port: BotInteractionPort = {
    pendingApprovals: () => [...approvals.values()],
    respondToApproval: (_chat, requestId, outcome) => {
      responses.push(`${requestId}:${outcome}`);
      if (failing) return Promise.reject(new Error('The provider dropped the connection.'));
      return Promise.resolve(approvals.delete(requestId));
    },
    isQuestionPending: (_chat, requestId) => questions.has(requestId),
    answerQuestion: (_chat, requestId, _answers, deliveryId, isCurrent) => {
      responses.push(`${requestId}:answered`);
      answeredWith.push(deliveryId);
      return Promise.resolve(isCurrent() && questions.delete(requestId));
    },
    userChat: () => undefined,
    note: () => undefined,
    appQuestion: () => undefined,
    followUser: () => undefined,
  };
  const fail = () => {
    failing = true;
  };
  return { approvals, questions, responses, answeredWith, port, fail };
}

/** A Bot with one commitment and one running writer child, as a launch leaves it. */
export async function seeded(
  t: TestContext,
  extra: (intents: BotIntent[]) => void = () => undefined,
  committed: () => void = () => undefined,
) {
  const directory = await mkdtemp(join(tmpdir(), 'droidex-bot-decisions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const service = await BotService.open(directory, () => undefined);
  await service.saveCommitment(undefined, {
    commitmentId: child.commitmentId,
    title: 'Ship the release',
    goal: 'Release v2',
    scope: 'Merge PR 7',
    status: 'running',
    preview: 'Working',
    criteria: [],
    outputs: [],
    sourceMessageId: 'user-1',
    criteriaFrozenAt: 0,
    createdAt: 1,
    changedAt: 1,
  });
  const record = service.readRecord();
  record.delegation.workspaces = ['/repo'];
  record.delegation.unmetered = true;
  record.delegation.logins = [{ login: { provider: 'codex' }, enabled: true }];
  record.intents.push({ actionId: 'launch', fingerprint: 'f', state: 'delivered', child });
  extra(record.intents);
  await new BotStore(directory).save(record);
  const limits = { read: () => Promise.resolve({ harnesses: [codexWithoutLimits] }) };
  return { directory, service: await BotService.open(directory, committed, limits) };
}
