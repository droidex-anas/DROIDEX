import {
  canonicalPrUrl,
  githubPrUrl,
  type ProviderKind,
  type PrWatch,
  type PrWatchEvent,
  type PrWatchSet,
} from '@droidex/protocol';
import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { errMsg } from '../errors.js';
import type { SessionCaller } from '../sidebar/sessionCaller.js';
import {
  ciPhase,
  fixTask,
  isAnswered,
  isCiNews,
  isSettled,
  newsPrompt,
  prNews,
  REPORT_TASK,
  reportPrompt,
  REVIEW_QUIET_MS,
  saidIn,
  type PrNews,
} from './prNews.js';
import {
  attachFailureLogs,
  ghRunner,
  pollError,
  probePrs,
  outsidersOf,
  readPrSnapshot,
  readPullRequest,
  viewPr,
  type GhRunner,
  type PrSnapshot,
} from './prSnapshot.js';
import type { PrWatchStore, StoredPrWatch } from './prWatchStore.js';

const MINUTE = 60_000;
const DEFAULT_WAKES = 5;
/** A chat that could not take its wake says when it can; this is for when it does not. */
const RETRY_MS = 5 * MINUTE;
const BY_USER = "Only the user can change that, with the switch on the pull request's card.";

interface Host {
  /** The chat's repository; null when the chat cannot watch a PR, undefined while it cannot be found. */
  cwd: (appSessionId: string) => string | null | undefined;
  /** Undefined while the outside agent's access is still loading. */
  canRunOutsideWatch: (appSessionId: string, clientId: string | undefined) => boolean | undefined;
  /** Whether Auto-fix, not the user, started the turn the chat is running. */
  isAutoFixTurn: (appSessionId: string) => boolean;
  /** Only ordinary chats receive the automatic report. */
  chatProvider?: (appSessionId: string) => ProviderKind | undefined;
  deliver: (
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    merge?: string,
  ) => Promise<AutomationDeliveryReceipt>;
  emit: (event: PrWatchEvent) => void;
}

type AutoFix = NonNullable<StoredPrWatch['autoFix']>;

interface Watch {
  saved: StoredPrWatch;
  /** The last full read. An unchanged probe says it still stands. */
  pr?: PrSnapshot;
  readError?: string;
  /** News waits for checks and reviewers to finish. */
  settling: boolean;
  wakeError?: string;
  /** The chat could not take its wake, so it is not asked again before this. */
  heldUntil: number;
}

/** An owner that fixes a PR itself, and only reads it here. */
export interface PrObserver {
  /** The PR as each check finds it, changed or not. */
  read: (pr: PrSnapshot) => void;
  unread: (error: unknown) => void;
}

/** Reads a PR in full, once per check however many follow it. */
type ReadPr = (url: string) => Promise<PrSnapshot>;

interface Observed {
  observer: PrObserver;
  probe?: string;
  pr?: PrSnapshot;
}

/**
 * Watches pull requests for the chats that follow them. Each PR has one watch,
 * however many chats follow it, and all of them share one timer and one GitHub
 * request; a PR is read in full only when that request shows it changed.
 */
export class PrWatchService {
  private readonly watches = new Map<string, Watch>();
  /** PRs that Bot fixes, which no chat follows here. */
  private readonly observed = new Map<string, Observed>();
  /**
   * The PRs with a wake on its way to a chat, or the turn it started running. Kept
   * apart from the watches, since that turn runs on when its watch is stopped.
   */
  private readonly waking = new Set<string>();
  private readonly stop = new AbortController();
  private timer: NodeJS.Timeout | undefined;
  private polling: Promise<void> | undefined;
  private nextPollAt = 0;
  private failedPolls = 0;

  constructor(
    private readonly store: PrWatchStore,
    private readonly host: Host,
    private readonly run: GhRunner = ghRunner(),
    private readonly now: () => number = Date.now,
  ) {
    for (const saved of store.load()) this.watches.set(saved.prUrl, newWatch(saved));
  }

