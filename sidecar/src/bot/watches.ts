import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { canonicalPrUrl } from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import type {
  BotPrFeedbackBatch,
  BotPrHost,
  BotPrSignal,
  BotPrWatchRegistration,
} from '../pullRequests/PrAutoFixService.js';
import {
  canonicalPrRepo,
  canonicalRemoteRepo,
  pollError,
  type PrSnapshot,
  type RequiredChecksEvaluation,
} from '../pullRequests/prSnapshot.js';
import type { BotHomeHost } from './BotRuntime.js';
import type { BotService } from './BotService.js';
import { activeChild, type BotChildLaunch, type BotPrWatch, type BotRecord } from './botStore.js';
import { checkChildWorkspace, requireChildDispatch } from './childLaunch.js';

const execFileAsync = promisify(execFile);
const COALESCE_MS = 500;
const CLOSED_COMMITMENTS = new Set(['verified', 'failed', 'cancelled']);

/** Narrow interface satisfied directly by `PrAutoFixService` (single PR poller). */
export interface BotPrWatchService {
  setBotHost: (host: BotPrHost | undefined) => void;
  readPrStatus: (
    cwd: string | undefined,
    target?: string,
    signal?: AbortSignal,
  ) => Promise<{ snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation }>;
  hasPrOwner: (prUrl: string, excludeChat?: string) => boolean;
  registerBotWatch: (registration: BotPrWatchRegistration, options?: { pollNow?: boolean }) => void;
  unregisterBotWatch: (chat: string, watchId?: string) => void;
  acceptBotFix: (
    chat: string,
    accepted: { head: string; failedCheckKeys: readonly string[] },
  ) => void;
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
  readRepo?: (cwd: string) => Promise<string | undefined>;
}

async function readWorktreeRepo(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], {
      timeout: 5_000,
    });
    return canonicalRemoteRepo(stdout);
  } catch {
    return undefined;
  }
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
  };
}

/**
 * Coordinates Bot's PR and time watches. PR polling runs exclusively through
 * the single `PrAutoFixService` poller; time watches ride Bot's single timer.
 */
export class BotWatches {
  private readonly readRepo: (cwd: string) => Promise<string | undefined>;
  private readonly registered = new Map<string, string>();
  private flushing?: Promise<void>;

  constructor(
    private readonly service: BotService,
    private readonly host: BotHomeHost,
    private readonly prAutoFix: BotPrWatchService | undefined,
    private readonly wake: () => void,
    private readonly isStopped: () => boolean,
    options?: BotWatchOptions,
  ) {
    this.readRepo = options?.readRepo ?? readWorktreeRepo;
  }

