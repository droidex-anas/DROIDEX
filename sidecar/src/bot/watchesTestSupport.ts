import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';
import { configureAutomationManager } from '../automations/AutomationManager.js';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { droidexUserDataDir } from '../droidexPaths.js';
import { PrWatchService } from '../pullRequests/PrWatchService.js';
import { PrWatchStore } from '../pullRequests/prWatchStore.js';
import type { SessionManager } from '../SessionManager.js';
import { TeammateStore } from '../teammates/TeammateStore.js';
import { FIRST_MEETING } from './botGuidance.js';
import { botToolSet } from './botMcpServer.js';
import { BotRuntime, sessionManagerHomeHost, type BotHomeHost } from './BotRuntime.js';
import { BotService } from './BotService.js';
import { readControlledWorktreeRepo } from './checkoutGit.js';

const execFileAsync = promisify(execFile);

export const WRITER_CHAT = '11111111-1111-4111-8111-111111111111';
export const READER_CHAT = '22222222-2222-4222-8222-222222222222';
export const WRITER_TWO = '33333333-3333-4333-8333-333333333333';

const WAIT_LIMIT_MS = 30_000;

function isChecksGraphql(args: string[]): boolean {
  return (
    args[0] === 'api' && args[1] === 'graphql' && args.some((a) => a.includes('refUpdateRule'))
  );
}

async function makeGitRepo(
  t: TestContext,
  branch: string,
): Promise<{ repo: string; worktree: string }> {
  const raw = await mkdtemp(join(tmpdir(), 'bot-watch-repo-'));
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
  const worktree = join(repo, '.bot-wt');
  await execFileAsync('git', ['worktree', 'add', '-b', branch, worktree], { cwd: repo });
  return { repo, worktree };
}

export function createWaiter() {
  const waiting: (() => void)[] = [];
  const progressed = () => {
    for (const resume of waiting.splice(0)) resume();
  };
  /**
   * Bot's timer is unref'd, so the wait itself keeps the event loop running. It
   * uses an interval because some tests mock `setTimeout`.
   */
  const waitFor = async (condition: () => boolean) => {
    let hold: ReturnType<typeof setInterval> | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      hold = setInterval(() => {
        reject(new Error('Timed out waiting for Bot to make progress'));
      }, WAIT_LIMIT_MS);
    });
    try {
      while (!condition()) {
        const progress = new Promise<void>((resume) => {
          waiting.push(resume);
        });
        await Promise.race([progress, timedOut]);
      }
    } finally {
      clearInterval(hold);
    }
  };
  return { progressed, waitFor };
}

/** The time and what Bot knows of its work lead a turn; the rest is what a test is about. */
export function withoutContext(prompt: string): string {
  return prompt
    .replace(`${FIRST_MEETING}\n\n`, '')
    .replaceAll(/<droidex>\n(?:It is|Your open work now:)[^<]+\n<\/droidex>\n\n/g, '');
}

/** The app's automations, which follow Bot's folder when it moves. */
export function startAutomations(t: TestContext): void {
  const automations = configureAutomationManager({
    dataDir: droidexUserDataDir(),
    emit: () => undefined,
    teammates: new TeammateStore(),
    launchSession: () => Promise.resolve(),
  });
  t.after(() => automations.shutdown());
}

/** A DROIDEX in which the user has no chat or Project of their own. */
export const noChatsOrProjects: Pick<
  BotHomeHost,
  'news' | 'teammateLook' | 'teammates' | 'projects' | 'leadSaid' | 'startUserChat'
> = {
  news: {
    newsId: () => undefined,
    find: () => undefined,
    lastAsked: () => undefined,
    isSeen: () => false,
    read: () => Promise.resolve(undefined),
  },
  teammateLook: {
    chats: () => [],
    organization: () => undefined,
    isOwnChat: () => false,
    isAutomationRun: () => Promise.resolve(false),
    mayRead: () => false,
    isEnabled: () => false,
    teammates: () => [],
    whenHistoryKnown: () => Promise.resolve(),
    history: () => ({}),
    liveSessionFile: () => undefined,
  },
  teammates: {
    list: () => [],
    remove: () => Promise.resolve(),
    ask: () => Promise.reject(new Error('No teammates here.')),
    onAnswer: () => undefined,
    atWork: () => [],
    pendingAsks: () => new Set(),
  },
  projects: () => undefined,
  leadSaid: () => Promise.resolve(''),
  startUserChat: () => Promise.reject(new Error('No chats of the user here.')),
};

