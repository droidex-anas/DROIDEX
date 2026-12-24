// What a harness reports about one agent (a child session). This is the whole
// contract between a harness adapter and the rest of the app: an adapter turns
// its own events into these signals, `ChildSessions` alone turns signals into
// state, and every surface draws that state. Adding a harness means writing its
// adapter, never a new branch downstream.
//
// 1. Emit a signal as `NormalizedEvent.childSession` whenever the harness says
//    something about an agent. Send only what it said: signals are fragments,
//    and the store keeps what earlier ones established.
// 2. Report every ending through `status`. An agent whose ending goes
//    unreported reads as working until its chat closes.
// 3. Give the agent's own rows a `childOwner`, so they land in the agent's
//    transcript instead of its parent's.
// 4. If those rows never stream, implement `Provider.readAgentTranscript`.
// 5. Implement `ProviderSession.restoreChildren` when a resumed session can
//    still hear from agents it started before.
import type {
  ChildActivity,
  ChildRole,
  ChildStatus,
  ReasoningEffort,
  StreamFidelity,
} from '@droidex/protocol';

export interface ChildSessionSignal {
  /** The harness's own id for the agent. Required, except on a spawn that failed before getting one. */
  providerSessionId?: string;
  /** The call in the parent's transcript that started the agent. */
  toolUseId?: string;
  /** The name the harness or the parent gave this agent's task. Omit it rather than send a tool name, an agent type or the brief: the latest one sent wins, and an agent without one is named by its brief. */
  label?: string;
  /** The brief the parent gave it. */
  prompt?: string;
  /** The agent's transcript already opens with the brief, so the app must not write a second copy. */
  transcriptHasPrompt?: boolean;
  role?: ChildRole;
  /** Absent on a first sighting means it is running. */
  status?: ChildStatus;
  /** When the agent began, if the harness says; otherwise the moment it was first seen running. */
  startedAt?: number;
  /** The workflow run it belongs to, and its phase there. */
  group?: string;
  phase?: string;
  /** That run may still start more agents, so this one's ending does not end the wave. */
  groupRunning?: boolean;
  /** Its own model and effort, which are never assumed to be the parent's. */
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  /** What it is doing now or, sent with `failed`, why it failed. */
  activity?: ChildActivity;
  /** What this agent alone has spent. */
  tokensUsed?: number;
  /** False while there is no transcript to open. */
  transcriptAvailable?: boolean;
  /** How its steps reach the app; 'state' (the default) means they do not stream. */
  streamFidelity?: StreamFidelity;
}
