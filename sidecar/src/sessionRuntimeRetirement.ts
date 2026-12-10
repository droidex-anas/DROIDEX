// Provider runtimes cost hundreds of MiB each; keep at most one settled
// off-screen runtime live, releasing the longest idle first. History survives.
import type { LiveSession } from './SessionLifecycle.js';
import type { SessionPhase } from '@droidex/protocol';
import { OwnedProcessesFoundError } from './processes/processTermination.js';
import { RuntimeRetirementTimer } from './runtimeRetirementTimer.js';

// One recently idle off-screen runtime retains a 5-minute budget; selecting a
// released chat warms its runtime while the user types (sessionRuntimeWarmUp).
export const SESSION_RUNTIME_IDLE_RETIREMENT_MS = 5 * 60_000;
const SESSION_RUNTIME_IDLE_LIMIT = 1;
// A failed close must not retry and emit diagnostics every turn of the event loop.
const SESSION_RUNTIME_RELEASE_RETRY_MS = 5 * 60_000;
// A fresh process-ownership probe that spots unpublished agent work backs off
// long enough for the monitor to publish it (or for a short command to exit).
const SESSION_RUNTIME_PROCESS_RETRY_MS = 10_000;

// `streaming` is the authority on whether a turn is in flight: nothing moves a
// settled session out of 'running' or 'planning'. These phases mean the session
// is holding an unanswered provider request instead.
const UNANSWERED_PHASES = new Set<SessionPhase>([
  'intake',
  'awaiting_plan_approval',
  'awaiting_run_start',
  'initializing',
]);

export interface SessionRetirementFacts {
  appSessionId: string;
  idleSince: number;
  phase: SessionPhase;
  streaming: boolean;
  compacting: boolean;
  queuedSends: number;
  interrupting: boolean;
  closing: boolean;
  coolingDown: boolean;
  onScreen: boolean;
  windowHidden?: boolean;
  hasUnsettledChildren: boolean;
  hasOpenBrowser: boolean;
  hasPendingSettings: boolean;
  hasAgentProcesses: boolean;
  hasLiveVoice: boolean;
}

// Every path that could still produce output, own unsaved user intent, or lose
// a resource the user would notice must have settled. Retiring runs the same
// close as an explicit session close, which takes the child subtree and the
// embedded browser with it.
function isRetirableSession(facts: SessionRetirementFacts): boolean {
  return (
    (!facts.onScreen || facts.windowHidden === true) &&
    !UNANSWERED_PHASES.has(facts.phase) &&
    !facts.streaming &&
    !facts.compacting &&
    !facts.interrupting &&
    !facts.closing &&
    facts.queuedSends === 0 &&
    !facts.hasUnsettledChildren &&
    !facts.hasOpenBrowser &&
    !facts.hasPendingSettings &&
    // Retiring would kill the dev server or build watcher the agent started
    // and the user is still using.
    !facts.hasAgentProcesses &&
    // A conversation can run for a long time without a turn: the user is
    // talking to this chat, however idle its transcript looks.
    !facts.hasLiveVoice
  );
}

// The runtime the next sweep would release first, other than the one a
// delivery is about to resume.
function oldestRetirableSession(
  facts: Iterable<SessionRetirementFacts>,
  excludedAppSessionId: string,
): SessionRetirementFacts | undefined {
  let oldest: SessionRetirementFacts | undefined;
  for (const session of facts) {
    if (session.appSessionId === excludedAppSessionId || session.coolingDown) continue;
    if (session.onScreen || !isRetirableSession(session)) continue;
    if (!oldest || session.idleSince < oldest.idleSince) oldest = session;
  }
  return oldest;
}

function isDueForRetirement(facts: SessionRetirementFacts, now: number, idleMs: number): boolean {
  // Monotonic activity timestamps can lead the wall clock by a tick.
  return isRetirableSession(facts) && Math.max(0, now - facts.idleSince) >= idleMs;
}

// A sidecar restart takes every provider process, browser, and pending edit
// with it, so a journalled session reaches the next boot with those facts
// settled by construction. Idleness, the phase it exited in, and its children's
// last known status are the three that survive, and adoption can read all
// three. Stating them here lets adoption ask these rules whether resurrecting a
// session would only spawn a process the first sweep releases, instead of
// holding a second opinion about what is worth resuming.
export function adoptedSessionFacts(identity: {
  appSessionId: string;
  phase: SessionPhase;
  streaming: boolean;
  lastActiveAt: number;
  hasUnsettledChildren: boolean;
}): SessionRetirementFacts {
  return {
    appSessionId: identity.appSessionId,
    idleSince: identity.lastActiveAt,
    phase: identity.phase,
    streaming: identity.streaming,
    hasUnsettledChildren: identity.hasUnsettledChildren,
    compacting: false,
    queuedSends: 0,
    interrupting: false,
    closing: false,
    coolingDown: false,
    onScreen: false,
    hasOpenBrowser: false,
    hasPendingSettings: false,
    // A restart took every process the previous run had spawned with it.
    hasAgentProcesses: false,
    hasLiveVoice: false,
  };
}

