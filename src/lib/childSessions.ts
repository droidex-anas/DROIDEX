import {
  childSessionName,
  type ChildStatus,
  type ProgressEntry,
  type TranscriptEvent,
} from '@droidex/protocol';
import type { ChildAccess, ChildSessionInfo } from '../hooks/storeChildSession';
import { childSessionInfo } from './childSessionEvents';

export type VisibleSessionTarget =
  | { kind: 'primary' }
  | {
      kind: 'child';
      parentAppSessionId: string;
      childSessionId: string;
      child: ChildSessionInfo;
      access: ChildAccess | undefined;
      canSend: boolean;
      canInterrupt: boolean;
      settingsReadiness: 'opening' | 'ready' | 'failed';
    };

export interface ChildRuntimeSubmitTarget {
  parentAppSessionId: string;
  childSessionId: string;
  runtimeGeneration: number;
}

export function childRuntimeSubmitTarget(
  target: VisibleSessionTarget,
): ChildRuntimeSubmitTarget | undefined {
  if (target.kind !== 'child' || !target.canSend || target.access?.state !== 'ready')
    return undefined;
  return {
    parentAppSessionId: target.parentAppSessionId,
    childSessionId: target.childSessionId,
    runtimeGeneration: target.access.runtimeGeneration,
  };
}

export async function commitChildPromptAfterBaseline({
  capturedTarget,
  capturedComposerRevision,
  waitForBaseline,
  currentTarget,
  currentComposerRevision,
  canCommit,
  pin,
  appendTranscript,
  resetComposer,
  sendCommand,
}: {
  capturedTarget: ChildRuntimeSubmitTarget;
  capturedComposerRevision: number;
  waitForBaseline: () => Promise<void>;
  currentTarget: () => VisibleSessionTarget;
  currentComposerRevision: () => number;
  canCommit: () => boolean;
  // Pins owned prompt objects; false aborts the send.
  pin: () => Promise<boolean>;
  appendTranscript: () => void;
  resetComposer: () => void;
  sendCommand: () => void;
}): Promise<boolean> {
  await waitForBaseline();
  const capturedTargetIsCurrent = () => {
    const current = childRuntimeSubmitTarget(currentTarget());
    if (!current) return false;
    return (
      current.parentAppSessionId === capturedTarget.parentAppSessionId &&
      current.childSessionId === capturedTarget.childSessionId &&
      current.runtimeGeneration === capturedTarget.runtimeGeneration
    );
  };
  if (!canCommit() || !capturedTargetIsCurrent()) return false;
  if (!(await pin())) return false;
  if (!canCommit() || !capturedTargetIsCurrent()) return false;
  appendTranscript();
  if (currentComposerRevision() === capturedComposerRevision) resetComposer();
  sendCommand();
  return true;
}

function selectedChildForParent(
  activeAppSessionId: string | undefined,
  selection: { parentAppSessionId: string; childSessionId: string } | null,
  childrenByParent: Partial<Record<string, Record<string, ChildSessionInfo>>>,
): ChildSessionInfo | undefined {
  if (!activeAppSessionId || selection?.parentAppSessionId !== activeAppSessionId) return undefined;
  return childrenByParent[activeAppSessionId]?.[selection.childSessionId];
}

export function visibleSessionTarget(
  activeAppSessionId: string | undefined,
  selection: { parentAppSessionId: string; childSessionId: string } | null,
  childrenByParent: Partial<Record<string, Record<string, ChildSessionInfo>>>,
  accessByParent: Partial<Record<string, Record<string, ChildAccess>>>,
): VisibleSessionTarget {
  const child = selectedChildForParent(activeAppSessionId, selection, childrenByParent);
  if (!activeAppSessionId || !selection || !child) return { kind: 'primary' };
  const access = accessByParent[activeAppSessionId]?.[selection.childSessionId];
  const ready =
    access?.state === 'ready' && child.status !== 'completed' && child.status !== 'failed';
  return {
    kind: 'child',
    parentAppSessionId: activeAppSessionId,
    childSessionId: selection.childSessionId,
    child,
    access,
    canSend: ready,
    canInterrupt: ready && child.status === 'running',
    settingsReadiness: childSettingsReadiness(child, access, ready),
  };
}

