import { createHash, randomUUID } from 'node:crypto';
import { canonicalPrUrl, type BotReminderRepeat } from '@droidex/protocol';
import { errMsg } from '../errors.js';
import { isAnswered, prNews } from '../pullRequests/prNews.js';
import { canonicalPrRepo } from '../pullRequests/prRepo.js';
import {
  ghRunner,
  pollError,
  readPrFacts,
  readPrSnapshot,
  type GhRunner,
  type PrSnapshot,
} from '../pullRequests/prSnapshot.js';
import type { PrWatchService } from '../pullRequests/PrWatchService.js';
import { readPrStatus, type RequiredChecksEvaluation } from '../pullRequests/requiredChecks.js';
import { mergesElsewhere } from '../projects/mergeBases.js';
import { objectValue } from '../values.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { watchedPr, type BotChildLaunch, type BotPrWatch } from './botStore.js';
import { readControlledWorktreeRepo } from './checkoutGit.js';
import { pushBranch } from './childBase.js';
import { mergePullRequest, type MergeOutcome, type MergeSubject } from './prMerge.js';
import { replyInThread, type PrReplyInput } from './prReply.js';
import { prKey, requireWriter, standingPrWatch } from './prWatchRecord.js';
import { localTime, nextOccurrence, routine } from './reminders.js';
import { WatchedPrs, type ReadWorktreeRepo } from './watchedPrs.js';

/** How long a PR is followed when nobody says, and the longest something is looked at every few minutes. */
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;
const NOT_GRANTED = 'The user has not granted this repository in Bot delegation settings.';
const OTHER_REPO = 'That pull request is not in the repository of the checkout named in workspace.';
/** Those closed unmerged come along, since GitHub leaves out all that are closed or none. */
const ISSUE_FIXES = `query($owner:String!,$repo:String!,$number:Int!){
 repository(owner:$owner,name:$repo){issueOrPullRequest(number:$number){...on Issue{
 fixes:closedByPullRequestsReferences(first:50,includeClosedPrs:true){nodes{url state}}}}}}`;

/** Reads GitHub for Bot on the poll that every watched PR shares. */
export type BotPrWatchService = Pick<PrWatchService, 'observe' | 'check' | 'watching'>;

export interface WatchSetInput {
  commitmentId?: string;
  kind: 'pr' | 'time';
  pr?: string;
  chat?: string;
  at?: string;
  repeat?: BotReminderRepeat;
  until?: string;
  watchId?: string;
  title?: string;
  reason: string;
}

/** Stand-ins for GitHub and Git, for tests. */
export interface BotWatchOptions {
  run?: GhRunner;
  readRepo?: ReadWorktreeRepo;
}

/** Bot's watches: the tools that set, cancel and read them, and what sets one off. */
export class BotWatches {
  private readonly run: GhRunner;
  private readonly readRepo: ReadWorktreeRepo;
  private readonly prs?: WatchedPrs;

  constructor(
    private readonly service: BotService,
    host: BotHomeHost,
    private readonly polls: BotPrWatchService | undefined,
    private readonly wake: () => void,
    { run = ghRunner(), readRepo = readControlledWorktreeRepo }: BotWatchOptions = {},
  ) {
    this.run = run;
    this.readRepo = readRepo;
    if (polls) this.prs = new WatchedPrs(service, host, polls, run, readRepo, wake);
  }

  /** After each store commit: follows what is watched now, and nothing else. */
  sync(): void {
    this.prs?.sync();
  }

  stop(): void {
    this.prs?.stop();
  }

  /** A child is free, so it can take a fix it was too busy for. */
  childIdle(chat: string): void {
    this.prs?.available(chat);
  }

  /** Whether GitHub says that `branch` of the checkout's origin is protected. */
  async isProtected(root: string, branch: string): Promise<boolean> {
    const [hostname, owner, name] = (await this.readRepo(root, root))?.split('/') ?? [];
    if (!name) return false;
    const path = `repos/${owner}/${name}/branches/${encodeURIComponent(branch)}`;
    try {
      const answer = await this.run(['api', '--hostname', hostname, path, '--jq', '.protected']);
      return answer.trim() === 'true';
    } catch (error) {
      // Not on origin yet. A repository this login cannot see answers otherwise.
      if (String(objectValue(error)?.stderr).includes('Branch not found')) return false;
      throw new Error(`GitHub did not say whether ${branch} is protected. ${pollError(error)}`);
    }
  }