export function retirableSessions(
  facts: Iterable<SessionRetirementFacts>,
  now: number,
  idleMs: number,
): string[] {
  const offScreen: SessionRetirementFacts[] = [];
  const hiddenOnScreen: SessionRetirementFacts[] = [];
  for (const session of facts) {
    if (!isRetirableSession(session)) continue;
    if (session.onScreen) hiddenOnScreen.push(session);
    else offScreen.push(session);
  }
  offScreen.sort((a, b) => a.idleSince - b.idleSince);
  const excess = offScreen.length - SESSION_RUNTIME_IDLE_LIMIT;
  // A failed release leaves a live runtime; release the next-oldest instead.
  const selected = offScreen
    .filter((session) => !session.coolingDown)
    .filter((session, index) => index < excess || isDueForRetirement(session, now, idleMs));
  // Hidden on-screen panes keep their idle grace (avoiding churn on a brief
  // window switch) and retire once the idle budget elapses while hidden.
  for (const session of hiddenOnScreen) {
    if (!session.coolingDown && isDueForRetirement(session, now, idleMs)) {
      selected.push(session);
    }
  }
  selected.sort((a, b) => a.idleSince - b.idleSince);
  return selected.map((session) => session.appSessionId);
}

export function nextSessionRetirementAt(
  facts: Iterable<SessionRetirementFacts>,
  now: number,
  idleMs: number,
): number | undefined {
  let earliest: number | undefined;
  let offScreenCount = 0;
  let hasActiveOffScreen = false;
  for (const session of facts) {
    if (!isRetirableSession(session)) continue;
    if (!session.onScreen) {
      offScreenCount++;
      if (!session.coolingDown) hasActiveOffScreen = true;
    }
    if (session.coolingDown) continue;
    const dueAt = session.idleSince + idleMs;
    if (earliest === undefined || dueAt < earliest) earliest = dueAt;
  }
  if (offScreenCount > SESSION_RUNTIME_IDLE_LIMIT && hasActiveOffScreen) return now;
  return earliest;
}

export interface SessionRuntimeRetirementDependencies {
  liveSessions: () => readonly LiveSession[];
  // Null until the renderer first reports what is on screen.
  onScreenAppSessionIds: () => ReadonlySet<string> | null;
  // True while the desktop window is hidden/minimized or in low-power tier.
  isWindowHidden?: () => boolean;
  hasUnsettledChildren: (appSessionId: string) => boolean;
  hasOpenBrowser: (appSessionId: string) => boolean;
  hasPendingSettings: (appSessionId: string) => boolean;
  hasAgentProcesses: (appSessionId: string) => boolean;
  hasOwnedProcesses: (appSessionId: string) => Promise<boolean>;
  hasLiveVoice: (appSessionId: string) => boolean;
  retire: (appSessionId: string) => Promise<void>;
  emitError: (appSessionId: string, message: string) => void;
  idleMs: number;
  now: () => number;
}

export class SessionRuntimeRetirement {
  private readonly timer = new RuntimeRetirementTimer(() => {
    void this.sweep();
  });
  // When each session left the screen. A session read for twenty minutes
  // without a reply must not count as idle for those twenty minutes.
  private readonly leftScreenAt = new Map<string, number>();
  private readonly releaseRetryAt = new Map<string, number>();
  private wasHidden = false;
  private stopped = false;
  private sweeping: Promise<void> | null = null;

  constructor(private readonly dependencies: SessionRuntimeRetirementDependencies) {}

  // `previouslyOnScreen` is the report this owner is replacing; the dependency
  // already returns the new one.
  noteOnScreen(previouslyOnScreen: ReadonlySet<string> | null): void {
    const onScreen = this.dependencies.onScreenAppSessionIds() ?? new Set<string>();
    const hidden = this.dependencies.isWindowHidden?.() ?? false;
    const now = this.dependencies.now();
    for (const appSessionId of previouslyOnScreen ?? []) {
      if (!onScreen.has(appSessionId)) this.leftScreenAt.set(appSessionId, now);
    }
    if (hidden) {
      for (const appSessionId of onScreen) {
        if (!this.wasHidden || !previouslyOnScreen?.has(appSessionId)) {
          this.leftScreenAt.set(appSessionId, now);
        }
      }
    } else {
      for (const appSessionId of onScreen) this.leftScreenAt.delete(appSessionId);
    }
    this.wasHidden = hidden;
    this.arm();
  }

