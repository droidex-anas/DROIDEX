import { randomUUID } from 'node:crypto';
import { errMsg } from '../errors.js';
import {
  ciPhase,
  isSettled,
  newsLine,
  newsPrompt,
  prNews,
  saidIn,
  type PrNews,
} from '../pullRequests/prNews.js';
import type { PrWatchService } from '../pullRequests/PrWatchService.js';
import {
  attachFailureLogs,
  outsidersOf,
  isMergeable,
  pollError,
  readPrFacts,
  type GhRunner,
  type PrSnapshot,
} from '../pullRequests/prSnapshot.js';
import {
  readRequiredChecks,
  type RequiredChecksEvaluation,
} from '../pullRequests/requiredChecks.js';
import { PR_FIX_TASK } from './botGuidance.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import {
  activeChild,
  chatProvider,
  isPaused,
  type BotChildLaunch,
  type BotPrFix,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { checkChildWorkspace } from './childLaunch.js';
import { handoversOf } from './childDeliveries.js';
import { dropMergeCard } from './decisions.js';
import { deliver, receiptState, refuseTurn, requireBinding } from './childMessages.js';
import type { ChildSettingsHost } from './childSettings.js';
import {
  activePrWatch,
  closePrWatch,
  fixActionId,
  forgetReady,
  noticePr,
  recordPrReading,
  reservePrFix,
  settlePrFix,
  type PrNotice,
} from './prWatchRecord.js';

const UNREADABLE_AFTER = 3;

export type ReadWorktreeRepo = (cwd: string, root?: string) => Promise<string | undefined>;

/** One watched PR in this run. The store holds everything a restart needs. */
interface Live {
  leave: () => void;
  pr?: PrSnapshot;
  checks?: RequiredChecksEvaluation;
  /** Checks in a row that could not read the PR. */
  unread: number;
  /** The writer runs the turn a fix started. */
  isFixing: boolean;
  /** The writer was busy when news came for it. */
  isWaiting: boolean;
  isPaused: boolean;
  /** One look at a time. */
  work: Promise<void>;
}

/**
 * Follows Bot's pull requests on the poll every other watch shares. What fails
 * or is said on a PR goes to its writer; Home hears when it is green, ready,
 * merged, closed or stuck.
 */
export class WatchedPrs {
  private readonly live = new Map<string, Live>();

  constructor(
    private readonly service: BotService,
    private readonly host: ChildSettingsHost &
      Pick<BotHomeHost, 'deliver' | 'reconcile' | 'loginStatus'>,
    private readonly polls: Pick<PrWatchService, 'observe' | 'check'>,
    private readonly run: GhRunner,
    private readonly readRepo: ReadWorktreeRepo,
    private readonly wake: () => void,
  ) {}

  /** Follows each live watch in the store, lets go of the others, and reads GitHub after a pause. */
  sync(): void {
    const active = this.service.peek((bot) =>
      bot.watches.flatMap((watch) =>
        watch.kind === 'pr' && watch.state === 'active'
          ? [{ id: watch.watchId, pr: watch.pr, isPaused: isPaused(bot, watch.commitmentId) }]
          : [],
      ),
    );
    for (const [id, live] of this.live) {
      // A fix outlives its watch, and nothing else may fix the PR alongside it.
      if (live.isFixing || active.some((watch) => watch.id === id)) continue;
      live.leave();
      this.live.delete(id);
    }
    let isResumed = false;
    for (const { id, pr, isPaused } of active) {
      const live = this.live.get(id) ?? this.follow(id, pr);
      if (live.isPaused && !isPaused) isResumed = true;
      // What was on its way before the pause goes only if GitHub still says so after it.
      if (isPaused && !live.isPaused) live.pr = undefined;
      live.isPaused = isPaused;
    }
    if (isResumed) void this.polls.check();
  }

  /** The writer is free, so news it was too busy for can go to it. */
  available(chat: string): void {
    for (const [id, live] of this.live)
      if (live.isWaiting && this.watch(id)?.chat === chat) this.look(id, live);
  }

  stop(): void {
    for (const live of this.live.values()) live.leave();
    this.live.clear();
  }