  /**
   * Follows the pull request a writer opened in its own shell, which only GitHub
   * knows of. What it could not read now is read when the writer next stops.
   */
  async findPr(child: BotChildLaunch): Promise<void> {
    if (!this.polls || child.kind !== 'implement' || this.watchedPr(child)) return;
    const { cwd, root } = child.workspace;
    const branch = pushBranch(child);
    if (branch === undefined) return;
    try {
      const repo = await this.readRepo(cwd, root);
      if (!repo) return;
      const listed = await this.run([
        ...['pr', 'list', '-R', repo, `--head=${branch}`, '--state', 'all'],
        ...['--json', 'url,state,isCrossRepository'],
      ]);
      const own = (JSON.parse(listed) as ListedPr[]).filter((pr) => !pr.isCrossRepository);
      const open = own.filter(({ state }) => state === 'OPEN');
      // The newest comes first.
      const merged = own.find(({ state }) => state === 'MERGED');
      // Of several open ones, only Home can say which one is meant.
      if (open.length === 1) await this.followPr(child, open[0].url);
      else if (open.length === 0 && merged && mayFollowMerged(child) && !this.sawMerge(merged.url))
        await this.followPr(child, merged.url);
    } catch (error) {
      console.error(`Bot could not look for the pull request of ${child.appSessionId}`, error);
    }
  }

  /** Writer tool `pr_reply`. */
  async replyOnPr(child: BotChildLaunch, input: PrReplyInput, requireCurrent: () => void) {
    await this.findPr(child);
    const pr = this.watchedPr(child);
    const requireOwn = () => {
      requireCurrent();
      if (pr === undefined || this.watchedPr(child) !== pr)
        throw new Error('DROIDEX watches no pull request of yours.');
      return pr;
    };
    await replyInThread(this.run, requireOwn(), input, requireOwn);
    return { pr };
  }

  /** Whether this goes into another branch than its repository's default one, so that the user need not approve it. */
  mergesElsewhere(pr: string): Promise<boolean> {
    return mergesElsewhere(this.run, [{ pr }]);
  }

  /** Merges what the user approved, while its repository is still granted and the approval holds. */
  async mergePr(subject: MergeSubject, requireCurrent: () => void): Promise<MergeOutcome> {
    await this.requireGrantedRepo(subject.pr);
    requireCurrent();
    return mergePullRequest(this.run, subject, requireCurrent);
  }

  private watchedPr({ appSessionId }: BotChildLaunch): string | undefined {
    return this.service.peek((bot) => watchedPr(bot, appSessionId));
  }

  /** Whether a watch on this pull request already ended with its merge, which happens once. */
  private sawMerge(url: string): boolean {
    const pr = canonicalPrUrl(url);
    return this.service.peek(({ watches }) =>
      watches.some((item) => item.kind === 'pr' && item.pr === pr && item.endedReason === 'merged'),
    );
  }

  /** Watches the PR a writer opened or continues. Home hears which one, or why it is not watched. */
  async followPr(child: BotChildLaunch, url: string): Promise<void> {
    const pr = canonicalPrUrl(url);
    const { appSessionId: chat, commitmentId } = child;
    if (!this.polls || this.service.peek((bot) => standingPrWatch(bot, { chat, pr }))) return;
    const until = Date.now() + MONTH_MS;
    const reason = 'The pull request of this child';
    try {
      await this.watchPr({ commitmentId, chat, pr, until, reason }, undefined, true);
    } catch (error) {
      const text = `${chat} works on ${pr}, but it is not watched: ${errMsg(error)}`;
      const key = prKey(pr, `unwatched:${chat}`);
      // Each time the child stops this is tried again, and Home needs to hear of it once.
      await this.service.queueInboxItem(
        { source: 'pr', about: chat, commitmentId, key, text },
        Date.now(),
        {
          key: { actionId: `pr-unwatched:${chat}:${pr}`, fingerprint: pr },
        },
      );
    }
    this.wake();
  }

  /** Home tool: `pr_status`. */
  async prStatus({ pr }: { pr: string }, requireCurrent: () => void) {
    const { snapshot, requiredChecks } = await this.readPr(pr, requireCurrent);
    const owner = this.service.peek(({ watches }) =>
      watches.find(
        (item): item is BotPrWatch =>
          item.kind === 'pr' && item.state === 'active' && item.pr === snapshot.url,
      ),
    );
    const { status, passed, failed, pending, total, failing, missing, note } = requiredChecks;
    return {
      pr: snapshot.url,
      number: snapshot.number,
      state: snapshot.state,
      draft: snapshot.isDraft,
      head: snapshot.headRefOid,
      ...(snapshot.headRefName && { branch: snapshot.headRefName }),
      checks: {
        status,
        green: status === 'passed',
        passed,
        failed,
        pending,
        total,
        failing,
        missing,
        ...(note && { note }),
      },
      unresolvedThreads: new Set(snapshot.threads.map(({ threadId }) => threadId)).size,
      mergeable: snapshot.mergeable,
      mergeState: snapshot.mergeStateStatus,
      reviewDecision: snapshot.reviewDecision,
      ...(owner && { chat: owner.chat, watchId: owner.watchId }),
    };
  }