  arm(): void {
    if (this.stopped) {
      this.timer.cancel();
      return;
    }
    const now = this.dependencies.now();
    let dueAt = nextSessionRetirementAt(this.facts(now), now, this.dependencies.idleMs);
    for (const retryAt of this.releaseRetryAt.values()) {
      if (retryAt > now && (dueAt === undefined || retryAt < dueAt)) dueAt = retryAt;
    }
    this.timer.armFor(dueAt, now);
  }

  stop(): void {
    this.stopped = true;
    this.wasHidden = false;
    this.timer.cancel();
    this.leftScreenAt.clear();
    this.releaseRetryAt.clear();
  }

  armedFor(): number | undefined {
    return this.timer.armedFor();
  }

  // Explicit cleanup may release a settled runtime before its idle budget ends,
  // but only under the same ownership rules that protect active work.
  async releaseIfRetirable(appSessionId: string, requireActive?: () => void): Promise<boolean> {
    const onScreen = this.dependencies.onScreenAppSessionIds();
    if (!onScreen) return false;
    const live = this.dependencies
      .liveSessions()
      .find((session) => session.summary.appSessionId === appSessionId);
    if (!live) return false;
    const initial = this.describe(live, onScreen, this.dependencies.now());
    if (initial.onScreen || !isRetirableSession(initial)) return false;
    if (await this.dependencies.hasOwnedProcesses(appSessionId)) return false;
    requireActive?.();
    const currentScreen = this.dependencies.onScreenAppSessionIds();
    const current = currentScreen
      ? this.describe(live, currentScreen, this.dependencies.now())
      : undefined;
    if (
      this.stopped ||
      !current ||
      !this.dependencies.liveSessions().includes(live) ||
      current.onScreen ||
      !isRetirableSession(current)
    )
      return false;
    try {
      await this.dependencies.retire(appSessionId);
      return true;
    } catch (error) {
      if (error instanceof OwnedProcessesFoundError) {
        this.deferOwnedProcesses(appSessionId, live, true);
        return false;
      }
      throw error;
    }
  }

