import type { McpServerConfig } from '@factory/droid-sdk';
import type { FactorySession, SessionInitResult } from './DroidRuntime.js';
import type { PersistedChildSession, PersistedChildSpawnLink } from './history.js';
import { publishedStreamFidelity } from './childStreamFidelity.js';
import { isSettledChildStatus } from './childWaveWake.js';
import type { ChatConnectors } from './connectors/chatConnectors.js';
import type { ChildSessionSignal } from './providers/childSessionSignal.js';
import type {
  Autonomy,
  ChildActivity,
  ChildStatus,
  ReasoningEffort,
  SessionSummary,
  StreamFidelity,
} from '@droidex/protocol';
import { reasoningValue } from './modelCatalog.js';
import { normalizeAutonomy } from './values.js';
import type { PrimaryTurnState } from './PrimaryTurnState.js';
export interface ChildIdentity {
  parentAppSessionId: string;
  childSessionId: string;
}
export interface ChildSettings {
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  autonomy?: Autonomy;
}
// A harness's report about one child, placed under its parent.
export interface ChildSpawnObservation extends Omit<ChildSessionSignal, 'toolUseId' | 'role'> {
  parentAppSessionId: string;
  role: PersistedChildSession['role'];
  spawnLink?: PersistedChildSession['spawnLink'];
  // Task children choose their model in Factory. DROIDEX must wait for that
  // provider session's settings instead of substituting parent defaults.
  requiresExactLaunchSettings?: boolean;
}
export interface ChildParentLease {
  summary: SessionSummary;
  // Opening a child runtime is supported only through the parent's SDK session.
  droid?: FactorySession;
  mcpConfigs: McpServerConfig[];
  readonly connectors?: ChatConnectors;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly turn: Pick<PrimaryTurnState, 'closeMode'>;
}

export function parentDroidSession(lease: ChildParentLease): FactorySession {
  if (!lease.droid)
    throw new Error(`Child sessions are not supported for the ${lease.summary.provider} provider.`);
  return lease.droid;
}
export interface ChildRuntimeState {
  session: FactorySession;
  generation: number;
  lastUsedAt: number;
  exited?: boolean;
  unsubscribe?: () => void;
  releaseProcesses?: () => void;
}
interface ChildTurnState {
  generation: number;
  phase: 'idle' | 'streaming';
  autoCompacting: boolean;
  pendingSends: string[];
  interrupting: boolean;
}
export interface ChildSessionState {
  identity: ChildIdentity;
  role: PersistedChildSession['role'];
  status: PersistedChildSession['status'];
  providerSessionId?: string;
  label?: string;
  prompt?: string;
  group?: string;
  phase?: string;
  // See ChildSessionSignal.groupRunning. Live-only.
  groupRunning?: boolean;
  modelId: string;
  reasoningEffort?: ReasoningEffort;
  // Confirmed effective autonomy reported by the child's init result. Runtime-
  // scoped: set when the child opens, cleared when its runtime closes or is
  // replaced. Never persisted and never inherited from the parent.
  autonomy?: Autonomy;
  spawnLink?: PersistedChildSession['spawnLink'];
  transcriptAvailable: boolean;
  startedAt?: number;
  settledAt?: number;
  // Live-only, so it is absent after a restart even though the child itself is
  // restored from history.
  activity?: ChildActivity;
  // This child's own spend, live-only for the same reason.
  tokensUsed?: number;
  // Latest cumulative reading for the current provider series. Droid counters
  // restart when the provider session is replaced; the logical total must not.
  // High-water reading per provider series. Keyed by provider id so a late
  // final reading for a retired series still counts, while repeats cannot
  // double-count.
  usageHighWaterByProvider?: Map<string, number>;
  // Live-only. Absent until a token/tool stream is opened; summaries publish `state`.
  streamFidelity?: StreamFidelity;
  runtimeGeneration: number;
  closeGeneration: number;
  configurationGeneration: number;
  retiredProviderSessionIds: Set<string>;
  runtime?: ChildRuntimeState;
  turn: ChildTurnState;
  closeWhenIdle: boolean;
  mutationTail?: Promise<void>;
  queued?: boolean;
  queuedRequestId?: string | null;
  // The stored record as last written, to tell a report that changes it.
  savedRecord?: string;
}
export interface ChildOpenAttempt {
  settled: Promise<void>;
  settle(): void;
  cancelled: Promise<void>;
  cancel(): void;
  isCancelled: boolean;
  provisionalSession?: FactorySession;
  provisionalClose?: Promise<void>;
}
export interface ParentChildSessions {
  parentAppSessionId: string;
  generation: number;
  lease: ChildParentLease;
  children: Map<string, ChildSessionState>;
  spawnChildren: Map<string, ChildSessionState[]>;
  // Agents that have settled since this parent was last told about a finished
  // wave. Emptied only when delivery is accepted, or when the parent is closed.
  settledSinceWake: Map<string, ChildActivity | undefined>;
  pendingSpawns: Map<string, ChildSpawnObservation>;
  openAttempts: Map<string, ChildOpenAttempt>;
  reservedOpenSlots: Set<string>;
  runtimeQueue: string[];
  closing: boolean;
}
export interface ChildRuntimeTarget {
  parent: ParentChildSessions;
  child: ChildSessionState;
  runtime: ChildRuntimeState;
}
export function childIdentity(parentAppSessionId: string, childSessionId: string): ChildIdentity {
  return { parentAppSessionId, childSessionId };
}

