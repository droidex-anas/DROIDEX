import type { PersistedChildSession, PersistedChildSpawnLink } from './history.js';
import {
  childSessionName,
  type ChildActivity,
  type ChildRole,
  type ChildSessionSummary,
  type ChildStatus,
  type ClientCommand,
} from '@droidex/protocol';
import type { ChildOperationTarget } from './SessionContext.js';
import type { NormalizedTokenUsage } from './SessionEventFlow.js';
import {
  matchesChildGenerationSnapshot,
  type AutoCompactionSettlement,
  type ChildAutomaticCompactionTarget,
  type ChildCompactionTarget,
  type CompactionResourceKey,
  type CompactionRetuneTarget,
} from './SessionCompaction.js';
import { errMsg, isUserCancellation } from './errors.js';
import { isReportedStreamingTranscriptError } from './SessionTimeline.js';
import {
  addChild,
  applyObservedChild,
  childAcceptsWork,
  childDurabilityKey,
  childHistoryProviderSessionIds,
  childHasWorkInFlight,
  childIdentity,
  childStateFromRecord,
  childSummary,
  findChildByProvider,
  childrenBySpawn,
  findChildBySpawn,
  findPendingChildObservation,
  forgetPendingChildObservation,
  isObservedSettled,
  isActiveStatus,
  mergeChildObservations,
  newChildState,
  parentDroidSession,
  persistedChild,
  rememberPendingChildObservation,
  restoredChildStatus,
  setChildStatus,
  type ChildIdentity,
  type ChildRuntimeState,
  type ChildRuntimeTarget,
  type ChildSettings,
  type ChildSessionState,
  type ChildSpawnObservation,
  type ParentChildSessions,
} from './ChildSessionState.js';
import type {
  ChildOperation,
  ChildFileHistorySource,
  ChildSessionsDependencies,
  ChildSettingsCommand,
} from './ChildSessionsTypes.js';
import {
  childRuntimeLimits,
  decideChildRuntimeCapacity,
  enqueueChildRuntime,
  takeNextQueuedChild,
} from './childRuntimeBudget.js';
import {
  nextChildRuntimeRetirementAt,
  parentHasUnsettledChildren,
  retirableChildRuntimes,
} from './childRuntimeRetirement.js';
import {
  cancelOpenAttempt,
  cancelOpenAttempts,
  installChildRuntime,
  openChildHistory,
  type ChildRuntimeInstallHost,
} from './childRuntimeOpen.js';
import { RuntimeRetirementTimer } from './runtimeRetirementTimer.js';
import { ChildProviderCleanup } from './childProviderCleanup.js';
import { childTokenStream, publishedStreamFidelity } from './childStreamFidelity.js';
import { isSettledChildStatus, type SettledAgent } from './childWaveWake.js';
import { dequeueQueuedChild, prepareChildInterrupt } from './childTurnCancellation.js';
import { ChildSettingsTransactions } from './childSettingsTransactions.js';

type ChildLoadHistoryCommand = Extract<ClientCommand, { type: 'child.loadHistory' }>;

const ignoreError = (): undefined => undefined;
const runCleanup = (operation: () => void | Promise<void>) =>
  Promise.resolve().then(operation).catch(ignoreError);

export class ChildSessions {
  private readonly parents = new Map<string, ParentChildSessions>();
  private readonly childrenAwaitingDurability = new Map<
    string,
    { child: ChildSessionState; closeAfterPublish: boolean }
  >();
  private nextParentGeneration = 0;
  private shuttingDown = false;
  private readonly providerCleanup: ChildProviderCleanup;
  private readonly settingsTransactions: ChildSettingsTransactions;
  private readonly retirementTimer = new RuntimeRetirementTimer(() => {
    void this.retireIdleRuntimes();
  });

  constructor(private readonly d: ChildSessionsDependencies) {
    this.settingsTransactions = new ChildSettingsTransactions({
      isCurrentChild: (parent, child) => this.isCurrentChild(parent, child),
      resolveDefaultSettings: (...args) => this.d.resolveDefaultSettings(...args),
      commit: (child) => this.commit(child),
      emitError: (identity, code, message) => {
        this.emitError(identity, 'settings', null, code, message);
      },
      automaticTarget: (parent, child) => this.automaticTarget(parent, child),
      compactionTarget: (parent, child, modelId) => this.compactionTarget(parent, child, modelId),
      compaction: this.d.compaction,
    });
    this.providerCleanup = new ChildProviderCleanup(d, (parentAppSessionId) => {
      const parent = this.parents.get(parentAppSessionId);
      if (parent) this.admitNextQueued(parent);
    });
  }

  attachParent(parentAppSessionId: string) {
    const lease = this.d.registry.getLive(parentAppSessionId);
    if (lease?.summary.appSessionId !== parentAppSessionId)
      throw new Error(`Cannot attach child sessions to missing parent ${parentAppSessionId}.`);
    const current = this.parents.get(parentAppSessionId);
    if (current?.lease === lease && !current.closing) return this.providerChildren(current);
    if (current)
      throw new Error(`Child sessions are already attached to a different ${parentAppSessionId}.`);
    const parent: ParentChildSessions = {
      parentAppSessionId,
      generation: ++this.nextParentGeneration,
      lease,
      children: new Map(),
      spawnChildren: new Map(),
      settledSinceWake: new Map(),
      pendingSpawns: new Map(),
      openAttempts: new Map(),
      reservedOpenSlots: new Set(),
      runtimeQueue: [],
      closing: false,
    };
    for (const record of this.d.history.childSessions(parentAppSessionId))
      addChild(parent, childStateFromRecord(record));
    this.parents.set(parentAppSessionId, parent);
    this.d.onParentAttached?.(parentAppSessionId);
    return this.providerChildren(parent);
  }

  private providerChildren(parent: ParentChildSessions) {
    return [...parent.children.values()].flatMap((child) =>
      child.providerSessionId
        ? [
            {
              providerSessionId: child.providerSessionId,
              role: child.role,
              status: child.status,
              modelId: child.modelId,
              ...(child.reasoningEffort ? { reasoningEffort: child.reasoningEffort } : {}),
              transcriptAvailable: child.transcriptAvailable,
              ...(child.spawnLink ? { spawnLink: child.spawnLink } : {}),
              ...(child.group ? { group: child.group } : {}),
            },
          ]
        : [],
    );
  }

  list(parentAppSessionId: string): ChildSessionSummary[] {
    const parent = this.parents.get(parentAppSessionId);
    if (parent) return [...parent.children.values()].map(childSummary);
    return this.d.history
      .childSessions(parentAppSessionId)
      .map((record) => childSummary({ ...record, status: restoredChildStatus(record.status) }));
  }

