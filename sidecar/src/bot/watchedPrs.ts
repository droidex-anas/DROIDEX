import { randomUUID } from 'node:crypto';
import { errMsg } from '../errors.js';
import { isSettled, newsLine, newsPrompt, prNews, type PrNews } from '../pullRequests/prNews.js';
import type { PrWatchService } from '../pullRequests/PrWatchService.js';
import {
  attachFailureLogs,
  pollError,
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
  isPaused,
  type BotChildLaunch,
  type BotPrFix,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { checkChildWorkspace } from './childLaunch.js';
import { deliver, receiptState, requireBinding } from './childMessages.js';
import {
  activePrWatch,
  closePrWatch,
  noticePr,
  recordPrReading,
  takePrFix,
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
  /** What news waits for before it can go to the writer. */
  heldBy?: 'pause' | 'turn';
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
    private readonly host: Pick<BotHomeHost, 'deliver' | 'reconcile'>,
    private readonly polls: Pick<PrWatchService, 'observe' | 'check'>,
    private readonly run: GhRunner,
    private readonly readRepo: ReadWorktreeRepo,
    private readonly wake: () => void,
  ) {}

  /** Follows each live watch in the store, lets go of the others, and takes up what a pause held. */
  sync(): void {
    const active = this.service.peek((bot) =>
      bot.watches.flatMap((watch) =>
        watch.kind === 'pr' && watch.state === 'active'
          ? [{ id: watch.watchId, pr: watch.pr, isPaused: isPaused(bot, watch.commitmentId) }]
          : [],
      ),
    );
    for (const [id, live] of this.live) {
      if (active.some((watch) => watch.id === id)) continue;
      live.leave();
      this.live.delete(id);
    }
    for (const watch of active) {
      const live = this.live.get(watch.id);
      if (!live) this.follow(watch.id, watch.pr);
      else if (live.heldBy === 'pause' && !watch.isPaused) this.look(watch.id, live);
    }
  }

  /** The writer is free, so news it was too busy for can go to it. */
  available(chat: string): void {
    for (const [id, live] of this.live)
      if (live.heldBy === 'turn' && this.watch(id)?.chat === chat) this.look(id, live);
  }

  stop(): void {
    for (const live of this.live.values()) live.leave();
    this.live.clear();
  }

  private follow(id: string, pr: string): void {
    const live: Live = {
      leave: () => undefined,
      unread: 0,
      isFixing: false,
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
  }

  private look(id: string, live: Live): void {
    live.heldBy = undefined;
    live.work = live.work.then(() => this.review(id, live)).catch(report);
  }

  private async review(id: string, live: Live): Promise<void> {
    const { pr } = live;
    const isCurrent = () => this.live.get(id) === live && live.pr === pr;
    if (!pr || !isCurrent()) return;
    if (!live.isFixing) await this.settleEarlierFix(id);
    const bound = await this.bound(id, pr);
    if (!isCurrent()) return;
    if (!bound) {
      const text = `The watch on ${pr.url} ended, because the PR no longer matches the branch and repository of its writer.`;
      await this.update(id, (draft, watch) => {
        closePrWatch(draft, watch, 'binding-invalid', text);
        return true;
      });
      return;
    }
    if (pr.state !== 'OPEN') {
      const reason = pr.state === 'MERGED' ? 'merged' : 'closed';
      await this.update(id, (draft, watch) => {
        closePrWatch(draft, watch, reason, `PR #${String(pr.number)} was ${reason}.`);
        return true;
      });
      return;
    }
    if (!live.checks || live.checks.status === 'unknown')
      live.checks = await readRequiredChecks(this.run, pr);
    if (!isCurrent()) return;
    const { checks } = live;
    const now = Date.now();
    const news = prNews(pr, now).filter(({ kind }) => kind !== 'passed');
    const due = news.filter(({ key }) => !bound.watch.handled.includes(key));
    const notice = passedNotice(pr, checks, due.length === 0 && !live.isFixing);
    await this.update(id, (draft, watch) =>
      recordPrReading(draft, watch, {
        head: pr.headRefOid,
        checks: checks.status,
        news: news.map(({ key }) => key),
        notice,
      }),
    );
    if (due.length === 0 || live.isFixing || !isSettled(due, pr, now)) return;
    await this.fix(id, live, bound, pr, due, isCurrent);
  }

  /** The watch and its writer, while both still belong to this PR. */
  private async bound(id: string, pr: PrSnapshot): Promise<Bound | undefined> {
    const watch = this.watch(id);
    const child = watch && this.service.peek((bot) => writerOf(bot, watch));
    if (!child) return undefined;
    const repo = await this.readRepo(child.workspace.cwd, child.workspace.root);
    const isOwn = repo === watch.repo && pr.headRepo === repo && !pr.isCrossRepository;
    return isOwn && pr.headRefName === watch.branch ? { watch, child } : undefined;
  }

  private async fix(
    id: string,
    live: Live,
    { watch, child }: Bound,
    pr: PrSnapshot,
    due: PrNews[],
    isCurrent: () => boolean,
  ): Promise<void> {
    const { chat, commitmentId } = watch;
    const isOnHold = () => this.service.peek((bot) => isPaused(bot, commitmentId));
    if (isOnHold()) {
      live.heldBy = 'pause';
      return;
    }
    const subject = `PR #${String(pr.number)}`;
    try {
      await checkChildWorkspace(child);
    } catch (error) {
      const text = `${subject} needs a fix, but ${chat} cannot work on it: ${errMsg(error)}`;
      await this.notice(id, { kind: 'fix-failed', text });
      return;
    }
    const admission = await this.service.admit(child.settings.login);
    if (isOnHold()) {
      live.heldBy = 'pause';
      return;
    }
    if (admission !== 'admitted') {
      const text = `${subject} needs a fix (${newsLine(due)}), but the login of ${chat} has no room for it now. It goes to ${chat} once there is. To go on sooner, stop ${chat} and start the work on another login.`;
      await this.notice(id, { kind: 'held', text });
      return;
    }
    const failures = due.flatMap((item) => (item.kind === 'failed' ? [item.check] : []));
    await attachFailureLogs(this.run, undefined, pr.url, failures);
    const mayGo = () => {
      try {
        requireBinding(this.service, chat, child.epoch);
        return isCurrent();
      } catch {
        return false;
      }
    };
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
    await this.update(id, (_draft, saved) => {
      saved.fix = fix;
      return false;
    });
    const prompt = newsPrompt(pr, due, PR_FIX_TASK);
    const receipt = await deliver(this.host, chat, prompt, mayGo, fix.deliveryId);
    const state = await receiptState(this.host, chat, fix.deliveryId, receipt);
    if (receipt.status === 'accepted') {
      live.isFixing = true;
      // Followed even when the receipt cannot be saved, which the end of the turn makes up for.
      this.untilSettled(id, live, receipt.settled);
      await this.settle(id, fix, 'delivered', true);
      return;
    }
    if (receipt.status === 'busy') live.heldBy = 'turn';
    const refused = `${chat} could not take a fix for ${subject}`;
    await this.settle(
      id,
      fix,
      state === 'cancelled' ? 'not-delivered' : state,
      false,
      receipt.status === 'unavailable'
        ? { kind: 'fix-failed', text: `${refused}: ${receipt.error}` }
        : undefined,
    );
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
      const isPlateau = state !== 'not-delivered' && takePrFix(draft, watch, watch.fix);
      if (!isRunning) delete watch.fix;
      return (notice !== undefined && noticePr(draft, watch, notice)) || isPlateau;
    });
  }

  /** Follows the fix turn to its end, which may have pushed or left the PR as it was. */
  private untilSettled(id: string, live: Live, settled: Promise<void>): void {
    const ended = settled.then(
      () => undefined,
      (error: unknown): PrNotice => ({
        kind: 'fix-failed',
        text: `The fix turn failed, so what it was for may still be open: ${errMsg(error)}`,
      }),
    );
    ended
      .then(async (failed) => {
        // The receipt goes first, however soon the turn ends.
        await live.work;
        const fix = this.watch(id)?.fix;
        live.isFixing = false;
        if (fix) await this.settle(id, fix, 'delivered', false, failed);
        await this.polls.check();
      })
      .catch(report);
  }

  /** A fix on record with no turn running was cut short by a restart, or never handed over. */
  private async settleEarlierFix(id: string): Promise<void> {
    const watch = this.watch(id);
    if (!watch?.fix) return;
    const { chat, prNumber, fix } = watch;
    const state = fix.taken ? 'delivered' : await this.host.reconcile(chat, fix.deliveryId);
    const subject = `a fix for PR #${String(prNumber)} (${fix.summary})`;
    const notices = {
      delivered: {
        kind: 'fix-failed',
        text: `DROIDEX stopped while ${chat} worked on ${subject}, so its turn may have ended early. Read it with chat_read, and continue it with chat_message if it did not finish.`,
      },
      unknown: {
        kind: 'unconfirmed',
        text: `It is not certain that ${chat} got ${subject}, and it is not sent again. Read ${chat} with chat_read.`,
      },
      'not-delivered': undefined,
    } as const;
    await this.settle(id, fix, state, false, notices[state]);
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

  /** Saves a change to the watch, and wakes Home when the change says so. */
  private async update(
    id: string,
    change: (draft: BotRecord, watch: BotPrWatch) => boolean,
  ): Promise<void> {
    if (await this.service.updatePrWatch(id, change)) this.wake();
  }
}

