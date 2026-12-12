import {
  systemBootedAt,
  type LiveChildIdentity,
  type LiveProcessIdentity,
  type LiveRuntimeJournal,
  type LiveSessionIdentity,
} from './liveRuntimeJournal.js';
import type { InterruptedSessionRecord, SessionPhase, SessionSummary } from '@droidex/protocol';
import { errMsg } from './errors.js';
import { isProcessAlive } from './processes/isProcessAlive.js';
import type { RegisteredSession } from './SessionRegistry.js';
import { adoptedSessionFacts, retirableSessions } from './sessionRuntimeRetirement.js';

// Boot time is derived from uptime, which drifts by a little between reads.
const SAME_BOOT_TOLERANCE_MS = 60_000;
const TURN_INTERRUPTED = 'The agent runtime restarted and this turn did not continue.';
// The provider stores this prompt; the notification frame keeps it out of the
// chat when the history replays.
export const RESTART_CONTINUE_PROMPT =
  '<system-notification>DROIDEX restarted while you were working. Continue from where you stopped; your worktree and history are intact.</system-notification>';
const SESSION_UNAVAILABLE = 'This session could not reconnect. Reopen it to continue.';
const CHILD_INTERRUPTED = 'The agent runtime restarted and this child agent did not continue.';
const UNSETTLED_PROJECT_START =
  'Its Project never confirmed this worker started, so it waits for you to check it.';

export interface SessionAdoptionDependencies {
  journal: LiveRuntimeJournal;
  registry: {
    liveSessionsSnapshot(): readonly { summary: SessionSummary }[];
    getCanonicalSummary(id: string): SessionSummary | undefined;
    getLive(id: string): { summary: SessionSummary } | undefined;
  };
  lifecycle: {
    resume(id: string): Promise<RegisteredSession | undefined>;
    continueTurn(id: string, prompt: string): void;
  };
  historyReady: () => Promise<void>;
  canOpenInBackground: (summary: SessionSummary) => boolean;
  /** False for a Project worker whose start is unsettled: nothing may run it until the user checks. */
  mayContinue: (summary: SessionSummary) => Promise<boolean>;
  isShutdownStarted: () => boolean;
  liveChildren: () => readonly LiveChildIdentity[];
  recordedProcesses: () => LiveProcessIdentity[];
  // Kills whatever the previous run left running, matched by start time so a
  // recycled pid is never signalled.
  reapProcesses: (entries: readonly LiveProcessIdentity[]) => Promise<void>;
  // Stores and publishes the summary of a session that has no live runtime.
  persistSummaries: (summaries: SessionSummary[]) => void | Promise<void>;
  appendStatus: (appSessionId: string, text: string) => void;
  sessionRuntimeIdleMs: number;
  now: () => number;
}

export interface SessionAdoptionResult {
  interrupted: InterruptedSessionRecord[];
}

export class SessionAdoption {
  private started: Promise<SessionAdoptionResult> | null = null;
  private readonly interrupted: InterruptedSessionRecord[] = [];
  private journaledStreaming = new Map<string, boolean>();

  constructor(private readonly dependencies: SessionAdoptionDependencies) {}

  records(): readonly InterruptedSessionRecord[] {
    return this.interrupted;
  }

  adopt(): Promise<SessionAdoptionResult> {
    this.started ??= this.adoptOnce();
    return this.started;
  }

  // Another sidecar on this profile that is still running owns the journal: its
  // sessions and processes are live, so this one must not reap, adopt or
  // overwrite them. Checked on every write, so the journal is taken over once
  // that sidecar exits.
  private journalIsForeign(owner = this.dependencies.journal.read().owner): boolean {
    return (
      owner !== undefined &&
      owner.pid !== process.pid &&
      Math.abs(owner.bootedAt - systemBootedAt()) < SAME_BOOT_TOLERANCE_MS &&
      isProcessAlive(owner.pid)
    );
  }

  // The journal is how the next run learns a turn was cut off, so a turn
  // starting or settling must reach it, not only the live set changing.
  observeSummary(summary: SessionSummary): void {
    const streaming = summary.streaming === true;
    if (this.journaledStreaming.get(summary.appSessionId) === streaming) return;
    if (!this.dependencies.registry.getLive(summary.appSessionId)) return;
    this.persistLiveSet();
  }

  persistLiveSet(): void {
    const sessions: LiveSessionIdentity[] = this.dependencies.registry
      .liveSessionsSnapshot()
      .flatMap((live) => {
        const providerSessionId = live.summary.providerSessionId;
        if (!providerSessionId) return [];
        return [
          {
            appSessionId: live.summary.appSessionId,
            providerSessionId,
            phase: live.summary.phase,
            streaming: live.summary.streaming === true,
            lastActiveAt: live.summary.updatedAt,
          },
        ];
      });
    this.journaledStreaming = new Map(
      sessions.map((session) => [session.appSessionId, session.streaming]),
    );
    if (this.journalIsForeign()) return;
    this.dependencies.journal.write({
      owner: { pid: process.pid, bootedAt: systemBootedAt() },
      sessions,
      children: [...this.dependencies.liveChildren()],
      processes: this.dependencies.recordedProcesses(),
    });
  }

