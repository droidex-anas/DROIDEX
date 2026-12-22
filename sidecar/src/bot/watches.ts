import { randomUUID } from 'node:crypto';
import { canonicalPrUrl } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type {
  BotPrFeedbackBatch,
  BotPrFixReceipt,
  BotPrHeadMiss,
  BotPrHost,
  BotPrSignal,
  BotPrWatchPollerState,
  BotPrWatchRegistration,
} from '../pullRequests/PrAutoFixService.js';
import {
  canonicalPrRepo,
  pollError,
  type PrSnapshot,
  type RequiredChecksEvaluation,
} from '../pullRequests/prSnapshot.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import {
  activeChild,
  isPaused,
  type BotChildLaunch,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { readControlledWorktreeRepo } from './childAllowList.js';
import { checkChildWorkspace, requireChildDispatch } from './childLaunch.js';

const COALESCE_MS = 500;
const CLOSED_COMMITMENTS = new Set(['verified', 'failed', 'cancelled']);

function findPrWatch(bot: BotRecord, watchId: string): BotPrWatch | undefined {
  return bot.watches.find(
    (item): item is BotPrWatch => item.kind === 'pr' && item.watchId === watchId,
  );
}

/** Narrow interface satisfied directly by `PrAutoFixService` (single PR poller). */
export interface BotPrWatchService {
  setBotHost: (host: BotPrHost | undefined) => void;
  readPrStatus: (
    cwd: string | undefined,
    target?: string,
    signal?: AbortSignal,
  ) => Promise<{ snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation }>;
  confirmPrHead: (
    cwd: string | undefined,
    pr: Pick<PrSnapshot, 'url' | 'number' | 'headRefOid'>,
    signal?: AbortSignal,
  ) => Promise<PrSnapshot | undefined>;
  hasPrOwner: (prUrl: string, excludeChat?: string) => boolean;
  registerBotWatch: (registration: BotPrWatchRegistration, options?: { pollNow?: boolean }) => void;
  unregisterBotWatch: (chat: string, watchId?: string) => void;
  requestBotPoll: (chat: string) => Promise<void>;
}

export interface WatchSetInput {
  commitmentId: string;
  kind: 'pr' | 'time';
  pr?: string;
  chat?: string;
  at?: string;
  until: string;
  reason: string;
}

export interface PrStatusInput {
  pr: string;
}

export interface WatchCancelInput {
  watchId: string;
}

export interface BotWatchOptions {
  /** Override git remote repo resolution in tests. */
  readRepo?: (cwd: string, expectedRoot?: string) => Promise<string | undefined>;
}