  private follow(id: string, pr: string): Live {
    const live: Live = {
      leave: () => undefined,
      unread: 0,
      isFixing: false,
      isWaiting: false,
      isPaused: false,
      work: Promise.resolve(),
    };
    this.live.set(id, live);
    live.leave = this.polls.observe(pr, {
      read: (found) => {
        if (found !== live.pr) live.checks = undefined;
        live.pr = found;
        live.unread = 0;
        this.look(id, live);
      },
      unread: (error) => {
        live.unread += 1;
        if (live.unread !== UNREADABLE_AFTER) return;
        const text = `${pr} cannot be read, so nothing on it is followed for now. ${pollError(error)}`;
        this.notice(id, { kind: 'unreadable', text }).catch(report);
      },
    });
    // What a restart cut short is settled now, whether or not GitHub answers.
    this.look(id, live);
    return live;
  }

  private look(id: string, live: Live): void {
    live.isWaiting = false;
    live.work = live.work.then(() => this.review(id, live)).catch(report);
  }

  private async review(id: string, live: Live): Promise<void> {
    if (!live.isFixing) await this.settleEarlierFix(id);
    const { pr } = live;
    const isCurrent = () => this.live.get(id) === live && live.pr === pr;
    if (!pr || !isCurrent()) return;
    const bound = await this.bound(id, pr);
    if (!isCurrent()) return;
    if (!bound) {
      const text = `The watch on ${pr.url} ended, because the PR no longer matches the branch and repository of its writer.`;
      await this.update(id, (draft, watch) => {
        closePrWatch(draft, watch, 'binding-invalid', { text });
        return true;
      });
      return;
    }
    if (pr.state !== 'OPEN') {
      const reason = pr.state === 'MERGED' ? 'merged' : 'closed';
      await this.update(id, (draft, watch) => {
        // Checks read at an earlier head say nothing about the one it ended at.
        if (watch.lastHead !== pr.headRefOid) watch.lastCheckStatus = undefined;
        watch.lastHead = pr.headRefOid;
        closePrWatch(draft, watch, reason, { text: `PR #${String(pr.number)} was ${reason}.` });
        dropMergeCard(draft, watch.pr, Date.now());
        return true;
      });
      return;
    }
    const known = live.checks?.status === 'unknown' ? undefined : live.checks;
    const checks = known ?? (await readRequiredChecks(this.run, pr));
    if (!isCurrent()) return;
    live.checks = checks;
    const now = Date.now();
    const news = prNews(pr, now).filter(({ kind }) => kind !== 'passed');
    const due = news.filter(({ key }) => !bound.watch.handled.includes(key));
    const phase = ciPhase(pr, now);
    const isPending = phase === 'running' || (checks.status === 'pending' && phase !== 'stalled');
    const moves = isPending || due.length > 0 || live.isFixing;
    await this.update(id, (draft, watch) => {
      // The user approves what is final, so a card for less goes until it is again.
      const finalHead = due.length > 0 ? undefined : pr.headRefOid;
      // Home then hears that it is ready again, which it would otherwise know already.
      if (dropMergeCard(draft, watch.pr, now, finalHead)) forgetReady(watch);
      return recordPrReading(draft, watch, {
        head: pr.headRefOid,
        checks: checks.status,
        checksDone: checks.passed + checks.failed,
        news: news.map(({ key }) => key),
        moves,
        notice: moves ? undefined : standing(pr, checks),
      });
    });
    if (due.length === 0 || live.isFixing || !isSettled(due, pr, now)) return;
    await this.fix(id, live, bound, pr, due, isCurrent);
  }

  /** The watch and its writer, while both still belong to this PR. */
  private async bound(id: string, pr: PrSnapshot): Promise<Bound | undefined> {
    const watch = this.watch(id);
    const child = watch && this.service.peek((bot) => writerOf(bot, watch));
    if (!child) return undefined;
    const policy = this.policy();
    const repo = await this.readRepo(child.workspace.cwd, child.workspace.root);
    const isOwn = repo === watch.repo && pr.headRepo === repo && !pr.isCrossRepository;
    return isOwn && pr.headRefName === watch.branch ? { watch, child, policy } : undefined;
  }