  start(): void {
    void this.poll();
  }

  async close(): Promise<void> {
    this.stop.abort();
    clearTimeout(this.timer);
    await this.polling;
    this.store.close();
  }

  snapshot(): PrWatch[] {
    return [...this.watches.values()].map((watch) => view(watch, this.waking));
  }

  /** The PRs a chat follows. */
  status(appSessionId: string): PrWatch[] {
    return this.followed(appSessionId).map((watch) => view(watch, this.waking));
  }

  /** Whether Auto-fix is on for any PR in this chat. */
  autoFixes(appSessionId: string): boolean {
    return this.followed(appSessionId).some(
      ({ saved }) => saved.autoFix?.appSessionId === appSessionId,
    );
  }

  /** Whether a failing check on the PR will still wake a chat, or one is fixing it now. */
  watching(prUrl: string): boolean {
    const url = canonicalPrUrl(prUrl);
    const watch = this.watches.get(url);
    const fix = watch && isOpen(watch) ? watch.saved.autoFix : undefined;
    return this.waking.has(url) || (!!fix && !fix.pausedReason);
  }

  /** Follows a PR the chat opened. Undefined when the chat already did, or is not one to follow PRs. */
  async opened(appSessionId: string, prUrl: string): Promise<PrWatch | undefined> {
    // A repeated tool result must not change the user's switch or take another chat's PR.
    const url = canonicalPrUrl(prUrl);
    const watch = this.watches.get(url);
    if (
      watch?.saved.chats.includes(appSessionId) ||
      this.host.isAutoFixTurn(appSessionId) ||
      !this.host.chatProvider?.(appSessionId)
    )
      return undefined;
    const mode = watch?.saved.autoFix || this.observed.has(url) ? 'notify' : 'once';
    const followed = await this.set({ appSessionId, mode, prUrl }, appSessionId);
    return followed.find((pr) => pr.prUrl === url);
  }

  async set(
    input: Omit<PrWatchSet, 'type'>,
    caller?: SessionCaller,
    assertCurrent?: () => void,
  ): Promise<PrWatch[]> {
    this.assertOpen();
    assertCurrent?.();
    const { appSessionId, mode, prNumber } = input;
    const named = input.prUrl === undefined ? undefined : canonicalPrUrl(input.prUrl);
    const followed = this.followed(appSessionId).filter(
      ({ saved }) =>
        (!named || saved.prUrl === named) && (!prNumber || saved.prNumber === prNumber),
    );
    const isNamed = named !== undefined || prNumber !== undefined;
    if (mode === 'off' || (mode === 'notify' && !isNamed && followed.length > 0)) {
      for (const watch of followed)
        if (mode === 'off') this.unfollow(watch, appSessionId);
        else this.disarm(watch, appSessionId);
      return this.status(appSessionId);
    }
    if (input.maxWakes !== undefined && !(input.maxWakes >= 1 && input.maxWakes <= 10))
      throw new Error('Choose 1 to 10 wakes.');
    // Asked before any wait: stopping the turn clears its mark, but not a call already made.
    if (mode !== 'notify' && typeof caller === 'string' && this.host.isAutoFixTurn(caller))
      throw new Error(`Auto-fix started this turn, so it cannot be turned on in it. ${BY_USER}`);
    const cwd = this.host.cwd(appSessionId);
    if (!cwd) throw new Error('Open the chat in its repository to watch a pull request.');
    const known = isNamed && followed.length === 1 ? followed[0].saved.prUrl : undefined;
    const prUrl = named ?? known ?? (await this.find(cwd, prNumber));
    this.assertOpen();
    assertCurrent?.();
    if (this.host.cwd(appSessionId) !== cwd)
      throw new Error('The chat closed or moved while its pull request was looked up.');
    if (mode !== 'notify' && this.observed.has(prUrl))
      throw new Error('Bot already fixes this pull request.');
    const watch = this.watches.get(prUrl) ?? newWatch(newRecord(prUrl));
    const holder = watch.saved.autoFix?.appSessionId;
    if (mode !== 'notify' && caller !== undefined && holder && holder !== appSessionId)
      throw new Error(`Another chat has Auto-fix on for this PR. ${BY_USER}`);
    if (!watch.saved.chats.includes(appSessionId)) watch.saved.chats.push(appSessionId);
    if (mode === 'notify') this.disarm(watch, appSessionId);
    else arm(watch, input, caller);
    // The caller hears when it cannot be saved, rather than losing it at the next restart.
    this.store.save(watch.saved);
    this.watches.set(prUrl, watch);
    this.publish(watch);
    await this.check();
    return this.status(appSessionId);
  }