/** Bot's host on a manager, with no Projects open. */
export const homeHostOf = (manager: SessionManager) =>
  sessionManagerHomeHost(
    manager,
    () => undefined,
    () => Promise.reject(new Error('No canvases here.')),
  );

export function fakeHost(
  progressed: () => void,
  options: {
    reconcile?: (
      id: string,
      deliveryId: string,
    ) => Promise<'delivered' | 'not-delivered' | 'unknown'>;
    deliverSettle?: () => Promise<void>;
    steer?: BotHomeHost['steer'];
  } = {},
) {
  const delivered: { id: string; prompt: string; deliveryId: string }[] = [];
  const exists = new Set<string>();
  const live = new Set<string>();
  const host: BotHomeHost = {
    ...noChatsOrProjects,
    whenSessionsKnown: () => Promise.resolve(),
    loginStatus: async ({ provider, droidProfile }) =>
      droidProfile
        ? undefined
        : (await host.catalog()).find((status) => status.provider === provider),
    updateSettings: () => Promise.resolve(true),
    setAutonomy: () => Promise.resolve(true),
    summary: () => undefined,
    catalog: () =>
      Promise.resolve([
        {
          provider: 'codex',
          readiness: 'ready',
          defaultModelId: 'gpt-5',
          models: [{ id: 'gpt-5', displayName: 'GPT-5', defaultReasoningEffort: 'medium' }],
        } as never,
      ]),
    homeRefusal: () => Promise.resolve(undefined),
    homeFolder: () => Promise.resolve(tmpdir()),
    knownFolders: () => Promise.resolve([]),
    readAltLogin: () => Promise.resolve({ readiness: 'unauthenticated', models: [] }),
    reserve: () => () => undefined,
    exists: (id) => exists.has(id),
    isResumable: (id) => exists.has(id),
    isLive: (id) => live.has(id),
    isWorking: (id) => live.has(id),
    readLatest: () => Promise.resolve({}),
    readPage: () => Promise.resolve({ rows: [] }),
    create: (_cmd, id, launch) => {
      exists.add(id);
      live.add(id);
      if (launch.firstTurn) {
        const prompt = withoutContext(launch.firstTurn.prompt() ?? '');
        delivered.push({ id, prompt, deliveryId: launch.firstTurn.deliveryId ?? '' });
        progressed();
        launch.firstTurn.dispatched(
          Promise.resolve<AutomationDeliveryReceipt>({
            status: 'accepted',
            settled: Promise.resolve(),
          }),
        );
      }
      return Promise.resolve(true);
    },
    resume: (id) => {
      live.add(id);
      return Promise.resolve();
    },
    stop: (id) => {
      live.delete(id);
      return Promise.resolve();
    },
    interrupt: () => Promise.resolve(),
    stopCount: () => 0,
    deliver: async (id, prompt, isCurrent, deliveryId, prepare) => {
      if (!isCurrent()) return { status: 'cancelled' };
      const error = await prepare?.();
      if (error) return { status: 'unavailable', error };
      delivered.push({ id, prompt: withoutContext(prompt), deliveryId });
      progressed();
      return { status: 'accepted', settled: options.deliverSettle?.() ?? Promise.resolve() };
    },
    steer: options.steer ?? (() => Promise.resolve('declined')),
    reconcile: options.reconcile ?? (() => Promise.resolve('not-delivered')),
  };
  return { host, delivered, exists, live };
}