  counts(): { total: number; active: number; live: number; queued: number; working: number } {
    let total = 0;
    let active = 0;
    let live = 0;
    let queued = 0;
    let working = 0;
    for (const parent of this.parents.values()) {
      for (const child of parent.children.values()) {
        total += 1;
        if (childAcceptsWork(child)) active += 1;
        if (child.runtime) live += 1;
        if (child.queued) queued += 1;
        if (childHasWorkInFlight(child)) working += 1;
      }
    }
    return { total, active, live, queued, working };
  }

  hasUnsettledChildren(parentAppSessionId: string): boolean {
    return parentHasUnsettledChildren(this.parents.get(parentAppSessionId), (child) =>
      this.childrenAwaitingDurability.has(childDurabilityKey(child.identity)),
    );
  }

  liveChildSummaries(): ChildSessionSummary[] {
    const summaries: ChildSessionSummary[] = [];
    for (const parent of this.parents.values()) {
      for (const child of parent.children.values()) summaries.push(childSummary(child));
    }
    return summaries;
  }

  // The scope a row the provider attributed to a spawn belongs in. Undefined
  // while no child has been admitted for that spawn yet, and 'ambiguous' when
  // several share the link: a workflow gives every one of its agents the same
  // spawn, so picking one would file an agent's step under a sibling and lose
  // it from both.
  childScopeForSpawn(
    parentAppSessionId: string,
    spawnLink: PersistedChildSpawnLink,
  ): { childSessionId: string; role: ChildRole } | 'ambiguous' | undefined {
    const parent = this.parents.get(parentAppSessionId);
    if (!parent || !this.isCurrentParent(parent)) return undefined;
    const matches = childrenBySpawn(parent, spawnLink);
    if (matches.length > 1) return 'ambiguous';
    if (matches.length === 0) return undefined;
    const child = matches[0];
    return { childSessionId: child.identity.childSessionId, role: child.role };
  }

  childScopeForProvider(
    parentAppSessionId: string,
    providerSessionId: string,
  ): { childSessionId: string; role: ChildRole } | undefined {
    const parent = this.parents.get(parentAppSessionId);
    if (!parent || !this.isCurrentParent(parent)) return undefined;
    const child = findChildByProvider(parent, providerSessionId);
    return child ? { childSessionId: child.identity.childSessionId, role: child.role } : undefined;
  }

  // Consume a usage reading owned by a child. Droid reports a cumulative
  // series per replaceable provider session; the logical child total survives
  // close/reopen and accumulates across provider replacement.
  recordUsage(
    parentAppSessionId: string,
    providerSessionId: string,
    usage: NormalizedTokenUsage,
  ): boolean {
    const parent = this.parents.get(parentAppSessionId);
    if (!parent || !this.isCurrentParent(parent)) return false;
    const child =
      findChildByProvider(parent, providerSessionId) ??
      [...parent.children.values()].find((candidate) =>
        candidate.retiredProviderSessionIds.has(providerSessionId),
      );
    if (!child) return false;

    // Each provider series is cumulative and monotonic, keyed by its own
    // provider id: a retired series' final reading still counts what the child
    // spent, and stale repeats can never double-count.
    const reading = usage.tokensIn + usage.tokensOut;
    const highWater = (child.usageHighWaterByProvider ??= new Map());
    const delta = reading - (highWater.get(providerSessionId) ?? 0);
    if (delta <= 0) return true;
    child.tokensUsed = (child.tokensUsed ?? 0) + delta;
    highWater.set(providerSessionId, reading);
    if (!this.childrenAwaitingDurability.has(childDurabilityKey(child.identity)))
      this.publish(child);
    return true;
  }

  admitChildObservation(observation: ChildSpawnObservation): ChildIdentity | undefined {
    const parent = this.parents.get(observation.parentAppSessionId);
    if (!parent || !this.isCurrentParent(parent)) return undefined;
    const pending = findPendingChildObservation(parent, observation);
    const observed = mergeChildObservations(pending, observation);
    const spawnLink = observed.spawnLink;
    const providerlessFailedSpawn =
      !observed.providerSessionId && observed.status === 'failed' && spawnLink !== undefined;
    if (!observed.providerSessionId && !providerlessFailedSpawn) {
      const child = spawnLink ? findChildBySpawn(parent, spawnLink) : undefined;
      if (child && isObservedSettled(observed))
        this.complete(child, observed.status, observed.activity);
      else if (spawnLink) rememberPendingChildObservation(parent, pending, observed);
      return undefined;
    }
    const providerSessionId = observed.providerSessionId;
    if (providerSessionId)
      for (const child of parent.children.values())
        if (child.retiredProviderSessionIds.has(providerSessionId)) return undefined;

    // Harness-owned children may share a spawn; their native identity stays fixed.
    const providerManaged =
      !providerlessFailedSpawn &&
      (parent.lease.summary.provider !== 'droid' || observed.transcriptAvailable === false);
    const spawnChild =
      !providerManaged && spawnLink ? findChildBySpawn(parent, spawnLink) : undefined;
    const providerChild = providerSessionId
      ? findChildByProvider(parent, providerSessionId)
      : undefined;
    if (spawnChild && providerChild && spawnChild !== providerChild) return undefined;
    if (isObservedSettled(observed) && providerChild && !providerManaged) {
      if (spawnLink && spawnChild !== providerChild) return undefined;
      forgetPendingChildObservation(parent, pending);
      this.complete(providerChild, observed.status, observed.activity);
      return undefined;
    }

    const existingChild = spawnChild ?? providerChild;
    const existingProviderSessionId =
      existingChild?.runtime?.session.sessionId ?? existingChild?.providerSessionId;
    // A providerless terminal shell has no launch file to wait for: it never
    // received a provider session, so exact-settings admission would pend forever.
    const needsExactSettings =
      !providerlessFailedSpawn &&
      (providerManaged || observed.requiresExactLaunchSettings === true) &&
      (!existingChild || existingProviderSessionId !== providerSessionId);
    if (needsExactSettings && !observed.modelId) {
      const firstProviderObservation = !pending?.providerSessionId;
      const firstTerminalObservation = isObservedSettled(observed) && !isObservedSettled(pending);
      if (
        providerSessionId &&
        !providerManaged &&
        (firstProviderObservation || firstTerminalObservation)
      ) {
        const launchSettings = this.readLaunchSettings(providerSessionId);
        if (launchSettings) {
          observed.modelId = launchSettings.modelId;
          observed.reasoningEffort = launchSettings.reasoningEffort;
        }
      }
      // Harness-owned feeds do not have Droid launch files to discover.
      if (!observed.modelId) {
        rememberPendingChildObservation(parent, pending, observed);
        if (
          providerSessionId &&
          !providerManaged &&
          (firstProviderObservation || firstTerminalObservation)
        ) {
          this.d.onPendingChildFileNeeded?.(providerSessionId, parent.lease.summary.droidProfile);
        }
        return undefined;
      }
    }

    const child =
      spawnChild ??
      providerChild ??
      this.createChild(
        parent,
        observed.role,
        spawnLink,
        providerlessFailedSpawn
          ? {
              ...observed,
              modelId: observed.modelId ?? parent.lease.summary.modelId,
              reasoningEffort: observed.reasoningEffort ?? parent.lease.summary.reasoningEffort,
            }
          : observed,
        needsExactSettings,
      );
    forgetPendingChildObservation(parent, pending);
    // Poll-style observations (TaskOutput) carry their own call's tool_use id,
    // not the spawn's; only a link that matched an observed spawn call (pending)
    // may key a child that already has one. Trusting the poll's id would rekey
    // the child away from the transcript event its UI row is anchored to.
    const linkForApply = pending || !child.spawnLink ? spawnLink : child.spawnLink;
    const previousProviderSessionId = child.runtime?.session.sessionId ?? child.providerSessionId;
    if (
      providerSessionId &&
      previousProviderSessionId &&
      previousProviderSessionId !== providerSessionId
    ) {
      child.retiredProviderSessionIds.add(previousProviderSessionId);
      void this.closeRuntime(parent, child, false);
    }
    const apply = () => {
      if (!this.isCurrentChild(parent, child) || (!providerManaged && !childAcceptsWork(child)))
        return;
      if (providerSessionId && child.retiredProviderSessionIds.has(providerSessionId)) return;
      if (child.role !== observed.role && child.turn.autoCompacting)
        this.d.compaction.cancel(this.automaticTarget(parent, child));
      const groupWasRunning = child.groupRunning === true;
      const { previousPrompt, previousStatus } = applyObservedChild({
        parent,
        child,
        observed,
        spawnLink: linkForApply,
        providerSessionId,
        now: this.d.now(),
      });
      if (isObservedSettled(observed)) this.complete(child, observed.status, observed.activity);
      else {
        this.commit(child);
        this.noteWaveSettlement(child, previousStatus);
      }
      if (groupWasRunning && !child.groupRunning) {
        // An agent that had already settled publishes nothing more by itself, so
        // the client would go on believing its workflow runs.
        if (isSettledChildStatus(previousStatus)) this.commit(child);
        this.retryAgentWave(parent.parentAppSessionId);
      }
      if (providerSessionId) this.d.onAgentReported?.(providerSessionId);
      // The parent agent is the sender, so the brief reads as a prompt in the
      // agent's pane rather than as a status line.
      if (child.prompt && child.prompt !== previousPrompt && !observed.transcriptHasPrompt)
        this.d.timeline.appendPrompt(
          child.identity.parentAppSessionId,
          child.prompt,
          child.identity.childSessionId,
          child.role,
        );
    };
    if (child.mutationTail || child.role !== observed.role) {
      const update = (child.mutationTail ?? Promise.resolve()).catch(ignoreError).then(apply);
      child.mutationTail = update;
      void update.finally(() => this.clearMutation(child, update)).catch(ignoreError);
    } else apply();
    return isObservedSettled(observed) ? undefined : child.identity;
  }