  /**
   * Shows an owner its PR at every check, starting now. Returns how to stop. Only
   * one may fix a PR, so Auto-fix goes off for a chat that turned it on meanwhile.
   */
  observe(prUrl: string, observer: PrObserver): () => void {
    const entry: Observed = { observer };
    this.observed.set(prUrl, entry);
    const watch = this.watches.get(prUrl);
    if (watch?.saved.autoFix) this.disarm(watch, watch.saved.autoFix.appSessionId);
    void this.check();
    return () => {
      if (this.observed.get(prUrl) === entry) this.observed.delete(prUrl);
    };
  }

  /** Reads what changed on every watched PR now. */
  async check(): Promise<void> {
    // A pass already under way may have asked GitHub before this PR joined it.
    await this.polling;
    await this.poll();
  }

  /** The chat, or any chat when capacity frees up, may now take the wake it was too busy for. */
  available(appSessionId?: string): void {
    const held = [...this.watches.values()].filter(
      ({ saved, heldUntil }) =>
        heldUntil > this.now() && (!appSessionId || saved.autoFix?.appSessionId === appSessionId),
    );
    if (held.length === 0) return;
    for (const watch of held) watch.heldUntil = 0;
    void this.check();
  }

  /** Catches up at once when the Mac slept through a check, since timers stop while it sleeps. */
  resume(): void {
    if (this.timer && this.now() >= this.nextPollAt) void this.poll();
  }

  /** Drops chats that can no longer watch. One that only cannot be found right now stays. */
  reconcile(): void {
    const chats = new Set([...this.watches.values()].flatMap(({ saved }) => saved.chats));
    for (const id of chats) if (this.host.cwd(id) === null) this.remove(id);
  }

  remove(appSessionId: string): void {
    for (const watch of this.followed(appSessionId)) this.unfollow(watch, appSessionId);
  }

  private followed(appSessionId: string): Watch[] {
    return [...this.watches.values()].filter(({ saved }) => saved.chats.includes(appSessionId));
  }

  private async find(cwd: string, prNumber: number | undefined): Promise<string> {
    try {
      const pr = readPullRequest(
        await viewPr(this.run, prNumber?.toString(), cwd, this.stop.signal),
      );
      if ('url' in pr && githubPrUrl.test(pr.url)) return pr.url;
    } catch (error) {
      throw new Error(pollError(error));
    }
    throw new Error('DROIDEX can only watch pull requests on github.com.');
  }

  private unfollow(watch: Watch, appSessionId: string): void {
    const { saved } = watch;
    saved.chats = saved.chats.filter((id) => id !== appSessionId);
    if (saved.autoFix?.appSessionId === appSessionId) saved.autoFix = undefined;
    if (saved.chats.length > 0) {
      this.changed(watch);
      return;
    }
    this.watches.delete(saved.prUrl);
    this.write(() => {
      this.store.delete(saved.prUrl);
    });
    this.host.emit({ type: 'pr_watch.updated', prUrl: saved.prUrl, watch: null });
  }

  private disarm(watch: Watch, appSessionId: string): void {
    if (watch.saved.autoFix?.appSessionId !== appSessionId) return;
    watch.saved.autoFix = undefined;
    this.changed(watch);
  }

