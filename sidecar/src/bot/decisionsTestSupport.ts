import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { botToolSet } from './botMcpServer.js';
import { BotService } from './BotService.js';
import { BotStore, type BotChildLaunch, type BotIntent } from './botStore.js';
import { codexWithoutLimits } from './childLaunchTestSupport.js';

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