export function childSettingsFromInit(init: SessionInitResult): ChildSettings {
  return {
    modelId: init.settings?.modelId,
    reasoningEffort: reasoningValue(init.settings?.reasoningEffort),
    autonomy: normalizeAutonomy(init.settings?.autonomyLevel),
  };
}

/** Nothing in this process is driving a child that comes back from history: the
    session that was streaming it died with the lease that persisted it, so a
    stored 'running' or 'pending' would read as work in flight forever. */
export function restoredChildStatus(
  status: PersistedChildSession['status'],
): PersistedChildSession['status'] {
  return isActiveStatus(status) ? 'paused' : status;
}

type SharedChildFields = Omit<
  PersistedChildSession,
  | 'parentAppSessionId'
  | 'childSessionId'
  | 'providerSessionId'
  | 'previousProviderSessionIds'
  | 'updatedAt'
>;

function sharedChildFields(record: PersistedChildSession): SharedChildFields {
  return {
    role: record.role,
    status: record.status,
    modelId: record.modelId,
    transcriptAvailable: record.transcriptAvailable,
    ...(record.label !== undefined ? { label: record.label } : {}),
    ...(record.prompt !== undefined ? { prompt: record.prompt } : {}),
    ...(record.group !== undefined ? { group: record.group } : {}),
    ...(record.phase !== undefined ? { phase: record.phase } : {}),
    ...(record.reasoningEffort !== undefined ? { reasoningEffort: record.reasoningEffort } : {}),
    ...(record.spawnLink !== undefined ? { spawnLink: record.spawnLink } : {}),
    ...(record.startedAt !== undefined ? { startedAt: record.startedAt } : {}),
    ...(record.settledAt !== undefined ? { settledAt: record.settledAt } : {}),
  };
}

export function childStateFromRecord(record: PersistedChildSession): ChildSessionState {
  return {
    identity: childIdentity(record.parentAppSessionId, record.childSessionId),
    ...sharedChildFields(record),
    ...(record.providerSessionId !== undefined
      ? { providerSessionId: record.providerSessionId }
      : {}),
    status: restoredChildStatus(record.status),
    runtimeGeneration: 1,
    closeGeneration: 0,
    configurationGeneration: 1,
    retiredProviderSessionIds: new Set(record.previousProviderSessionIds),
    turn: {
      generation: 0,
      phase: 'idle',
      autoCompacting: false,
      pendingSends: [],
      interrupting: false,
    },
    closeWhenIdle: false,
  };
}

export function newChildState(input: {
  parentAppSessionId: string;
  childSessionId: string;
  role: PersistedChildSession['role'];
  spawnLink?: PersistedChildSpawnLink;
  modelId: string;
  reasoningEffort?: ReasoningEffort;
  updatedAt: number;
}): ChildSessionState {
  const child = childStateFromRecord({
    parentAppSessionId: input.parentAppSessionId,
    childSessionId: input.childSessionId,
    role: input.role,
    status: 'pending',
    modelId: input.modelId,
    reasoningEffort: input.reasoningEffort,
    ...(input.spawnLink ? { spawnLink: input.spawnLink } : {}),
    transcriptAvailable: false,
    updatedAt: input.updatedAt,
  });
  // Unlike a child restored from history, a new one really is about to start.
  child.status = 'pending';
  return child;
}

