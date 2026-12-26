import type { AutomationDeliveryReceipt } from '../automations/types.js';
import { wakePrompt } from './projectMessages.js';
import type { ProjectService } from './ProjectService.js';
import { errorMessage } from './projectTools.js';
import type { PullRequestPort, PullRequestReading } from './pullRequests.js';
import type { ProjectWake, PullRequestSeen } from './types.js';

/** Wakes that arrive within this time of each other go to the lead in one turn. */
const COALESCE_MS = 500;
/** The longest a wake waits after deliveries the lead keeps refusing or failing. */
const MAX_REDELIVERY_MS = 60_000;
const PULL_REQUEST_POLL_MS = 3 * 60_000;
/** How long to wait before trying again when a due wake could not be saved. */
const FIRE_RETRY_MS = 30_000;

/** The lead's chat, which step 3 implements: DROIDEX's one way to start a lead turn. */
export interface LeadPort {
  /**
   * Starts a turn that reads `prompt`. `busy` means the lead is mid-turn and
   * the caller must try again; the lead's chat calls `kick` when it frees up.
   */
  deliver(
    projectId: string,
    prompt: string,
    isCurrent: () => boolean,
    autoFix?: boolean,
  ): Promise<AutomationDeliveryReceipt>;
  /** A failure's reset wake came due: the chat it names carries on. */
  resume(projectId: string, appSessionId: string): void;
}

type Projects = Pick<
  ProjectService,
  | 'list'
  | 'find'
  | 'onChange'
  | 'fireDueWakes'
  | 'firePullRequestWake'
  | 'notePullRequest'
  | 'admitAutoFix'
  | 'claimLeadWake'
  | 'isLeadWakeCurrent'
  | 'settleLeadWake'
>;

/** What the queue keeps for one Project: nothing runs here while the Project has nothing to wait for. */
interface Watch {
  /** Steps run one at a time, so a claimed wake is delivered or released before the next claim. */
  steps: Promise<void>;
  coalescing?: NodeJS.Timeout;
  /** The lead chat the turn and the stall belong to. */
  lead?: string;
  /** The lead's running turn; no wake is delivered until it settles. */
  turn?: Promise<void>;
  /** Delivery stopped (the lead was busy, or unavailable) until `kick`. */
  stalled: boolean;
  /** Counts kicks, so one that lands while a delivery is awaiting its receipt is not undone by it. */
  kicks: number;
  /** Failed or at once retried deliveries in a row; each one doubles the wait before the next. */
  refused: number;
  timer?: { handle: NodeJS.Timeout; at: number };
  poll?: NodeJS.Timeout;
  polling: boolean;
  /** The last problem reported for each pull request wake and URL, so a poll that keeps failing says so once. */
  problems: Map<string, string>;
}

/**
 * Runs every wake of every Project's lead: the committed state in
 * ProjectService says what is due, and this class only schedules and delivers it.
 */
export class ProjectWakeQueue {
  private readonly watches = new Map<string, Watch>();
  private unsubscribe?: () => void;
  private closed = false;

  constructor(
    private readonly projects: Projects,
    private readonly lead: LeadPort,
    private readonly pullRequests: PullRequestPort,
    /** A problem the user should hear about: the lead cannot be woken, or a pull request cannot be read. */
    private readonly failed: (projectId: string, message: string) => void,
    private readonly autoFixWatching: (prUrl: string) => boolean,
  ) {}

  /** Picks up what a restart left behind: stored wakes now due, and wakes waiting for the lead. */
  start(): void {
    this.unsubscribe = this.projects.onChange((projectId) => {
      this.react(projectId);
    });
    for (const { id } of this.projects.list()) this.react(id);
  }

  close(): void {
    this.closed = true;
    this.unsubscribe?.();
    for (const id of [...this.watches.keys()]) this.drop(id);
  }