  ownsProviderSession(providerSessionId: string): boolean {
    for (const parent of this.parents.values()) {
      if (!this.isCurrentParent(parent)) continue;
      for (const child of parent.children.values()) {
        if (
          child.providerSessionId === providerSessionId ||
          child.runtime?.session.sessionId === providerSessionId ||
          child.retiredProviderSessionIds.has(providerSessionId)
        ) {
          return true;
        }
      }
      for (const pending of parent.pendingSpawns.values()) {
        if (pending.providerSessionId === providerSessionId) return true;
      }
    }
    return false;
  }

  retryPendingLaunchSettings(providerSessionIds?: readonly string[]): void {
    const requested = providerSessionIds ? new Set(providerSessionIds) : undefined;
    for (const parent of this.parents.values()) {
      if (!this.isCurrentParent(parent)) continue;
      for (const pending of parent.pendingSpawns.values()) {
        const providerSessionId = pending.providerSessionId;
        if (
          pending.transcriptAvailable === false ||
          !pending.requiresExactLaunchSettings ||
          !providerSessionId ||
          pending.modelId ||
          (requested && !requested.has(providerSessionId))
        )
          continue;
        const settings = this.readLaunchSettings(providerSessionId);
        if (settings)
          this.admitChildObservation({
            ...pending,
            modelId: settings.modelId,
            reasoningEffort: settings.reasoningEffort,
          });
      }
    }
  }

  retryPendingDurability(): void {
    for (const [key, pending] of this.childrenAwaitingDurability) {
      const parent = this.parents.get(pending.child.identity.parentAppSessionId);
      if (!parent || !this.isCurrentChild(parent, pending.child)) {
        this.childrenAwaitingDurability.delete(key);
        continue;
      }
      this.childrenAwaitingDurability.delete(key);
      this.publish(pending.child);
      if (pending.closeAfterPublish) void this.closeWhenIdle(pending.child.identity);
    }
  }

  async open(command: Extract<ClientCommand, { type: 'child.open' }>): Promise<void> {
    const { parentAppSessionId, childSessionId, requestId } = command;
    await this.openFor(parentAppSessionId, childSessionId, requestId, 'open');
  }

  async loadHistory(command: ChildLoadHistoryCommand): Promise<void> {
    const identity = childIdentity(command.parentAppSessionId, command.childSessionId);
    const parent = this.parents.get(command.parentAppSessionId);
    const child = parent?.children.get(command.childSessionId);
    if (parent && this.isCurrentParent(parent) && child) {
      await this.readCurrentHistory(parent, child, command);
      return;
    }

    const record = this.d.history.childSession(command.parentAppSessionId, command.childSessionId);
    if (!record) {
      this.emitError(
        identity,
        'loadHistory',
        null,
        'child.not_in_session',
        `Child session ${command.childSessionId} is not tied to session ${command.parentAppSessionId}.`,
      );
      return;
    }
    await this.d.timeline.loadChildHistory({
      appSessionId: command.parentAppSessionId,
      childSessionId: command.childSessionId,
      childProviderSessionIds: childHistoryProviderSessionIds(record),
      role: record.role,
      cursor: command.cursor,
      limit: command.limit,
    });
  }

  fileHistorySource(identity: ChildIdentity, limit?: number): ChildFileHistorySource | undefined {
    const parent = this.parents.get(identity.parentAppSessionId);
    const child = parent?.children.get(identity.childSessionId);
    if (!parent || !child || !this.isCurrentParent(parent)) return undefined;
    const isCurrent = () => this.isCurrentChild(parent, child);
    // An agent whose steps stream needs no reading; a second copy would race them.
    const canRead = () =>
      isCurrent() &&
      !child.runtime &&
      child.transcriptAvailable &&
      publishedStreamFidelity(child.streamFidelity) === 'state';
    return {
      isCurrent,
      containsProvider: (providerSessionId) =>
        canRead() && childHistoryProviderSessionIds(child).includes(providerSessionId),
      refresh: async (isSelected) => {
        if (!canRead()) return;
        await this.readCurrentHistory(
          parent,
          child,
          {
            type: 'child.loadHistory',
            ...identity,
            ...(limit === undefined ? {} : { limit }),
          },
          'refresh',
          () => isSelected() && canRead(),
        );
      },
    };
  }

