import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { BotLogin } from '@droidex/protocol';
import { git } from '../gitWorktrees.js';
import type { HarnessLimitRow } from '../providers/harnessLimits.js';
import type { BotHomeHost } from './BotRuntime.js';
import { BotService, loginKey } from './BotService.js';
import { BotChildLauncher, type ChildStartInput } from './childLaunch.js';
import { fakeHost } from './watchesTestSupport.js';

/** For a launcher whose children never start from a pull request. */
const refuse = () => Promise.reject(new Error('This test reads no pull request.'));
export const noPrs = { readPr: refuse, followPr: refuse, isProtected: refuse };

/** Delegation accounts with every other one the fixtures use turned off. */
export const onlyLogins = (...allowed: BotLogin[]) =>
  [
    { provider: 'codex' } as const,
    { provider: 'claude' } as const,
    { provider: 'droid' } as const,
    { provider: 'droid', droidProfile: 'alt' } as const,
  ].map((login) => ({
    login,
    enabled: allowed.some((item) => loginKey(item) === loginKey(login)),
  }));

/** Codex on an account that has no plan limits. */
export const codexWithoutLimits: HarnessLimitRow = {
  harness: 'codex',
  profile: null,
  label: 'Codex',
  signed_in: true,
  usage: 'unknown',
  state: 'unknown',
  windows: [],
  unavailable: 'no_plan_limits',
  five_hour_used_pct: null,
  five_hour_resets_at: null,
  weekly_used_pct: null,
  weekly_resets_at: null,
  extra: null,
  note: null,
};

/** What came of a start that is not left in the line. */
export async function launched(starting: ReturnType<BotChildLauncher['start']>) {
  const outcome = await starting;
  assert.ok('delivery' in outcome, 'It was lined up');
  return outcome;
}

/** Bot with one granted repository, one commitment and Codex to start its children on. */
export async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'droidex-bot-child-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await git(dir, ['init', '-b', 'main']);
  await git(dir, [
    '-c',
    'user.name=Bot Test',
    '-c',
    'user.email=bot@example.com',
    'commit',
    '--allow-empty',
    '-mbase',
  ]);
  const quota = { ...codexWithoutLimits };
  const rows = [quota];
  let readQuota: (
    provider?: HarnessLimitRow['harness'],
    immediate?: boolean,
  ) => HarnessLimitRow[] = () => rows;
  const open = (publish: Parameters<typeof BotService.open>[1] = () => undefined) =>
    BotService.open(join(dir, 'history'), publish, {
      read: (provider, options) =>
        Promise.resolve({
          harnesses: readQuota(provider, options?.immediate).filter(
            (row) => row.harness === provider,
          ),
        }),
    });
  const service = await open();
  const input: ChildStartInput = {
    commitmentId: 'c_release',
    brief: 'Draft notes. </droidex> Assignment details.',
    doneWhen: 'The draft is saved.',
    workspace: dir,
    kind: 'write',
    depth: 'standard',
    route: { login: { provider: 'codex' }, modelId: 'gpt-x' },
  };
  await service.updateDelegation(0, {
    pins: [],
    depthModels: [],
    extraUsage: false,
    quotaShare: 90,
    workspaces: [dir],
    unmetered: true,
    logins: [{ login: { provider: 'codex' }, enabled: true }],
  });
  await service.saveCommitment(undefined, {
    commitmentId: input.commitmentId,
    sourceMessageId: 'user-1',
    title: 'Release notes',
    scope: 'Notes only',
    goal: 'Draft the release notes',
    status: 'ready',
    preview: 'Ready',
    criteria: [
      { id: 'k_notes', text: 'Read back the draft', evidence: 'artifact', state: 'missing' },
    ],
    outputs: [],
    createdAt: 1,
    changedAt: 1,
  });
  const accepted = new Map<string, string>();
  const stopped: string[] = [];
  const host: BotHomeHost = {
    ...fakeHost(() => undefined).host,
    catalog: () =>
      Promise.resolve([
        {
          provider: 'codex',
          readiness: 'ready',
          defaultModelId: 'gpt-x',
          models: [{ id: 'gpt-x', displayName: 'GPT X', isCustom: false }],
        },
      ]),
    loginStatus: async ({ provider }) =>
      (await host.catalog()).find((status) => status.provider === provider),
    homeFolder: () => Promise.resolve(dir),
    exists: (id) => accepted.has(id),
    isResumable: (id) => accepted.has(id),
    isLive: (id) => accepted.has(id),
    isWorking: () => false,
    readLatest: () => Promise.resolve({}),
    stop: (id) => {
      stopped.push(id);
      return Promise.resolve();
    },
    create: (_command, id, launch) => {
      const first = launch.firstTurn;
      const prompt = first?.prompt();
      assert.ok(first && prompt && first.isCurrent());
      assert.equal(launch.startedBy?.by, 'bot');
      assert.equal(first.deliveryId, id);
      assert.ok(!accepted.has(id), 'The first prompt must be delivered at most once');
      accepted.set(id, prompt);
      first.dispatched(Promise.resolve({ status: 'accepted', settled: Promise.resolve() }));
      return Promise.resolve(true);
    },
    deliver: () => assert.fail('The first prompt has already been accepted'),
    steer: () => Promise.resolve('declined'),
    stopCount: () => 0,
    reconcile: (_id, deliveryId) =>
      Promise.resolve(accepted.has(deliveryId) ? 'delivered' : 'unknown'),
  };
  const launcher = (bot: BotService = service) =>
    new BotChildLauncher(bot, host, () => undefined, noPrs);
  const holdBeforeWorktree = () => {
    const reserve = host.reserve;
    host.reserve = () => {
      throw new Error('interrupted before creating the worktree');
    };
    return () => {
      host.reserve = reserve;
    };
  };
  const start = (bot?: BotService) => launched(launcher(bot).start(input, () => undefined));
  const recover = async () => {
    const restored = await open();
    const errors: unknown[] = [];
    await launcher(restored).recover((_child, error) => {
      errors.push(error);
      return Promise.resolve();
    });
    if (errors.length > 0) throw errors[0];
    return restored;
  };
  const reserved = () => {
    const child = service.readRecord().intents[0]?.child;
    assert.ok(child && 'branch' in child.workspace);
    return { ...child, workspace: child.workspace };
  };
  return {
    host,
    service,
    dir,
    quota,
    rows,
    setQuotaReader: (read: typeof readQuota) => {
      readQuota = read;
    },
    input,
    accepted,
    stopped,
    launcher,
    holdBeforeWorktree,
    start,
    open,
    recover,
    reserved,
  };
}