export async function setupWatchHarness(
  t: TestContext,
  branch = 'bot/ship',
  separateReader = false,
) {
  const dir = await mkdtemp(join(tmpdir(), 'bot-watch-store-'));
  const { repo, worktree } = await makeGitRepo(t, branch);
  const readerBranch = separateReader ? 'bot/review' : branch;
  const readerWorktree = separateReader ? join(repo, '.bot-review') : worktree;
  if (separateReader)
    await execFileAsync('git', ['worktree', 'add', '-b', readerBranch, readerWorktree], {
      cwd: repo,
    });
  const { progressed, waitFor } = createWaiter();

  const prUrl = 'https://github.com/o/r/pull/42';
  const view: {
    url: string;
    number: number;
    author: { login: string };
    state: string;
    title: string;
    mergeable: string;
    mergeStateStatus?: string;
    isDraft: boolean;
    headRefOid: string;
    headRefName: string;
    baseRefName: string;
    isCrossRepository: boolean;
    headRepository: { name: string };
    headRepositoryOwner: { login: string };
    reviewDecision: string | null;
    statusCheckRollup: Record<string, unknown>[];
  } = {
    url: prUrl,
    number: 42,
    author: { login: 'owner' },
    state: 'OPEN',
    title: 'Ship it',
    mergeable: 'MERGEABLE',
    isDraft: false,
    headRefOid: 'aaaa1111',
    headRefName: branch,
    baseRefName: 'main',
    isCrossRepository: false,
    headRepository: { name: 'r' },
    headRepositoryOwner: { login: 'o' },
    reviewDecision: 'APPROVED',
    statusCheckRollup: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
  let requiredContexts: string[] = ['ci'];
  let headContexts: Record<string, unknown>[] = [
    {
      __typename: 'CheckRun',
      name: 'ci',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      isRequired: true,
    },
  ];
  const comments: {
    id: string;
    body: string;
    updatedAt: string;
    author: { login: string; __typename: string };
    authorAssociation: string;
  }[] = [];
  let onViewPr: (() => Promise<void> | void) | undefined;

  const ghRun = async (args: string[]) => {
    if (args[0] === 'pr' && args[1] === 'view') {
      await onViewPr?.();
      return JSON.stringify(view);
    }
    if (args[0] === 'api' && args.some((a) => a.includes('/rules/branches/'))) {
      return JSON.stringify([]);
    }
    if (isChecksGraphql(args)) {
      return JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              headRefOid: view.headRefOid,
              baseRefName: view.baseRefName,
              baseRef: { refUpdateRule: { requiredStatusCheckContexts: requiredContexts } },
              commits: {
                nodes: [
                  {
                    commit: {
                      oid: view.headRefOid,
                      statusCheckRollup: {
                        contexts: {
                          nodes: headContexts,
                          pageInfo: { hasNextPage: false, endCursor: null },
                        },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      });
    }
    const query = args.find((arg) => arg.startsWith('query=')) ?? '';
    if (query.includes('...Probe')) {
      // Whatever changes on the PR changes its probe.
      const probe = { ...view, comments, headContexts };
      return JSON.stringify({
        data: Object.fromEntries(
          [...query.matchAll(/(p\d+):/g)].map(([, key]) => [key, { pullRequest: probe }]),
        ),
      });
    }
    if (args[0] === 'run') return 'missing semicolon';
    if (args[0] === 'api') {
      return JSON.stringify({
        data: {
          repository: {
            pullRequest: {
              commits: { nodes: [{ commit: { committedDate: '2026-01-01T00:00:00Z' } }] },
              comments: { nodes: comments },
              reviews: { nodes: [] },
              reviewThreads: { nodes: [] },
            },
          },
        },
      });
    }
    return '';
  };

  const prWatch = new PrWatchService(
    new PrWatchStore(dir),
    {
      cwd: () => repo,
      isAutoFixTurn: () => false,
      emit: () => undefined,
      canRunOutsideWatch: () => true,
      deliver: () => Promise.reject(new Error('An ordinary wake must not run for Bot')),
    },
    ghRun,
  );

  let onLimitsRead: (() => Promise<void> | void) | undefined;
  const limits = {
    read: async () => {
      await onLimitsRead?.();
      return {
        harnesses: [
          {
            harness: 'codex',
            signed_in: true,
            windows: [{ used_pct: 5, resets_at: null, pool: null, observedAt: Date.now() - 1 }],
          },
        ],
      };
    },
  };
  const holder: { runtime?: BotRuntime } = {};
  const service = await BotService.open(
    dir,
    () => {
      holder.runtime?.committed();
      progressed();
    },
    limits as never,
  );
  const { revision, ...delegation } = service.readRecord().delegation;
  await service.updateDelegation(revision, {
    ...delegation,
    workspaces: [repo],
    logins: [{ login: { provider: 'codex' }, enabled: true }],
  });
  let deliverSettleFn: (() => Promise<void>) | undefined;
  const f = fakeHost(progressed, {
    deliverSettle: () => deliverSettleFn?.() ?? Promise.resolve(),
  });
  let onReadRepo: (() => Promise<void> | void) | undefined;
  const runtime = new BotRuntime(service, f.host, undefined, undefined, prWatch, {
    run: ghRun,
    readRepo: async (cwd, root) => {
      const read = await readControlledWorktreeRepo(cwd, root);
      await onReadRepo?.();
      return read;
    },
  });
  holder.runtime = runtime;
  /** Every run on this store, so none still writes once its folder is removed. */
  const runs = [{ runtime, service }];
  t.after(async () => {
    for (const run of runs) run.runtime.stop();
    await prWatch.close();
    for (const run of runs) await run.service.idle();
    // Bot may still be saving how its last delivery ended, so a folder that fills again is retried.
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  await runtime.start();
  await runtime.open();
  const homeId = service.readRecord().home.activeAppSessionId;
  assert.ok(homeId, 'expected active Bot Home session');
  await service.createCommitment(
    { actionId: 'c_act', fingerprint: 'c_fp' },
    {
      commitmentId: 'c_1',
      title: 'Ship PR',
      goal: 'Land PR #42',
      scope: 'repo',
      sourceMessageId: 'm1',
      status: 'running',
      preview: 'Running',
      criteria: [{ id: 'k1', text: 'Green CI', evidence: 'ci', state: 'missing' }],
      outputs: [],
      changedAt: 1,
      createdAt: 1,
    },
  );
  /** A second job, since one agent has a job at a time. */
  const saveSecondJob = async () => {
    const [first] = service.readRecord().commitments;
    await service.saveCommitment(undefined, {
      ...first,
      commitmentId: 'c_2',
      title: 'Look into it',
    });
  };
  const { stdout: headSha } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repo });
  const reserveChild = async (
    chat: string,
    kind: 'implement' | 'investigate' | 'review',
    childBranch: string,
    commitmentId = 'c_1',
    owner?: string,
  ) => {
    await service.reserveChild(
      { actionId: `start:${chat}`, fingerprint: `fp:${chat}` },
      {
        appSessionId: chat,
        commitmentId,
        ...(owner && { owner }),
        kind,
        title: chat,
        workspaceGrant: repo,
        policyRevision: service.readRecord().policyRevision,
        depth: 'standard',
        brief: 'Work',
        doneWhen: 'Done',
        route: 'auto',
        manifest: botToolSet(kind === 'implement' ? 'writer' : 'reader'),
        settings: { login: { provider: 'codex' }, modelId: 'gpt-5', reasoningEffort: 'medium' },
        workspace: {
          root: repo,
          cwd: chat === READER_CHAT ? readerWorktree : worktree,
          branch: childBranch,
          baseCommit: headSha.trim(),
        },
        base: { name: 'main', since: headSha.trim() },
        epoch: 1,
        autonomy: 'off',
        settingsRevision: 0,
        prompt: 'Work',
      },
      () => undefined,
    );
    await service.recordEffect(
      { actionId: `start:${chat}`, fingerprint: `fp:${chat}` },
      'queued',
      'delivered',
    );
    f.exists.add(chat);
    f.live.add(chat);
  };

  const served = runtime.serve(homeId, 'home');
  return {
    dir,
    runs,
    repo,
    worktree,
    readerWorktree,
    readerBranch,
    prUrl,
    view,
    comments,
    setChecks: (required: string[], contexts: Record<string, unknown>[]) => {
      requiredContexts = required;
      headContexts = contexts;
    },
    setOnViewPr: (fn: (() => Promise<void> | void) | undefined) => {
      onViewPr = fn;
    },
    setOnReadRepo: (fn: (() => Promise<void> | void) | undefined) => {
      onReadRepo = fn;
    },
    setOnLimitsRead: (fn: (() => Promise<void> | void) | undefined) => {
      onLimitsRead = fn;
    },
    setDeliverSettle: (fn: (() => Promise<void>) | undefined) => {
      deliverSettleFn = fn;
    },
    prWatch,
    ghRun,
    limits,
    service,
    runtime,
    homeId,
    served,
    host: f,
    reserveChild,
    saveSecondJob,
    waitFor,
    progressed,
  };
}