  private async readCurrentHistory(
    parent: ParentChildSessions,
    child: ChildSessionState,
    command: ChildLoadHistoryCommand,
    mode?: 'refresh',
    isSelected: () => boolean = () => true,
  ): Promise<void> {
    if (child.mutationTail) await child.mutationTail;
    if (!this.isCurrentChild(parent, child) || !isSelected()) return;
    await this.d.timeline.loadChildHistory({
      appSessionId: command.parentAppSessionId,
      childSessionId: command.childSessionId,
      childProviderSessionIds: childHistoryProviderSessionIds(child),
      role: child.role,
      cursor: command.cursor,
      limit: command.limit,
      ...(mode ? { mode } : {}),
    });
  }

  async send(identity: ChildIdentity, text: string): Promise<void> {
    const queuedParent = this.parents.get(identity.parentAppSessionId);
    const queuedChild = queuedParent?.children.get(identity.childSessionId);
    if (queuedParent && queuedChild?.queued) {
      queuedChild.turn.pendingSends.push(text);
      return;
    }
    const target = await this.requireRuntime(identity, 'send');
    if (!target) return;
    const { parent, child, runtime } = target;
    runtime.lastUsedAt = this.d.now();
    if (child.turn.phase === 'streaming' || child.turn.autoCompacting) {
      child.turn.pendingSends.push(text);
      return;
    }
    await this.drive(parent, child, text);
  }

  async interrupt(identity: ChildIdentity): Promise<void> {
    const parent = this.parents.get(identity.parentAppSessionId);
    const prepared = prepareChildInterrupt(
      parent,
      parent?.children.get(identity.childSessionId),
      this.d.now(),
    );
    if (prepared.kind === 'missing') {
      await this.requireRuntime(identity, 'interrupt');
      return;
    }
    if (prepared.kind === 'queued') {
      this.publish(prepared.child);
      const attempt = prepared.parent.openAttempts.get(identity.childSessionId);
      if (attempt) await attempt.settled;
      return;
    }
    const { parent: liveParent, child, runtime } = prepared;
    runtime.lastUsedAt = this.d.now();
    const wasAutoCompacting = child.turn.autoCompacting;
    const turnGeneration = child.turn.generation;
    child.turn.interrupting = true;
    try {
      await runtime.session.interrupt();
    } catch (error) {
      if (!this.isCurrentTurnGeneration(liveParent, child, runtime, turnGeneration)) return;
      child.turn.interrupting = false;
      this.emitError(identity, 'interrupt', null, 'child.interrupt_failed', errMsg(error));
      return;
    }
    if (!this.isCurrentTurnGeneration(liveParent, child, runtime, turnGeneration)) return;
    if (wasAutoCompacting) this.d.compaction.cancel(this.automaticTarget(liveParent, child));
    if (child.turn.phase === 'streaming') return;
    child.turn.interrupting = false;
    setChildStatus(child, 'paused', this.d.now());
    this.commit(child);
  }

  updateSettings(command: ChildSettingsCommand): Promise<void> {
    const parent = this.parents.get(command.parentAppSessionId);
    const child = parent?.children.get(command.childSessionId);
    return this.settingsTransactions.updateSettings(command, parent, child);
  }

  compactionRetuneTargets(): readonly CompactionRetuneTarget[] {
    const targets: CompactionRetuneTarget[] = [];
    for (const parent of this.parents.values())
      for (const child of parent.children.values())
        if (child.runtime) targets.push(this.compactionTarget(parent, child, child.modelId));
    return targets;
  }

  resolveAutomaticTarget(key: CompactionResourceKey): ChildAutomaticCompactionTarget | undefined {
    if (key.kind !== 'child') return undefined;
    const parent = this.parents.get(key.parentAppSessionId);
    const child = parent?.children.get(key.childSessionId);
    if (!parent || !child?.runtime) return undefined;
    const target = this.automaticTarget(parent, child);
    return matchesChildGenerationSnapshot(target, key) ? target : undefined;
  }

  settleAutomatic(settlement: AutoCompactionSettlement): void {
    if (settlement.kind !== 'child') return;
    const parent = this.parents.get(settlement.parentAppSessionId);
    const child = parent?.children.get(settlement.childSessionId);
    if (!parent || !child?.runtime || !this.isCurrentChild(parent, child)) return;
    const target = this.automaticTarget(parent, child);
    if (!matchesChildGenerationSnapshot(target, settlement)) return;
    if (child.closeWhenIdle) {
      void this.close(child.identity);
      return;
    }
    const next = child.turn.pendingSends.shift();
    if (next !== undefined) {
      void this.drive(parent, child, next);
      return;
    }
    setChildStatus(child, 'paused', this.d.now());
    this.commit(child);
    if (parent.runtimeQueue.length > 0) void this.closeRuntime(parent, child, true);
  }

  async close(identity: ChildIdentity): Promise<void> {
    const parent = this.parents.get(identity.parentAppSessionId);
    const child = parent?.children.get(identity.childSessionId);
    if (parent && child) {
      dequeueQueuedChild(parent, child);
      child.turn.pendingSends = [];
      child.closeGeneration += 1;
      if (!child.runtime) child.runtimeGeneration += 1;
      const cancellingOpen = cancelOpenAttempt(parent, identity.childSessionId);
      await this.closeRuntime(parent, child, true);
      await cancellingOpen;
    }
  }

  async closeWhenIdle(identity: ChildIdentity): Promise<void> {
    const parent = this.parents.get(identity.parentAppSessionId);
    const child = parent?.children.get(identity.childSessionId);
    if (!parent || !child) return;
    child.closeWhenIdle = true;
    if (
      child.turn.phase === 'idle' &&
      !child.turn.autoCompacting &&
      child.turn.pendingSends.length === 0
    )
      await this.close(identity);
  }