function childSettingsReadiness(
  child: ChildSessionInfo,
  access: ChildAccess | undefined,
  isReady: boolean,
): 'failed' | 'opening' | 'ready' {
  if (child.status === 'completed' || child.status === 'failed') return 'failed';
  if (isReady) return 'ready';
  return access === undefined || access.state === 'opening' ? 'opening' : 'failed';
}

export function visibleSessionIsPending(
  target: VisibleSessionTarget,
  primaryIsLive: boolean,
  activeAgentId: string | null,
): boolean {
  return target.kind === 'child'
    ? target.canInterrupt
    : primaryIsLive && activeAgentId === 'primary';
}

export function visibleSessionCanCompact(target: VisibleSessionTarget): boolean {
  return target.kind === 'primary';
}

export function transcriptForVisibleSession(
  transcript: TranscriptEvent[],
  childSessionId: string | null,
): TranscriptEvent[] {
  return transcript.filter((event) => transcriptEventIsVisible(event, childSessionId));
}

export function transcriptEventIsVisible(
  event: TranscriptEvent,
  childSessionId: string | null,
): boolean {
  return childSessionId
    ? event.sourceSessionId === childSessionId
    : event.role === 'primary' || (event.author === 'user' && event.sourceSessionId === 'user');
}

export function shouldOpenSelectedChild(access: ChildAccess | undefined): boolean {
  return access === undefined;
}

export function childSessionIdForFeature(
  progress: ProgressEntry[],
  featureId: string,
): string | undefined {
  for (let i = progress.length - 1; i >= 0; i--) {
    const entry = progress[i];
    if (entry.featureId === featureId && entry.workerChildSessionId) {
      return entry.workerChildSessionId;
    }
  }
  return undefined;
}

export function childSelectionForFeature(
  progress: ProgressEntry[],
  childSessions: ChildSessionInfo[],
  featureId: string,
): string | null {
  const childSessionId = childSessionIdForFeature(progress, featureId);
  return childSessionId &&
    childSessions.some((childSession) => childSession.childSessionId === childSessionId)
    ? childSessionId
    : null;
}

// Spawn order. One yet to start is the next to, so it takes its place at the end
// rather than jumping there from the top when it does.
export function orderedChildSessions(
  childSessions: readonly ChildSessionInfo[],
): ChildSessionInfo[] {
  const startOf = (child: ChildSessionInfo) =>
    child.startedAt ?? child.settledAt ?? Number.MAX_SAFE_INTEGER;
  return [...childSessions].sort(
    (a, b) => startOf(a) - startOf(b) || a.childSessionId.localeCompare(b.childSessionId),
  );
}

export function childSessionIsLive(
  childSession: Pick<ChildSessionInfo, 'status' | 'queued'>,
  runtime?: { available: boolean },
): boolean {
  if (childSession.queued) return false;
  return childSession.status === 'running' && runtime?.available === true;
}

// Work in flight. A running agent always is. A pending one, spawned but not yet
// reported on by its harness, is only while the chat's own turn is live: that is
// a spawn in progress. Once the turn has ended nothing will ever report on it
// (Codex mints a pending child before the agent initialises, and a restart
// restores it unchanged), so counting it would pin the docked line open for the
// life of the session. Any other agent has stopped.
export function isWorkingAgent(
  child: Pick<ChildSessionInfo, 'status'>,
  turnLive: boolean,
): boolean {
  return child.status === 'running' || (turnLive && child.status === 'pending');
}

export type AgentStatus = ChildStatus | 'queued';