  /** The lead can take a wake again: it finished a turn, or the user continued it. */
  kick(projectId: string): void {
    const watch = this.watches.get(projectId);
    if (watch) {
      watch.stalled = false;
      watch.kicks += 1;
    }
    this.react(projectId);
  }

  private react(projectId: string): void {
    if (this.closed) return;
    const record = this.projects.find(projectId);
    if (!record || record.archivedAt !== undefined) {
      this.drop(projectId);
      return;
    }
    const watch = this.watch(projectId);
    if (watch.lead !== record.lead.appSessionId) {
      // A replaced lead's turn, or its refusal, does not hold its replacement's wakes.
      watch.lead = record.lead.appSessionId;
      watch.turn = undefined;
      watch.stalled = false;
      watch.refused = 0;
      clearTimeout(watch.coalescing);
      watch.coalescing = undefined;
    }
    this.armTimer(projectId, watch, record.wakes);
    this.armPoll(projectId, watch, record.wakes);
    if (record.inbox.length && !watch.turn && !watch.stalled && !watch.coalescing)
      watch.coalescing = setTimeout(
        () => {
          watch.coalescing = undefined;
          watch.steps = watch.steps
            .then(() => this.deliver(projectId, watch))
            .catch((error: unknown) => {
              this.failed(projectId, errorMessage(error));
            });
        },
        Math.min(COALESCE_MS * 2 ** watch.refused, MAX_REDELIVERY_MS),
      );
  }

  private watch(projectId: string): Watch {
    let watch = this.watches.get(projectId);
    if (!watch) {
      watch = {
        steps: Promise.resolve(),
        stalled: false,
        kicks: 0,
        refused: 0,
        polling: false,
        problems: new Map(),
      };
      this.watches.set(projectId, watch);
    }
    return watch;
  }

  private drop(projectId: string): void {
    const watch = this.watches.get(projectId);
    if (!watch) return;
    this.watches.delete(projectId);
    clearTimeout(watch.coalescing);
    clearTimeout(watch.timer?.handle);
    clearInterval(watch.poll);
  }

  /** One timer, for the earliest stored time wake. */
  private armTimer(projectId: string, watch: Watch, wakes: readonly ProjectWake[]): void {
    const times = wakes.flatMap((wake) => (wake.kind === 'time' ? [wake.at] : []));
    const next = times.length ? Math.min(...times) : undefined;
    if (watch.timer?.at === next) return;
    clearTimeout(watch.timer?.handle);
    watch.timer = undefined;
    if (next === undefined) return;
    this.setTimer(projectId, watch, next, Math.max(0, next - Date.now()));
  }

  private setTimer(projectId: string, watch: Watch, at: number, delay: number): void {
    const handle = setTimeout(() => {
      watch.timer = undefined;
      this.projects.fireDueWakes(projectId).then(
        // Nothing may have been due yet; this arms the timer again.
        (resumed) => {
          for (const appSessionId of resumed) this.lead.resume(projectId, appSessionId);
          this.react(projectId);
        },
        (error: unknown) => {
          this.failed(projectId, errorMessage(error));
          // The wake is still due, so waiting avoids retrying in a tight loop.
          if (!this.closed && this.watches.get(projectId) === watch)
            this.setTimer(projectId, watch, at, FIRE_RETRY_MS);
        },
      );
    }, delay);
    watch.timer = { handle, at };
  }

  /** The poll runs only while the Project has a pull request wake. */
  private armPoll(projectId: string, watch: Watch, wakes: readonly ProjectWake[]): void {
    const watching = wakes.some((wake) => wake.kind === 'pull-request');
    let readNow = false;
    if (watching && !watch.poll) {
      watch.poll = setInterval(() => void this.pollPullRequests(projectId), PULL_REQUEST_POLL_MS);
      // Whatever changed while DROIDEX was closed is found at once.
      readNow = true;
    } else if (!watching && watch.poll) {
      clearInterval(watch.poll);
      watch.poll = undefined;
      watch.problems.clear();
    }
    // A pull request watched for the first time is read at once too, so a
    // change before the next poll is not taken for how it started. One that
    // could not be read waits for the next poll.
    const isUnread = (wake: ProjectWake) =>
      wake.kind === 'pull-request' && !wake.seen && !watch.problems.has(problemKey(wake));
    if (readNow || wakes.some(isUnread)) void this.pollPullRequests(projectId);
  }