  async closeParent(parentAppSessionId: string): Promise<void> {
    this.d.onParentClosing?.(parentAppSessionId);
    const parent = this.parents.get(parentAppSessionId);
    if (!parent) return;
    parent.closing = true;
    for (const child of parent.children.values()) child.closeGeneration += 1;
    await cancelOpenAttempts(parent);
    for (const child of parent.children.values()) {
      await this.closeRuntime(parent, child, false);
      // Nothing drives an agent whose chat has closed. Left unsaid, it would show
      // as working until that chat is opened again.
      const status = restoredChildStatus(child.status);
      if (status === child.status && !child.queued && !child.groupRunning) continue;
      setChildStatus(child, status, this.d.now());
      child.queued = false;
      child.groupRunning = false;
      this.commit(child);
    }
    parent.pendingSpawns.clear();
    parent.reservedOpenSlots.clear();
    parent.runtimeQueue = [];
    const durabilityPrefix = `${parentAppSessionId}\u0000`;
    for (const key of this.childrenAwaitingDurability.keys()) {
      if (key.startsWith(durabilityPrefix)) this.childrenAwaitingDurability.delete(key);
    }
    if (this.parents.get(parentAppSessionId) === parent) this.parents.delete(parentAppSessionId);
    await this.providerCleanup.closeParent(parent);
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.retirementTimer.cancel();
    const results = await Promise.allSettled(
      [...this.parents.values()].map((parent) => this.closeParent(parent.parentAppSessionId)),
    );
    await this.providerCleanup.shutdown();
    const failed = results.find((result) => result.status === 'rejected');
    if (failed)
      throw new Error('Could not close every child session during shutdown.', {
        cause: failed.reason,
      });
  }

  // Release the provider process behind every child that has been settled and
  // untouched past the idle budget. The child, its transcript, and its history
  // all survive, and nothing is written to them; opening it again reloads the
  // provider session.
  async retireIdleRuntimes(): Promise<void> {
    for (const { parent, child } of retirableChildRuntimes(
      this.parents.values(),
      this.d.now(),
      this.d.childRuntimeIdleMs,
      (candidate) => this.childrenAwaitingDurability.has(childDurabilityKey(candidate.identity)),
    )) {
      await this.closeRuntime(parent, child, true);
    }
    this.armRetirement();
  }

  private armRetirement(): void {
    if (this.shuttingDown) {
      this.retirementTimer.cancel();
      return;
    }
    this.retirementTimer.armFor(
      nextChildRuntimeRetirementAt(this.parents.values(), this.d.childRuntimeIdleMs, (candidate) =>
        this.childrenAwaitingDurability.has(childDurabilityKey(candidate.identity)),
      ),
      this.d.now(),
    );
  }

  private async openFor(
    parentAppSessionId: string,
    childSessionId: string,
    requestId: string | null,
    operation: Exclude<ChildOperation, 'settings'>,
  ): Promise<void> {
    const identity = childIdentity(parentAppSessionId, childSessionId);
    const liveParent = this.d.registry.getLive(parentAppSessionId);
    if (liveParent?.turn.closeMode) return;
    const record = this.d.history.childSession(parentAppSessionId, childSessionId);
    if (!record) {
      this.emitError(
        identity,
        operation,
        requestId,
        'child.not_in_session',
        `Child session ${childSessionId} is not tied to session ${parentAppSessionId}.`,
      );
      return;
    }
    const parent = this.parents.get(parentAppSessionId);
    if (parent?.lease.summary.provider !== 'droid' || isSettledChildStatus(record.status)) {
      openChildHistory(record, operation, requestId, {
        emitError: (identity, op, id, code, message) => {
          this.emitError(identity, op, id, code, message);
        },
        emit: (event) => {
          this.d.emit(event);
        },
        loadChildHistory: (query) => this.d.timeline.loadChildHistory(query),
      });
      return;
    }
    let child = parent.children.get(childSessionId);
    if (!child) {
      child = childStateFromRecord(record);
      addChild(parent, child);
    }
    if (!this.isCurrentParent(parent)) return;
    const expectedCloseGeneration = child.closeGeneration;
    // Mutations chain by replacing the tail, so one await can finish behind:
    // drain until no newer mutation has been queued.
    while (child.mutationTail) {
      await child.mutationTail;
      if (
        !this.isCurrentChild(parent, child) ||
        child.closeGeneration !== expectedCloseGeneration
      ) {
        return;
      }
    }
    if (child.runtime) {
      if (child.runtime.exited) {
        await this.closeRuntime(parent, child, false, { preservePendingSends: true });
        if (
          !this.isCurrentChild(parent, child) ||
          child.closeGeneration !== expectedCloseGeneration
        ) {
          return;
        }
      } else {
        child.runtime.lastUsedAt = this.d.now();
        if (requestId) this.emitReady(child.runtime, child, requestId);
        return;
      }
    }
    if (child.queued) {
      if (requestId) child.queuedRequestId = requestId;
      this.publish(child);
      return;
    }
    const existing = parent.openAttempts.get(childSessionId);
    if (existing) {
      await existing.settled;
      if (
        !this.isCurrentChild(parent, child) ||
        existing.isCancelled ||
        child.closeGeneration !== expectedCloseGeneration
      ) {
        return;
      }
      const opened = parent.children.get(childSessionId)?.runtime;
      if (opened && requestId) this.emitReady(opened, child, requestId);
      else if (!opened)
        this.emitError(
          identity,
          operation,
          requestId,
          'child.open_failed',
          'The child runtime did not become available.',
        );
      return;
    }
    if (!child.providerSessionId) {
      this.emitError(
        identity,
        operation,
        requestId,
        'child.runtime_unavailable',
        'The child session has no current provider runtime.',
      );
      return;
    }

    await installChildRuntime({
      parent,
      child,
      identity,
      requestId,
      operation,
      host: this.runtimeOpenHost(),
    });
  }

  private runtimeOpenHost(): ChildRuntimeInstallHost {
    return {
      d: this.d,
      isCurrentParent: (parent) => this.isCurrentParent(parent),
      isCurrentChild: (parent, child) => this.isCurrentChild(parent, child),
      isCurrentRuntime: (parent, child, runtime) => this.isCurrentRuntime(parent, child, runtime),
      reserveCapacity: (parent, child, operation, requestId, isCurrentAttempt) =>
        this.reserveCapacity(parent, child, operation, requestId, isCurrentAttempt),
      emitReady: (runtime, child, requestId) => {
        this.emitReady(runtime, child, requestId);
      },
      emitError: (identity, operation, requestId, code, message) => {
        this.emitError(identity, operation, requestId, code, message);
      },
      persist: (child) => this.persist(child),
      publish: (child) => {
        this.publish(child);
      },
      drive: (parent, child, text) => this.drive(parent, child, text),
      closeRuntime: (parent, child, publish) => this.closeRuntime(parent, child, publish),
      recoverExitedRuntime: (parent, child) => this.recoverExitedRuntime(parent, child),
      admitNextQueued: (parent) => {
        this.admitNextQueued(parent);
      },
      automaticTarget: (parent, child) => this.automaticTarget(parent, child),
      contextTarget: (parent, child, runtime) => this.contextTarget(parent, child, runtime),
      onOpenAttemptFinished: () => {
        this.armRetirement();
      },
    };
  }

