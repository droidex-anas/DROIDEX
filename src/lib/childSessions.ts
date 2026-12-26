import { childSessionName, type ChildStatus, type TranscriptEvent } from '@droidex/protocol';
import type { ChildSessionInfo } from '../hooks/storeChildSession';
import { childSessionInfo } from './childSessionEvents';

export function transcriptEventIsVisible(
  event: TranscriptEvent,
  childSessionId: string | null,
): boolean {
  return childSessionId
    ? event.sourceSessionId === childSessionId
    : event.role === 'primary' || (event.author === 'user' && event.sourceSessionId === 'user');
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