  private async adoptOnce(): Promise<SessionAdoptionResult> {
    const d = this.dependencies;
    const identities = d.journal.read();
    if (this.journalIsForeign(identities.owner)) {
      console.warn(
        `Another DROIDEX sidecar (pid ${String(identities.owner?.pid)}) is running on this profile; leaving its sessions alone.`,
      );
      return { interrupted: [] };
    }
    // Before anything is resurrected: a session that comes back must not
    // inherit a dev server from the run that died holding the port.
    await d.reapProcesses(identities.processes);
    if (d.isShutdownStarted()) return { interrupted: [] };
    await d.historyReady();
    if (d.isShutdownStarted()) return { interrupted: [] };
    // A chat we won't open must not claim a slot in the boot retirement budget.
    const sessions = identities.sessions.filter(({ appSessionId }) => {
      const summary = d.registry.getCanonicalSummary(appSessionId);
      return !summary || d.canOpenInBackground(summary);
    });
    // Retirement owns the idle budget and count cap, so boot never spawns
    // runtimes the first sweep would immediately release.
    const facts = sessions.map((session) =>
      adoptedSessionFacts({
        appSessionId: session.appSessionId,
        phase: session.phase,
        streaming: session.streaming,
        lastActiveAt: session.lastActiveAt,
        hasUnsettledChildren: identities.children.some(
          (child) =>
            child.parentAppSessionId === session.appSessionId &&
            (child.status === 'running' || child.status === 'pending'),
        ),
      }),
    );
    for (const session of sessions) {
      if (retirableSessions(facts, d.now(), d.sessionRuntimeIdleMs).includes(session.appSessionId))
        continue;
      await this.adoptSession(session);
      if (d.isShutdownStarted()) return { interrupted: [...this.interrupted] };
    }
    for (const child of identities.children) this.markChildInterrupted(child);
    this.persistLiveSet();
    return { interrupted: [...this.interrupted] };
  }

  private async adoptSession(identity: LiveSessionIdentity): Promise<void> {
    if (this.dependencies.registry.getLive(identity.appSessionId)) return;
    const historical = this.dependencies.registry.getCanonicalSummary(identity.appSessionId);
    // Settled turns retain their phase; only the journal's streaming flag means unfinished work.
    const wasStreaming = identity.streaming;
    if (!historical) {
      await this.markSessionInterrupted(
        identity,
        undefined,
        wasStreaming,
        'Stored session metadata is unavailable. Restore its transcript or start a new chat.',
      );
      return;
    }
    if (!this.dependencies.canOpenInBackground(historical)) return;
    if (wasStreaming && !(await this.dependencies.mayContinue(historical))) {
      if (this.dependencies.isShutdownStarted()) return;
      await this.markSessionInterrupted(
        identity,
        historical,
        wasStreaming,
        UNSETTLED_PROJECT_START,
      );
      return;
    }
    try {
      const resumed = await this.dependencies.lifecycle.resume(identity.appSessionId);
      if (this.dependencies.isShutdownStarted()) return;
      if (!resumed) {
        if (this.dependencies.registry.getLive(identity.appSessionId)) return;
        await this.markSessionInterrupted(identity, historical, wasStreaming, SESSION_UNAVAILABLE);
        return;
      }
      if (!wasStreaming) return;
      if (this.dependencies.registry.getLive(identity.appSessionId) !== resumed) return;
      // The composer already shows the turn running, so it leaves no row.
      this.dependencies.lifecycle.continueTurn(identity.appSessionId, RESTART_CONTINUE_PROMPT);
    } catch (error) {
      if (this.dependencies.isShutdownStarted()) return;
      if (this.dependencies.registry.getLive(identity.appSessionId)) return;
      await this.markSessionInterrupted(
        identity,
        historical,
        wasStreaming,
        `${SESSION_UNAVAILABLE} (${errMsg(error)})`,
      );
    }
  }

  private async markSessionInterrupted(
    identity: LiveSessionIdentity,
    historical: SessionSummary | undefined,
    wasStreaming: boolean,
    reason: string,
  ): Promise<void> {
    const prefix = wasStreaming ? TURN_INTERRUPTED : 'The agent runtime restarted.';
    const interruptReason = `${prefix} ${reason}`;
    const { registry } = this.dependencies;
    if (registry.getLive(identity.appSessionId)) return;
    if (historical) {
      const current = registry.getCanonicalSummary(identity.appSessionId);
      if (
        !current ||
        current.providerSessionId !== historical.providerSessionId ||
        current.provider !== historical.provider ||
        current.resumeId !== historical.resumeId
      )
        return;
      await this.dependencies.persistSummaries([
        { ...current, ...interruption(current, wasStreaming, interruptReason) },
      ]);
      if (this.dependencies.isShutdownStarted()) return;
      // The chat was opened while this was stored, and speaks for itself now.
      if (registry.getLive(identity.appSessionId)) return;
    }
    this.interrupted.push({ appSessionId: identity.appSessionId, reason: interruptReason });
    this.dependencies.appendStatus(identity.appSessionId, interruptReason);
  }

  private markChildInterrupted(identity: LiveChildIdentity): void {
    if (identity.status !== 'running') return;
    this.interrupted.push({
      appSessionId: identity.parentAppSessionId,
      childSessionId: identity.childSessionId,
      reason: CHILD_INTERRUPTED,
    });
  }
}

function interruption(
  summary: SessionSummary,
  wasStreaming: boolean,
  reason: string,
): Pick<SessionSummary, 'streaming' | 'phase' | 'interruptReason'> {
  return {
    streaming: false,
    phase: wasStreaming ? interruptedPhase(summary.phase) : summary.phase,
    interruptReason: reason,
  };
}

function interruptedPhase(phase: SessionPhase): SessionPhase {
  if (phase === 'completed' || phase === 'failed' || phase === 'paused') return phase;
  return 'paused';
}