  private async requireRuntime(
    identity: ChildIdentity,
    operation: 'send' | 'interrupt',
  ): Promise<ChildRuntimeTarget | undefined> {
    const parent = this.parents.get(identity.parentAppSessionId);
    const child = parent?.children.get(identity.childSessionId);
    if (!parent || !child) {
      this.emitError(
        identity,
        operation,
        null,
        'child.not_in_session',
        `Child session ${identity.childSessionId} is not tied to session ${identity.parentAppSessionId}.`,
      );
      return undefined;
    }
    const expectedCloseGeneration = child.closeGeneration;
    if (child.runtime?.exited) {
      await this.closeRuntime(parent, child, false, { preservePendingSends: true });
      if (
        !this.isCurrentChild(parent, child) ||
        child.closeGeneration !== expectedCloseGeneration
      ) {
        return undefined;
      }
    }
    if (!child.runtime) {
      await this.openFor(identity.parentAppSessionId, identity.childSessionId, null, operation);
      if (
        !this.isCurrentChild(parent, child) ||
        child.closeGeneration !== expectedCloseGeneration
      ) {
        return undefined;
      }
    }
    const runtime = child.runtime;
    if (!childAcceptsWork(child)) return undefined;
    return this.isCurrentChild(parent, child) && runtime ? { parent, child, runtime } : undefined;
  }

  private async drive(
    parent: ParentChildSessions,
    child: ChildSessionState,
    text: string,
  ): Promise<void> {
    const runtime = child.runtime;
    if (!runtime || !this.isCurrentRuntime(parent, child, runtime)) return;
    if (child.turn.autoCompacting) this.d.compaction.cancel(this.automaticTarget(parent, child));
    const turnGeneration = ++child.turn.generation;
    child.turn.phase = 'streaming';
    this.d.agentProcesses.noteActivity();
    const startedTurnAt = this.d.now();
    runtime.lastUsedAt = startedTurnAt;
    setChildStatus(child, 'running', startedTurnAt);
    try {
      this.d.eventFlow.beginTurn(parent.parentAppSessionId, runtime.session.sessionId);
      const tokenStream = childTokenStream();
      child.streamFidelity = tokenStream.fidelity;
      this.commit(child);
      this.d.context.startPolling(this.contextTarget(parent, child, runtime));
      for await (const event of runtime.session.stream(text, tokenStream.options)) {
        if (!this.isCurrentTurn(parent, child, runtime, turnGeneration)) break;
        this.d.eventFlow.applyStreamEvent(
          parent.parentAppSessionId,
          runtime.session.sessionId,
          child.role,
          event,
          child.identity.childSessionId,
        );
      }
    } catch (error) {
      if (!this.isCurrentRuntime(parent, child, runtime)) return;
      if (!(child.turn.interrupting && isUserCancellation(error))) {
        this.flushStreaming(child.identity);
        this.emitError(child.identity, 'send', null, 'child.send_failed', errMsg(error));
      }
    } finally {
      await this.settleTurn(parent, child, runtime, turnGeneration);
    }
  }

  private async settleTurn(
    parent: ParentChildSessions,
    child: ChildSessionState,
    runtime: ChildRuntimeState,
    turnGeneration: number,
  ): Promise<void> {
    if (!this.isCurrentTurn(parent, child, runtime, turnGeneration)) return;
    // Deliver only this runtime generation's buffered tail before it reads as
    // settled. A retired turn must not settle its replacement's shared source.
    try {
      await this.d.timeline.settleStreaming(
        parent.parentAppSessionId,
        child.identity.childSessionId,
      );
    } catch (error) {
      if (this.isCurrentTurn(parent, child, runtime, turnGeneration))
        this.reportStreamingPersistenceFailure(child.identity, error);
    }
    if (!this.isCurrentTurn(parent, child, runtime, turnGeneration)) return;
    this.d.context.stopPolling(this.contextTarget(parent, child, runtime));
    child.turn.interrupting = false;
    if (runtime.exited) {
      child.turn.phase = 'idle';
      if (child.status === 'running') {
        setChildStatus(child, 'paused', this.d.now());
        this.commit(child);
      }
      await this.recoverExitedRuntime(parent, child);
      return;
    }
    if (child.closeWhenIdle && !child.turn.autoCompacting) {
      child.turn.phase = 'idle';
      await this.closeRuntime(parent, child, true);
      return;
    }
    await this.d.context.refresh(this.contextTarget(parent, child, runtime));
    if (!this.isCurrentTurn(parent, child, runtime, turnGeneration)) return;
    child.turn.phase = 'idle';
    if (child.turn.autoCompacting) {
      this.d.compaction.afterTurn(this.automaticTarget(parent, child));
      return;
    }
    const next = child.turn.pendingSends.shift();
    if (next !== undefined) {
      void this.drive(parent, child, next);
      return;
    }
    setChildStatus(child, 'paused', this.d.now());
    this.commit(child);
    if (parent.runtimeQueue.length > 0) await this.closeRuntime(parent, child, true);
  }

  private flushStreaming(identity: ChildIdentity): void {
    try {
      this.d.timeline.flushStreamingFor(identity.parentAppSessionId, identity.childSessionId);
    } catch (error) {
      this.reportStreamingPersistenceFailure(identity, error);
    }
  }

  private reportStreamingPersistenceFailure(identity: ChildIdentity, error: unknown): void {
    if (isReportedStreamingTranscriptError(error)) return;
    this.emitError(
      identity,
      'send',
      null,
      'child.transcript_persist_failed',
      `Unable to persist buffered child output: ${errMsg(error)}`,
    );
  }

  private complete(
    child: ChildSessionState,
    status: SettledAgent['status'],
    activity = child.activity,
  ): void {
    if (isSettledChildStatus(child.status)) return;
    const previousStatus = child.status;
    setChildStatus(child, status, this.d.now());
    // The last step describes a moment that has passed, and would leave a
    // finished agent reading as still working. A failure's last word is why.
    child.activity = status === 'failed' ? activity : undefined;
    if (this.commit(child)) void this.closeWhenIdle(child.identity);
    else {
      const pending = this.childrenAwaitingDurability.get(childDurabilityKey(child.identity));
      if (pending) pending.closeAfterPublish = true;
    }
    this.noteWaveSettlement(child, previousStatus, activity);
  }

  // Repeated terminal observations must not create another completion wave. A
  // stopped agent has no result to add, but it may be the last one that the
  // others' results were waiting for.
  private noteWaveSettlement(
    child: ChildSessionState,
    previousStatus: ChildStatus,
    activity: ChildActivity | undefined = child.activity,
  ): void {
    if (previousStatus === child.status || isActiveStatus(child.status)) return;
    const parent = this.parents.get(child.identity.parentAppSessionId);
    if (!parent || !this.isCurrentParent(parent)) return;
    if (isSettledChildStatus(child.status))
      parent.settledSinceWake.set(child.identity.childSessionId, activity);
    this.retryAgentWave(parent.parentAppSessionId);
  }