  // Release settled off-screen runtimes over the cap or past the idle budget.
  // The transcript, history, and sidebar entry survive, and the release writes
  // nothing to the chat: selecting it warms the runtime again before a send.
  sweep(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    this.sweeping = this.sweepOnce().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  // A delivery that has to resume a chat when no runtime is free releases the
  // longest-idle one instead of waiting for the next sweep.
  async releaseOldestForCapacity(excludedAppSessionId: string): Promise<boolean> {
    const d = this.dependencies;
    const tried = new Set<string>([excludedAppSessionId]);
    while (!this.isStopped()) {
      const candidate = oldestRetirableSession(
        this.facts(d.now()).filter((session) => !tried.has(session.appSessionId)),
        excludedAppSessionId,
      );
      if (!candidate) return false;
      tried.add(candidate.appSessionId);
      const live = await this.probeRetirableLive(candidate.appSessionId, true);
      if (!live || !this.isStillCapacityCandidate(live)) continue;
      try {
        await d.retire(candidate.appSessionId);
        return true;
      } catch (error) {
        if (error instanceof OwnedProcessesFoundError) {
          this.deferOwnedProcesses(candidate.appSessionId, live, true);
          continue;
        }
        this.releaseRetryAt.set(candidate.appSessionId, d.now() + SESSION_RUNTIME_RELEASE_RETRY_MS);
        this.arm();
        d.emitError(
          candidate.appSessionId,
          `Could not release this session's idle runtime: ${error instanceof Error ? error.message : String(error)}`,
        );
        return false;
      }
    }
    return false;
  }

  private async sweepOnce(): Promise<void> {
    const d = this.dependencies;
    const startedAt = d.now();
    for (const appSessionId of retirableSessions(this.facts(startedAt), startedAt, d.idleMs)) {
      if (this.isStopped()) break;
      // Each release awaits, and a prompt can reach a session still waiting in
      // this queue during that window, so the decision is taken again here.
      const beforeProbe = d.now();
      if (!retirableSessions(this.facts(beforeProbe), beforeProbe, d.idleMs).includes(appSessionId))
        continue;
      const live = await this.probeRetirableLive(appSessionId, false);
      if (!live) continue;
      const afterProbe = d.now();
      if (!retirableSessions(this.facts(afterProbe), afterProbe, d.idleMs).includes(appSessionId))
        continue;
      try {
        await d.retire(appSessionId);
      } catch (error) {
        if (error instanceof OwnedProcessesFoundError) {
          this.deferOwnedProcesses(appSessionId, live, false);
          continue;
        }
        this.releaseRetryAt.set(appSessionId, d.now() + SESSION_RUNTIME_RELEASE_RETRY_MS);
        d.emitError(
          appSessionId,
          `Could not release this session's idle runtime: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    // The sweep supersedes wakeups armed while a release was pending.
    this.timer.cancel();
    this.arm();
  }

  // Runs fresh process-ownership discovery before automatic retirement; returns
  // the same live session only when it is still live and owns no processes.
  private async probeRetirableLive(
    appSessionId: string,
    rearmOnOwned: boolean,
  ): Promise<LiveSession | undefined> {
    const d = this.dependencies;
    const live = this.findLive(appSessionId);
    if (!live) return undefined;
    if (await d.hasOwnedProcesses(appSessionId)) {
      this.deferOwnedProcesses(appSessionId, live, rearmOnOwned);
      return undefined;
    }
    return !this.isStopped() && this.findLive(appSessionId) === live ? live : undefined;
  }

  private deferOwnedProcesses(
    appSessionId: string,
    live: LiveSession,
    rearmOnOwned: boolean,
  ): void {
    if (this.isStopped() || this.findLive(appSessionId) !== live) return;
    this.releaseRetryAt.set(
      appSessionId,
      this.dependencies.now() + SESSION_RUNTIME_PROCESS_RETRY_MS,
    );
    if (rearmOnOwned) this.arm();
  }

  private isStillCapacityCandidate(live: LiveSession): boolean {
    const onScreen = this.dependencies.onScreenAppSessionIds();
    if (!onScreen) return false;
    const current = this.describe(live, onScreen, this.dependencies.now());
    return !current.onScreen && !current.coolingDown && isRetirableSession(current);
  }

  private isStopped(): boolean {
    return this.stopped;
  }

  private findLive(appSessionId: string): LiveSession | undefined {
    return this.dependencies
      .liveSessions()
      .find((session) => session.summary.appSessionId === appSessionId);
  }

  // Nothing is retirable until the renderer has told us what the user is
  // looking at: without that signal we cannot tell a background session from
  // the one on screen.
  private facts(now: number): SessionRetirementFacts[] {
    const live = this.dependencies.liveSessions();
    this.forgetClosedSessions(live);
    const onScreen = this.dependencies.onScreenAppSessionIds();
    if (!onScreen) return [];
    return live.map((session) => this.describe(session, onScreen, now));
  }

  private describe(
    live: LiveSession,
    onScreen: ReadonlySet<string>,
    now: number,
  ): SessionRetirementFacts {
    const d = this.dependencies;
    const appSessionId = live.summary.appSessionId;
    return {
      appSessionId,
      idleSince: Math.max(live.summary.updatedAt, this.leftScreenAt.get(appSessionId) ?? 0),
      phase: live.summary.phase,
      streaming: live.turn.streaming || live.summary.streaming === true,
      compacting: live.compacting === true || live.autoCompacting,
      queuedSends: live.turn.pendingSends.length,
      interrupting: live.turn.interrupting || live.turn.interruptingToSend,
      closing: live.turn.closeMode !== undefined,
      coolingDown: (this.releaseRetryAt.get(appSessionId) ?? 0) > now,
      onScreen: onScreen.has(appSessionId),
      windowHidden: d.isWindowHidden?.() ?? false,
      hasUnsettledChildren: d.hasUnsettledChildren(appSessionId),
      hasOpenBrowser: d.hasOpenBrowser(appSessionId),
      hasPendingSettings: d.hasPendingSettings(appSessionId),
      hasAgentProcesses: d.hasAgentProcesses(appSessionId),
      hasLiveVoice: d.hasLiveVoice(appSessionId),
    };
  }

  private forgetClosedSessions(live: readonly LiveSession[]): void {
    if (this.leftScreenAt.size === 0 && this.releaseRetryAt.size === 0) return;
    const open = new Set(live.map((session) => session.summary.appSessionId));
    for (const timestamps of [this.leftScreenAt, this.releaseRetryAt]) {
      for (const appSessionId of timestamps.keys()) {
        if (!open.has(appSessionId)) timestamps.delete(appSessionId);
      }
    }
  }
}