export const isActiveStatus = (status: ChildStatus): boolean =>
  status === 'pending' || status === 'running';

/** The one door every child status change goes through, and the only place its
    clock is set: a child that stops remembers when, and one sent on again starts
    over, so the time it sat idle never reads as work. A repeated ending keeps
    the moment it first stopped. */
export function setChildStatus(child: ChildSessionState, status: ChildStatus, now: number): void {
  const resumed = isActiveStatus(status) && !isActiveStatus(child.status);
  child.status = status;
  if (isActiveStatus(status)) child.settledAt = undefined;
  else child.settledAt ??= now;
  if (resumed && child.startedAt !== undefined) child.startedAt = now;
}

interface ApplyObservedChildInput {
  parent: ParentChildSessions;
  child: ChildSessionState;
  observed: ChildSpawnObservation;
  spawnLink: PersistedChildSpawnLink | undefined;
  providerSessionId: string | undefined;
  now: number;
}

function applyObservedStatus(
  child: ChildSessionState,
  observed: ChildSpawnObservation,
  now: number,
): void {
  // An ending settles through complete(), after the metadata is applied. Only an
  // agent that never started passes through running on the way: walking back one
  // that had stopped would restart its clock.
  if (isObservedSettled(observed)) {
    if (child.status === 'pending') setChildStatus(child, 'running', now);
    return;
  }
  if (observed.status) setChildStatus(child, observed.status, now);
  // Hearing of an agent for the first time means it runs. Later on, a report that
  // names no status says nothing about one that has stopped.
  else if (child.status === 'pending' && observed.transcriptAvailable !== false)
    setChildStatus(child, 'running', now);
}

function applyObservedMetadata(
  parent: ParentChildSessions,
  child: ChildSessionState,
  observed: ChildSpawnObservation,
  spawnLink: PersistedChildSpawnLink | undefined,
  now: number,
): void {
  child.label = observed.label ?? child.label;
  child.group ??= observed.group;
  child.groupRunning = observed.groupRunning ?? child.groupRunning;
  child.phase = observed.phase ?? child.phase;
  child.prompt = observed.prompt ?? child.prompt;
  if (spawnLink) setChildSpawn(parent, child, spawnLink);
  child.activity = observed.activity ?? child.activity;
  child.tokensUsed = observed.tokensUsed ?? child.tokensUsed;
  // Availability is monotone: a failure signal for a spawn that never started
  // carries false, but it must not erase access to a transcript that exists.
  child.transcriptAvailable = child.transcriptAvailable || (observed.transcriptAvailable ?? true);
  child.streamFidelity = observed.streamFidelity ?? child.streamFidelity;
  if (child.status !== 'pending') child.startedAt = observed.startedAt ?? child.startedAt ?? now;
}

export function applyObservedChild({
  parent,
  child,
  observed,
  spawnLink,
  providerSessionId,
  now,
}: ApplyObservedChildInput): { previousPrompt: string | undefined; previousStatus: ChildStatus } {
  if (providerSessionId && child.providerSessionId && child.providerSessionId !== providerSessionId)
    child.retiredProviderSessionIds.add(child.providerSessionId);
  const previousPrompt = child.prompt;
  const previousStatus = child.status;
  if (child.role !== observed.role) {
    child.role = observed.role;
    child.configurationGeneration += 1;
  }
  if (providerSessionId) child.providerSessionId = providerSessionId;
  if (observed.transcriptAvailable === false && !isObservedSettled(observed))
    child.closeWhenIdle = false;
  applyObservedStatus(child, observed, now);
  applyChildLaunchSettings(child, {
    modelId: observed.modelId,
    reasoningEffort: observed.reasoningEffort,
  });
  applyObservedMetadata(parent, child, observed, spawnLink, now);
  return { previousPrompt, previousStatus };
}

