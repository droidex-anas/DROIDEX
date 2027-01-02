import type { McpServerConfig, SdkMcpServer } from '@factory/droid-sdk/node';

import type { NormalizedEvent } from '../normalize.js';
import type { PersistedChildSpawnLink } from '../history.js';
import type {
  Autonomy,
  BotToolSet,
  ContextWindowTokens,
  DesignSystemRef,
  ChildRole,
  ChildStatus,
  ProviderUsage,
  ReasoningEffort,
  SessionInteractionMode,
  SessionPurpose,
  SessionSummary,
  TranscriptEvent,
  UsageMeter,
  VoiceNarration,
  ProviderMention,
  SkillInfo,
  DroidProfile,
  ProviderKind,
} from '@droidex/protocol';
import type { StoredMessageLine } from '../sessionTranscriptParser.js';
import type { TurnAttachment } from './turnAttachments.js';

import type { ProjectRole } from '../projects/projectMcpPolicy.js';
import type { DroidLaunchSettings } from './droid/droidLaunch.js';
import type { AfterStandard } from './droid/factoryUsage.js';
import type { ProviderInteractions } from './interactions.js';

import type { ProviderProbe } from './providerProbes.js';

/**
 * Whether the harness must ask before every step, whatever autonomy the chat
 * shows: a step it runs by itself never reaches the gate DROIDEX holds a
 * Project worker and a Bot child to.
 */
export function asksFirst({
  projectRole,
  botTools,
}: Pick<ProviderOpenInput, 'projectRole' | 'botTools'>): boolean {
  return projectRole === 'worker' || botTools !== undefined;
}

export interface ProviderOpenInput {
  droidProfile?: DroidProfile;
  // A queued thread already owns its application identity before the provider opens.
  appSessionId?: string;
  cwd: string;
  /** Session-scoped environment additions: a Project worker's ports, or the Library's outputs folder and memory switches. */
  extraEnv?: Readonly<Record<string, string>>;
  title?: string;
  sessionPurpose?: SessionPurpose;
  /** The kit version the working folder's design-system.json names, which its system prompt says to build from. */
  appDesignSystem?: DesignSystemRef;
  /** Prompt-cache-stable system/developer prompt append (the Library memory header). */
  systemPromptAppend?: string;
  /** The part of it that is the memory header, which must never go into a conversation. */
  memoryHeader?: string;
  /** The part of it that can change between launches, which a resumed conversation must follow. */
  editableGuidance?: string;
  /** True when the user enabled Library-only mode for this harness. */
  disableNativeMemory?: boolean;
  interactionMode: SessionInteractionMode;
  autonomy: Autonomy;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  ultracode?: boolean;
  fastMode?: boolean;
  contextWindowTokens?: ContextWindowTokens;
  mcpServers: McpServerConfig[];
  ownedMcpServerNames?: readonly string[];
  inAppMcpServers?: SdkMcpServer[];
  /** Set for a Project session; decides its harness tools, autonomy and guide. */
  projectRole?: ProjectRole['role'];
  /** Set for a Bot session; its role decides the harness tools and sandbox. */
  botTools?: BotToolSet;
  /** Claude's session-local PreToolUse binds each Canvas call to this turn's lease. */
  canvasActiveScope?: () => string | undefined;
  interactions: ProviderInteractions;
  // Set only when the session opens on Droid.
  droidLaunch?: DroidLaunchSettings;
}

export interface ProviderResumeInput {
  droidProfile?: DroidProfile;
  // DROIDEX's own identity for the session, which a resumed provider session
  // does not carry and which stamps everything the session streams.
  appSessionId: string;
  sessionPurpose?: SessionPurpose;
  appDesignSystem?: DesignSystemRef;
  /** Prompt-cache-stable system/developer prompt append re-supplied on resume. */
  systemPromptAppend?: string;
  /** The part of it that is the memory header, which must never go into a conversation. */
  memoryHeader?: string;
  /** The part of it that can change between launches, which a resumed conversation must follow. */
  editableGuidance?: string;
  disableNativeMemory?: boolean;
  // The provider's own resume handle when it differs from providerSessionId
  // (a Codex thread id); absent for providers that resume by session id.
  resumeId?: string;
  cwd: string;
  extraEnv?: Readonly<Record<string, string>>;
  mcpServers?: McpServerConfig[];
  ownedMcpServerNames?: readonly string[];
  inAppMcpServers?: SdkMcpServer[];
  projectRole?: ProjectRole['role'];
  botTools?: BotToolSet;
  canvasActiveScope?: () => string | undefined;
  // The stored launch settings, for a provider that keeps no session file of
  // its own and therefore cannot read them back. Droid reads its own.
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  ultracode?: boolean;
  fastMode?: boolean;
  contextWindowTokens?: ContextWindowTokens;
  autonomy?: Autonomy;
  interactionMode?: SessionInteractionMode;
  interactions: ProviderInteractions;
}

