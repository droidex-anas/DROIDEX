import type { z } from 'zod/v3';
import type { BotStarter, BotToolSet } from './bot.js';
import type { ProjectToolSet } from './projects.js';
import type { ProviderKind } from './harnesses.js';
import type { DroidProfile } from './providers.js';
import type { SessionTeammate } from './teammates.js';
import type { bridgeFeatureSchema, sessionLineageSchema } from './wire/bridge.js';
import type {
  providerUsageSchema,
  usageExtraSchema,
  usageLimitSchema,
  usageMeterSchema,
  usageWindowSchema,
} from './wire/providers.js';
import type { modelSwitchSchema } from './wire/transcript.js';

export type SessionPhase = 'intake' | 'running' | 'paused' | 'completed' | 'failed';

export type SessionRole = 'primary' | 'worker' | 'validator';

// 'bot' is a Bot Home segment. Bot children are chats started by the Bot.
export const SESSION_PURPOSES = ['chat', 'design', 'bot'] as const;
export type SessionPurpose = (typeof SESSION_PURPOSES)[number];

export type SessionInteractionMode = 'auto' | 'spec';

export type ResponseFormat = 'app-create';

// Product permissions, independent of interactionMode: off = Supervised,
// low = Auto-accept edits, medium = Auto, high = Full access,
// bypass = Bypass permissions. Provider safety rules still apply at high;
// bypass maps to each harness's bypass-permission behavior; Codex changes take
// effect on the next turn.
export type Autonomy = 'off' | 'low' | 'medium' | 'high' | 'bypass';

export type ReasoningEffort =
  | 'off'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  // Codex's top level: maximum reasoning with automatic task delegation.
  | 'ultra'
  // Codex's persistent mode: it takes the place of a level and keeps working on
  // a task for hours.
  | 'persistent'
  | 'dynamic';

// The context windows a chat can be pinned to. A chat that picks none runs the
// window its provider chooses.
export type ContextWindowTokens = 200000 | 1000000;

// What Mission Control kept on a summary. It is gone, so the list is always empty.
export type BridgeFeature = z.infer<typeof bridgeFeatureSchema>;

export type ChildRole = 'worker' | 'validator';

// The one word on how an agent is doing, on every harness:
//   pending    asked for, not started yet
//   running    working
//   paused     stopped before it finished: interrupted, killed, or left behind
//              by a restart. It may be sent on again.
//   completed  finished and delivered
//   failed     ended without delivering. Never fold it into 'completed' in a
//              count, a label, or a tint.
export type ChildStatus = 'pending' | 'running' | 'paused' | 'completed' | 'failed';

export type StreamFidelity = 'token' | 'tool' | 'state';

export interface ChildSpawnLink {
  kind: 'tool-use' | 'spawn';
  id: string;
}

// What an agent is doing now, in its harness's own words: a step, a tally of its
// calls, or the last line it had produced. For one that failed, why it did.
export interface ChildActivity {
  preview: string;
}

export interface ChildSessionSummary {
  parentAppSessionId: string;
  childSessionId: string;
  role: ChildRole;
  status: ChildStatus;
  label?: string;
  prompt?: string;
  // Orchestration name and phase title, when reported by the provider.
  group?: string;
  phase?: string;
  // Live-only: that orchestration may still start more agents, so the moment
  // between two of its phases, with nobody working, is not its end.
  groupRunning?: boolean;
  modelId: string;
  reasoningEffort?: ReasoningEffort;
  // Confirmed effective autonomy, runtime-scoped: present only while the child
  // is live in this runtime (opened at least once). Absent for historical or
  // never-opened children; never inherited from the parent.
  autonomy?: Autonomy;
  spawnLink?: ChildSpawnLink;
  transcriptAvailable: boolean;
  // When its current run began. An agent sent on again starts a new clock, so
  // the time it sat idle never counts as work.
  startedAt?: number;
  // When that run stopped, however it ended. Absent while the agent is pending
  // or running, and when nobody saw it stop.
  settledAt?: number;
  // Provider-declared: how live output actually arrives. Orthogonal to phase.
  streamFidelity: StreamFidelity;
  // Live-only (never persisted), and absent unless its harness reported one.
  activity?: ChildActivity;
  // What this child alone has spent, as its own provider reports it. Live-only,
  // and absent for a provider that reports no per-child usage. The parent's
  // tokensIn/tokensOut never include it.
  tokensUsed?: number;
  // Live-only: waiting for a runtime slot. Never persisted; never means running.
  queued?: boolean;
}

// What an agent is called wherever it is named: the name its harness gave it,
// else the first line of its brief.
export function childSessionName(
  agent: Pick<ChildSessionSummary, 'label' | 'prompt'>,
): string | undefined {
  return [agent.label, agent.prompt?.trim().split('\n', 1)[0]].find((name) => Boolean(name));
}

export type SessionLineage = z.infer<typeof sessionLineageSchema>;
export type UsageWindow = z.infer<typeof usageWindowSchema>;
export type UsageLimit = z.infer<typeof usageLimitSchema>;
export type UsageMeter = z.infer<typeof usageMeterSchema>;
export type UsageExtra = z.infer<typeof usageExtraSchema>;
export type ProviderUsage = z.infer<typeof providerUsageSchema>;
export type ModelSwitch = z.infer<typeof modelSwitchSchema>;