  /** Attaches the Bot PR host to `PrAutoFixService` and re-registers active PR watches. */
  async attach(): Promise<void> {
    if (!this.prAutoFix || this.isStopped()) return;
    this.prAutoFix.setBotHost({
      verifyBinding: (watch, snapshot) => this.verifyBinding(watch, snapshot),
      deliverFix: (watch, feedback, current) => this.deliverFix(watch, feedback, current),
      onSignal: (signal) => {
        void this.handleSignal(signal).catch((error: unknown) => {
          console.error('Bot could not record PR signal', error);
        });
      },
      onWatchEnded: (watchId, reason) => {
        void this.service.endWatch(watchId, reason).catch((error: unknown) => {
          console.error('Bot could not end PR watch', error);
        });
      },
    });
    const bot = this.service.readRecord();
    for (const watch of bot.watches) {
      if (watch.kind !== 'pr' || watch.state !== 'active') continue;
      const child = activeChild(bot, watch.chat);
      const commitment = bot.commitments.find((item) => item.commitmentId === watch.commitmentId);
      if (
        child?.kind !== 'implement' ||
        child.epoch !== watch.bindingEpoch ||
        child.workspace.branch !== watch.branch ||
        !commitment ||
        CLOSED_COMMITMENTS.has(commitment.status) ||
        watch.until <= Date.now()
      ) {
        await this.service.endWatch(
          watch.watchId,
          watch.until <= Date.now() ? 'expired' : 'binding-invalid',
        );
        continue;
      }
      const reg = registrationOf(watch, child.workspace.cwd);
      try {
        this.prAutoFix.registerBotWatch(reg, { pollNow: true });
        this.registered.set(watch.watchId, watch.chat);
      } catch {
        await this.service.endWatch(watch.watchId, 'binding-invalid');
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
   * ended by `chat_stop`, commitment settlement, or `watch_cancel`, and flushes
   * paused PR fix deliveries as soon as Bot and the commitment are unpaused.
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
    if (!bot.paused && this.hasFlushablePendingDelivery(bot)) {
      void this.flushPendingDeliveries();
    }
  }

  /** Fires due time watches, expires past-deadline watches, and flushes unpaused PR deliveries. */
  async fireDue(): Promise<void> {
    if (this.isStopped()) return;
    const { expiredPrChats } = await this.service.fireDueWatches(Date.now());
    if (this.prAutoFix) {
      for (const chat of expiredPrChats) this.prAutoFix.unregisterBotWatch(chat);
    }
    const bot = this.service.readRecord();
    if (!bot.paused && this.hasFlushablePendingDelivery(bot)) {
      await this.flushPendingDeliveries();
    }
  }

  /** Home tool: `pr_status`. Reads live PR status + strict required checks through `PrAutoFixService`. */
  async prStatus(input: PrStatusInput, requireCurrent: () => void) {
    requireCurrent();
    if (!this.prAutoFix) throw new Error('Pull request status is unavailable.');
    const prInput = input.pr.trim();
    if (!prInput) throw new Error('Pass a GitHub pull request URL to pr_status.');
    const bot = this.service.readRecord();
    const cwd = await this.resolvePrReadCwd(bot, prInput);
    if (!cwd) {
      throw new Error(
        'Grant a repository in Bot delegation settings before checking pull request status.',
      );
    }
    let result: { snapshot: PrSnapshot; requiredChecks: RequiredChecksEvaluation };
    try {
      result = await this.prAutoFix.readPrStatus(cwd, prInput);
    } catch (error) {
      throw new Error(pollError(error));
    }
    requireCurrent();
    const { snapshot, requiredChecks } = result;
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

    const worktreeRepo = await this.readRepo(child.workspace.cwd);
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
        emittedSignals: [],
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

  private async resolvePrReadCwd(bot: BotRecord, prInput: string): Promise<string | undefined> {
    const prRepo = canonicalPrRepo(prInput);
    const candidates: string[] = [];
    for (const intent of bot.intents) {
      const child = intent.child;
      if (
        child &&
        intent.state !== 'cancelled' &&
        intent.state !== 'failed' &&
        intent.state !== 'refused' &&
        bot.delegation.workspaces.includes(child.workspaceGrant)
      ) {
        candidates.push(child.workspace.cwd);
      }
    }
    for (const workspace of bot.delegation.workspaces) candidates.push(workspace);
    const unique = [...new Set(candidates)];
    if (!prRepo) return unique.at(0);
    for (const cwd of unique) {
      if ((await this.readRepo(cwd)) === prRepo) return cwd;
    }
    return unique.at(0);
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

  private async verifyBinding(
    reg: BotPrWatchRegistration,
    snapshot?: PrSnapshot,
  ): Promise<boolean> {
    const bot = this.service.readRecord();
    const child = this.syncBindingValid(bot, reg);
    if (!child) return false;
    const watch = bot.watches.find(
      (item): item is BotPrWatch => item.kind === 'pr' && item.watchId === reg.watchId,
    );
    if (!watch) return false;
    const worktreeRepo = await this.readRepo(child.workspace.cwd);
    if (!worktreeRepo || worktreeRepo !== watch.repo) return false;
    if (snapshot) {
      const snapRepo = canonicalPrRepo(snapshot.url);
      if (snapshot.number !== reg.prNumber || snapRepo !== watch.repo) return false;
      if (snapshot.headRefName && snapshot.headRefName !== reg.branch) return false;
    }
    return true;
  }

  private async deliverFix(
    reg: BotPrWatchRegistration,
    feedback: BotPrFeedbackBatch,
    current: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    if (!current() || !(await this.verifyBinding(reg))) return { status: 'cancelled' };
    const bot = this.service.readRecord();
    const child = this.syncBindingValid(bot, reg);
    if (!child) return { status: 'cancelled' };
    const commitment = bot.commitments.find((item) => item.commitmentId === reg.commitmentId);
    if (!commitment) return { status: 'cancelled' };

    // Hold PR fix deliveries while Bot or the commitment is paused; flush on resume.
    if (bot.paused || commitment.status === 'paused') {
      await this.service.saveWatchPendingDelivery(reg.watchId, {
        head: feedback.head,
        summary: feedback.summary,
        prompt: feedback.prompt,
        sourceRevision: feedback.sourceRevision,
        failedCheckKeys: [...feedback.failedCheckKeys],
        queuedAt: Date.now(),
      });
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

    if ((await this.service.admit(child.settings.login)) !== 'admitted') {
      return { status: 'busy', retryOn: 'capacity' };
    }
    if (!current() || !(await this.verifyBinding(reg))) return { status: 'cancelled' };

    const deliveryId = randomUUID();
    const receipt = await this.host.deliver(
      reg.chat,
      feedback.prompt,
      () => current() && this.syncBindingValid(this.service.readRecord(), reg) !== undefined,
      deliveryId,
    );
    if (receipt.status === 'accepted') {
      await this.service.saveWatchPendingDelivery(reg.watchId, undefined);
    }
    return receipt;
  }

  private hasFlushablePendingDelivery(bot: BotRecord): boolean {
    if (bot.paused) return false;
    return bot.watches.some((watch) => {
      if (watch.kind !== 'pr' || watch.state !== 'active' || !watch.pendingDelivery) return false;
      const commitment = bot.commitments.find((item) => item.commitmentId === watch.commitmentId);
      return (
        commitment !== undefined &&
        commitment.status !== 'paused' &&
        !CLOSED_COMMITMENTS.has(commitment.status)
      );
    });
  }

  private flushPendingDeliveries(): Promise<void> {
    this.flushing ??= this.runFlushPendingDeliveries().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  private async runFlushPendingDeliveries(): Promise<void> {
    const bot = this.service.readRecord();
    if (bot.paused || this.isStopped()) return;
    for (const watch of bot.watches) {
      if (watch.kind !== 'pr' || watch.state !== 'active' || !watch.pendingDelivery) continue;
      const commitment = bot.commitments.find((item) => item.commitmentId === watch.commitmentId);
      if (
        !commitment ||
        commitment.status === 'paused' ||
        CLOSED_COMMITMENTS.has(commitment.status)
      )
        continue;
      const child = activeChild(bot, watch.chat);
      if (!child) continue;
      const reg = registrationOf(watch, child.workspace.cwd);
      const pending = watch.pendingDelivery;
      const receipt = await this.deliverFix(
        reg,
        {
          head: pending.head,
          summary: pending.summary,
          prompt: pending.prompt,
          sourceRevision: pending.sourceRevision,
          failedCheckKeys: pending.failedCheckKeys,
        },
        () => !this.isStopped(),
      );
      if (receipt.status === 'accepted') {
        this.prAutoFix?.acceptBotFix(watch.chat, {
          head: pending.head,
          failedCheckKeys: pending.failedCheckKeys,
        });
      }
    }
  }

  private async handleSignal(signal: BotPrSignal): Promise<void> {
    if (this.isStopped()) return;
    const now = Date.now();
    const queued = await this.service.recordPrSignal(signal, now, now + COALESCE_MS);
    if (queued) this.wake();
  }
}
