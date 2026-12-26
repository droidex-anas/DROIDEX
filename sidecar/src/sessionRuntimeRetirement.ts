// Provider runtimes cost hundreds of MiB each; keep at most one settled
// off-screen runtime live, releasing the longest idle first. History survives.
import type { LiveSession } from './SessionLifecycle.js';
import type { SessionPhase } from '@droidex/protocol';
import { OwnedProcessesFoundError } from './processes/processTermination.js';
import { RuntimeRetirementTimer } from './runtimeRetirementTimer.js';

export const SESSION_RUNTIME_IDLE_RETIREMENT_MS = 5 * 60_000;
const SESSION_RUNTIME_IDLE_LIMIT = 1;
const SESSION_RUNTIME_RELEASE_RETRY_MS = 5 * 60_000;
const SESSION_RUNTIME_PROCESS_RETRY_MS = 10_000;

// `streaming` is the authority on whether a turn is in flight; these phases
// mean the session is holding an unanswered provider request instead.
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
  /** A Bot chat's question about a Mac app, which nobody can answer once the runtime is gone. */
  hasAppQuestion: boolean;
  hasOpenQuestion: boolean;
  /** A message is on its way into it, and its turn has not begun. */
  isHeld: boolean;
}

type RetirementCandidate =
  | { kind: 'blocked' }
  | {
      kind: 'eligible';
      appSessionId: string;
      placement: 'off-screen' | 'hidden-on-screen';
      idleSince: number;
      coolingDown: boolean;
    };

function hasActiveWork(facts: SessionRetirementFacts): boolean {
  return (
    UNANSWERED_PHASES.has(facts.phase) ||
    facts.streaming ||
    facts.compacting ||
    facts.interrupting ||
    facts.closing ||
    facts.isHeld ||
    facts.queuedSends > 0
  );
}

function holdsUserResource(facts: SessionRetirementFacts): boolean {
  return (
    facts.hasUnsettledChildren ||
    facts.hasOpenBrowser ||
    facts.hasPendingSettings ||
    facts.hasAgentProcesses ||
    facts.hasLiveVoice ||
    facts.hasAppQuestion ||
    facts.hasOpenQuestion
  );
}

function classifyRetirement(facts: SessionRetirementFacts): RetirementCandidate {
  if (
    (facts.onScreen && facts.windowHidden !== true) ||
    hasActiveWork(facts) ||
    holdsUserResource(facts)
  ) {
    return { kind: 'blocked' };
  }
  return {
    kind: 'eligible',
    appSessionId: facts.appSessionId,
    placement: facts.onScreen ? 'hidden-on-screen' : 'off-screen',
    idleSince: facts.idleSince,
    coolingDown: facts.coolingDown,
  };
}

function isDue(idleSince: number, now: number, idleMs: number): boolean {
  // Monotonic activity timestamps can lead the wall clock by a tick.
  return Math.max(0, now - idleSince) >= idleMs;
}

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
    hasAgentProcesses: false,
    hasLiveVoice: false,
    hasAppQuestion: false,
    hasOpenQuestion: false,
    isHeld: false,
  };
}

export function retirableSessions(
  facts: Iterable<SessionRetirementFacts>,
  now: number,
  idleMs: number,
): string[] {
  const offScreen: Extract<RetirementCandidate, { kind: 'eligible' }>[] = [];
  const hiddenDue: Extract<RetirementCandidate, { kind: 'eligible' }>[] = [];
  for (const session of facts) {
    const candidate = classifyRetirement(session);
    if (candidate.kind === 'blocked') continue;
    if (candidate.placement === 'off-screen') {
      offScreen.push(candidate);
    } else if (!candidate.coolingDown && isDue(candidate.idleSince, now, idleMs)) {
      hiddenDue.push(candidate);
    }
  }
  offScreen.sort((a, b) => a.idleSince - b.idleSince);
  const excess = offScreen.length - SESSION_RUNTIME_IDLE_LIMIT;
  // A failed release still counts toward the cap; release the next-oldest instead.
  const selected = offScreen
    .filter((candidate) => !candidate.coolingDown)
    .filter((candidate, index) => index < excess || isDue(candidate.idleSince, now, idleMs));
  selected.push(...hiddenDue);
  selected.sort((a, b) => a.idleSince - b.idleSince);
  return selected.map((candidate) => candidate.appSessionId);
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
    const candidate = classifyRetirement(session);
    if (candidate.kind === 'blocked') continue;
    if (candidate.placement === 'off-screen') {
      offScreenCount++;
      if (!candidate.coolingDown) hasActiveOffScreen = true;
    }
    if (candidate.coolingDown) continue;
    const dueAt = candidate.idleSince + idleMs;
    if (earliest === undefined || dueAt < earliest) earliest = dueAt;
  }
  return offScreenCount > SESSION_RUNTIME_IDLE_LIMIT && hasActiveOffScreen ? now : earliest;
}