export interface ProviderForkSource {
  droidProfile?: DroidProfile;
  providerSessionId: string;
  resumeId?: string;
  // The provider sessions the conversation compacted from, oldest first.
  compactedFromProviderSessionIds?: readonly string[];
  cwd?: string;
  // The copy's title, for a provider that names the copies it makes.
  title: string;
  // The source's runtime when it is open, for a provider that can only copy a
  // conversation through the process that holds it.
  live?: ProviderSession;
  // The answer the copy ends with, as the provider stamped it on its text
  // events. Absent copies the whole conversation.
  forkPointId?: string;
  // App-owned context for providers that seed a new session instead of copying native history.
  transcriptSeed?: string;
}

// How to resume a copied conversation: the same pair a stored session carries.
export interface ProviderForkHandle {
  providerSessionId: string;
  resumeId?: string;
  // Releases a provisional fork client if resume did not take ownership.
  release?: () => Promise<void>;
  // Source fork points the copy knows by another id, for a provider that
  // renames messages as it copies them.
  forkPointRenames?: ReadonlyMap<string, string>;
}

export interface ProviderModelSettings {
  // A string selects that model; null resets the session to the provider's own
  // default; absent leaves the model alone.
  modelId?: string | null;
  // A level selects it; null clears the level a previous model carried, for a
  // model that offers none; absent leaves it alone.
  reasoningEffort?: ReasoningEffort | null;
  ultracode?: boolean;
  fastMode?: boolean;
  contextWindowTokens?: ContextWindowTokens;
}

// A live voice conversation on the same session: the client negotiates WebRTC
// with the provider's own service, so audio never reaches the sidecar. The
// session relays the handshake and reports what was said.

export interface ProviderVoiceStart {
  // The client's SDP offer, built from its microphone and audio sink.
  sdp: string;
  /** Names this negotiation, so its answer is not taken by the next one. */
  attempt: string;
  // One of the voices `listVoices` published; absent takes the provider default.
  voice?: string;
  // How much the agent's work is spoken while it runs.
  narration?: VoiceNarration;
}

export type ProviderVoiceEvent =
  | { kind: 'answer'; sdp: string; attempt: string }
  | { kind: 'started' }
  | { kind: 'transcript'; role: 'user' | 'assistant'; text: string; final: boolean }
  | { kind: 'closed' }
  | { kind: 'error'; message: string };

export interface ProviderVoice {
  /** True from the moment a conversation is asked for until it is stopped. */
  isLive(): boolean;
  // The voices this provider offers, and the one it uses when none is chosen.
  listVoices(): Promise<{ voices: string[]; defaultVoice?: string }>;
  start(input: ProviderVoiceStart): Promise<void>;
  stop(): Promise<void>;
  onEvent(listener: (event: ProviderVoiceEvent) => void): () => void;
}

// A window as the harness reports it; the account stamps when it arrived.
export type ReportedMeter = Omit<UsageMeter, 'updatedAt'>;

// One read of a harness account's usage: every window it reports, replacing
// what an earlier read said, unless it is partial: that one leaves the windows
// it does not name as they were.
export type UsageReading = Pick<ProviderUsage, 'extra' | 'unavailable'> & {
  afterStandard?: AfterStandard;
  meters: ReportedMeter[];
  isPartial?: true;
};

// Windows the harness pushes as they change, each replacing only its own row.
export type UsageMetersListener = (meters: ReportedMeter[]) => void;

// How a turn the provider started by itself ended.
export type DelegatedTurnEnd =
  | { status: 'completed' | 'interrupted' }
  | { status: 'failed'; error: Error };