  /** The PR and its required checks, read twice so evidence never rests on one that was changing. */
  async readEvidencePr(pr: string, requireCurrent: () => void) {
    const status = await this.readPr(pr, requireCurrent);
    const { snapshot } = status;
    const again = await readPrFacts(this.run, snapshot.url).catch((error: unknown) => {
      throw new Error(pollError(error));
    });
    const fields = [
      'state',
      'headRefOid',
      'headRefName',
      'headRepo',
      'baseRefName',
      'isDraft',
      'mergeable',
      'mergeStateStatus',
      'reviewDecision',
    ] as const;
    if (fields.some((field) => again[field] !== snapshot[field]))
      throw new Error('The pull request changed while it was read. Read it again.');
    await this.requireGrantedRepo(snapshot.url);
    requireCurrent();
    return status;
  }

  /** A pull request of a repository the user granted, or of `checkout` alone, as GitHub has it now. */
  async readPr(
    input: string,
    requireCurrent: () => void,
    checkout?: string,
  ): Promise<{ snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation }> {
    requireCurrent();
    const url = canonicalPrUrl(input.trim());
    await this.requireGrantedRepo(url, checkout);
    requireCurrent();
    const status = await readPrStatus(this.run, url).catch((error: unknown) => {
      throw new Error(pollError(error));
    });
    // The user may have withdrawn the repository while GitHub answered.
    await this.requireGrantedRepo(url, checkout);
    requireCurrent();
    if (canonicalPrUrl(status.snapshot.url) !== url)
      throw new Error('GitHub answered with another pull request.');
    return status;
  }

  /** GitHub is read with the user's own login, so only for repositories they granted Bot. */
  private async requireGrantedRepo(pr: string, checkout?: string): Promise<void> {
    const repo = canonicalPrRepo(pr);
    if (!repo) throw new Error('Pass the full URL of a GitHub pull request.');
    await this.requireGranted(repo, checkout);
  }

  private async requireGranted(repo: string, checkout?: string): Promise<void> {
    const granted = () =>
      this.service.peek(({ delegation }) =>
        delegation.workspaces.filter((path) => checkout === undefined || path === checkout),
      );
    for (const workspace of granted()) {
      const found = await this.readRepo(workspace, workspace).catch(() => undefined);
      if (found === repo && granted().includes(workspace)) return;
    }
    throw new Error(checkout === undefined || granted().length === 0 ? NOT_GRANTED : OTHER_REPO);
  }

  /** The open or merged pull request that GitHub says closes `issue`, given as `owner/repo#12`. */
  async fixOf(issue: string): Promise<string | undefined> {
    const [path, number] = issue.split('#');
    const [owner, repo] = path.split('/');
    await this.requireGranted(`github.com/${path}`);
    const url = await this.run([
      ...['api', 'graphql', '--hostname', 'github.com', '-f', `query=${ISSUE_FIXES}`],
      ...['-f', `owner=${owner}`, '-f', `repo=${repo}`, '-F', `number=${number}`],
      ...[
        '--jq',
        '[.data[].issueOrPullRequest | .fixes.nodes[]? | select(.state != "CLOSED").url][0] // empty',
      ],
    ]);
    return url.trim() || undefined;
  }

  /** Home tool: `watch_set`. */
  async setWatch(input: WatchSetInput, turnId: string, requireCurrent: () => void) {
    requireCurrent();
    const { commitmentId, title, reason, repeat } = input;
    if (input.kind === 'time') {
      const at = firstTime(input.at, repeat);
      const until = input.until ? futureTime(input.until, 'until') : undefined;
      if (until !== undefined && !repeat) throw new Error('until ends one that repeats.');
      if (until !== undefined && until < at) throw new Error('until is before its first time.');
      // Each time costs a turn, so one that comes back this often may not outlive its use.
      if (typeof repeat === 'number' && !(until && until <= Date.now() + MONTH_MS))
        throw new Error('Say in until when it stops, within 30 days.');
      // The same call repeated in one turn names the same reminder.
      const call = JSON.stringify([turnId, commitmentId, input.at, repeat, input.until, reason]);
      const watchId =
        input.watchId ?? `w_${createHash('sha256').update(call).digest('hex').slice(0, 12)}`;
      await this.service.setTimeWatch(
        {
          watchId,
          kind: 'time',
          ...(commitmentId && { commitmentId }),
          at,
          ...(repeat && { repeat: routine(at, repeat) }),
          ...(until !== undefined && { until }),
          ...(title && { title }),
          reason,
          state: 'active',
          createdAt: Date.now(),
        },
        () => {
          requireCurrent();
          if (input.watchId) this.requireTimeWatch(input.watchId);
        },
      );
      return { watchId, at: localTime(at), ...(repeat && { repeat }) };
    }
    if (!commitmentId || !input.pr || !input.chat)
      throw new Error('Pass commitmentId, pr and chat for a pull request watch.');
    const watch = await this.watchPr(
      {
        commitmentId,
        chat: input.chat,
        pr: canonicalPrUrl(input.pr),
        until: input.until ? futureTime(input.until, 'until') : Date.now() + MONTH_MS,
        reason,
      },
      requireCurrent,
    );
    const { watchId, kind, pr, chat, branch, until } = watch;
    return { watchId, kind, commitmentId, pr, chat, branch, until: new Date(until).toISOString() };
  }