function oldestOffScreenCandidate(
  facts: Iterable<SessionRetirementFacts>,
  excluded: ReadonlySet<string>,
): string | undefined {
  let oldest: { appSessionId: string; idleSince: number } | undefined;
  for (const session of facts) {
    if (excluded.has(session.appSessionId)) continue;
    const candidate = classifyRetirement(session);
    if (
      candidate.kind === 'blocked' ||
      candidate.placement !== 'off-screen' ||
      candidate.coolingDown
    )
      continue;
    if (!oldest || candidate.idleSince < oldest.idleSince) oldest = candidate;
  }
  return oldest?.appSessionId;
}

export interface SessionRuntimeRetirementDependencies {
  liveSessions: () => readonly LiveSession[];
  onScreenAppSessionIds: () => ReadonlySet<string> | null;
  isWindowHidden?: () => boolean;
  hasUnsettledChildren: (appSessionId: string) => boolean;
  hasOpenBrowser: (appSessionId: string) => boolean;
  hasPendingSettings: (appSessionId: string) => boolean;
  hasAgentProcesses: (appSessionId: string) => boolean;
  hasOwnedProcesses: (appSessionId: string) => Promise<boolean>;
  hasLiveVoice: (appSessionId: string) => boolean;
  hasAppQuestion: (appSessionId: string) => boolean;
  hasOpenQuestion: (appSessionId: string) => boolean;
  retire: (appSessionId: string) => Promise<void>;
  emitError: (appSessionId: string, message: string) => void;
  idleMs: number;
  now: () => number;
}

type RetireAttempt = 'retired' | 'skipped' | 'failed';

interface RetirePolicy {
  deferOnProbeHit: boolean;
  rearmOnDefer: boolean;
  rethrowError: boolean;
  afterProbe?: () => void;
  isStillEligible: (live: LiveSession) => boolean;
}

export class SessionRuntimeRetirement {
  private readonly timer = new RuntimeRetirementTimer(() => {
    void this.sweep();
  });
  private readonly leftScreenAt = new Map<string, number>();
  private readonly releaseRetryAt = new Map<string, number>();
  /** How many messages are on their way into each session. */
  private readonly holds = new Map<string, number>();
  private wasHidden = false;
  private stopped = false;
  private sweeping: Promise<void> | null = null;

  constructor(private readonly dependencies: SessionRuntimeRetirementDependencies) {}

  noteOnScreen(previouslyOnScreen: ReadonlySet<string> | null): void {
    const onScreen = this.dependencies.onScreenAppSessionIds() ?? new Set<string>();
    const hidden = this.dependencies.isWindowHidden?.() ?? false;
    const now = this.dependencies.now();
    for (const id of previouslyOnScreen ?? []) {
      if (!onScreen.has(id)) this.leftScreenAt.set(id, now);
    }
    this.updateVisibleTimestamps(onScreen, previouslyOnScreen, hidden, now);
    this.wasHidden = hidden;
    this.arm();
  }

  private updateVisibleTimestamps(
    onScreen: ReadonlySet<string>,
    previouslyOnScreen: ReadonlySet<string> | null,
    hidden: boolean,
    now: number,
  ): void {
    if (!hidden) {
      for (const id of onScreen) this.leftScreenAt.delete(id);
      return;
    }
    for (const id of onScreen) {
      if (!this.wasHidden || !previouslyOnScreen?.has(id)) this.leftScreenAt.set(id, now);
    }
  }