  private async deliver(projectId: string, watch: Watch): Promise<void> {
    if (this.closed || this.watches.get(projectId) !== watch || watch.turn || watch.stalled) return;
    const kicks = watch.kicks;
    const claimed = await this.projects.claimLeadWake(projectId);
    const record = this.projects.find(projectId);
    if (!claimed.length) return;
    const lead = record?.lead.appSessionId;
    const current = (wake: { id: string }) => this.projects.isLeadWakeCurrent(projectId, wake.id);
    const wakes = claimed.filter(current);
    const isCurrent = () =>
      !this.closed && this.watches.get(projectId) === watch && wakes.every(current);
    let receipt: AutomationDeliveryReceipt = { status: 'cancelled' };
    if (record && wakes.length && isCurrent()) {
      try {
        receipt = await this.lead.deliver(projectId, wakePrompt(wakes), isCurrent);
      } catch (error) {
        receipt = { status: 'unavailable', error: errorMessage(error) };
      }
    }
    const currentBatch = isCurrent();
    if (receipt.status === 'busy' || receipt.status === 'unavailable') {
      if (currentBatch) {
        const retryNow = receipt.status === 'busy' && watch.kicks !== kicks;
        // A lead that fails each delivery at once kicks as it fails: waiting
        // longer each time keeps that from becoming a loop.
        if (retryNow || receipt.status === 'unavailable') watch.refused += 1;
        if (receipt.status === 'unavailable') this.failed(projectId, receipt.error);
        // A kick during a busy delivery says the lead can take it now. A launch
        // that failed kicks as it frees its room, and that is no reason to retry.
        if (retryNow) this.react(projectId);
        else watch.stalled = true;
      }
    } else if (
      receipt.status === 'accepted' &&
      // A lead replaced while this awaited its receipt keeps its turn to itself.
      (lead === undefined || this.projects.find(projectId)?.lead.appSessionId === lead)
    ) {
      watch.refused = 0;
      this.trackTurn(projectId, watch, receipt.settled);
    } else if (receipt.status === 'unknown' && currentBatch) {
      // The lead may have taken these wakes, so they are settled and never sent again.
      this.failed(projectId, receipt.error);
    }
    await this.projects.settleLeadWake(
      projectId,
      claimed.map((wake) => wake.id),
      receipt.status === 'accepted' || receipt.status === 'unknown',
    );
    if (!wakes.length || !currentBatch) this.react(projectId);
  }

  // The PR watch owns retry and persistence. Serialize with inbox claims but never
  // leave a prompt in the inbox that could outlive the watch or reach a new lead.
  autoFix(
    projectId: string,
    id: string,
    prompt: string,
    current: () => boolean,
  ): Promise<AutomationDeliveryReceipt> {
    const watch = this.watches.get(projectId);
    if (!watch) return Promise.resolve({ status: 'cancelled' });
    const attempt = watch.steps.then(async (): Promise<AutomationDeliveryReceipt> => {
      const valid = () =>
        !this.closed && this.watches.get(projectId) === watch && watch.lead === id && current();
      if (!valid()) return { status: 'cancelled' };
      if (
        watch.turn ||
        watch.stalled ||
        this.projects.find(projectId)?.inbox.length ||
        !(await this.projects.admitAutoFix(projectId, id, valid))
      )
        return { status: 'busy', retryOn: 'target' };
      if (!valid()) return { status: 'cancelled' };
      const receipt = await this.lead.deliver(projectId, prompt, valid, true);
      if (receipt.status === 'accepted' && watch.lead === id)
        this.trackTurn(projectId, watch, receipt.settled);
      return receipt;
    });
    watch.steps = attempt.then(
      () => undefined,
      () => undefined,
    );
    return attempt;
  }