  private poll(): Promise<void> {
    this.polling ??= this.pollOpen().finally(() => {
      this.polling = undefined;
      this.schedule();
    });
    return this.polling;
  }

  private async pollOpen(): Promise<void> {
    const open = [...this.watches.values()].filter(isOpen);
    const observed = [...this.observed];
    const urls = new Set([...open.map(({ saved }) => saved.prUrl), ...this.observed.keys()]);
    if (urls.size === 0 || this.stop.signal.aborted) return;
    let probes: Map<string, string>;
    try {
      probes = await probePrs(this.run, [...urls], this.stop.signal);
      this.failedPolls = 0;
    } catch (error) {
      this.failedPolls++;
      for (const watch of open) this.unread(watch, error);
      for (const [url, entry] of observed)
        if (this.isObserved(url, entry)) entry.observer.unread(error);
      return;
    }
    const reads = new Map<string, Promise<PrSnapshot>>();
    const readOnce = (url: string) => {
      const read = reads.get(url) ?? readPrSnapshot(this.run, url, this.stop.signal);
      reads.set(url, read);
      return read;
    };
    for (const watch of open) await this.read(watch, probes.get(watch.saved.prUrl), readOnce);
    for (const [url, entry] of observed) await this.show(url, entry, probes.get(url), readOnce);
  }

  private async show(
    url: string,
    entry: Observed,
    probe: string | undefined,
    readPr: ReadPr,
  ): Promise<void> {
    if (!this.isObserved(url, entry)) return;
    try {
      if (probe === undefined) throw new Error(`GitHub did not answer for ${url}.`);
      // GitHub works out whether a PR can merge only once asked, which the probe leaves out.
      if (!entry.pr || probe !== entry.probe || entry.pr.mergeable === 'UNKNOWN') {
        entry.pr = await readPr(url);
        entry.probe = probe;
      }
    } catch (error) {
      if (this.isObserved(url, entry)) entry.observer.unread(error);
      return;
    }
    if (this.isObserved(url, entry)) entry.observer.read(entry.pr);
  }

  private isObserved(url: string, entry: Observed): boolean {
    return !this.stop.signal.aborted && this.observed.get(url) === entry;
  }

  private async read(watch: Watch, probe: string | undefined, readPr: ReadPr): Promise<void> {
    const { saved } = watch;
    // Without a read in memory, a wake has nothing to say and running checks nothing to time.
    const needsRead = !watch.pr && (!!saved.autoFix || (saved.checks?.pending ?? 0) > 0);
    if (probe === undefined) {
      this.unread(watch, undefined);
      return;
    }
    try {
      if (probe !== saved.probe || needsRead) {
        // A wake still on its way would now say something out of date.
        watch.pr = undefined;
        const pr = await readPr(saved.prUrl);
        if (!this.isCurrent(watch)) return;
        watch.pr = pr;
        saved.probe = probe;
        saved.title = pr.title;
        saved.prState = pr.state;
        saved.isDraft = pr.isDraft;
        saved.reviewRequired = pr.reviewDecision === 'REVIEW_REQUIRED';
        saved.headRefOid = pr.headRefOid;
        saved.checks = pr.counts;
        saved.unresolvedThreads = new Set(pr.threads.map(({ threadId }) => threadId)).size;
      }
    } catch (error) {
      this.unread(watch, error);
      return;
    }
    if (!this.isCurrent(watch)) return;
    watch.readError = undefined;
    saved.lastCheckedAt = this.now();
    if (watch.pr) this.settle(watch, watch.pr);
    this.changed(watch);
  }

  private unread(watch: Watch, error: unknown): void {
    if (!this.isCurrent(watch)) return;
    watch.readError = pollError(error);
    this.publish(watch);
  }