interface Bound {
  watch: BotPrWatch;
  child: BotChildLaunch;
}

function writerOf(bot: Readonly<BotRecord>, watch: BotPrWatch): BotChildLaunch | undefined {
  const child = activeChild(bot, watch.chat);
  return child?.epoch === watch.bindingEpoch &&
    child.workspace.branch === watch.branch &&
    bot.delegation.workspaces.includes(child.workspaceGrant)
    ? child
    : undefined;
}

/** Green counts required checks at this head only. Ready adds what GitHub needs for a merge. */
function passedNotice(
  pr: PrSnapshot,
  { status, passed, total }: RequiredChecksEvaluation,
  isQuiet: boolean,
): PrNotice | undefined {
  if (status !== 'passed') return undefined;
  const checks = `checks passed at ${pr.headRefOid.slice(0, 9)} (${String(passed)}/${String(total)})`;
  const isReady =
    isQuiet &&
    !pr.isDraft &&
    pr.mergeable === 'MERGEABLE' &&
    pr.threads.length === 0 &&
    (!pr.reviewDecision || pr.reviewDecision === 'APPROVED');
  return isReady
    ? { kind: 'ready', text: `PR #${String(pr.number)} is ready to merge: ${checks}.` }
    : { kind: 'green', text: `PR #${String(pr.number)}: ${checks}. It is not ready to merge yet.` };
}

function report(error: unknown): void {
  console.error('Bot could not follow a pull request', error);
}