  retryAgentWave(parentAppSessionId: string): void {
    const parent = this.parents.get(parentAppSessionId);
    if (!parent || !this.isCurrentParent(parent) || parent.settledSinceWake.size === 0) return;
    for (const candidate of parent.children.values())
      if (isActiveStatus(candidate.status) || candidate.queued || candidate.groupRunning) return;
    const agents: SettledAgent[] = [];
    let index = 0;
    for (const candidate of parent.children.values()) {
      if (parent.settledSinceWake.has(candidate.identity.childSessionId)) {
        const preview = parent.settledSinceWake.get(candidate.identity.childSessionId)?.preview;
        agents.push({
          name:
            childSessionName(candidate) ??
            `${candidate.role === 'validator' ? 'Validator' : 'Worker'} ${String(index + 1)}`,
          status: candidate.status === 'failed' ? 'failed' : 'completed',
          ...(preview ? { step: preview } : {}),
        });
      }
      index += 1;
    }
    // Compaction can refuse delivery; retain the wave until the lifecycle accepts it.
    if (agents.length > 0 && this.d.onAgentWaveSettled(parent.parentAppSessionId, agents))
      parent.settledSinceWake.clear();
  }

  private createChild(
    parent: ParentChildSessions,
    role: PersistedChildSession['role'],
    spawnLink?: PersistedChildSpawnLink,
    launchSettings: ChildSettings = {},
    exactLaunchSettings = false,
  ): ChildSessionState {
    // Model and effort travel together. Droid-managed children may use their
    // accepted role defaults; native children arrive with their own settings.
    let settings = launchSettings;
    if (!exactLaunchSettings && !launchSettings.modelId) {
      const summary = parent.lease.summary;
      settings = this.d.resolveDefaultSettings(
        summary,
        parentDroidSession(parent.lease).initResult,
        role,
      );
    }
    if (!settings.modelId) throw new Error(`No accepted model is available for ${role}.`);
    const child = newChildState({
      parentAppSessionId: parent.parentAppSessionId,
      childSessionId: this.d.nextChildSessionId(),
      role,
      spawnLink,
      modelId: settings.modelId,
      reasoningEffort: settings.reasoningEffort,
      updatedAt: this.d.now(),
    });
    addChild(parent, child);
    return child;
  }

  private readLaunchSettings(providerSessionId: string): ChildSettings | undefined {
    try {
      return this.d.history.sessionLaunchSettings(providerSessionId);
    } catch (error) {
      console.error(
        `Could not read Task launch settings for ${providerSessionId}: ${errMsg(error)}`,
      );
      return undefined;
    }
  }

  private async reserveCapacity(
    parent: ParentChildSessions,
    requested: ChildSessionState,
    operation: Exclude<ChildOperation, 'settings'>,
    requestId: string | null,
    isCurrentAttempt: () => boolean,
  ): Promise<boolean | 'queued'> {
    const limits = childRuntimeLimits(this.d);
    while (isCurrentAttempt()) {
      const decision = decideChildRuntimeCapacity(parent, requested, {
        ...limits,
        maxLive: limits.maxLive - this.providerCleanup.count(parent.parentAppSessionId),
      });
      if (decision.action === 'reserve') {
        parent.reservedOpenSlots.add(requested.identity.childSessionId);
        return true;
      }
      if (decision.action === 'evict') {
        parent.reservedOpenSlots.add(requested.identity.childSessionId);
        try {
          await this.closeRuntime(parent, decision.victim, true);
        } finally {
          if (isCurrentAttempt())
            parent.reservedOpenSlots.delete(requested.identity.childSessionId);
        }
        if (!isCurrentAttempt()) {
          this.admitNextQueued(parent);
          return false;
        }
        continue;
      }
      if (decision.action === 'queue') {
        enqueueChildRuntime(parent, requested, requestId);
        this.publish(requested);
        return 'queued';
      }
      break;
    }
    if (!isCurrentAttempt()) return false;
    this.emitError(
      requested.identity,
      operation,
      requestId,
      'child.open_failed',
      `Open child-session limit reached (${String(this.d.maxOpenSessions)}). Wait for one running child view to finish before opening another.`,
    );
    return false;
  }

  private admitNextQueued(parent: ParentChildSessions): void {
    if (!this.isCurrentParent(parent) || parent.closing) return;
    const next = takeNextQueuedChild(
      parent,
      childRuntimeLimits(this.d).maxLive - this.providerCleanup.count(parent.parentAppSessionId),
    );
    if (!next) return;
    this.publish(next.child);
    void this.openFor(
      parent.parentAppSessionId,
      next.child.identity.childSessionId,
      next.requestId,
      'open',
    );
  }

  private async recoverExitedRuntime(
    parent: ParentChildSessions,
    child: ChildSessionState,
  ): Promise<void> {
    const expectedCloseGeneration = child.closeGeneration;
    await this.closeRuntime(parent, child, true, { preservePendingSends: true });
    if (
      child.turn.pendingSends.length === 0 ||
      child.closeGeneration !== expectedCloseGeneration ||
      !this.isCurrentChild(parent, child) ||
      parent.closing ||
      child.closeWhenIdle ||
      !childAcceptsWork(child)
    ) {
      return;
    }
    if (child.runtime) {
      if (!child.runtime.exited && child.turn.phase === 'idle' && !child.turn.autoCompacting) {
        const next = child.turn.pendingSends.shift();
        if (next !== undefined) void this.drive(parent, child, next);
      }
      return;
    }
    if (child.queued || parent.openAttempts.has(child.identity.childSessionId)) return;
    void this.openFor(parent.parentAppSessionId, child.identity.childSessionId, null, 'send');
  }

  private async closeRuntime(
    parent: ParentChildSessions,
    child: ChildSessionState,
    publish: boolean,
    options?: { preservePendingSends?: boolean },
  ): Promise<void> {
    const runtime = child.runtime;
    const preservePendingSends = options?.preservePendingSends === true && !child.closeWhenIdle;
    if (!preservePendingSends) child.turn.pendingSends = [];
    if (!runtime) return child.mutationTail;
    try {
      this.d.compaction.cancel(this.automaticTarget(parent, child));
    } catch {
      // Cleanup remains authoritative even when cancellation cannot resolve its target.
    }
    this.d.compaction.forgetChild(child.identity);
    const wasStreaming = child.turn.phase === 'streaming';
    child.runtime = undefined;
    child.streamFidelity = undefined;
    // The confirmed autonomy belonged to the closed runtime; a later open
    // re-reads it from the new provider session's init result.
    child.autonomy = undefined;
    const closedGeneration = (child.runtimeGeneration =
      Math.max(child.runtimeGeneration, runtime.generation) + 1);
    child.turn.generation += 1;
    child.turn.phase = 'idle';
    child.turn.autoCompacting = false;
    if (!preservePendingSends) child.turn.pendingSends = [];
    child.turn.interrupting = false;
    const cleanupTarget = this.contextTarget(parent, child, runtime);
    void runCleanup(this.d.context.forgetChild.bind(this.d.context, child.identity));
    void runCleanup(this.d.context.stopPolling.bind(this.d.context, cleanupTarget));
    const previousTail = child.mutationTail ?? Promise.resolve();
    const detached = (async () => {
      if (wasStreaming) {
        try {
          await this.d.timeline.settleStreaming(
            parent.parentAppSessionId,
            child.identity.childSessionId,
          );
        } catch (error) {
          this.reportStreamingPersistenceFailure(child.identity, error);
        }
      }
      await previousTail.catch(ignoreError);
      await runCleanup(runtime.unsubscribe ?? ignoreError);
    })();
    const cleanup = this.providerCleanup.release(
      parent,
      runtime.session,
      detached,
      runtime.releaseProcesses,
    );
    child.mutationTail = cleanup;
    await cleanup;
    this.clearMutation(child, cleanup);
    if (
      publish &&
      this.isCurrentParent(parent) &&
      child.runtimeGeneration === closedGeneration &&
      !this.childrenAwaitingDurability.has(childDurabilityKey(child.identity))
    )
      this.publish(child);
    this.admitNextQueued(parent);
  }