// Live states first, then the ways an agent can end.
export const AGENT_STATUS_ORDER: readonly AgentStatus[] = [
  'running',
  'pending',
  'queued',
  'failed',
  'paused',
  'completed',
];

// The only words for an agent's state, on every surface and for every harness.
export const AGENT_STATUS_LABEL: Record<AgentStatus, string> = {
  running: 'Working',
  pending: 'Starting',
  queued: 'Queued',
  failed: 'Failed',
  paused: 'Stopped',
  completed: 'Done',
};

// Only a live turn can still report on an agent that never got going. Once it is
// over, that agent is not starting any more.
export function agentStatus(child: ChildSessionInfo, turnLive: boolean): AgentStatus {
  if (child.queued) return 'queued';
  return child.status === 'pending' && !turnLive ? 'paused' : child.status;
}

export function childSessionLabel(childSession: ChildSessionInfo, index: number): string {
  const role = childSession.role === 'validator' ? 'Validator' : 'Worker';
  return childSessionName(childSession) ?? `${role} ${String(index + 1)}`;
}

export function childSessionMeta(
  childSession: ChildSessionInfo,
  status: AgentStatus,
  displayedModel: string,
): string {
  return [
    childSession.role,
    AGENT_STATUS_LABEL[status].toLowerCase(),
    displayedModel,
    childSession.reasoningEffort,
    // Autonomy is only known once a live runtime confirmed it; a parent value
    // must never stand in for an unopened or historical child.
    childSession.autonomy ? `${childSession.autonomy} autonomy` : 'provider managed',
    childSession.transcriptAvailable ? 'transcript' : 'no transcript',
  ]
    .filter(Boolean)
    .join(' · ');
}

// The reported agents one spawn call started: one for a delegation, and every
// agent of a workflow, which all share its call. A call is named by its tool-use
// id once it has one, and by its own event until then.
export function agentsOfSpawn(
  spawn: Pick<TranscriptEvent, 'id' | 'toolUseId'>,
  agents: readonly ChildSessionInfo[],
): ChildSessionInfo[] {
  const spawnId = spawn.toolUseId ?? spawn.id;
  return agents.filter(
    (agent) => agent.spawnLink?.kind === 'tool-use' && agent.spawnLink.id === spawnId,
  );
}

// Every agent a session has started, whether or not its harness has reported on
// it yet: that can take a while, so a spawn stands in for its agent until then.
export function spawnedChildSessions(
  spawns: readonly TranscriptEvent[],
  agents: readonly ChildSessionInfo[],
): ChildSessionInfo[] {
  const reported = new Set(
    agents.flatMap((agent) => (agent.spawnLink?.kind === 'tool-use' ? agent.spawnLink.id : [])),
  );
  return [
    ...agents,
    ...spawns
      .filter((spawn) => !reported.has(spawn.toolUseId ?? spawn.id))
      .map(pendingChildSession),
  ];
}

// Placeholder ids carry this prefix; unresolved spawns can't be opened.
export function isPendingChildPlaceholder(
  child: Pick<ChildSessionInfo, 'childSessionId'>,
): boolean {
  return child.childSessionId.startsWith('pending-');
}

// Stands in for an agent its harness has yet to report on.
export function pendingChildSession(spawn: TranscriptEvent): ChildSessionInfo {
  const toolUseId = spawn.toolUseId ?? spawn.id;
  const { label, description } = childSessionInfo(spawn.toolArgs);
  return {
    parentAppSessionId: spawn.appSessionId,
    childSessionId: `pending-${toolUseId}`,
    role: 'worker',
    // A call that returned proves neither that its agent started nor that it
    // finished; only the agent's own report may.
    status: 'pending',
    label: description ?? label ?? 'Subagent',
    modelId: '',
    spawnLink: { kind: 'tool-use', id: toolUseId },
    transcriptAvailable: false,
    startedAt: spawn.ts,
    streamFidelity: 'state',
  };
}