  private trackTurn(projectId: string, watch: Watch, settled: Promise<void>) {
    const turn = settled.then(
      () => undefined,
      () => undefined,
    );
    watch.turn = turn;
    void turn.then(() => {
      if (watch.turn !== turn) return;
      watch.turn = undefined;
      this.react(projectId);
    });
  }

  private async pollPullRequests(projectId: string): Promise<void> {
    const watch = this.watches.get(projectId);
    if (!watch || watch.polling) return;
    watch.polling = true;
    try {
      for (const wake of this.projects.find(projectId)?.wakes ?? [])
        if (wake.kind === 'pull-request') await this.pollPullRequest(projectId, watch, wake.id);
    } finally {
      watch.polling = false;
    }
  }

  private async pollPullRequest(projectId: string, watch: Watch, wakeId: string): Promise<void> {
    const find = () => {
      const wake = this.projects.find(projectId)?.wakes.find((known) => known.id === wakeId);
      return wake?.kind === 'pull-request' ? wake : undefined;
    };
    const url = find()?.url;
    if (url === undefined) return;
    const key = problemKey({ id: wakeId, url });
    try {
      const reading = await this.pullRequests.view(url);
      const wake = find();
      if (this.closed || wake?.url !== url) return;
      if (reading.status !== 'ok') {
        this.report(projectId, watch, key, problemText(reading.status, url));
        return;
      }
      watch.problems.delete(key);
      const reasons = changes(wake.seen, reading, this.autoFixWatching(url));
      if (reasons.length)
        await this.projects.firePullRequestWake(
          projectId,
          wakeId,
          url,
          `${url}: ${reasons.join('; ')}.`,
        );
      else if (wake.seen?.checks !== reading.checks || wake.seen.review !== reading.review)
        await this.projects.notePullRequest(projectId, wakeId, url, {
          checks: reading.checks,
          review: reading.review,
        });
    } catch (error) {
      this.report(projectId, watch, key, `Reading ${url} failed: ${errorMessage(error)}`);
    }
  }

  private report(projectId: string, watch: Watch, key: string, problem: string): void {
    if (watch.problems.get(key) === problem) return;
    watch.problems.set(key, problem);
    this.failed(projectId, problem);
  }
}

/** A wake set again for another pull request is one not read yet. */
function problemKey(wake: { id: string; url: string }): string {
  return `${wake.id} ${wake.url}`;
}

/**
 * What a poll shows that the lead asked to hear about. The first poll only
 * records the pull request's state, so a wake never fires for what was
 * already true when it was set. While Auto-fix watches the pull request, the
 * chat it wakes fixes failing checks, so the lead is not woken for them too.
 */
function changes(
  before: PullRequestSeen | undefined,
  reading: Extract<PullRequestReading, { status: 'ok' }>,
  autoFixWatching: boolean,
): string[] {
  if (reading.state !== 'OPEN') return [reading.state === 'MERGED' ? 'merged' : 'closed'];
  if (!before) return [];
  const reasons: string[] = [];
  if (reading.checks === 'failed' && before.checks !== 'failed') {
    if (!autoFixWatching) reasons.push('checks failed');
  } else if (before.checks !== 'passed' && reading.checks === 'passed')
    reasons.push('checks passed');
  if (reading.review !== before.review)
    reasons.push(`review decision is now ${reading.review || 'none'}`);
  return reasons;
}

function problemText(status: 'no-gh' | 'signed-out' | 'no-pr', url: string): string {
  if (status === 'no-gh')
    return 'The GitHub CLI (gh) is not installed, so DROIDEX cannot check pull requests for the lead.';
  if (status === 'signed-out')
    return 'The GitHub CLI (gh) is not signed in, so DROIDEX cannot check pull requests for the lead.';
  return `No pull request was found at ${url}.`;
}