  /** Marks what is new for the chats, and wakes the one Auto-fix is on for once it is all in. */
  private settle(watch: Watch, pr: PrSnapshot): void {
    const { saved } = watch;
    const fix = saved.autoFix;
    const provider = fix && this.host.chatProvider?.(fix.appSessionId);
    const news = pr.state === 'OPEN' ? prNews(pr, this.now(), !!provider) : [];
    const keys = pr.state === 'OPEN' ? news.map(({ key }) => key) : [`ended:${pr.state}`];
    const announced = saved.announced;
    if (announced && keys.some((key) => !announced.includes(key))) saved.newsAt = this.now();
    saved.announced = keys;
    if (pr.state !== 'OPEN') {
      // Its chats keep the card; there is nothing left to watch or fix.
      saved.autoFix = undefined;
      watch.settling = false;
      watch.pr = undefined;
      return;
    }
    // A rerun temporarily removes the result, not the fact that this chat heard it.
    const current = new Set(keys);
    if (!fix || provider) {
      current.add(`passed:${pr.headRefOid}`);
      current.add(`none:${pr.headRefOid}`);
    }
    saved.handled = saved.handled.filter((key) => current.has(key));
    if (!fix) return;
    if (this.mayWake(fix) === false) {
      saved.autoFix = undefined;
      watch.settling = false;
      return;
    }
    if (fix.fresh) {
      saved.handled = startOver(saved.handled, news, pr, !provider && !fix.once);
      fix.fresh = false;
    }
    const due = news.filter((item) => {
      // The chat gets one complete report. A stalled job is still pending.
      if (fix.once && provider) return !pr.counts.pending && !isAnswered(item, pr);
      if (fix.once && !isCiNews(item)) return false;
      return (fix.once && !pr.counts.pending) || !saved.handled.includes(item.key);
    });
    watch.settling = due.length > 0;
    if (fix.pausedReason || this.waking.has(saved.prUrl) || due.length === 0) return;
    if (provider && this.now() - pr.lastReviewAt < REVIEW_QUIET_MS) return;
    if (watch.heldUntil > this.now() || !isSettled(due, pr, this.now())) return;
    if (fix.once && provider && pr.mergeable === 'UNKNOWN') {
      // The probe only sees conflicts. Force a fresh read on the next poll.
      watch.pr = undefined;
      return;
    }
    void this.wake(watch, fix, pr, due, provider);
  }

  private async wake(
    watch: Watch,
    fix: AutoFix,
    pr: PrSnapshot,
    due: PrNews[],
    provider?: ProviderKind,
  ): Promise<void> {
    const { saved } = watch;
    const { appSessionId } = fix;
    // A newer read may have a new commit or lack the failure, so its own check wakes the chat.
    const isCurrent = () =>
      this.isCurrent(watch) &&
      watch.pr === pr &&
      saved.autoFix === fix &&
      this.host.chatProvider?.(appSessionId) === provider &&
      this.mayWake(fix) === true;
    if (!isCurrent()) return;
    this.waking.add(saved.prUrl);
    // Only Claude forces an approval before native grants can run a shell command.
    const merge =
      provider === 'claude'
        ? `gh pr merge ${saved.prUrl} --match-head-commit ${pr.headRefOid}`
        : undefined;
    const report = provider && fix.once;
    let receipt: AutomationDeliveryReceipt;
    try {
      if (provider && !/^[a-f0-9]+$/i.test(pr.headRefOid))
        throw new Error('Invalid pull request head.');
      let prompt: string;
      if (report) prompt = reportPrompt(pr, due, merge);
      else {
        const failures = due.flatMap((item) => (item.kind === 'failed' ? [item.check] : []));
        await attachFailureLogs(this.run, undefined, saved.prUrl, failures, this.stop.signal).catch(
          () => undefined,
        );
        const outsiders = await outsidersOf(this.run, saved.prUrl, saidIn(due), this.stop.signal);
        const task = fix.once ? REPORT_TASK : fixTask(merge);
        prompt = newsPrompt(pr, due, task, outsiders);
      }
      receipt = isCurrent()
        ? await this.host.deliver(appSessionId, prompt, isCurrent, merge)
        : { status: 'cancelled' };
    } catch (error) {
      receipt = { status: 'unavailable', error: errMsg(error) };
    }
    watch.wakeError = undefined;
    if (receipt.status === 'accepted' || receipt.status === 'unknown') {
      // If Auto-fix was turned on again meanwhile, here or in another chat, that one still has to hear it.
      if (saved.autoFix === fix) {
        for (const item of due) if (!report || isCiNews(item)) saved.handled.push(item.key);
        watch.settling = false;
        countWake(fix, due, receipt);
        if (fix.pausedReason) saved.newsAt = this.now();
        // Hearing that checks are stuck is not yet hearing that they finished.
        if (fix.once && pr.counts.pending === 0) saved.autoFix = undefined;
      }
    } else if (receipt.status !== 'cancelled') {
      watch.heldUntil = this.now() + RETRY_MS;
      if (receipt.status === 'unavailable') watch.wakeError = receipt.error;
    }
    if (receipt.status === 'accepted') {
      this.changed(watch);
      await receipt.settled.catch(() => undefined);
    }
    this.waking.delete(saved.prUrl);
    // A chat may have taken the PR over with a new watch meanwhile.
    this.changed(this.watches.get(saved.prUrl) ?? watch);
    // The turn may have pushed, and news may have come in while it ran.
    if (!report && receipt.status === 'accepted') await this.check();
  }