  /**
   * Keeps a session's runtime open while `deliver` puts a message into it. One reopened for that
   * is the longest idle of all until its turn begins, so the next sweep would close it first.
   */
  async holding<T>(appSessionId: string, deliver: () => Promise<T>): Promise<T> {
    this.holds.set(appSessionId, (this.holds.get(appSessionId) ?? 0) + 1);
    try {
      return await deliver();
    } finally {
      const left = (this.holds.get(appSessionId) ?? 1) - 1;
      if (left > 0) this.holds.set(appSessionId, left);
      else this.holds.delete(appSessionId);
      this.arm();
    }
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

  async releaseIfRetirable(appSessionId: string, requireActive?: () => void): Promise<boolean> {
    const live = this.findLive(appSessionId);
    if (!live || !this.isOffScreenEligible(live, false)) return false;
    const outcome = await this.attemptRetire(appSessionId, live, {
      deferOnProbeHit: false,
      rearmOnDefer: true,
      rethrowError: true,
      afterProbe: requireActive,
      isStillEligible: (session) => this.isOffScreenEligible(session, false),
    });
    return outcome === 'retired';
  }

  sweep(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    this.sweeping = this.sweepOnce().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  async releaseOldestForCapacity(excludedAppSessionId: string): Promise<boolean> {
    const tried = new Set<string>([excludedAppSessionId]);
    while (!this.stopped) {
      const appSessionId = oldestOffScreenCandidate(this.facts(this.dependencies.now()), tried);
      if (!appSessionId) return false;
      tried.add(appSessionId);
      const live = this.findLive(appSessionId);
      if (!live) continue;
      const outcome = await this.attemptRetire(appSessionId, live, {
        deferOnProbeHit: true,
        rearmOnDefer: true,
        rethrowError: false,
        isStillEligible: (session) => this.isOffScreenEligible(session, true),
      });
      if (outcome === 'retired') return true;
      if (outcome === 'failed') return false;
    }
    return false;
  }

  private async sweepOnce(): Promise<void> {
    const d = this.dependencies;
    const isSweepTarget = (id: string) =>
      retirableSessions(this.facts(d.now()), d.now(), d.idleMs).includes(id);

    for (const appSessionId of retirableSessions(this.facts(d.now()), d.now(), d.idleMs)) {
      if (this.stopped || !isSweepTarget(appSessionId)) continue;
      const live = this.findLive(appSessionId);
      if (!live) continue;
      await this.attemptRetire(appSessionId, live, {
        deferOnProbeHit: true,
        rearmOnDefer: false,
        rethrowError: false,
        isStillEligible: () => isSweepTarget(appSessionId),
      });
    }
    this.timer.cancel();
    this.arm();
  }

  private async attemptRetire(
    appSessionId: string,
    live: LiveSession,
    policy: RetirePolicy,
  ): Promise<RetireAttempt> {
    const d = this.dependencies;
    if (await d.hasOwnedProcesses(appSessionId)) {
      if (policy.deferOnProbeHit) this.deferOwnedProcesses(appSessionId, live, policy.rearmOnDefer);
      return 'skipped';
    }
    policy.afterProbe?.();
    if (this.stopped || this.findLive(appSessionId) !== live || !policy.isStillEligible(live)) {
      return 'skipped';
    }
    try {
      await d.retire(appSessionId);
      return 'retired';
    } catch (error) {
      return this.handleRetireError(appSessionId, live, policy, error);
    }
  }

  private handleRetireError(
    appSessionId: string,
    live: LiveSession,
    policy: RetirePolicy,
    error: unknown,
  ): RetireAttempt {
    if (error instanceof OwnedProcessesFoundError) {
      this.deferOwnedProcesses(appSessionId, live, policy.rearmOnDefer);
      return 'skipped';
    }
    if (policy.rethrowError) throw error;
    const d = this.dependencies;
    this.releaseRetryAt.set(appSessionId, d.now() + SESSION_RUNTIME_RELEASE_RETRY_MS);
    if (policy.rearmOnDefer) this.arm();
    const message = error instanceof Error ? error.message : String(error);
    d.emitError(appSessionId, `Could not release this session's idle runtime: ${message}`);
    return 'failed';
  }

  private deferOwnedProcesses(appSessionId: string, live: LiveSession, rearm: boolean): void {
    if (this.stopped || this.findLive(appSessionId) !== live) return;
    this.releaseRetryAt.set(
      appSessionId,
      this.dependencies.now() + SESSION_RUNTIME_PROCESS_RETRY_MS,
    );
    if (rearm) this.arm();
  }

  private isOffScreenEligible(live: LiveSession, respectCooldown: boolean): boolean {
    const onScreen = this.dependencies.onScreenAppSessionIds();
    if (!onScreen) return false;
    const candidate = classifyRetirement(this.describe(live, onScreen, this.dependencies.now()));
    return (
      candidate.kind === 'eligible' &&
      candidate.placement === 'off-screen' &&
      (!respectCooldown || !candidate.coolingDown)
    );
  }

  private findLive(appSessionId: string): LiveSession | undefined {
    return this.dependencies
      .liveSessions()
      .find((session) => session.summary.appSessionId === appSessionId);
  }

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
      hasAppQuestion: d.hasAppQuestion(appSessionId),
      hasOpenQuestion: d.hasOpenQuestion(appSessionId),
      isHeld: this.holds.has(appSessionId),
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