// How many reports may wake a starter before the next one waits for the user.
export const REPORT_WAKE_LIMIT = 30;

/** What a harness needs to go on with its own session of a chat. */
export type HarnessSession = Pick<
  SessionSummary,
  'provider' | 'providerSessionId' | 'resumeId' | 'canvasTools'
>;

export interface SessionSummary {
  teammate?: SessionTeammate;
  startedBy?: // coPiloted: the user has written in the chat too; its reports say so.
    // teammateId: the starter is this teammate's chat, so the teammate shows this one too.
    // handoffs: teammate-to-teammate handoffs in a row that led to this chat.
    | {
        by: 'chat';
        appSessionId: string;
        reportBack: boolean;
        coPiloted?: true;
        teammateId?: string;
        handoffs?: number;
      }
    | { by: 'outside'; clientId: string }
    // Descriptive only: the Bot's own record of the child decides what it may do.
    | BotStarter;
  // Report wakes this starter has received since the user last messaged it.
  // Persisted with the summary so the hold survives a restart; a user message
  // resets it to zero.
  reportWakes?: number;
  // True while reportWakes has reached REPORT_WAKE_LIMIT and a report waits.
  reportsHeld?: true;
  droidProfile?: DroidProfile;
  appSessionId: string;
  providerSessionId?: string;
  compactedFromProviderSessionIds?: string[];
  // Fixed when the session is copied from another; absent for an original.
  lineage?: SessionLineage;
  // The agent runtime this session is bound to.
  provider: ProviderKind;
  // The other harnesses this chat ran on, each once. Present, even if empty, from
  // the first change on: the chat's transcript then no longer begins with the
  // harness it is on, so its stored row says which that is.
  leftHarnesses?: HarnessSession[];
  // Provider-owned handle for resuming this conversation, when the provider
  // does not let us pin its session id (Codex threads). Absent for Droid.
  resumeId?: string;
  // Absent means the agent receives the Canvas tools each time it opens, as on
  // Droid and Claude Code. A Codex thread keeps the dynamic tools it declared on
  // `thread/start`, so a Codex session records which: 'v2' is a thread started
  // with the current toolkit (the droidex-canvas server's version 2), and 'none'
  // one started without it or with an earlier toolkit, which no resume can fix.
  canvasTools?: 'v2' | 'none';
  // The Project tool set the session was given as a lead, worker or rescue
  // session, and its version. A Codex thread keeps the dynamic tools it
  // declared on `thread/start`, so one with an older set is never resumed.
  projectTools?: ProjectToolSet;
  // The Bot role and tool declarations a Bot session was launched with. Like
  // projectTools, a Codex thread with other declarations is never resumed.
  botTools?: BotToolSet;
  // A project started this Droid session as one of its threads, which the
  // session's own tags record. Droid keeps every DROIDEX profile's sessions in
  // one place, so history lists a thread only in the profile that started it.
  projectThread?: true;
  sessionPurpose: SessionPurpose;
  interactionMode: SessionInteractionMode;
  role: 'primary' | 'user';
  title: string;
  goal: string;
  cwd: string;
  workspaceKind?: 'folder' | 'none';
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  // Claude Code's Ultracode, on top of whatever level `reasoningEffort` says.
  // What the chat asked for: a model that cannot run it leaves it paused.
  ultracode?: boolean;
  // The fast mode the chat asked for, never a claim about delivered speed.
  fastMode?: boolean;
  // The window the user picked for this chat. Absent means the provider's own,
  // which is what `maxContextTokens` then reports.
  contextWindowTokens?: ContextWindowTokens;
  compactionModel?: string;
  autonomy: Autonomy;
  phase: SessionPhase;
  streaming?: boolean; // true while a turn is actively generating
  // Set when a runtime restart could not continue this session's in-flight turn.
  interruptReason?: string;
  // The user stopped its last turn.
  stopped?: true;
  queuedSends?: number;
  // The steers sent while a turn ran that the model has not taken in yet, in
  // the order they were sent, as the chat shows them.
  pendingSteers?: { id: string; text: string; canWithdraw: boolean }[];
  features: BridgeFeature[];
  tokensIn: number;
  tokensOut: number;
  contextTokens: number;
  contextRemainingTokens?: number;
  contextAccuracy?: 'exact' | 'estimated';
  contextUpdatedAt?: string;
  maxContextTokens?: number;
  // Live-only: the limit this chat's last turn was refused on. The turn runner
  // is its only writer; the next turn that ends without an error clears it.
  usageLimit?: UsageLimit;
  // The MCP servers the harness could not start for this chat. Never written to
  // disk: the harness reports them afresh each time it starts the chat's servers.
  failedMcpServers?: string[];
  // The auto-compaction trigger the sidecar last armed on the daemon for this
  // session (already clamped below the model window), cleared when arming
  // failed. Recorded as diagnostic/persisted truth; compaction itself is
  // announced by the daemon and rendered in the transcript.
  compactionTokenLimit?: number;
  // In-place daemon auto-compactions completed on this session; the renderer
  // uses it as a monotonic generation when invalidating stale context telemetry.
  autoCompactions?: number;
  createdAt: number;
  updatedAt: number;
}