export interface ProviderChildSession {
  providerSessionId: string;
  role: ChildRole;
  status: ChildStatus;
  modelId: string;
  reasoningEffort?: ReasoningEffort;
  transcriptAvailable: boolean;
  spawnLink?: PersistedChildSpawnLink;
  group?: string;
}

/** An agent whose transcript the app asks its harness for. */
export interface ProviderAgentTranscriptSource {
  appSessionId: string;
  /** The conversation that started the agent, and its folder: empty for a chat without one. */
  parentProviderSessionId: string;
  cwd: string;
  /** The agent's own id, as its signals named it, and the workflow it belongs to. */
  providerSessionId: string;
  group?: string;
}

/** Only false permits replay; withdrawal and uncertainty settle without it. */
export type SteerOutcome = boolean | 'withdrawn' | 'unconfirmed';

export interface ProviderProcess {
  readonly pid: number;
  // The command line a wrapper process represents in user-facing process lists.
  readonly displayCommand?: string;
  // Spawn timestamp (Unix ms) when known, used to guard against PID reuse.
  readonly startedAt?: number;
  // Provider-owned termination handle (e.g. Droid daemon background process ID),
  // preferred over raw PID signaling so recycled PIDs cannot be signaled.
  readonly terminate?: () => Promise<boolean>;
  isAlive(): boolean;
}

export type CanSend = (signal?: AbortSignal) => boolean;

export interface ProviderSession {
  readonly provider: ProviderKind;
  // Local approval policy: revocations apply immediately, grants after acceptance.
  readonly autonomy: Autonomy;
  // Native id of the session the provider holds open.
  readonly providerSessionId: string;
  // The provider's own handle for reopening this conversation, when it differs
  // from providerSessionId. Only Codex, which mints its own thread ids, has one.
  readonly resumeId?: string;
  // Set when a provider fixes its tools as a new conversation starts: whether
  // that start declared the Canvas tools. A resumed session leaves it unset.
  readonly canvasTools?: SessionSummary['canvasTools'];
  // The live agent process, when the provider runs one, so it can be tracked.
  readonly process?: ProviderProcess;
  // Additional session-owned work roots. Subscribing immediately reports the live snapshot.
  onProcessRootsChanged?(listener: (roots: readonly ProviderProcess[]) => void): () => void;
  // Whether a process under it, by its command line, is one the provider runs
  // for itself rather than for the agent, and so not the session's work. True
  // hides its implementation subtree too; 'self' hides only the process.
  isHarnessProcess?(command: string): boolean | 'self';
  // For a runtime that can end outside a turn. Never rejects; a failure carries
  // its diagnostic, and intentional closure resolves without one.
  readonly closed?: Promise<Error | undefined>;
  // Synchronous counterpart for queue advancement before closure observers run.
  readonly isClosed?: boolean;
  // Returning means the turn settled; throwing means it failed. There is no
  // settlement event.
  stream(
    prompt: string,
    mentions?: ProviderMention[],
    autoFix?: boolean,
    // Providers with async setup recheck admission immediately before sending.
    canSend?: CanSend,
    // Exact versioned Library files scoped to this single turn only.
    attachments?: readonly TurnAttachment[],
  ): AsyncGenerator<NormalizedEvent, void, undefined>;
  // Events delivered between turns, never duplicated by stream().
  onBackgroundEvent?(listener: (event: NormalizedEvent) => void): () => void;
  // Restores observation of harness-owned children through the parent's connection.
  restoreChildren?(children: readonly ProviderChildSession[]): void;