function applyChildLaunchSettings(child: ChildSessionState, settings: ChildSettings): void {
  if (!settings.modelId) return;
  if (child.modelId === settings.modelId && child.reasoningEffort === settings.reasoningEffort)
    return;
  child.modelId = settings.modelId;
  child.reasoningEffort = settings.reasoningEffort;
  child.configurationGeneration += 1;
}

export function persistedChild(child: ChildSessionState): PersistedChildSession {
  return {
    ...child.identity,
    role: child.role,
    status: child.status,
    modelId: child.modelId,
    transcriptAvailable: child.transcriptAvailable,
    updatedAt: 0,
    ...(child.providerSessionId ? { providerSessionId: child.providerSessionId } : {}),
    ...(child.retiredProviderSessionIds.size > 0
      ? { previousProviderSessionIds: [...child.retiredProviderSessionIds] }
      : {}),
    ...(child.label ? { label: child.label } : {}),
    ...(child.prompt ? { prompt: child.prompt } : {}),
    ...(child.group ? { group: child.group } : {}),
    ...(child.phase ? { phase: child.phase } : {}),
    ...(child.reasoningEffort ? { reasoningEffort: child.reasoningEffort } : {}),
    ...(child.spawnLink ? { spawnLink: child.spawnLink } : {}),
    ...(child.startedAt === undefined ? {} : { startedAt: child.startedAt }),
    ...(child.settledAt === undefined ? {} : { settledAt: child.settledAt }),
  };
}

export function childSummary(child: ChildSessionState | PersistedChildSession) {
  const record = 'identity' in child ? persistedChild(child) : child;
  // Activity is live-only state, so it comes from the in-memory child rather
  // than the persisted record.
  const live = 'identity' in child ? child : undefined;
  return {
    parentAppSessionId: record.parentAppSessionId,
    childSessionId: record.childSessionId,
    ...sharedChildFields(record),
    // Autonomy is runtime-scoped: only a live child reports its confirmed value.
    ...(live?.runtime && live.autonomy ? { autonomy: live.autonomy } : {}),
    ...(live?.activity ? { activity: live.activity } : {}),
    ...(live?.tokensUsed === undefined ? {} : { tokensUsed: live.tokensUsed }),
    ...(live?.queued ? { queued: true } : {}),
    ...(live?.groupRunning ? { groupRunning: true } : {}),
    streamFidelity: publishedStreamFidelity(live?.streamFidelity),
  };
}

export function childHistoryProviderSessionIds(
  child: ChildSessionState | PersistedChildSession,
): string[] {
  const previous =
    'identity' in child
      ? [...child.retiredProviderSessionIds]
      : (child.previousProviderSessionIds ?? []);
  return [...previous, ...(child.providerSessionId ? [child.providerSessionId] : [])];
}

export function childDurabilityKey(identity: ChildIdentity): string {
  return `${identity.parentAppSessionId}\u0000${identity.childSessionId}`;
}

export function findChildByProvider(
  parent: ParentChildSessions,
  providerSessionId: string,
): ChildSessionState | undefined {
  return [...parent.children.values()].find(
    (child) =>
      child.runtime?.session.sessionId === providerSessionId ||
      child.providerSessionId === providerSessionId,
  );
}

export function findChildBySpawn(parent: ParentChildSessions, spawnLink: PersistedChildSpawnLink) {
  return childrenBySpawn(parent, spawnLink)[0];
}

export function addChild(parent: ParentChildSessions, child: ChildSessionState): void {
  parent.children.set(child.identity.childSessionId, child);
  if (child.spawnLink) setChildSpawn(parent, child, child.spawnLink);
}

function setChildSpawn(
  parent: ParentChildSessions,
  child: ChildSessionState,
  spawnLink: PersistedChildSpawnLink,
): void {
  const key = `${spawnLink.kind}:${spawnLink.id}`;
  const previous = child.spawnLink;
  const previousKey = previous ? `${previous.kind}:${previous.id}` : undefined;
  if (previousKey && previousKey !== key) {
    const siblings = parent.spawnChildren.get(previousKey);
    if (siblings) {
      const index = siblings.indexOf(child);
      if (index !== -1) siblings.splice(index, 1);
      if (siblings.length === 0) parent.spawnChildren.delete(previousKey);
    }
  }
  child.spawnLink = spawnLink;
  const siblings = parent.spawnChildren.get(key);
  if (!siblings) parent.spawnChildren.set(key, [child]);
  else if (!siblings.includes(child)) siblings.push(child);
}