function parsePrNumber(prUrl: string): number | undefined {
  const match = /\/pull\/(\d+)(?:[/?#]|$)/i.exec(prUrl);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num > 0 ? num : undefined;
}

function parseTimestamp(value: string, field: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Pass a valid ISO-8601 timestamp for ${field}.`);
  }
  return parsed;
}

/**
 * What one poll shows of a PR's checks. A failed or pending check shows at
 * once. All passing is green only at a head whose required checks were already
 * confirmed: one of them may not have reported yet, and its signal says so.
 */
function observedChecks(
  { pollerState, lastHead, lastCheckStatus }: BotPrWatch,
  { headRefOid, checks }: PrSnapshot,
): NonNullable<BotPrWatch['lastCheckStatus']> {
  if (checks !== 'passed') return checks;
  const confirmed =
    pollerState?.lastGreenHead === headRefOid ||
    (lastHead === headRefOid && lastCheckStatus === 'passed');
  return confirmed ? 'passed' : 'unknown';
}

function registrationOf(watch: BotPrWatch, cwd: string): BotPrWatchRegistration {
  return {
    watchId: watch.watchId,
    commitmentId: watch.commitmentId,
    chat: watch.chat,
    bindingEpoch: watch.bindingEpoch,
    prUrl: watch.pr,
    prNumber: watch.prNumber,
    repoCwd: cwd,
    branch: watch.branch,
    until: watch.until,
    ...(watch.pollerState && { initialState: watch.pollerState }),
    emittedSignals: watch.emittedSignals,
  };
}

/**
 * Coordinates Bot's PR and time watches. PR polling runs exclusively through
 * the single `PrAutoFixService` poller; time watches ride Bot's single timer.
 */
export class BotWatches {
  private readonly readRepo: (cwd: string, expectedRoot?: string) => Promise<string | undefined>;
  private readonly registered = new Map<string, string>();
  private resuming?: Promise<void>;

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly prAutoFix: BotPrWatchService | undefined,
    private readonly wake: () => void,
    private readonly isStopped: () => boolean,
    options?: BotWatchOptions,
  ) {
    this.readRepo = options?.readRepo ?? readControlledWorktreeRepo;
  }

  /**
   * Attaches the Bot PR host to `PrAutoFixService`, reconciles any in-flight PR
   * fix deliveries against child transcripts, and re-registers active PR watches.
   */
  async attach(): Promise<void> {
    if (!this.prAutoFix || this.isStopped()) return;
    this.prAutoFix.setBotHost({
      verifyBinding: (watch, snapshot) => this.verifyBinding(watch, snapshot),
      deliverFix: (watch, feedback, current) => this.deliverFix(watch, feedback, current),
      saveWatchState: (watchId, state) => this.service.saveWatchPollerState(watchId, state),
      clearPendingDelivery: (watchId) => this.clearPendingDelivery(watchId),
      onSignal: (signal, pollerState) => this.handleSignal(signal, pollerState),
      onWatchEnded: (watchId, reason) => {
        void this.service.endWatch(watchId, reason).catch((error: unknown) => {
          console.error('Bot could not end PR watch', error);
        });
      },
    });
    const initialBot = this.service.readRecord();
    for (const watch of initialBot.watches) {
      if (watch.kind !== 'pr' || watch.state !== 'active') continue;
      if (watch.pendingDelivery?.state === 'queued' && watch.pendingDelivery.deliveryId) {
        await this.reconcileQueuedDelivery(watch);
      }
      if (this.isStopped()) return;
      const bot = this.service.readRecord();
      const updated = bot.watches.find(
        (item): item is BotPrWatch =>
          item.kind === 'pr' && item.watchId === watch.watchId && item.state === 'active',
      );
      if (!updated) continue;
      const child = activeChild(bot, updated.chat);
      const commitment = bot.commitments.find((item) => item.commitmentId === updated.commitmentId);
      if (
        child?.kind !== 'implement' ||
        child.epoch !== updated.bindingEpoch ||
        child.workspace.branch !== updated.branch ||
        !bot.delegation.workspaces.includes(child.workspaceGrant) ||
        !commitment ||
        CLOSED_COMMITMENTS.has(commitment.status) ||
        updated.until <= Date.now()
      ) {
        await this.service.endWatch(
          updated.watchId,
          updated.until <= Date.now() ? 'expired' : 'binding-invalid',
        );
        continue;
      }
      const reg = registrationOf(updated, child.workspace.cwd);
      try {
        this.prAutoFix.registerBotWatch(reg, { pollNow: true });
        this.registered.set(updated.watchId, updated.chat);
      } catch {
        await this.service.endWatch(updated.watchId, 'binding-invalid');
      }
    }
  }

  /** Detaches all Bot PR watches from `PrAutoFixService` at shutdown. */
  detach(): void {
    if (!this.prAutoFix) return;
    for (const [watchId, chat] of this.registered) {
      this.prAutoFix.unregisterBotWatch(chat, watchId);
    }
    this.registered.clear();
    this.prAutoFix.setBotHost(undefined);
  }

  /**
   * Synchronizes `PrAutoFixService` with store commits: unregisters watches
   * ended by `chat_stop`, commitment settlement, or `watch_cancel`, and triggers
   * a fresh fenced poll on `PrAutoFixService` when paused PR watches resume.
   */
  syncFromStore(): void {
    if (this.isStopped()) return;
    const bot = this.service.readRecord();
    if (this.prAutoFix) {
      const activeIds = new Set(
        bot.watches
          .filter((watch): watch is BotPrWatch => watch.kind === 'pr' && watch.state === 'active')
          .map((watch) => watch.watchId),
      );
      for (const [watchId, chat] of [...this.registered]) {
        if (activeIds.has(watchId)) continue;
        this.prAutoFix.unregisterBotWatch(chat, watchId);
        this.registered.delete(watchId);
      }
    }
    if (!bot.paused && this.hasResumablePausedDelivery(bot)) {
      void this.triggerResumedPolls();
    }
  }

  /** Fires due time watches, expires past-deadline watches, and polls resumed PR watches. */
  async fireDue(): Promise<void> {
    if (this.isStopped()) return;
    const { expiredPrChats } = await this.service.fireDueWatches(Date.now());
    if (this.prAutoFix) {
      for (const chat of expiredPrChats) this.prAutoFix.unregisterBotWatch(chat);
    }
    const bot = this.service.readRecord();
    if (!bot.paused && this.hasResumablePausedDelivery(bot)) {
      await this.triggerResumedPolls();
    }
  }

  /** Home tool: `pr_status`. Reads live PR status + strict required checks through `PrAutoFixService`. */
  async prStatus(input: PrStatusInput, requireCurrent: () => void) {
    const { snapshot, requiredChecks } = await this.readPr(input.pr, requireCurrent, false);
    const unresolved = new Set(snapshot.threads.map((thread) => thread.threadId)).size;
    return {
      pr: snapshot.url,
      number: snapshot.number,
      state: snapshot.state,
      draft: snapshot.isDraft,
      head: snapshot.headRefOid,
      ...(snapshot.headRefName && { branch: snapshot.headRefName }),
      checks: {
        status: requiredChecks.status,
        green: requiredChecks.status === 'passed',
        passed: requiredChecks.passed,
        failed: requiredChecks.failed,
        pending: requiredChecks.pending,
        total: requiredChecks.total,
        failing: requiredChecks.failing,
        missing: requiredChecks.missing,
        ...(requiredChecks.note && { note: requiredChecks.note }),
      },
      unresolvedThreads: unresolved,
      mergeable: snapshot.mergeable,
      reviewDecision: snapshot.reviewDecision,
    };
  }

  readEvidencePr(pr: string, requireCurrent: () => void) {
    return this.readPr(pr, requireCurrent, true);
  }

  private async readPr(pr: string, requireCurrent: () => void, confirm: boolean) {
    requireCurrent();
    if (!this.prAutoFix) throw new Error('Pull request status is unavailable.');
    const prInput = pr.trim();
    const prRepo = canonicalPrRepo(prInput);
    if (!prRepo) throw new Error('Pass a full GitHub pull request URL to pr_status.');
    const bot = this.service.readRecord();
    const resolved = await this.resolvePrReadCwd(bot, prRepo);
    if (!resolved) {
      throw new Error(
        'Grant this repository in Bot delegation settings before checking pull request status.',
      );
    }
    requireCurrent();
    if (!this.service.readRecord().delegation.workspaces.includes(resolved.grant)) {
      throw new Error(
        'Grant this repository in Bot delegation settings before checking pull request status.',
      );
    }
    let result: { snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation };
    try {
      result = await this.prAutoFix.readPrStatus(resolved.cwd, prInput);
    } catch (error) {
      throw new Error(pollError(error));
    }
    requireCurrent();
    if (!this.service.readRecord().delegation.workspaces.includes(resolved.grant)) {
      throw new Error(
        'Grant this repository in Bot delegation settings before checking pull request status.',
      );
    }
    const { snapshot } = result;
    if (canonicalPrRepo(snapshot.url) !== prRepo) {
      throw new Error('The pull request returned by GitHub does not match the granted repository.');
    }
    if (
      parsePrNumber(prInput) !== snapshot.number ||
      parsePrNumber(snapshot.url) !== snapshot.number
    ) {
      throw new Error('GitHub returned a different pull request.');
    }
    if (confirm && snapshot.state === 'OPEN') {
      const confirmed = await this.prAutoFix.confirmPrHead(resolved.cwd, snapshot);
      requireCurrent();
      if (
        !confirmed ||
        confirmed.headRefName !== snapshot.headRefName ||
        confirmed.headRepo !== snapshot.headRepo ||
        confirmed.reviewDecision !== snapshot.reviewDecision ||
        confirmed.mergeable !== snapshot.mergeable ||
        confirmed.isDraft !== snapshot.isDraft
      ) {
        throw new Error('Pull request changed while checking evidence. Read it again.');
      }
    }
    if (confirm) {
      const repo = await this.readRepo(resolved.cwd, resolved.root);
      requireCurrent();
      if (
        repo !== prRepo ||
        !this.service.readRecord().delegation.workspaces.includes(resolved.grant)
      )
        throw new Error('The granted repository changed while checking evidence.');
    }
    return result;
  }

  /** Home tool: `watch_set`. Creates a bound PR watch (on `PrAutoFixService`) or a time watch. */
  async setWatch(input: WatchSetInput, requireCurrent: () => void) {
    requireCurrent();
    const now = Date.now();
    const until = parseTimestamp(input.until, 'until');
    if (until <= now) {
      throw new Error('Pass a future ISO-8601 timestamp for until.');
    }

    if (input.kind === 'time') {
      if (!input.at) throw new Error('Pass an ISO-8601 timestamp in at for a time watch.');
      const at = parseTimestamp(input.at, 'at');
      if (at > until) throw new Error('Pass an at timestamp on or before until.');
      const watch = await this.service.createWatch(
        {
          watchId: `w_${randomUUID().slice(0, 12)}`,
          kind: 'time',
          commitmentId: input.commitmentId,
          at,
          until,
          reason: input.reason,
          state: 'active',
          createdAt: now,
        },
        requireCurrent,
      );
      if (at <= Date.now()) this.wake();
      return {
        watchId: watch.watchId,
        kind: 'time' as const,
        commitmentId: watch.commitmentId,
        at: new Date(at).toISOString(),
        until: new Date(until).toISOString(),
        state: watch.state,
      };
    }

    if (!this.prAutoFix) throw new Error('Pull request watches are unavailable.');
    const chatId = input.chat;
    if (!input.pr || !chatId) {
      throw new Error('Pass both pr and chat when setting a pull request watch.');
    }
    const prRepo = canonicalPrRepo(input.pr);
    const prNumber = parsePrNumber(input.pr);
    if (!prRepo || !prNumber) {
      throw new Error('Pass a full GitHub pull request URL to watch_set.');
    }
    const canonicalUrl = canonicalPrUrl(input.pr);

    const child = this.service.peek((bot) => {
      const commitment = bot.commitments.find((item) => item.commitmentId === input.commitmentId);
      if (!commitment || CLOSED_COMMITMENTS.has(commitment.status)) {
        throw new Error(
          `Set a watch on an open commitment from item_list; ${input.commitmentId} is not one.`,
        );
      }
      const current = activeChild(bot, chatId);
      if (current?.commitmentId !== input.commitmentId) {
        throw new Error(
          `Choose an active writer child belonging to ${input.commitmentId} from chat_list.`,
        );
      }
      if (current.kind !== 'implement') {
        throw new Error(
          'A read-only child cannot own a pull request watch; bind the watch to the writer child.',
        );
      }
      if (!bot.delegation.workspaces.includes(current.workspaceGrant)) {
        throw new Error(
          'Grant this repository in Bot delegation settings before watching a pull request.',
        );
      }
      return current;
    });

    if (this.prAutoFix.hasPrOwner(canonicalUrl, child.appSessionId)) {
      throw new Error(
        'Another chat already owns a live watch on this pull request; only one fix owner per pull request is allowed.',
      );
    }

    const worktreeRepo = await this.readRepo(child.workspace.cwd, child.workspace.root);
    if (!worktreeRepo || worktreeRepo !== prRepo) {
      throw new Error(
        'That pull request belongs to a different repository than the writer child worktree.',
      );
    }

    let status: { snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation };
    try {
      status = await this.prAutoFix.readPrStatus(child.workspace.cwd, canonicalUrl);
    } catch (error) {
      throw new Error(pollError(error));
    }
    requireCurrent();

    const liveRepo = canonicalPrRepo(status.snapshot.url);
    if (status.snapshot.number !== prNumber || liveRepo !== prRepo) {
      throw new Error('The pull request URL did not match the pull request returned by GitHub.');
    }
    if (status.snapshot.isCrossRepository === true || status.snapshot.headRepo !== worktreeRepo) {
      throw new Error(
        'That pull request comes from a fork or different head repository than the writer child worktree.',
      );
    }
    if (!status.snapshot.headRefName || status.snapshot.headRefName !== child.workspace.branch) {
      throw new Error(
        `Pull request #${String(prNumber)} targets branch ${status.snapshot.headRefName ?? 'unknown'}, not the writer child branch ${child.workspace.branch}.`,
      );
    }

    const watch = (await this.service.createWatch(
      {
        watchId: `w_${randomUUID().slice(0, 12)}`,
        kind: 'pr',
        commitmentId: input.commitmentId,
        pr: canonicalPrUrl(status.snapshot.url),
        prNumber: status.snapshot.number,
        repo: prRepo,
        chat: child.appSessionId,
        bindingEpoch: child.epoch,
        branch: child.workspace.branch,
        until,
        reason: input.reason,
        state: 'active',
        createdAt: now,
        pollerState: {
          baseline: true,
          seenFailedChecks: [],
          seenCommentIds: [...new Set(status.snapshot.comments.map((comment) => comment.id))],
          seenReviewIds: [...new Set(status.snapshot.reviews.map((review) => review.id))],
          seenThreadIds: [],
          attemptedChecks: {},
        },
        emittedSignals: [],
        lastHead: status.snapshot.headRefOid,
        lastCheckStatus: status.requiredChecks.status,
      },
      requireCurrent,
    )) as BotPrWatch;

    const reg = registrationOf(watch, child.workspace.cwd);
    try {
      this.prAutoFix.registerBotWatch(reg, { pollNow: true });
      this.registered.set(watch.watchId, watch.chat);
    } catch (error) {
      await this.service.endWatch(watch.watchId, 'registration-failed');
      throw error;
    }

    return {
      watchId: watch.watchId,
      kind: 'pr' as const,
      commitmentId: watch.commitmentId,
      pr: watch.pr,
      chat: watch.chat,
      branch: watch.branch,
      until: new Date(until).toISOString(),
      state: watch.state,
    };
  }

  /** Home tool: `watch_cancel`. Cancels a PR or time watch and unregisters it from the poller. */
  async cancelWatch(input: WatchCancelInput, requireCurrent: () => void) {
    requireCurrent();
    const watch = await this.service.cancelWatch(input.watchId, requireCurrent);
    if (watch.kind === 'pr') {
      this.prAutoFix?.unregisterBotWatch(watch.chat, watch.watchId);
      this.registered.delete(watch.watchId);
    }
    return { watchId: watch.watchId, kind: watch.kind, state: watch.state };
  }

  private async reconcileQueuedDelivery(
    watch: BotPrWatch,
  ): Promise<'delivered' | 'not-delivered' | 'unknown' | 'none'> {
    const pending = watch.pendingDelivery;
    if (!pending?.deliveryId || pending.state !== 'queued') return 'none';
    const outcome = await this.host.reconcile(watch.chat, pending.deliveryId);
    if (this.isStopped()) return outcome;
    if (outcome === 'delivered') {
      await this.service.commitWatchDelivery(watch.watchId, pending.deliveryId, pending.consumed);
      return outcome;
    }
    if (outcome === 'not-delivered') {
      await this.service.saveWatchPendingDelivery(watch.watchId, undefined);
      return outcome;
    }
    const now = Date.now();
    const queued = await this.service.commitWatchDelivery(
      watch.watchId,
      pending.deliveryId,
      pending.consumed,
      {
        text: `PR #${String(watch.prNumber)} fix delivery ${pending.deliveryId} to ${watch.chat} could not be confirmed; not replaying automatically.`,
        now,
        coalesceUntil: now + COALESCE_MS,
      },
    );
    if (queued) this.wake();
    return outcome;
  }

  private async clearPendingDelivery(watchId: string): Promise<void> {
    const bot = this.service.readRecord();
    const watch = bot.watches.find(
      (item): item is BotPrWatch =>
        item.kind === 'pr' && item.watchId === watchId && item.state === 'active',
    );
    if (!watch?.pendingDelivery) return;
    if (watch.pendingDelivery.state === 'queued' && watch.pendingDelivery.deliveryId) {
      await this.reconcileQueuedDelivery(watch);
      return;
    }
    await this.service.saveWatchPendingDelivery(watchId, undefined);
  }

  private async resolvePrReadCwd(
    bot: BotRecord,
    prRepo: string,
  ): Promise<{ cwd: string; grant: string; root?: string } | undefined> {
    const checked = new Set<string>();
    for (const intent of bot.intents) {
      const child = intent.child;
      if (
        child &&
        intent.state !== 'cancelled' &&
        intent.state !== 'failed' &&
        intent.state !== 'refused' &&
        bot.delegation.workspaces.includes(child.workspaceGrant) &&
        !checked.has(child.workspace.cwd)
      ) {
        checked.add(child.workspace.cwd);
        if ((await this.readRepo(child.workspace.cwd, child.workspace.root)) === prRepo) {
          return {
            cwd: child.workspace.cwd,
            grant: child.workspaceGrant,
            root: child.workspace.root,
          };
        }
      }
    }
    for (const workspace of bot.delegation.workspaces) {
      if (checked.has(workspace)) continue;
      checked.add(workspace);
      if ((await this.readRepo(workspace)) === prRepo) {
        return { cwd: workspace, grant: workspace };
      }
    }
    return undefined;
  }

  private syncBindingValid(
    bot: BotRecord,
    reg: BotPrWatchRegistration,
  ): BotChildLaunch | undefined {
    if (this.isStopped() || Date.now() >= reg.until) return undefined;
    const watch = bot.watches.find(
      (item): item is BotPrWatch =>
        item.kind === 'pr' && item.watchId === reg.watchId && item.state === 'active',
    );
    if (
      watch?.bindingEpoch !== reg.bindingEpoch ||
      watch.pr !== reg.prUrl ||
      watch.prNumber !== reg.prNumber ||
      watch.branch !== reg.branch
    ) {
      return undefined;
    }
    const commitment = bot.commitments.find((item) => item.commitmentId === reg.commitmentId);
    if (!commitment || CLOSED_COMMITMENTS.has(commitment.status)) return undefined;
    const child = activeChild(bot, reg.chat);
    if (
      child?.kind !== 'implement' ||
      child.commitmentId !== reg.commitmentId ||
      child.epoch !== reg.bindingEpoch ||
      child.workspace.branch !== reg.branch ||
      child.workspace.cwd !== reg.repoCwd ||
      !bot.delegation.workspaces.includes(child.workspaceGrant)
    ) {
      return undefined;
    }
    return child;
  }

  private syncDispatchAllowed(
    bot: BotRecord,
    reg: BotPrWatchRegistration,
  ): BotChildLaunch | undefined {
    if (bot.paused) return undefined;
    const child = this.syncBindingValid(bot, reg);
    if (!child) return undefined;
    const commitment = bot.commitments.find((item) => item.commitmentId === reg.commitmentId);
    if (!commitment || commitment.status === 'paused') return undefined;
    return child;
  }

  private async verifyBinding(
    reg: BotPrWatchRegistration,
    snapshot?: PrSnapshot,
  ): Promise<boolean> {
    const bot = this.service.readRecord();
    const child = this.syncBindingValid(bot, reg);
    const watch = findPrWatch(bot, reg.watchId);
    if (!child || !watch) return false;
    const worktreeRepo = await this.readRepo(child.workspace.cwd, child.workspace.root);
    if (!worktreeRepo || worktreeRepo !== watch.repo) return false;
    if (!snapshot) return true;
    if (!this.snapshotMatches(reg, snapshot)) return false;
    const head = snapshot.headRefOid;
    const checks = observedChecks(watch, snapshot);
    if (watch.lastHead !== head || watch.lastCheckStatus !== checks)
      await this.service.recordWatchReading(watch.watchId, head, checks);
    return true;
  }

  private snapshotMatches(reg: BotPrWatchRegistration, snapshot: PrSnapshot): boolean {
    const watch = findPrWatch(this.service.readRecord(), reg.watchId);
    return (
      watch !== undefined &&
      snapshot.number === reg.prNumber &&
      canonicalPrRepo(snapshot.url) === watch.repo &&
      snapshot.isCrossRepository !== true &&
      snapshot.headRepo === watch.repo &&
      snapshot.headRefName === reg.branch
    );
  }

  private stableDeliveryId(bot: BotRecord, watchId: string, feedback: BotPrFeedbackBatch): string {
    const watch = bot.watches.find(
      (item): item is BotPrWatch => item.kind === 'pr' && item.watchId === watchId,
    );
    const existing = watch?.pendingDelivery;
    if (
      existing?.deliveryId &&
      existing.head === feedback.head &&
      existing.sourceRevision === feedback.sourceRevision
    ) {
      return existing.deliveryId;
    }
    return randomUUID();
  }

  private async persistDeliveryIntent(
    watchId: string,
    deliveryId: string,
    state: 'paused' | 'queued',
    feedback: BotPrFeedbackBatch,
  ): Promise<void> {
    await this.service.saveWatchPendingDelivery(watchId, {
      deliveryId,
      state,
      head: feedback.head,
      summary: feedback.summary,
      prompt: feedback.prompt,
      sourceRevision: feedback.sourceRevision,
      failedCheckKeys: [...feedback.failedCheckKeys],
      consumed: feedback.consumed,
      queuedAt: Date.now(),
    });
  }

  /**
   * The last check before handover. Local Git checks bracket GitHub's head confirmation:
   * GitHub catches a push during the first local read, and the second local read catches
   * a remote change while GitHub answers. Only synchronous checks run after it.
   */
  private async headCheck(
    reg: BotPrWatchRegistration,
    feedback: BotPrFeedbackBatch,
    current: () => boolean,
  ): Promise<'current' | BotPrHeadMiss | 'cancelled'> {
    if (!current() || !(await this.verifyBinding(reg))) return 'cancelled';
    if (this.prAutoFix) {
      let confirmed: PrSnapshot | undefined;
      try {
        confirmed = await this.prAutoFix.confirmPrHead(reg.repoCwd, {
          url: reg.prUrl,
          number: reg.prNumber,
          headRefOid: feedback.head,
        });
      } catch (error) {
        console.error('Bot could not confirm the PR head before handover', error);
        return current() ? 'head-unverified' : 'cancelled';
      }
      if (!confirmed) return 'stale-head';
      if (!current() || !(await this.verifyBinding(reg, confirmed))) return 'cancelled';
    }
    const allowed = current() && this.syncDispatchAllowed(this.service.readRecord(), reg);
    return allowed ? 'current' : 'cancelled';
  }

  private async deliverFix(
    reg: BotPrWatchRegistration,
    feedback: BotPrFeedbackBatch,
    current: () => boolean,
  ): Promise<BotPrFixReceipt> {
    if (!current() || !(await this.verifyBinding(reg))) return { status: 'cancelled' };
    let bot = this.service.readRecord();
    const existingWatch = bot.watches.find(
      (item): item is BotPrWatch =>
        item.kind === 'pr' && item.watchId === reg.watchId && item.state === 'active',
    );
    if (
      existingWatch?.pendingDelivery?.state === 'queued' &&
      existingWatch.pendingDelivery.deliveryId
    ) {
      const prior = existingWatch.pendingDelivery;
      let outcome: 'delivered' | 'not-delivered' | 'unknown' | 'none';
      try {
        outcome = await this.reconcileQueuedDelivery(existingWatch);
      } catch (error) {
        console.error('Bot could not reconcile queued PR watch delivery', error);
        return { status: 'busy', retryOn: 'target' };
      }
      if (!current() || !(await this.verifyBinding(reg))) return { status: 'cancelled' };
      if (prior.head === feedback.head && prior.sourceRevision === feedback.sourceRevision) {
        if (outcome === 'delivered') {
          return { status: 'accepted', settled: Promise.resolve() };
        }
        if (outcome === 'unknown') {
          return {
            status: 'unknown',
            error: 'Prior PR fix delivery could not be confirmed; not replaying automatically.',
          };
        }
      }
      bot = this.service.readRecord();
    }

    const child = this.syncBindingValid(bot, reg);
    if (!child) return { status: 'cancelled' };
    const deliveryId = this.stableDeliveryId(bot, reg.watchId, feedback);

    // Hold PR fix deliveries while Bot or the commitment is paused; re-poll on resume.
    if (isPaused(bot, reg.commitmentId)) {
      await this.persistDeliveryIntent(reg.watchId, deliveryId, 'paused', feedback);
      return { status: 'busy', retryOn: 'target' };
    }

    try {
      await checkChildWorkspace(child);
      this.service.peek((latest) => {
        requireChildDispatch(latest, child);
      });
    } catch (error) {
      return {
        status: 'unavailable',
        error: error instanceof Error ? error.message : 'Child workspace is not ready.',
      };
    }

    const admission = await this.service.admit(child.settings.login);
    if (!current() || !(await this.verifyBinding(reg))) return { status: 'cancelled' };

    const latestBeforeSend = this.service.readRecord();
    if (admission === 'paused' || isPaused(latestBeforeSend, reg.commitmentId)) {
      await this.persistDeliveryIntent(reg.watchId, deliveryId, 'paused', feedback);
      return { status: 'busy', retryOn: 'target' };
    }
    if (admission !== 'admitted') {
      return { status: 'busy', retryOn: 'capacity' };
    }
    if (!this.syncDispatchAllowed(latestBeforeSend, reg)) return { status: 'cancelled' };

    // Persist the delivery intent + consumed poller state BEFORE handover so a crash reconciles by deliveryId.
    await this.persistDeliveryIntent(reg.watchId, deliveryId, 'queued', feedback);

    // Confirm the head after the intent write so a push during it cannot hand over stale work.
    const head = await this.headCheck(reg, feedback, current);
    const receipt: AutomationDeliveryReceipt =
      head === 'current'
        ? await this.host.deliver(
            reg.chat,
            feedback.prompt,
            () =>
              current() && this.syncDispatchAllowed(this.service.readRecord(), reg) !== undefined,
            deliveryId,
          )
        : { status: 'cancelled' };
    if (receipt.status === 'accepted' || receipt.status === 'unknown') {
      // Never convert a post-handover store write failure into unavailable: keep queued intent for reconciliation.
      try {
        await this.service.commitWatchDelivery(reg.watchId, deliveryId, feedback.consumed);
      } catch (error) {
        console.error('Bot could not commit PR watch delivery receipt', error);
      }
      return receipt;
    }
    try {
      if (isPaused(this.service.readRecord(), reg.commitmentId)) {
        await this.persistDeliveryIntent(reg.watchId, deliveryId, 'paused', feedback);
      } else {
        await this.service.saveWatchPendingDelivery(reg.watchId, undefined);
      }
    } catch (error) {
      console.error('Bot could not update PR watch pending delivery state', error);
    }
    return head === 'stale-head' || head === 'head-unverified' ? { status: head } : receipt;
  }

  private hasResumablePausedDelivery(bot: BotRecord): boolean {
    if (bot.paused) return false;
    return bot.watches.some((watch) => {
      if (
        watch.kind !== 'pr' ||
        watch.state !== 'active' ||
        !watch.pendingDelivery ||
        watch.pendingDelivery.state === 'queued'
      ) {
        return false;
      }
      const commitment = bot.commitments.find((item) => item.commitmentId === watch.commitmentId);
      return (
        commitment !== undefined &&
        commitment.status !== 'paused' &&
        !CLOSED_COMMITMENTS.has(commitment.status)
      );
    });
  }

  private triggerResumedPolls(): Promise<void> {
    this.resuming ??= this.runResumedPolls().finally(() => {
      this.resuming = undefined;
    });
    return this.resuming;
  }

  private async runResumedPolls(): Promise<void> {
    const bot = this.service.readRecord();
    const prAutoFix = this.prAutoFix;
    if (bot.paused || this.isStopped() || !prAutoFix) return;
    const chats: string[] = [];
    for (const watch of bot.watches) {
      if (
        watch.kind !== 'pr' ||
        watch.state !== 'active' ||
        !watch.pendingDelivery ||
        watch.pendingDelivery.state === 'queued'
      ) {
        continue;
      }
      const commitment = bot.commitments.find((item) => item.commitmentId === watch.commitmentId);
      if (
        !commitment ||
        commitment.status === 'paused' ||
        CLOSED_COMMITMENTS.has(commitment.status)
      ) {
        continue;
      }
      chats.push(watch.chat);
    }
    await Promise.allSettled(chats.map((chat) => prAutoFix.requestBotPoll(chat)));
  }

  private async handleSignal(
    signal: BotPrSignal,
    pollerState?: BotPrWatchPollerState,
  ): Promise<void> {
    if (this.isStopped()) return;
    const now = Date.now();
    const queued = await this.service.recordPrSignal(signal, now, now + COALESCE_MS, pollerState);
    if (queued) this.wake();
  }
}