  private async fix(
    id: string,
    live: Live,
    bound: Bound,
    pr: PrSnapshot,
    due: PrNews[],
    isCurrent: () => boolean,
  ): Promise<void> {
    const { watch, child } = bound;
    const { chat } = watch;
    const mayGo = () => {
      try {
        requireBinding(this.service, chat, child.epoch);
        // Under a new policy the next look at the PR asks for room again.
        return isCurrent() && Date.now() < watch.until && this.policy() === bound.policy;
      } catch {
        return false;
      }
    };
    if (!mayGo()) return;
    const subject = `PR #${String(pr.number)}`;
    try {
      await checkChildWorkspace(child);
    } catch (error) {
      const why = errMsg(error);
      const text = `${subject} needs a fix, but ${chat} cannot work on it: ${why}`;
      const shown = `${subject} needs a fix, but its writer cannot work on it: ${why}`;
      if (mayGo()) await this.notice(id, { kind: 'fix-failed', text, shown });
      return;
    }
    if (!mayGo()) return;
    const refusal = await refuseTurn(this.service, this.host, chat);
    if (!mayGo()) return;
    if (refusal !== undefined) {
      const text = `${subject} needs a fix (${newsLine(due)}), but the account of ${chat} has no room for it now: ${refusal} It goes to ${chat} once there is. To go on sooner, stop ${chat} and start the work on another account.`;
      const shown = `${subject} needs a fix (${newsLine(due)}), but its writer's account has no room for it now: ${refusal}`;
      await this.notice(id, { kind: 'held', text, shown });
      return;
    }
    const failures = due.flatMap((item) => (item.kind === 'failed' ? [item.check] : []));
    await attachFailureLogs(this.run, undefined, pr.url, failures);
    const outsiders = await outsidersOf(this.run, pr.url, saidIn(due));
    const { headRefOid } = await readPrFacts(this.run, pr.url);
    if (headRefOid !== pr.headRefOid) {
      void this.polls.check();
      return;
    }
    if (!mayGo()) return;
    const fix: BotPrFix = {
      deliveryId: randomUUID(),
      head: pr.headRefOid,
      keys: due.map(({ key }) => key),
      summary: newsLine(due),
      checks: failures.map(({ name, workflowName }) =>
        workflowName ? `${workflowName} / ${name}` : name,
      ),
    };
    await this.update(id, (draft, saved) => {
      reservePrFix(draft, saved, fix);
      return false;
    });
    try {
      await this.handOver(id, live, bound, fix, newsPrompt(pr, due, PR_FIX_TASK, outsiders), mayGo);
    } finally {
      handoversOf(this.service).delete(fixActionId(fix));
    }
  }

  private async handOver(
    id: string,
    live: Live,
    { watch, child }: Bound,
    fix: BotPrFix,
    prompt: string,
    mayGo: () => boolean,
  ): Promise<void> {
    const { chat } = watch;
    const receipt = await deliver(this.service, this.host, {
      chat,
      prompt,
      actionId: fixActionId(fix),
      deliveryId: fix.deliveryId,
      isCurrent: mayGo,
    });
    const state = await receiptState(this.host, child, fix.deliveryId, receipt);
    if (receipt.status === 'accepted') {
      live.isFixing = true;
      // Followed even when the receipt cannot be saved, which the end of the turn makes up for.
      this.untilSettled(id, live, receipt.settled);
      await this.settle(id, fix, 'delivered', true);
      return;
    }
    if (receipt.status === 'busy') live.isWaiting = true;
    let notice: PrNotice | undefined;
    if (state === 'unknown') notice = unconfirmed(watch, fix);
    else if (receipt.status === 'unavailable')
      notice = {
        kind: 'fix-failed',
        text: `${chat} could not take a fix for PR #${String(watch.prNumber)}: ${receipt.error}`,
        shown: `The writer could not take a fix for PR #${String(watch.prNumber)}: ${receipt.error}`,
      };
    await this.settle(id, fix, state === 'cancelled' ? 'not-delivered' : state, false, notice);
  }

  /** Records what became of a handover. A fix whose turn runs stays on record until that ends. */
  private settle(
    id: string,
    fix: BotPrFix,
    state: 'delivered' | 'not-delivered' | 'unknown',
    isRunning: boolean,
    notice?: PrNotice,
  ): Promise<void> {
    return this.update(id, (draft, watch) => {
      if (watch.fix?.deliveryId !== fix.deliveryId) return false;
      const isPlateau = settlePrFix(draft, watch, watch.fix, state);
      if (!isRunning) delete watch.fix;
      return (notice !== undefined && noticePr(draft, watch, notice)) || isPlateau;
    });
  }

  /** Follows the fix turn to its end, which may have pushed or left the PR as it was. */
  private untilSettled(id: string, live: Live, settled: Promise<void>): void {
    // Home hears of a turn that failed as it does of any the writer runs.
    settled
      .catch(() => undefined)
      .then(async () => {
        // The receipt goes first, however soon the turn ends.
        await live.work;
        live.isFixing = false;
        if (this.live.get(id) !== live) return;
        const fix = this.watch(id)?.fix;
        if (fix) await this.settle(id, fix, 'delivered', false);
        this.sync();
        await this.polls.check();
      })
      .catch(report);
  }