  /** False once the chat lost its right to be woken, undefined while that cannot be told. */
  private mayWake(fix: AutoFix): boolean | undefined {
    const cwd = this.host.cwd(fix.appSessionId);
    if (!cwd) return cwd === null ? false : undefined;
    if (fix.userManaged && !fix.outsideClientId) return true;
    return this.host.canRunOutsideWatch(fix.appSessionId, fix.outsideClientId);
  }

  private schedule(): void {
    clearTimeout(this.timer);
    const paces = [
      ...[...this.watches.values()].filter(isOpen).map((watch) => this.pace(watch)),
      ...[...this.observed.values()].map(({ pr }) => this.paceObserved(pr)),
    ];
    if (this.stop.signal.aborted || paces.length === 0) return;
    const delay =
      this.failedPolls > 0
        ? Math.min(MINUTE * 2 ** this.failedPolls, 15 * MINUTE)
        : Math.min(...paces);
    this.nextPollAt = this.now() + delay;
    this.timer = setTimeout(() => void this.poll(), delay).unref();
  }

  /** Every minute while something is about to change, slower while only a person can change it. */
  private pace({ saved, pr, settling, heldUntil }: Watch): number {
    if (pr && ciPhase(pr, this.now()) === 'running') return MINUTE;
    const fix = saved.autoFix;
    if (!fix || fix.pausedReason) return 5 * MINUTE;
    if (fix.once && this.host.chatProvider?.(fix.appSessionId))
      return settling && !pr ? MINUTE : 5 * MINUTE;
    return settling && heldUntil <= this.now() ? MINUTE : 3 * MINUTE;
  }

  private paceObserved(pr: PrSnapshot | undefined): number {
    const now = this.now();
    return pr && isSettled(prNews(pr, now), pr, now) ? 3 * MINUTE : MINUTE;
  }

  private isCurrent(watch: Watch): boolean {
    return !this.stop.signal.aborted && this.watches.get(watch.saved.prUrl) === watch;
  }

  private assertOpen(): void {
    if (this.stop.signal.aborted) throw new Error('DROIDEX is shutting down.');
  }

  private changed(watch: Watch): void {
    if (!this.isCurrent(watch)) return;
    this.write(() => {
      this.store.save(watch.saved);
    });
    this.publish(watch);
  }

  // A watch that cannot be saved still runs; it only starts from its last save after a restart.
  private write(change: () => void): void {
    try {
      change();
    } catch (error) {
      console.error(`Could not save a PR watch: ${errMsg(error)}`);
    }
  }

  private publish(watch: Watch): void {
    const { prUrl } = watch.saved;
    this.host.emit({ type: 'pr_watch.updated', prUrl, watch: view(watch, this.waking) });
  }
}