// Shared workflow spawns retain all siblings so routing can report ambiguity.
export function childrenBySpawn(
  parent: ParentChildSessions,
  spawnLink: PersistedChildSpawnLink,
): readonly ChildSessionState[] {
  return parent.spawnChildren.get(`${spawnLink.kind}:${spawnLink.id}`) ?? [];
}

function pendingObservationKey(observation: ChildSpawnObservation): string | undefined {
  if (observation.transcriptAvailable === false && observation.providerSessionId)
    return `provider:${observation.providerSessionId}`;
  if (observation.spawnLink)
    return `spawn:${observation.spawnLink.kind}:${observation.spawnLink.id}`;
  return observation.providerSessionId ? `provider:${observation.providerSessionId}` : undefined;
}

export function findPendingChildObservation(
  parent: ParentChildSessions,
  observation: ChildSpawnObservation,
): ChildSpawnObservation | undefined {
  const key = pendingObservationKey(observation);
  const exact = key ? parent.pendingSpawns.get(key) : undefined;
  if (exact || !observation.providerSessionId) return exact;
  return [...parent.pendingSpawns.values()].find(
    (pending) => pending.providerSessionId === observation.providerSessionId,
  );
}

export function isObservedSettled<T extends Pick<ChildSpawnObservation, 'status'>>(
  observation: T | undefined,
): observation is T & { status: 'completed' | 'failed' } {
  return observation?.status !== undefined && isSettledChildStatus(observation.status);
}

// An ending seen before the child could be admitted still stands.
function mergedStatus(
  pending: ChildSpawnObservation | undefined,
  observation: ChildSpawnObservation,
): ChildStatus | undefined {
  if (isObservedSettled(pending) && !isObservedSettled(observation)) return pending.status;
  return observation.status ?? pending?.status;
}

function mergedLaunchSettings(
  pending: ChildSpawnObservation | undefined,
  observation: ChildSpawnObservation,
) {
  return {
    modelId: observation.modelId ?? pending?.modelId,
    reasoningEffort:
      observation.modelId !== undefined ? observation.reasoningEffort : pending?.reasoningEffort,
    requiresExactLaunchSettings:
      observation.requiresExactLaunchSettings === true ||
      pending?.requiresExactLaunchSettings === true,
  };
}

export function mergeChildObservations(
  pending: ChildSpawnObservation | undefined,
  observation: ChildSpawnObservation,
): ChildSpawnObservation {
  return {
    ...pending,
    ...observation,
    providerSessionId: observation.providerSessionId ?? pending?.providerSessionId,
    spawnLink: pending?.spawnLink ?? observation.spawnLink,
    label: observation.label ?? pending?.label,
    prompt: observation.prompt ?? pending?.prompt,
    ...mergedLaunchSettings(pending, observation),
    status: mergedStatus(pending, observation),
    activity: observation.activity ?? pending?.activity,
  };
}

export function rememberPendingChildObservation(
  parent: ParentChildSessions,
  previous: ChildSpawnObservation | undefined,
  observation: ChildSpawnObservation,
): void {
  const previousKey = previous ? pendingObservationKey(previous) : undefined;
  if (previousKey) parent.pendingSpawns.delete(previousKey);
  const key = pendingObservationKey(observation);
  if (key) parent.pendingSpawns.set(key, observation);
}

export function forgetPendingChildObservation(
  parent: ParentChildSessions,
  observation: ChildSpawnObservation | undefined,
): void {
  const key = observation ? pendingObservationKey(observation) : undefined;
  if (key) parent.pendingSpawns.delete(key);
}

export function childAcceptsWork(child: ChildSessionState): boolean {
  return !isSettledChildStatus(child.status) && !child.closeWhenIdle;
}

// Work the parent must not close out from under: a running or queued child, a
// turn in flight, or a mutation that has not settled.
export function childHasWorkInFlight(child: ChildSessionState): boolean {
  return (
    isActiveStatus(child.status) ||
    child.queued === true ||
    child.turn.phase !== 'idle' ||
    child.turn.autoCompacting ||
    child.turn.pendingSends.length > 0 ||
    child.turn.interrupting ||
    child.mutationTail !== undefined
  );
}