  /**
   * A turn the provider started by itself, outside `stream()`, and the moment
   * it ends. A spoken request is one: the chat is running a turn nobody asked
   * for through the composer, and the rest of the app has to know so a typed
   * prompt queues behind it and Stop can reach it.
   */
  // `end` says how a turn that ended did.
  onDelegatedTurn?(listener: (running: boolean, end?: DelegatedTurnEnd) => void): () => void;
  // Hands a prompt to the running turn, which the harness delivers at its own
  // next step. True confirms delivery; false requeues it; 'withdrawn' settles
  // it without delivery or requeue. 'unconfirmed' prevents uncertain replay.
  // The id also names provider cancellation.
  steer(
    text: string,
    mentions: ProviderMention[] | undefined,
    steerId: string,
    attachments?: readonly TurnAttachment[],
  ): Promise<SteerOutcome>;
  // True only after the harness confirms the model can no longer take it in.
  withdrawSteer?(steerId: string): Promise<boolean>;
  // Provider-native command/skill/app/plugin rows, cached for this live runtime.
  catalogItems?(): Promise<SkillInfo[]>;
  onCatalogUpdated?(listener: (items: SkillInfo[]) => void): () => void;
  // The two things a live session can still change. Everything else about a
  // session is fixed when it opens.
  setAutonomy(autonomy: Autonomy): Promise<void>;
  setModel(settings: ProviderModelSettings): Promise<void>;
  // Only for a provider that has a planning mode of its own. Absent means the
  // session runs in Auto always, and the composer offers no Spec toggle for it.
  setInteractionMode?(mode: SessionInteractionMode): Promise<void>;
  /** Sets the session title natively on harnesses that support it. */
  rename?(title: string): Promise<void>;
  // Present only on a provider that can hold a voice conversation.
  readonly voice?: ProviderVoice;
  /** Whether a new effort takes a fresh process, which the next turn then starts. */
  effortNeedsRestart?(effort: ReasoningEffort | null): boolean;
  // Present when the session's own connection can read the account's usage.
  readonly usage?: { read(signal: AbortSignal): Promise<UsageReading> };
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

/** One question to one model, with no chat around it. */
export interface ProviderQuestion {
  /**
   * The settings there decide which account or gateway answers, and can name
   * commands to run. So only a repository where the user runs this harness, or
   * else the temporary folder. Droid and OpenCode answer in a folder of their own.
   */
  cwd: string;
  /** Only a harness of `SMALL_MODEL_PROVIDERS` may be asked without one. */
  modelId?: string;
  /** One the model lists. Absent asks for little or none, as each harness's question file says. */
  effort?: ReasoningEffort;
  instructions: string;
  prompt: string;
}

export interface ProviderAnswer {
  text: string;
  /** Everything it used, cached input included. */
  tokens: number;
}

/** A chat a harness keeps itself, whether or not DROIDEX started it. */
export interface SavedChat {
  id: string;
  cwd: string;
  /** Empty for one the harness never named. */
  title: string;
  updatedAt: number;
}

export interface SavedChatReplay {
  modelId?: string;
  reasoningEffort?: string;
  lines: StoredMessageLine[];
}

export interface Provider {
  readonly kind: ProviderKind;
  validateModelSettings?(settings: ProviderModelSettings): void | Promise<void>;
  create(input: ProviderOpenInput): Promise<ProviderSession>;
  resume(providerSessionId: string, input: ProviderResumeInput): Promise<ProviderSession>;
  // Copies a settled conversation into a new, independent one the provider can
  // resume. The caller releases any provisional client after the first send,
  // or when the copy fails or stays unopened.
  fork(source: ProviderForkSource): Promise<ProviderForkHandle>;
  // Reads an agent's transcript, oldest first, from the harness's own record.
  // Undefined for an agent whose steps streamed: the app recorded those itself.
  // An event keeps its id from one read to the next.
  readAgentTranscript?(
    source: ProviderAgentTranscriptSource,
  ): Promise<TranscriptEvent[] | undefined>;
  // The chats the harness's own server lists, and what was said in one. Both start
  // a short-lived process, which `signal` ends. Absent when DROIDEX reads its files.
  savedChats?(signal: AbortSignal): Promise<SavedChat[]>;
  replaySavedChat?(chat: SavedChat, signal: AbortSignal): Promise<SavedChatReplay>;
  // Reads the account's usage with no session to go through. A harness that starts a
  // short-lived process for it ends that on `signal`.
  readUsage(signal: AbortSignal): Promise<UsageReading>;
  // Answers without tools and leaves no session behind. Absent on a harness that cannot.
  ask?(question: ProviderQuestion, signal: AbortSignal): Promise<ProviderAnswer>;
}

// A provider backed by a CLI learns what it can do by probing that CLI; Droid's
// runtime reports its own status instead.
export interface ProbedProvider extends Provider {
  probe: ProviderProbe;
}