  private contextTarget(
    parent: ParentChildSessions,
    child: ChildSessionState,
    runtime: ChildRuntimeState,
  ): ChildOperationTarget {
    return {
      ...child.identity,
      appSessionId: parent.parentAppSessionId,
      providerSessionId: runtime.session.sessionId,
      sourceSessionId: child.identity.childSessionId,
      session: runtime.session,
      role: child.role,
      isCurrent: () => this.isCurrentRuntime(parent, child, runtime),
    };
  }

  private automaticTarget(
    parent: ParentChildSessions,
    child: ChildSessionState,
  ): ChildAutomaticCompactionTarget {
    const runtime = child.runtime;
    if (!runtime) throw new Error(`Child ${child.identity.childSessionId} has no live runtime.`);
    const parentGeneration = parent.generation;
    const turnGeneration = child.turn.generation;
    const configurationGeneration = child.configurationGeneration;
    const isCaptured = () =>
      parent.generation === parentGeneration &&
      this.isCurrentRuntime(parent, child, runtime) &&
      child.turn.generation === turnGeneration &&
      child.configurationGeneration === configurationGeneration;
    return {
      ...this.contextTarget(parent, child, runtime),
      kind: 'child',
      parentGeneration,
      runtimeGeneration: runtime.generation,
      turnGeneration,
      configurationGeneration,
      isAutoCompacting: () => isCaptured() && child.turn.autoCompacting,
      setAutoCompacting: (active) => {
        if (isCaptured()) child.turn.autoCompacting = active;
      },
      isStreaming: () => isCaptured() && child.turn.phase === 'streaming',
      isCurrent: isCaptured,
    };
  }

  private compactionTarget(
    parent: ParentChildSessions,
    child: ChildSessionState,
    modelId: string,
  ): ChildCompactionTarget {
    const target = this.automaticTarget(parent, child);
    const configurationGeneration = child.configurationGeneration;
    return {
      ...target,
      effectiveModelId: modelId,
      isCurrent: () =>
        target.isCurrent() &&
        this.settingsTransactions.isTarget(parent, child) &&
        child.configurationGeneration === configurationGeneration &&
        child.modelId === modelId,
    };
  }

  private isCurrentParent(parent: ParentChildSessions): boolean {
    return (
      !this.shuttingDown &&
      !this.d.isShutdownStarted() &&
      !parent.closing &&
      !parent.lease.turn.closeMode &&
      this.parents.get(parent.parentAppSessionId) === parent &&
      this.d.registry.getLive(parent.parentAppSessionId) === parent.lease
    );
  }

  private isCurrentChild(parent: ParentChildSessions, child: ChildSessionState): boolean {
    return (
      this.isCurrentParent(parent) && parent.children.get(child.identity.childSessionId) === child
    );
  }

  private isCurrentRuntime(
    parent: ParentChildSessions,
    child: ChildSessionState,
    runtime: ChildRuntimeState,
  ): boolean {
    return this.isCurrentChild(parent, child) && child.runtime === runtime;
  }

  private isCurrentTurn(
    parent: ParentChildSessions,
    child: ChildSessionState,
    runtime: ChildRuntimeState,
    generation: number,
  ): boolean {
    return (
      this.isCurrentTurnGeneration(parent, child, runtime, generation) &&
      child.turn.phase === 'streaming'
    );
  }

  private isCurrentTurnGeneration(
    parent: ParentChildSessions,
    child: ChildSessionState,
    runtime: ChildRuntimeState,
    generation: number,
  ): boolean {
    return this.isCurrentRuntime(parent, child, runtime) && child.turn.generation === generation;
  }

  private emitReady(runtime: ChildRuntimeState, child: ChildSessionState, id: string): void {
    this.d.emit({
      type: 'child.updated',
      ...child.identity,
      requestId: id,
      access: 'ready',
      runtimeGeneration: runtime.generation,
    });
  }

  private emitError(
    identity: ChildIdentity,
    operation: ChildOperation,
    requestId: string | null,
    code: string,
    message: string,
  ): void {
    this.d.emit({
      type: 'child.error',
      ...identity,
      operation,
      requestId,
      code,
      message,
      recoverable: true,
    });
  }

  // Most reports only move live-only fields (a step, a token count), which must
  // reach the screen without a database write each.
  private persist(child: ChildSessionState): boolean | undefined {
    const stored = persistedChild(child);
    const record = JSON.stringify(stored);
    if (record === child.savedRecord) return true;
    const durable = this.d.history.upsertChildSession({ ...stored, updatedAt: this.d.now() });
    child.savedRecord = durable === false ? undefined : record;
    return durable;
  }

  private commit(child: ChildSessionState): boolean {
    const key = childDurabilityKey(child.identity);
    const durable = this.persist(child);
    if (durable === false) {
      const previous = this.childrenAwaitingDurability.get(key);
      this.childrenAwaitingDurability.set(key, {
        child,
        closeAfterPublish: previous?.closeAfterPublish ?? false,
      });
      return false;
    }
    const pending = this.childrenAwaitingDurability.get(key);
    this.childrenAwaitingDurability.delete(key);
    this.publish(child);
    if (pending?.closeAfterPublish) void this.closeWhenIdle(child.identity);
    return true;
  }

  private clearMutation(child: ChildSessionState, mutation: Promise<void>): boolean {
    return child.mutationTail === mutation && delete child.mutationTail;
  }

  private publish(child: ChildSessionState): void {
    this.armRetirement();
    this.d.emit({
      type: 'session.child',
      event: 'upserted',
      child: childSummary(child),
      runtimeAvailable: child.runtime !== undefined,
      runtimeGeneration: child.runtime?.generation ?? child.runtimeGeneration,
    });
  }
}