  /** One the user removed meanwhile stays removed. */
  private requireTimeWatch(id: string): void {
    const isSet = this.service.peek(({ watches }) =>
      watches.some(({ kind, watchId }) => kind === 'time' && watchId === id),
    );
    if (!isSet) throw new Error(`There is no time watch ${id}. Leave watchId out to set one.`);
  }

  /** Home tool: `watch_cancel`. */
  async cancelWatch({ watchId }: { watchId: string }, requireCurrent: () => void) {
    const { kind, state } = await this.service.cancelWatch(watchId, requireCurrent);
    return { watchId, kind, state };
  }

  private async watchPr(
    {
      commitmentId,
      chat,
      pr,
      until,
      reason,
    }: Pick<BotPrWatch, 'commitmentId' | 'chat' | 'pr' | 'until' | 'reason'>,
    requireCurrent?: () => void,
    isOpening = false,
  ): Promise<BotPrWatch> {
    if (!this.polls) throw new Error('Pull requests cannot be watched here.');
    const repo = canonicalPrRepo(pr);
    if (!repo) throw new Error('Pass the full URL of a GitHub pull request.');
    const child = this.service.peek((bot) => requireWriter(bot, commitmentId, chat));
    const { cwd, root } = child.workspace;
    const branch = pushBranch(child);
    if (branch === undefined || (await this.readRepo(cwd, root)) !== repo)
      throw new Error('That pull request is in another repository than the writer child.');
    const found = await readPrSnapshot(this.run, pr).catch((error: unknown) => {
      throw new Error(pollError(error));
    });
    if (found.state !== 'OPEN' && !(found.state === 'MERGED' && mayFollowMerged(child)))
      throw new Error('That pull request is no longer open.');
    if (canonicalPrRepo(found.url) !== repo || found.isCrossRepository || found.headRepo !== repo)
      throw new Error(
        'That pull request comes from a fork, which the writer child cannot push to.',
      );
    if (found.headRefName !== branch)
      throw new Error(
        `That pull request is on ${found.headRefName ?? 'an unknown branch'}, and the writer child pushes to ${branch}.`,
      );
    const now = Date.now();
    return this.service.addPrWatch(
      {
        watchId: `w_${randomUUID().slice(0, 12)}`,
        kind: 'pr',
        commitmentId,
        pr: canonicalPrUrl(found.url),
        prNumber: found.number,
        repo,
        chat,
        bindingEpoch: child.epoch,
        branch,
        until,
        reason,
        state: 'active',
        createdAt: now,
        // The latest commit may already answer what was said before it.
        handled: prNews(found, now).flatMap((item) => (isAnswered(item, found) ? [item.key] : [])),
        attempted: {},
        told: [],
      },
      () => {
        requireCurrent?.();
        // Asked in the commit, since a chat may have turned Auto-fix on while GitHub answered.
        if (this.polls?.watching(pr))
          throw new Error('Another chat has Auto-fix on for this pull request, and only one may.');
      },
      isOpening,
    );
  }
}

interface ListedPr {
  url: string;
  state: string;
  isCrossRepository: boolean;
}

/** A merged pull request of a writer's own branch is surely its own. One of a branch it continues may be older work. */
function mayFollowMerged({ continues }: BotChildLaunch): boolean {
  return continues === undefined;
}

function firstTime(at: string | undefined, repeat: BotReminderRepeat | undefined): number {
  if (at) return futureTime(at, 'at');
  const now = Date.now();
  if (typeof repeat === 'number') return nextOccurrence(now, routine(now, repeat), now);
  throw new Error('Pass the ISO 8601 time to wake at in at.');
}

function futureTime(value: string, field: string): number {
  const time = Date.parse(value);
  if (!Number.isFinite(time) || time <= Date.now())
    throw new Error(`Pass a future ISO 8601 time in ${field}.`);
  return time;
}