  /** A fix on record with no turn running was cut short by a restart, or never handed over. */
  private async settleEarlierFix(id: string): Promise<void> {
    const watch = this.watch(id);
    if (!watch?.fix) return;
    const { chat, fix } = watch;
    const { provider, isTaken } = this.service.peek((bot) => ({
      provider: chatProvider(bot, chat),
      isTaken: bot.intents.some(
        ({ actionId, state }) => actionId === fixActionId(fix) && state === 'delivered',
      ),
    }));
    const state = isTaken ? 'delivered' : await this.host.reconcile(chat, fix.deliveryId, provider);
    await this.settle(
      id,
      fix,
      state,
      false,
      state === 'unknown' ? unconfirmed(watch, fix) : undefined,
    );
    // Its turn went with the run that started it. A repeat of this is not told again.
    if (state === 'delivered') await this.service.childStopped(chat, fixActionId(fix), 'restart');
  }

  private policy(): number {
    return this.service.peek(({ policyRevision }) => policyRevision);
  }

  private watch(id: string): BotPrWatch | undefined {
    return this.service.peek((bot) => {
      const watch = activePrWatch(bot, id);
      return watch && structuredClone(watch);
    });
  }

  private notice(id: string, notice: PrNotice): Promise<void> {
    return this.update(id, (draft, watch) => noticePr(draft, watch, notice));
  }

  /** Saves a change to the watch while it is followed, and wakes Home when the change says so. */
  private async update(
    id: string,
    change: (draft: BotRecord, watch: BotPrWatch) => boolean,
  ): Promise<void> {
    const apply: typeof change = (...saved) => this.live.has(id) && change(...saved);
    if (await this.service.updatePrWatch(id, apply)) this.wake();
  }
}

function fixSubject({ prNumber }: BotPrWatch, { summary }: BotPrFix): string {
  return `a fix for PR #${String(prNumber)} (${summary})`;
}

function unconfirmed(watch: BotPrWatch, fix: BotPrFix): PrNotice {
  const { chat } = watch;
  const subject = fixSubject(watch, fix);
  return {
    kind: 'unconfirmed',
    text: `It is not certain that ${chat} got ${subject}, and it is not sent again. Read ${chat} with chat_read.`,
    shown: `It is not certain that the writer got ${subject}, so it was not sent again.`,
  };
}

interface Bound {
  watch: BotPrWatch;
  child: BotChildLaunch;
  /** The policy revision this look at the PR began under. */
  policy: number;
}

function writerOf(bot: Readonly<BotRecord>, watch: BotPrWatch): BotChildLaunch | undefined {
  const child = activeChild(bot, watch.chat);
  return child?.epoch === watch.bindingEpoch &&
    pushBranch(child) === watch.branch &&
    bot.delegation.workspaces.includes(child.workspaceGrant)
    ? child
    : undefined;
}

/** Where a pull request stands once nothing on it moves. Ready adds to its checks what GitHub needs for a merge. */
function standing(
  pr: PrSnapshot,
  { status, passed, total }: RequiredChecksEvaluation,
): PrNotice | undefined {
  const name = `PR #${String(pr.number)}`;
  const checks = {
    passed: `checks passed at ${pr.headRefOid.slice(0, 9)} (${String(passed)}/${String(total)})`,
    empty: `no checks run on it at ${pr.headRefOid.slice(0, 9)}`,
    unknown: pr.mergeStateStatus === 'CLEAN' && 'GitHub says it can merge',
    failed: undefined,
    pending: undefined,
  }[status];
  if (!checks) return undefined;
  if (isMergeable(pr)) return { kind: 'ready', text: `${name} is ready to merge: ${checks}.` };
  return {
    kind: 'green',
    text: `${name}: ${checks}. It is not ready to merge yet: ${heldBackBy(pr)}.`,
  };
}

function heldBackBy(pr: PrSnapshot): string {
  if (pr.isDraft) return 'it is a draft';
  if (pr.mergeable === 'CONFLICTING') return 'it conflicts with its base';
  if (pr.threads.length > 0) return 'review threads are open';
  if (pr.reviewDecision === 'CHANGES_REQUESTED') return 'a reviewer asked for changes';
  if (pr.reviewDecision === 'REVIEW_REQUIRED') return 'someone has to approve it on GitHub';
  if (pr.mergeStateStatus === 'BEHIND') return 'it is behind its base';
  return 'GitHub holds it back';
}

function report(error: unknown): void {
  console.error('Bot could not follow a pull request', error);
}