function newRecord(prUrl: string): StoredPrWatch {
  return { prUrl, prNumber: Number(githubPrUrl.exec(prUrl)?.[1]), chats: [], handled: [] };
}

function newWatch(saved: StoredPrWatch): Watch {
  return { saved, settling: false, heldUntil: 0 };
}

function isOpen({ saved }: Watch): boolean {
  return saved.prState === undefined || saved.prState === 'OPEN';
}

/** Turns Auto-fix on for the chat. An agent cannot start its own spent wakes over by asking again. */
function arm(
  watch: Watch,
  { appSessionId, mode, maxWakes, resetCap }: Omit<PrWatchSet, 'type'>,
  caller: SessionCaller | undefined,
): void {
  const { saved } = watch;
  const prior = saved.autoFix;
  const own = prior?.appSessionId === appSessionId ? prior : undefined;
  const byAgent = typeof caller === 'string';
  const kept = resetCap || (caller === undefined && !own) ? undefined : prior;
  const once = mode === 'once';
  saved.autoFix = {
    appSessionId,
    once,
    maxWakes: maxWakes ?? kept?.maxWakes ?? DEFAULT_WAKES,
    wakesUsed: kept?.wakesUsed ?? 0,
    pausedReason: kept?.pausedReason,
    fresh: !own || own.fresh || !!resetCap || own.once !== once,
    outsideClientId: byAgent ? own?.outsideClientId : caller?.clientId,
    userManaged: caller === undefined || (byAgent && !!own?.userManaged),
  };
  // A PR that ended may have been reopened, which only a read can say.
  if (!isOpen(watch)) saved.prState = undefined;
  watch.heldUntil = 0;
}

/** Retry outstanding problems, but don't repeat a green result the chat already heard. */
function startOver(
  handled: string[],
  news: PrNews[],
  pr: PrSnapshot,
  skipPassed: boolean,
): string[] {
  const kept = handled.filter((key) => /^(comment|review|passed|none):/.test(key));
  const old = news.filter((item) => isAnswered(item, pr) || (skipPassed && item.kind === 'passed'));
  return [...new Set([...kept, ...old.map(({ key }) => key)])];
}

function countWake(fix: AutoFix, due: PrNews[], receipt: AutomationDeliveryReceipt): void {
  // Hearing that checks passed is not an attempt at a fix.
  if (due.some(({ kind }) => kind !== 'passed' && kind !== 'none')) fix.wakesUsed++;
  if (receipt.status === 'unknown') fix.pausedReason = receipt.error;
  else if (fix.wakesUsed >= fix.maxWakes)
    fix.pausedReason = `Paused after ${String(fix.maxWakes)} tries`;
}

/** What the chats see of a watch, without what the watcher remembers for itself. */
function view(
  { saved, readError, settling, wakeError }: Watch,
  waking: ReadonlySet<string>,
): PrWatch {
  const fix = saved.autoFix;
  return {
    prUrl: saved.prUrl,
    prNumber: saved.prNumber,
    chats: saved.chats,
    title: saved.title,
    prState: saved.prState,
    isDraft: saved.isDraft,
    reviewRequired: saved.reviewRequired,
    headRefOid: saved.headRefOid,
    checks: saved.checks,
    unresolvedThreads: saved.unresolvedThreads,
    lastCheckedAt: saved.lastCheckedAt,
    newsAt: saved.newsAt,
    lastError: readError,
    autoFix: fix && {
      appSessionId: fix.appSessionId,
      status: fixStatus(fix, waking.has(saved.prUrl), settling),
      once: fix.once || undefined,
      maxWakes: fix.maxWakes,
      wakesUsed: fix.wakesUsed,
      pausedReason: fix.pausedReason,
      error: wakeError,
    },
  };
}

function fixStatus(fix: AutoFix, waking: boolean, settling: boolean) {
  if (waking) return 'fixing';
  if (fix.pausedReason) return 'paused';
  return settling ? 'settling' : 'watching';
}
