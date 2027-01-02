import {
  deliverScheduledMessage,
  dispatchTurn,
  type ScheduledTurnDelivery,
} from './sessionAutomationDelivery.js';
import { readFactoryDefaults } from './history.js';
import { droidHome } from './droidProfiles.js';
import type { AutomationDeliveryReceipt } from './automations/types.js';
import { type McpServerConfig, type SdkMcpServer } from '@factory/droid-sdk/node';
import { randomUUID } from 'node:crypto';
import { temporaryWorktreeAdmissionBlocked } from '../../electron/gitWorktrees.cjs';
import { accessSync, constants } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { canonicalPath, pathWithin } from './filesystemPaths.js';
import { stripLeadingTeammateTags } from './teammates/teammateTags.js';
import {
  HARNESSES,
  botSessionMetadataValid,
  type BotToolSet,
  type CanvasTurnContext,
  type ClientCommand,
  type FactoryDefaultSettings,
  type ProviderMention,
  type ServerEvent,
  type SessionLineage,
  type SessionPurpose,
  type SessionSummary,
  type SkillInfo,
  type ProviderKind,
  type ProviderStatus,
} from '@droidex/protocol';
import type { CanvasTurnLeases, CanvasTurns } from './canvas/canvasTurnContext.js';
import { readDesignSystemManifest } from './canvas/designSystemManifest.js';
import type { ProjectRole } from './projects/projectMcpPolicy.js';
import {
  projectToolRole,
  projectToolSet,
  type ProjectSessionRef,
  type WorkerPortUse,
} from './projects/projectSessionTools.js';
import type { ProjectExports } from './canvas/projectExports.js';
import type { FactorySession } from './DroidRuntime.js';
import { chatFolder } from './droidexPaths.js';
import { isBotTranscriptFile, sessionFilePath } from './history.js';
import { hasCanvas, withoutSwitchedOff, withoutUnusableMemory } from './chatMcpServers.js';
import type { ChatConnectors } from './connectors/chatConnectors.js';
import { connectorInteractions, withMissingConnectors } from './connectors/chatConnectors.js';
import { mcpSwitches } from './mcpSwitches.js';
import { isTurnPicture, type TurnAttachment } from './providers/turnAttachments.js';
import { withGuidance } from './toolGuide.js';
import { MANAGED_BY_BOT } from './ownedSession.js';
import { isCurrentBotToolSet } from './bot/botMcpServer.js';

import type { SessionRegistry } from './SessionRegistry.js';
import type { SessionLaunch } from './library/LibraryService.js';
import type { PrimaryAutomaticCompactionTarget, SessionCompaction } from './SessionCompaction.js';
import type { SessionEventFlow } from './SessionEventFlow.js';
import type { LiveOperationTarget, SessionContext } from './SessionContext.js';
import type { ChildSessions } from './ChildSessions.js';
import type { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';
import { OwnedProcessesFoundError } from './processes/processTermination.js';
import {
  autoFixPrompt,
  canonicalPrUrl,
  commandLineContains,
  type DroidProfile,
} from '@droidex/protocol';
import { errMsg } from './errors.js';
import {
  buildCreatedSessionSummary,
  buildResumedProviderSummary,
  buildResumedSession,
  createInteractionModeForCommand,
  createModelDefaultsForProvider,
  requireAutonomyForCommand,
  resumeHandle,
} from './sessionOpening.js';
import type { ProviderInteractions } from './providers/interactions.js';
import {
  CONTEXT_WINDOW_UNSUPPORTED,
  harnessesWithModels,
  ULTRACODE_UNSUPPORTED,
} from './providers/harnessNames.js';
import { requireProviderKind } from './providers/providerKind.js';
import { modelToRun } from './providers/providerStatus.js';
import { failedTurnSummary, type PrimaryTurnRequest } from './providers/primaryTurn.js';
import { UsageLimitError, usageLimitDetails } from './providers/usageLimit.js';
import {
  droidLaunchSettings,
  requireDroidReasoningSupported,
} from './providers/droid/droidLaunch.js';
import { droidSessionOf } from './providers/droid/DroidProviderSession.js';
import {
  PrimaryTurnState,
  type DelegatedTurn,
  type SessionCloseMode,
  type TypedTurn,
} from './PrimaryTurnState.js';
import type {
  DelegatedTurnEnd,
  Provider,
  ProviderOpenInput,
  ProviderSession,
  SteerOutcome,
} from './providers/session.js';
import { SessionCreateAdmission } from './SessionCreateAdmission.js';
import type { TeammateChats } from './teammates/TeammateChats.js';

const MAX_AUTOMATIC_SESSION_RUNTIMES = 20;
const MAX_RECENT_STEER_OUTCOMES = 64;
// How long a settled turn waits for Send now's interrupt. A harness that never
// answers it must not leave the chat busy for good.
const SEND_NOW_INTERRUPT_WAIT_MS = 5_000;

export type SessionCreateCommand = Extract<ClientCommand, { type: 'session.create' }> & {
  /** Set when the user typed the first prompt. */
  onUserDelivery?: SessionPrompt['onUserDelivery'];
  /** The Library files the first prompt carries, already resolved to exact versions. */
  attachments?: readonly TurnAttachment[];
  teammate?: SessionSummary['teammate'];
  /** What the harness is told, when that is more than the goal the chat shows. */
  prompt?: string;
};

export interface SessionBranch {
  lineage: SessionLineage;
  prompt: string;
}

async function sessionRuntimeCwd(appCwd?: string, teammate?: { id: string }): Promise<string> {
  if (appCwd) return appCwd;
  const chatCwd = chatFolder(teammate);
  await mkdir(chatCwd, { recursive: true });
  return chatCwd;
}

interface LocalMcpResource {
  close(): Promise<void>;
}
interface AdmittedPrompt {
  liveSession: LiveSession;
  stops: number;
}
interface DeferredClose {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
  started: boolean;
  abortIfOwnedProcesses: boolean;
  retryOnFailure?: boolean;
  retryTimer?: ReturnType<typeof setTimeout>;
}
export interface SessionCloseOptions {
  abortIfOwnedProcesses?: boolean;
}
interface CloseOperation {
  deferred: DeferredClose;
  created: boolean;
}
export interface StartedLocalMcpResources {
  servers: LocalMcpResource[];
  configs: McpServerConfig[];
  inAppServers?: SdkMcpServer[];
  ownedMcpServerNames?: readonly string[];
  /** What the agent is told of these tools: when to use them unasked, or its whole Bot role. */
  guidance?: string;
  /** The part of the guidance the user can edit while the conversation goes on. */
  editableGuidance?: string;
  /** Set for a Project session: the role its servers were chosen for. */
  projectRole?: ProjectRole['role'];
  /** Set for a Bot session: the role and tool set its one server was started for. */
  botTools?: BotToolSet;
  /** Bot child workspace and authority check, after MCP setup and before provider open. */
  validateWorkspace?: (cwd: string) => Promise<void>;
  retainWorkerPorts?: () => Promise<WorkerPortUse | undefined>;
  mcpChange?: number;
  connectors?: ChatConnectors;
}

/**
 * The prompt the app opens a chat with, when only the launch's own
 * beforeFirstTurn work decides it. Its receipt says whether the runtime took it.
 */
interface FirstTurn {
  prompt: () => string | undefined;
  isCurrent: () => boolean;
  dispatched: (receipt: Promise<AutomationDeliveryReceipt>) => void;
  /** Written on the prompt's row, so a lost receipt reconciles by id. */
  deliveryId?: string;
}

export type AutomaticSessionLaunch = (
  | {
      firstTurn: FirstTurn;
      startedBy?: Extract<SessionSummary['startedBy'], { by: 'bot' }>;
      checkStarter?: never;
    }
  | {
      firstTurn?: never;
      startedBy: NonNullable<SessionSummary['startedBy']>;
      checkStarter?: () => void;
    }
  | {
      /** Opened idle: a Bot Home before it replaces the current one, or a teammate's conversation. */
      firstTurn?: never;
      startedBy?: never;
      checkStarter?: never;
      botTools?: `home-${string}`;
    }
) & {
  /** A Bot session's role and tool set, which decide its servers and harness scope. */
  botTools?: BotToolSet;
};
export interface ScheduledTurnOptions {
  wakingProjectLead?: boolean;
  autoFix?: boolean;
  deliveryId?: string;
  /** Runs once the chat is open and idle, before the prompt. Resolves to why nothing may be sent. */
  prepare?: () => Promise<string | undefined>;
}

export interface SessionPrompt {
  text: string;
  onUserAdmission?: (id: string) => void;
  // Set only on what the user sends from a composer.
  onUserDelivery?: (id: string) => void;
  mentions?: ProviderMention[];
  // See PrimaryTurnRequest.appStarted: set for a turn the app owes the chat.
  appStarted?: { notice?: string };
  // A typed steer is listed as pending until the model
  // takes it in, whether the harness holds it or it waits on the queue.
  steerId?: string;
  // Written on the user prompt row before provider dispatch so receipts reconcile by id.
  deliveryId?: string;
  // When it was sent, relative to the chat's other prompts.
  order: number;
  // Nobody typed it (a scheduled delivery, a message from another chat), so
  // the chat has not shown it and the turn draws it.
  announce?: true;
  autoFix?: boolean;
  // The chat already shows it, on the row of the question it answers, which has
  // to say so when Stop takes the answer back.
  onQuestionRow?: { unsent: () => void };
  // The sender's guard on a message from another chat. Once it turns false the
  // prompt is dropped wherever it waits, as a Stop drops it.
  isCurrent?: () => boolean;
  // What the Canvas pane had selected when this prompt was composed. It stays
  // with the prompt wherever it waits, so a later selection change cannot
  // retarget it, and the turn that runs it mints its lease from this.
  canvasContext?: CanvasTurnContext;
  attachments?: readonly TurnAttachment[];
  delivery?: SteeredReportDelivery;
}

/** Acceptance settles handoff; acknowledgement only clears the reply's unread flag. */
export interface SteeredReportDelivery {
  accepted: () => void;
  declined: (reason: 'stale' | 'refused') => void;
  acknowledged?: () => void;
}

export interface LiveSession {
  readonly turn: PrimaryTurnState;
  autoCompacting: boolean;
  summary: SessionSummary;
  session: ProviderSession;
  readonly extraEnv?: Readonly<Record<string, string>>;
  readonly releaseWorkerPorts?: () => void;
  // The SDK session behind the provider session, for the subsystems only Droid
  // has: context stats, compaction, spec mode, rewind and child sessions.
  // Absent on every other provider, and each of those subsystems is skipped.
  droid?: FactorySession;
  closePromise?: Promise<void>;
  // The Canvas leases the running turn holds (spec §6), revoked wherever that
  // turn ends so a lease never outlives the turn that pinned it.
  canvasTurn?: CanvasTurnLeases;
  restartBeforeNextTurn?: boolean;
  /** The runtime predates turns taken outside DROIDEX, so a scheduled prompt restarts it too. */
  missesOutsideTurns?: boolean;
  /** Which change to its harness's MCP switches it opened with. */
  readonly mcpChange?: number;
  readonly connectors?: ChatConnectors;
  /** Codex keeps the tools a chat began with, whatever it is given when it is opened again. */
  isResumed?: boolean;
  providerClosePromise?: Promise<void>;
  createAdmission?: SessionCreateAdmission;
  mcpServers: LocalMcpResource[];
  // Running MCP handles reused when compaction swaps the provider session.
  mcpConfigs: McpServerConfig[];
  /** What its harness was told when it opened, which a compaction's replacement needs again. */
  readonly told?: Pick<ProviderOpenInput, 'appDesignSystem' | 'systemPromptAppend'>;
  todoDisabled?: boolean;
  compacting?: boolean; // Manual-compaction overlap guard; auto-compaction is separate.
  unsubscribe?: () => void; // Primary provider notification subscription, replaced on swap.
  catalogUnsubscribe?: () => void;
}
type LifecycleError = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

type LibraryLaunchResult = Pick<
  ProviderOpenInput,
  'systemPromptAppend' | 'extraEnv' | 'disableNativeMemory'
>;

export interface SessionLifecycleDependencies {
  onUserPrompt?: (appSessionId: string) => void;
  teammateGuidance?: TeammateChats['guidance'];
  // Why a chat may take no new turn, such as a Project worker that has finished.
  refusedTurn?: (appSessionId: string) => string | undefined;
  onTurnEnded?: (
    session: LiveSession,
    turn: TypedTurn | DelegatedTurn | undefined,
    error?: string,
  ) => void;
  beforeFirstTurn?:
    | ((
        session: SessionSummary,
        clientRef: string,
        canvas: SessionCreateCommand['canvas'],
        admission: SessionCreateAdmission,
      ) => Promise<void>)
    | undefined;
  onSessionAvailable?: ((appSessionId: string) => void) | undefined;
  // A scheduled runtime slot was released without a session closing.
  onScheduledCapacityChanged?: (() => void) | undefined;
  provider: (kind: ProviderKind) => Provider;
  providerStatus?: (kind: ProviderKind) => ProviderStatus | undefined;
  // Library context for a non-Project chat (memory header, outputs dir, native memory switch).
  prepareSessionLaunch?: (input: SessionLaunch) => LibraryLaunchResult & {
    bindSession?: (appSessionId: string) => void;
  };
  restoreSessionLaunch?: (input: SessionLaunch & { appSessionId: string }) => LibraryLaunchResult;
  registry: SessionRegistry<LiveSession>;
  ensureConnected: () => void;
  whenSessionHistoryReady: () => Promise<void>;
  isTeammate: (name: string) => boolean;
  getFactoryDefaults: () => Promise<FactoryDefaultSettings>;
  maxContextTokensForModel: (modelId?: string) => number | undefined;
  startLocalMcpServers: (
    ref: ProjectSessionRef &
      Partial<Pick<SessionSummary, 'autonomy' | 'botTools' | 'teammate'>> & {
        purpose?: SessionPurpose;
      },
    kind: ProviderKind,
    cwd?: string,
  ) => Promise<StartedLocalMcpResources>;
  interactionsFor: (ref: { id: string }) => ProviderInteractions;
  compaction: Pick<
    SessionCompaction,
    'resolveLimit' | 'arm' | 'subscribePrimary' | 'afterTurn' | 'cancel' | 'forgetSession'
  >;
  isShutdownStarted: () => boolean;
  childSessions: Pick<ChildSessions, 'attachParent' | 'closeParent' | 'retryAgentWave'>;
  agentProcesses: Pick<
    AgentProcessMonitor,
    'track' | 'untrack' | 'killSession' | 'setIgnoredCommands' | 'noteActivity'
  >;
  applyPendingSettingsToSummary: (summary: SessionSummary) => SessionSummary;
  recordLineage: (appSessionId: string, lineage: SessionLineage) => void;
  applyPendingSessionSettings: (appSessionId: string) => Promise<boolean>;
  waitForSettingsMutations?: (appSessionId: string) => Promise<void>;
  /** Brings in the turns a chat's session took outside DROIDEX. Never rejects; undefined when there is nothing to wait for. */
  syncOutsideTurns?: (appSessionId: string) => Promise<void> | undefined;
  runPrimaryTurn: (liveSession: LiveSession, request: PrimaryTurnRequest) => Promise<void>;
  canvasTurns: Pick<CanvasTurns, 'beginTurn' | 'endSession' | 'activeScope'>;
  projectExports: Pick<ProjectExports, 'endSession' | 'endAll'>;
  eventFlow: Pick<SessionEventFlow, 'apply' | 'beginTurn'>;
  context: Pick<
    SessionContext,
    'refresh' | 'stopPolling' | 'stopSession' | 'forgetSession' | 'preserveUsage'
  >;
  hasPendingInteractions: (appSessionId: string) => boolean;
  hasActiveSettingsChanges: (appSessionId: string) => boolean;
  // Durable transcript for a provider that keeps no session file of its own.
  // Opened with the live session, released when it closes.
  openProviderTranscript: (summary: SessionSummary) => void;
  forgetProviderTranscript: (appSessionId: string) => void | Promise<void>;
  forgetInteractions: (appSessionId: string) => void;
  // A stopped turn takes its secret cards and runs with it, whatever the
  // provider does with its own pending prompts.
  cancelSecrets: (appSessionId: string) => void;
  // Settles every approval, question and secret card the chat is waiting on.
  cancelPending: (appSessionId: string) => void;
  forgetEventFlow: (appSessionId: string) => void;
  forgetPendingSettings: (appSessionId: string) => void;
  closeBrowserSession: (appSessionId: string) => Promise<void>;
  // Ends a live voice conversation before the provider session it runs on is
  // torn down, so no realtime session is left open.
  stopVoiceSession: (appSessionId: string) => Promise<void>;
  emit: (event: ServerEvent) => void;
  emitError: (error: LifecycleError) => void;
  // A live progress row while a turn stops to send now; it is not stored.
  appendProgress: (appSessionId: string, text: string) => void;
  // The transcript row a crashed runtime leaves behind, stored with the chat.
  appendError: (
    appSessionId: string,
    message: string,
    details?: ReturnType<typeof usageLimitDetails>,
  ) => void;
  // A steer the harness has just delivered into the running turn: the row that
  // marks where the model took it in, and what the transcript stores.
  appendSteer: (appSessionId: string, text: string, steerId: string) => void | Promise<void>;
  catalogUpdated: (liveSession: LiveSession, items: SkillInfo[]) => void;
  emitSessionList: (closedProviderSessionId: string) => void | Promise<void>;
  settleStreaming: (appSessionId: string, sourceSessionId: string) => Promise<void>;
  // Releases the longest-idle runtime other than this one; true when one went.
  releaseRuntimeForCapacity: (excludedAppSessionId: string) => Promise<boolean>;
  // Keeps this one's runtime open while a message is on its way into it.
  holdRuntime: <T>(appSessionId: string, deliver: () => Promise<T>) => Promise<T>;
}
export class SessionLifecycle {
  private readonly deferredCloses = new WeakMap<LiveSession, DeferredClose>();
  // Keeps in-flight closes visible by chat id even after registry.unregister()
  // runs, until post-unregister cleanup (forget* and emitSessionList) settles.
  private readonly activeCloses = new Map<string, Promise<void>>();
  private readonly processSubscriptions = new WeakMap<
    ProviderSession,
    { stop(): void; release(): void }
  >();
  private automaticCreates = 0;
  private readonly steerOutcomes = new WeakMap<
    LiveSession,
    Map<string, Pick<SessionPrompt, 'text' | 'mentions'> | 'delivered'>
  >();
  private readonly resumeOperations = new Map<string, Promise<LiveSession | undefined>>();
  private readonly pendingOpenOperations = new Map<Promise<unknown>, { cwd: string | undefined }>();
  private readonly resumeErrors = new Map<string, string>();
  // Native forks inherit their source cwd and bypass session create/resume,
  // so they register here for the same reservation overlap and admission
  // fencing instead of spawning underneath a committed removal.
  private readonly pendingForkCwds = new Map<symbol, string | undefined>();
  private readonly terminalAdmissions = new Set<{ cwd: string }>();
  // Removal targets a previous sidecar generation may still be deleting.
  // Unlike worktreeRemovals these never cancel: the orphan cannot observe
  // opens, so admission is simply refused until the target is confirmed gone.
  private readonly orphanedRemovalTargets = new Set<string>();
  private readonly worktreeRemovals = new Map<string, { committed: boolean; cancel(): void }>();
  private closeGeneration = 0;
  private readonly closedAt = new Map<string, number>();
  // A close after a native copy is announced cancels that fork's first open,
  // but must not prevent a deliberate resume after the attempt ends.
  private readonly forkOpens = new Map<string, 'pending' | 'closed'>();
  // How often each chat was stopped or discarded. A prompt that was accepted
  // but has not started its turn compares the count it was accepted at, so a
  // Stop takes it back even while there is no runtime to interrupt.
  private readonly stops = new Map<string, number>();
  // A chat relaunching with new settings: the prompts waiting for it, in
  // the order they were sent, since it has no runtime to queue them on, and the
  // usage limit it is held on, which its reopened summary carries.
  private readonly relaunches = new Map<
    string,
    { waiting: SessionPrompt[]; usageLimit: SessionSummary['usageLimit'] }
  >();

  constructor(private readonly dependencies: SessionLifecycleDependencies) {}

  private async startMcp(
    ref: Parameters<SessionLifecycleDependencies['startLocalMcpServers']>[0] &
      Pick<SessionSummary, 'teammate'>,
    kind: ProviderKind,
    cwd: string | undefined,
  ): Promise<StartedLocalMcpResources> {
    const mcpChange = mcpSwitches.changesTo(kind, cwd);
    const mcp = await this.dependencies.startLocalMcpServers(ref, kind, cwd);
    const local = await withoutSwitchedOff(mcp, kind, ref.purpose, cwd);
    const editableGuidance = this.dependencies.teammateGuidance?.(ref, cwd);
    const guidance = [local.guidance, editableGuidance].filter(Boolean).join('\n\n') || undefined;
    const given = { ...local, guidance, editableGuidance, mcpChange };
    const { withConnectors } = await import('./connectors/connectorGateway.js');
    return withConnectors(given, kind, ref, this.dependencies.interactionsFor);
  }

  // Fork admission carries the same fencing as every other open: refused
  // outright into committed or foreign-owned removal, and its cwd pins the
  // checkout against reservations for the fork's full duration.
  admitForkOpen(cwd: string | undefined): (() => void) | undefined {
    if (this.dependencies.isShutdownStarted() || !this.admitWorktreeOpen(cwd)) return undefined;
    const key = Symbol('fork-open');
    this.pendingForkCwds.set(key, cwd === undefined ? undefined : canonicalPath(cwd));
    return () => {
      this.pendingForkCwds.delete(key);
    };
  }

  beginForkOpen(appSessionId: string): void {
    this.forkOpens.set(this.chatKey(appSessionId), 'pending');
  }

  endForkOpen(appSessionId: string): void {
    this.forkOpens.delete(this.chatKey(appSessionId));
  }

  isCloseRequested(appSessionId: string): boolean {
    return this.forkOpens.get(this.chatKey(appSessionId)) === 'closed';
  }
  // Provisional opens stop counting once registration turns them into live runtimes.
  runtimeLoad(): { live: number; limit: number } {
    const registry = this.dependencies.registry;
    const opening = [...this.resumeOperations.keys()].filter((id) => !registry.getLive(id)).length;
    return {
      live: registry.liveCount + this.automaticCreates + opening,
      limit: MAX_AUTOMATIC_SESSION_RUNTIMES,
    };
  }

  private canStartAutomaticRuntime(appSessionId?: string): boolean {
    // A resume under way already holds its slot.
    if (appSessionId && this.resumeOperations.has(appSessionId)) return true;
    return this.runtimeLoad().live < MAX_AUTOMATIC_SESSION_RUNTIMES;
  }

  async createAutomatic(
    command: SessionCreateCommand,
    appSessionId?: string,
    launch?: AutomaticSessionLaunch,
  ): Promise<boolean> {
    if (!this.canStartAutomaticRuntime()) return false;
    this.automaticCreates += 1;
    let reserved = true;
    const release = () => {
      if (!reserved) return;
      reserved = false;
      this.automaticCreates -= 1;
    };
    try {
      await this.create(command, undefined, appSessionId, release, launch);
      return true;
    } finally {
      release();
      this.dependencies.onScheduledCapacityChanged?.();
    }
  }

  async makeAutomaticRuntimeRoom(appSessionId: string): Promise<boolean> {
    if (!this.canStartAutomaticRuntime())
      await this.dependencies.releaseRuntimeForCapacity(appSessionId);
    return this.canStartAutomaticRuntime();
  }

  // A branch keeps the user's goal while its first prompt carries the source transcript.
  async create(
    command: SessionCreateCommand,
    branch?: SessionBranch,
    requestedAppSessionId?: string,
    releaseCreateReservation?: () => void,
    launch?: AutomaticSessionLaunch,
  ): Promise<void> {
    if (!this.admitWorktreeOpen(command.cwd)) {
      this.dependencies.emitError({
        code: 'session.create_failed',
        clientRef: command.clientRef,
        message: 'This temporary worktree is being removed. Choose the main checkout.',
      });
      return;
    }
    const operation = this.createOperation(
      command,
      branch,
      requestedAppSessionId,
      releaseCreateReservation,
      launch,
    );
    this.pendingOpenOperations.set(operation, { cwd: command.cwd });
    try {
      await operation;
    } finally {
      this.pendingOpenOperations.delete(operation);
    }
  }

  private isLiveRuntimeCurrent(liveSession: LiveSession, session: ProviderSession): boolean {
    const d = this.dependencies;
    return (
      !d.isShutdownStarted() &&
      d.registry.getLive(liveSession.summary.appSessionId) === liveSession &&
      liveSession.session === session &&
      !liveSession.turn.closeMode &&
      !session.isClosed
    );
  }

  private isSessionBusy(liveSession: LiveSession): boolean {
    return (
      liveSession.turn.streaming || liveSession.compacting === true || liveSession.autoCompacting
    );
  }

  // Single authoritative post-open installation sequence shared by create and resume.
  private async installLiveSession(
    liveSession: LiveSession,
    registerGate: () => void,
    afterRegister?: () => void,
  ): Promise<void> {
    const d = this.dependencies;
    const { appSessionId } = liveSession.summary;
    this.subscribeAutomaticCompaction(liveSession);
    await d.registry.register(liveSession, registerGate);
    afterRegister?.();
    this.subscribeCatalog(liveSession);
    this.observeProviderClosure(liveSession);
    // Registered first, so the failed-open path that unregisters also releases it.
    d.openProviderTranscript(liveSession.summary);
    this.trackProviderProcess(appSessionId, liveSession.session, liveSession.mcpConfigs);
    const children = d.childSessions.attachParent(appSessionId);
    liveSession.session.restoreChildren?.(children);
    this.subscribeBackgroundEvents(liveSession);
  }

  private providerCreateExtras(input: {
    command: SessionCreateCommand;
    kind: ProviderKind;
    interactionMode: ReturnType<typeof createInteractionModeForCommand>;
    primary: ReturnType<typeof createModelDefaultsForProvider>;
    defaults: FactoryDefaultSettings;
    compactionModel: string;
    compactionTokenLimit: number;
  }): Pick<Parameters<Provider['create']>[0], 'droidLaunch' | 'ultracode' | 'fastMode'> {
    if (input.kind === 'droid') {
      return {
        droidLaunch: droidLaunchSettings({
          command: input.command,
          interactionMode: input.interactionMode,
          primary: input.primary,
          defaults: input.defaults,
          compactionModel: input.compactionModel,
          compactionTokenLimit: input.compactionTokenLimit,
        }),
      };
    }
    if (HARNESSES[input.kind].models.fastMode) {
      return {
        ultracode: input.command.ultracode,
        fastMode: input.command.fastMode ?? false,
      };
    }
    return {};
  }

  private buildProviderCreateOptions(input: {
    command: SessionCreateCommand;
    requestedAppSessionId?: string;
    ref: { id: string; clientRef?: string; purpose?: SessionSummary['sessionPurpose'] };
    kind: ProviderKind;
    runtimeCwd: string;
    appDesignSystem?: Awaited<ReturnType<typeof readDesignSystemManifest>>;
    launchContext?: ReturnType<NonNullable<SessionLifecycleDependencies['prepareSessionLaunch']>>;
    interactionMode: ReturnType<typeof createInteractionModeForCommand>;
    autonomy: ReturnType<typeof requireAutonomyForCommand>;
    primary: ReturnType<typeof createModelDefaultsForProvider>;
    defaults: FactoryDefaultSettings;
    compactionModel: string;
    compactionTokenLimit: number;
    mcp: StartedLocalMcpResources;
    extraEnv?: Readonly<Record<string, string>>;
  }): Parameters<Provider['create']>[0] {
    const d = this.dependencies;
    const { command, kind, launchContext, mcp, primary } = input;
    return {
      appSessionId: input.requestedAppSessionId,
      ...(command.droidProfile ? { droidProfile: command.droidProfile } : {}),
      cwd: input.runtimeCwd,
      ...(command.title.trim() ? { title: command.title.trim() } : {}),
      sessionPurpose: command.sessionPurpose,
      appDesignSystem: input.appDesignSystem,
      projectRole: mcp.projectRole,
      ...(mcp.botTools ? { botTools: mcp.botTools } : {}),
      ...withGuidance(launchContext?.systemPromptAppend, mcp),
      extraEnv: input.extraEnv,
      ...(launchContext?.disableNativeMemory ? { disableNativeMemory: true } : {}),
      interactionMode: input.interactionMode,
      autonomy: input.autonomy,
      ...primary,
      ...(kind !== 'droid' && !primary.modelId
        ? { modelId: d.providerStatus?.(kind)?.defaultModelId }
        : {}),
      mcpServers: mcp.configs,
      ...(mcp.ownedMcpServerNames ? { ownedMcpServerNames: mcp.ownedMcpServerNames } : {}),
      ...(kind === 'claude'
        ? { canvasActiveScope: () => d.canvasTurns.activeScope(input.ref.id)?.scopeId }
        : {}),
      interactions: connectorInteractions(d.interactionsFor(input.ref), mcp.connectors),
      ...this.providerCreateExtras(input),
      ...(mcp.inAppServers ? { inAppMcpServers: mcp.inAppServers } : {}),
    };
  }

  private async savedDefaults(
    droidProfile: DroidProfile | undefined,
  ): Promise<FactoryDefaultSettings> {
    if (droidProfile) return readFactoryDefaults(droidHome(droidProfile));
    return this.dependencies.getFactoryDefaults();
  }

  private async prepareCreateLaunch(command: SessionCreateCommand, botTools?: BotToolSet) {
    const d = this.dependencies;
    const { autonomy, kind } = validateCreateCommand(command);
    const provider = d.provider(kind);
    // A Bot chat runs what Bot chose. The login's saved choices are for the user's own chats.
    const defaults = botTools ? {} : await this.savedDefaults(command.droidProfile);
    const interactionMode = createInteractionModeForCommand(command, defaults);
    const primary = createModelDefaultsForProvider(kind, interactionMode, command, defaults);
    // A Claude chat keeps the exact version it starts on, so a release never moves it.
    if (kind === 'claude') Object.assign(primary, modelToRun(d.providerStatus?.(kind), primary));
    const compactionModel = command.compactionModel ?? defaults.compactionModel ?? 'current-model';
    const compactionTokenLimit = await d.compaction.resolveLimit({
      modelId: primary.modelId,
      uiOverride: {
        ...(command.compactionTokenLimit !== undefined
          ? { compactionTokenLimit: command.compactionTokenLimit }
          : {}),
        ...(command.compactionTokenLimitPerModel !== undefined
          ? { compactionTokenLimitPerModel: command.compactionTokenLimitPerModel }
          : {}),
      },
      defaults,
    });
    return {
      autonomy,
      kind,
      provider,
      defaults,
      interactionMode,
      primary,
      compactionModel,
      compactionTokenLimit,
    };
  }

  private finalizeCreatedSummary(input: {
    command: SessionCreateCommand;
    launch: Awaited<ReturnType<SessionLifecycle['prepareCreateLaunch']>>;
    providerSession: ProviderSession;
    appSessionId: string;
    autoCompactionArmed: boolean;
    startedBy?: SessionSummary['startedBy'];
    teammate?: SessionSummary['teammate'];
    projectTools?: SessionSummary['projectTools'];
    botTools?: BotToolSet;
    branch?: SessionBranch;
  }): SessionSummary {
    const { command, launch, providerSession, appSessionId, botTools, branch } = input;
    const maxContextTokens =
      launch.kind === 'droid'
        ? this.dependencies.maxContextTokensForModel(launch.primary.modelId)
        : undefined;
    const created = buildCreatedSessionSummary({
      command,
      appSessionId,
      interactionMode: launch.interactionMode,
      primary: launch.primary,
      compactionModel: launch.compactionModel,
      // A Bot session runs at what its provider holds it to: Droid keeps it at Off.
      autonomy: botTools ? providerSession.autonomy : launch.autonomy,
      provider: launch.kind,
      ...(providerSession.resumeId ? { resumeId: providerSession.resumeId } : {}),
      ...(providerSession.canvasTools ? { canvasTools: providerSession.canvasTools } : {}),
      ...(input.projectTools ? { projectTools: input.projectTools } : {}),
      ...(maxContextTokens !== undefined ? { maxContextTokens } : {}),
      ...(input.autoCompactionArmed ? { compactionTokenLimit: launch.compactionTokenLimit } : {}),
      now: Date.now(),
    });
    created.providerSessionId = providerSession.providerSessionId;
    if (input.startedBy) created.startedBy = input.startedBy;
    if (input.teammate) created.teammate = input.teammate;
    if (botTools) created.botTools = botTools;
    if (!branch) return created;
    this.dependencies.recordLineage(appSessionId, branch.lineage);
    return { ...created, lineage: branch.lineage };
  }

  private async createOperation(
    command: SessionCreateCommand,
    branch?: SessionBranch,
    requestedAppSessionId?: string,
    releaseCreateReservation?: () => void,
    launch?: AutomaticSessionLaunch,
  ): Promise<void> {
    const { firstTurn, startedBy, checkStarter, botTools } = launch ?? {};
    const opensIdle = launch !== undefined && !firstTurn && !startedBy;
    const d = this.dependencies;
    const title = stripLeadingTeammateTags(command.title, d.isTeammate);
    if (title !== command.title || command.canvas)
      command = { ...command, title, ...(command.canvas ? { sessionPurpose: 'design' } : {}) };
    d.ensureConnected();
    const appCwd = command.cwd ?? '';
    let pendingLiveSession: LiveSession | undefined;
    const ref = {
      id: requestedAppSessionId ?? '',
      clientRef: command.clientRef,
      purpose: command.sessionPurpose,
      botTools,
      teammate: command.teammate,
      autonomy: command.autonomy,
      isCurrent: () => this.isCurrentToolSession(ref.id, pendingLiveSession),
    };
    let pendingMcpServers: LocalMcpResource[] = [];
    let pendingSession: ProviderSession | undefined;
    let workerPorts: WorkerPortUse | undefined;

    try {
      // A Bot session opens with its role's current tools; no other session has any.
      if (
        !botSessionMetadataValid({ sessionPurpose: command.sessionPurpose, startedBy, botTools }) ||
        (botTools && !isCurrentBotToolSet(botTools))
      )
        throw new Error('A Bot chat opens only with its role and current Bot tools.');
      const launch = await this.prepareCreateLaunch(command, botTools);
      const runtimeCwd = await sessionRuntimeCwd(appCwd, command.teammate);
      const appDesignSystem =
        appCwd && hasCanvas(launch.kind, command.sessionPurpose)
          ? await readDesignSystemManifest(appCwd)
          : undefined;
      this.requireOpenAdmission();
      ref.autonomy = launch.autonomy;
      const mcp = await this.startMcp(ref, launch.kind, appCwd);
      pendingMcpServers = mcp.servers;
      if (mcp.validateWorkspace) await mcp.validateWorkspace(appCwd);
      this.requireOpenAdmission();
      workerPorts = await mcp.retainWorkerPorts?.();
      this.requireOpenAdmission();
      // Project and Bot roles receive their own tools and guidance instead of Library memory.
      const launchContext =
        mcp.projectRole || mcp.botTools
          ? undefined
          : withoutUnusableMemory(
              launch.kind,
              d.prepareSessionLaunch?.({
                appSessionId: requestedAppSessionId,
                provider: launch.kind,
                cwd: appCwd || runtimeCwd,
                teammate: command.teammate !== undefined,
              }),
            );
      const openInput = this.buildProviderCreateOptions({
        ...launch,
        command,
        requestedAppSessionId,
        ref,
        runtimeCwd,
        appDesignSystem,
        launchContext,
        mcp,
        extraEnv: workerPorts?.extraEnv ?? launchContext?.extraEnv,
      });
      const providerSession = await launch.provider.create(openInput);
      pendingSession = providerSession;
      const droid = droidSessionOf(providerSession);
      this.requireOpenAdmission();
      const autoCompactionArmed =
        droid !== undefined &&
        (await d.compaction.arm(
          {
            session: droid,
            isCurrent: () => !d.isShutdownStarted() && pendingSession === providerSession,
          },
          launch.compactionTokenLimit,
        ));
      this.requireOpenAdmission();

      const appSessionId = requestedAppSessionId ?? providerSession.providerSessionId;
      launchContext?.bindSession?.(appSessionId);
      const summary = this.finalizeCreatedSummary({
        command,
        launch,
        providerSession,
        appSessionId,
        autoCompactionArmed,
        startedBy: startedBy,
        teammate: command.teammate,
        projectTools: mcp.projectRole && projectToolSet(mcp.projectRole),
        botTools: mcp.botTools,
        branch,
      });
      // No first prompt is on its way, so `intake` would hold every delivery back for good.
      if (opensIdle) summary.phase = 'paused';
      ref.id = appSessionId;
      const liveSession = createLiveSession(
        summary,
        providerSession,
        droid,
        mcp,
        openInput,
        workerPorts,
      );
      pendingLiveSession = liveSession;
      const admission = new SessionCreateAdmission(() =>
        this.isLiveRuntimeCurrent(liveSession, providerSession),
      );
      liveSession.createAdmission = admission;
      await this.installLiveSession(liveSession, () => {
        this.requireOpenAdmission();
        releaseCreateReservation?.();
      });
      // Commit dependent ownership before the provider can execute its first task.
      await d.beforeFirstTurn?.(summary, command.clientRef, command.canvas, admission);
      if (mcp.validateWorkspace) await mcp.validateWorkspace(appCwd);
      const firstPrompt = firstTurn?.prompt();
      if (firstTurn && !firstPrompt?.trim())
        throw new Error('This chat opened without its first prompt.');
      this.requireOpenAdmission();
      admission.requireCurrent();
      const publish = () => {
        admission.requireCurrent();
        checkStarter?.();
        d.emit({
          type: 'session.created',
          clientRef: command.clientRef,
          session: liveSession.summary,
        });
        admission.admit();
        liveSession.createAdmission = undefined;
      };
      if (firstTurn && firstPrompt) {
        publish();
        const { deliveryId } = firstTurn;
        firstTurn.dispatched(
          dispatchTurn(
            (delivery) =>
              this.driveInBackground(
                appSessionId,
                {
                  ...sessionPrompt(firstPrompt),
                  announce: true,
                  ...(deliveryId && { deliveryId }),
                },
                delivery,
              ).finally(() => {
                // Its sender keeps a tracked prompt that did not run, and delivers it again.
                if (deliveryId) this.endIntake(liveSession);
              }),
            firstTurn.isCurrent,
            () =>
              firstTurn.isCurrent() &&
              !d.isShutdownStarted() &&
              d.registry.getLive(appSessionId) === liveSession &&
              liveSession.session === providerSession &&
              !liveSession.turn.closeMode &&
              !liveSession.turn.interrupting,
            deliveryId,
          ),
        );
        return;
      }
      // A chat can open with nothing to say: voice mode creates the session so
      // the conversation has a thread to attach to, and the first request
      // arrives spoken. Driving an empty prompt would run a turn about nothing.
      const prompt = branch
        ? sessionPrompt(branch.prompt)
        : {
            ...sessionPrompt(
              command.prompt ?? command.goal,
              command.mentions,
              undefined,
              command.canvasContext,
              command.attachments,
            ),
            onUserDelivery: command.onUserDelivery,
          };
      if (startedBy) {
        // The starter's access is read again when the provider takes the prompt.
        const guarded = checkStarter
          ? { ...prompt, isCurrent: () => passes(checkStarter) }
          : prompt;
        if (summary.provider === 'claude') {
          const stops = this.stopCount(appSessionId);
          await d.waitForSettingsMutations?.(appSessionId);
          this.requireOpenAdmission();
          if (this.stopCount(appSessionId) !== stops)
            throw new Error('The new chat was stopped before it received its prompt.');
        }
        if (
          !this.isLiveRuntimeCurrent(liveSession, providerSession) ||
          this.refuseTurn(appSessionId, liveSession) ||
          liveSession.turn.streaming ||
          liveSession.restartBeforeNextTurn
        )
          throw new Error('The new chat could not take its first prompt.');
        publish();
        void this.runTurn(liveSession, guarded).catch((error: unknown) => {
          this.reportTurnError(appSessionId, error);
        });
      } else {
        publish();
        if (prompt.text.trim() || prompt.mentions?.length || prompt.attachments?.length)
          void this.driveInBackground(appSessionId, prompt);
      }
    } catch (error) {
      await this.cleanupFailedOpen(
        pendingMcpServers,
        pendingSession,
        pendingLiveSession,
        workerPorts,
      );
      if (!isOpenAdmissionClosed(error)) {
        d.emitError({
          code: 'session.create_failed',
          clientRef: command.clientRef,
          message: errMsg(error),
        });
      }
    }
  }

  private isCurrentToolSession(appSessionId: string, live: LiveSession | undefined): boolean {
    const d = this.dependencies;
    return (
      live !== undefined &&
      !d.isShutdownStarted() &&
      d.registry.getLive(appSessionId) === live &&
      !live.turn.closeMode &&
      !live.session.isClosed
    );
  }

  // Checking cleanup yields to user intent. Only the Git removal itself owns
  // exclusive admission; an unknown cwd conservatively overlaps every checkout.
  private admitWorktreeOpen(cwd: string | undefined): boolean {
    // A temporary worktree another instance owns can be deleted underneath
    // this instance at any time: nothing here may open into it. The refusal
    // is not a cleanup cancellation — foreign ownership is permanent.
    if (cwd !== undefined && temporaryWorktreeAdmissionBlocked(canonicalPath(cwd))) return false;
    for (const orphaned of this.orphanedRemovalTargets) {
      if (cwd === undefined || this.cwdInside(orphaned, cwd)) return false;
    }
    for (const [root, removal] of this.worktreeRemovals) {
      if (cwd !== undefined && !this.cwdInside(root, cwd)) continue;
      if (removal.committed) return false;
      this.worktreeRemovals.delete(root);
      removal.cancel();
    }
    return true;
  }

  private cwdInside(root: string, cwd: string): boolean {
    return pathWithin(root, canonicalPath(cwd));
  }

  blockOrphanedRemovalTarget(cwd: string): void {
    this.orphanedRemovalTargets.add(canonicalPath(cwd));
  }

  clearOrphanedRemovalTarget(cwd: string): void {
    this.orphanedRemovalTargets.delete(canonicalPath(cwd));
  }

  acquireTerminalAdmission(cwd: string): (() => void) | undefined {
    if (this.dependencies.isShutdownStarted() || !this.admitWorktreeOpen(cwd)) return undefined;
    const admission = { cwd: canonicalPath(cwd) };
    this.terminalAdmissions.add(admission);
    return () => {
      this.terminalAdmissions.delete(admission);
    };
  }

  reserveWorktreeRemoval(
    cwd: string,
    cancel: () => void,
  ): { commit(): void; release(): void } | undefined {
    const root = canonicalPath(cwd);
    for (const admission of this.terminalAdmissions) {
      if (this.cwdInside(root, admission.cwd)) return undefined;
    }
    for (const openingCwd of this.pendingOpenOperations.values()) {
      if (openingCwd.cwd === undefined || this.cwdInside(root, openingCwd.cwd)) return undefined;
    }
    for (const forkCwd of this.pendingForkCwds.values()) {
      if (forkCwd === undefined || this.cwdInside(root, forkCwd)) return undefined;
    }
    for (const other of this.worktreeRemovals.keys()) {
      if (this.cwdInside(root, other) || this.cwdInside(other, root)) return undefined;
    }
    const removal = { committed: false, cancel };
    this.worktreeRemovals.set(root, removal);
    return {
      commit: () => {
        if (this.worktreeRemovals.get(root) !== removal) throw new Error('Cleanup was cancelled.');
        removal.committed = true;
      },
      release: () => {
        if (this.worktreeRemovals.get(root) === removal) this.worktreeRemovals.delete(root);
      },
    };
  }

  /** `isCurrent` turning false while it opens, such as the chat becoming the Bot's, cancels it. */
  async resume(
    requestedAppSessionId: string,
    automatic = false,
    isCurrent?: () => boolean,
  ): Promise<LiveSession | undefined> {
    // Cleared here because a refusal below must not report an earlier attempt's error.
    this.resumeErrors.delete(this.chatKey(requestedAppSessionId));
    const cwd = this.dependencies.registry.getCanonicalSummary(requestedAppSessionId)?.cwd;
    if (!this.admitWorktreeOpen(cwd)) {
      if (!automatic)
        this.dependencies.emitError({
          code: 'session.resume_failed',
          appSessionId: requestedAppSessionId,
          message: 'This temporary worktree is being removed. Try again from the main checkout.',
        });
      return undefined;
    }
    const opening: { cwd: string | undefined } = { cwd: undefined };
    const operation = this.resumeOperation(requestedAppSessionId, automatic, opening, isCurrent);
    this.pendingOpenOperations.set(operation, opening);
    try {
      return await operation;
    } finally {
      this.pendingOpenOperations.delete(operation);
    }
  }

  private async resumeOperation(
    requestedAppSessionId: string,
    automatic: boolean,
    opening: { cwd: string | undefined },
    isCurrent: () => boolean = () => true,
  ): Promise<LiveSession | undefined> {
    const d = this.dependencies;
    const closeAdmitted = this.captureCloseAdmission(requestedAppSessionId);
    const isAdmitted = (appSessionId: string) => closeAdmitted(appSessionId) && isCurrent();
    // Resolve the stable identity only after the native history overlay is ready.
    await d.whenSessionHistoryReady();
    if (!isAdmitted(requestedAppSessionId)) return undefined;
    const historical = d.registry.getCanonicalSummary(requestedAppSessionId);
    opening.cwd = historical?.cwd ?? '';
    if (!this.admitWorktreeOpen(opening.cwd)) return undefined;
    const appSessionId = historical?.appSessionId ?? requestedAppSessionId;
    if (!isAdmitted(appSessionId)) return undefined;
    const closing = this.waitForPendingClose(appSessionId);
    if (closing) {
      await closing;
      if (!isAdmitted(appSessionId)) return undefined;
    }
    if (this.isCloseRequested(appSessionId)) return undefined;
    const pending = this.resumeOperations.get(appSessionId);
    if (pending) return pending;
    if (automatic && !d.registry.getLive(appSessionId) && !this.canStartAutomaticRuntime())
      return undefined;

    const operation = this.resumeOnce(requestedAppSessionId, appSessionId, isAdmitted).finally(
      () => {
        if (this.resumeOperations.get(appSessionId) !== operation) return;
        this.resumeOperations.delete(appSessionId);
        // A resume that produced a runtime spent the slot it was holding, and
        // registering it already announced the session. One that failed or was
        // cancelled hands the slot back silently, so say so.
        if (!d.registry.getLive(appSessionId)) d.onScheduledCapacityChanged?.();
      },
    );
    this.resumeOperations.set(appSessionId, operation);
    return operation;
  }

  private async resumeExistingLive(
    appSessionId: string,
    existing: LiveSession,
  ): Promise<LiveSession | undefined> {
    const d = this.dependencies;
    const admission = existing.createAdmission;
    if (admission && (!(await admission.ready) || !admission.isCurrent())) return undefined;
    const projectedSummary =
      d.registry.resolveSummary(appSessionId) ??
      d.applyPendingSettingsToSummary({ ...existing.summary });
    d.emit({
      type: 'session.created',
      clientRef: `resume:${appSessionId}`,
      session: projectedSummary,
    });
    this.refreshContext(existing);
    return existing;
  }

  private buildProviderResumeOptions(input: {
    appSessionId: string;
    historical: SessionSummary | undefined;
    kind: ProviderKind;
    ref: { id: string; purpose?: SessionSummary['sessionPurpose'] };
    runtimeCwd: string;
    appDesignSystem?: Awaited<ReturnType<typeof readDesignSystemManifest>>;
    restoredContext?: ReturnType<NonNullable<SessionLifecycleDependencies['restoreSessionLaunch']>>;
    mcp: StartedLocalMcpResources;
    extraEnv?: Readonly<Record<string, string>>;
  }): Parameters<Provider['resume']>[1] {
    const d = this.dependencies;
    const { appSessionId, historical, kind, mcp, restoredContext } = input;
    const modelId =
      historical?.modelId ??
      (kind === 'droid' ? undefined : d.providerStatus?.(kind)?.defaultModelId);
    const historyFields = historical
      ? {
          sessionPurpose: historical.sessionPurpose,
          ...(historical.droidProfile ? { droidProfile: historical.droidProfile } : {}),
          reasoningEffort: historical.reasoningEffort,
          ultracode: historical.ultracode,
          fastMode: historical.fastMode,
          contextWindowTokens: historical.contextWindowTokens,
          autonomy: historical.autonomy,
          interactionMode: historical.interactionMode,
        }
      : {};
    return {
      appSessionId,
      projectRole: mcp.projectRole,
      // A resumed Bot session keeps its launch role's scope.
      ...(mcp.botTools ? { botTools: mcp.botTools } : {}),
      appDesignSystem: input.appDesignSystem,
      ...withGuidance(restoredContext?.systemPromptAppend, mcp),
      extraEnv: input.extraEnv,
      ...(restoredContext?.disableNativeMemory ? { disableNativeMemory: true } : {}),
      ...resumeHandle(historical),
      interactions: connectorInteractions(d.interactionsFor(input.ref), mcp.connectors),
      cwd: input.runtimeCwd,
      modelId,
      mcpServers: mcp.configs,
      ...historyFields,
      ...(mcp.inAppServers ? { inAppMcpServers: mcp.inAppServers } : {}),
      ...(mcp.ownedMcpServerNames ? { ownedMcpServerNames: mcp.ownedMcpServerNames } : {}),
      ...(kind === 'claude'
        ? { canvasActiveScope: () => d.canvasTurns.activeScope(appSessionId)?.scopeId }
        : {}),
    };
  }

  private projectResumedSummary(
    appSessionId: string,
    summary: SessionSummary,
    launched: {
      projectTools: SessionSummary['projectTools'];
      botTools: BotToolSet | undefined;
      autonomy: SessionSummary['autonomy'];
    },
  ): SessionSummary {
    const { projectTools, botTools } = launched;
    // A relaunching chat is still held on the limit its last turn was refused on.
    const usageLimit = this.relaunches.get(appSessionId)?.usageLimit;
    const current = { ...summary };
    delete current.projectTools;
    delete current.botTools;
    return this.dependencies.applyPendingSettingsToSummary({
      ...current,
      ...(usageLimit ? { usageLimit } : {}),
      ...(projectTools ? { projectTools } : {}),
      // A Bot chat keeps the tool set its launch validated, which its approvals
      // depend on, and runs at what its provider holds it to, as on create.
      ...(botTools ? { botTools, autonomy: launched.autonomy } : {}),
    });
  }

  private preserveProviderResumeUsage(
    kind: ProviderKind,
    appSessionId: string,
    summary: SessionSummary,
  ): void {
    if (HARNESSES[kind].restartsUsage) {
      this.dependencies.context.preserveUsage(appSessionId, {
        tokensIn: summary.tokensIn,
        tokensOut: summary.tokensOut,
      });
    }
  }

  private publishResumedSession(
    appSessionId: string,
    projectedSummary: SessionSummary,
    liveSession: LiveSession,
  ): void {
    const d = this.dependencies;
    d.emit({
      type: 'session.created',
      clientRef: `resume:${appSessionId}`,
      session: liveSession.summary,
    });
    d.emit({ type: 'session.updated', session: liveSession.summary });
    this.refreshContext(liveSession);
  }

  private makeResumeGuard(
    appSessionId: string,
    historical: SessionSummary | undefined,
    isAdmitted: (appSessionId: string) => boolean,
  ): () => void {
    return () => {
      this.requireOpenAdmission();
      if (!isAdmitted(appSessionId) || this.isCloseRequested(appSessionId))
        throw new OpenAdmissionClosedError();
      if (
        historical &&
        this.dependencies.registry.getCanonicalSummary(appSessionId)?.providerSessionId !==
          historical.providerSessionId
      ) {
        throw new Error('The target session changed while it was being resumed.');
      }
    };
  }

  private assertResumableSession(
    requestedAppSessionId: string,
    providerSessionId: string,
    historical: SessionSummary | undefined,
  ): void {
    if (!historical && this.dependencies.registry.hasPersistedSession(requestedAppSessionId)) {
      throw new Error(
        "This chat's provider conversation is missing or incomplete, so it cannot be resumed safely. " +
          'Start a new chat; for an existing canvas, choose New chat with this canvas.',
      );
    }
    const path = sessionFilePath(providerSessionId);
    assertTranscriptReadable(path);
    if (!historical && path && isBotTranscriptFile(providerSessionId)) {
      throw new Error(MANAGED_BY_BOT);
    }
  }

  private async resumeOnce(
    requestedAppSessionId: string,
    appSessionId: string,
    isAdmitted: (appSessionId: string) => boolean,
  ): Promise<LiveSession | undefined> {
    const d = this.dependencies;
    if (!isAdmitted(appSessionId)) return undefined;
    d.ensureConnected();
    const historical = d.registry.getCanonicalSummary(appSessionId);
    const providerSessionId = historical?.providerSessionId ?? requestedAppSessionId;
    const existing = d.registry.getLive(appSessionId);
    if (existing) return this.resumeExistingLive(appSessionId, existing);

    const requireCurrentResume = this.makeResumeGuard(appSessionId, historical, isAdmitted);
    let pendingMcpServers: LocalMcpResource[] = [];
    let pendingSession: ProviderSession | undefined;
    let pendingLiveSession: LiveSession | undefined;
    let workerPorts: WorkerPortUse | undefined;
    const ref = {
      id: appSessionId,
      purpose: historical?.sessionPurpose,
      botTools: historical?.botTools,
      teammate: historical?.teammate,
      autonomy: historical?.autonomy,
      isCurrent: () => this.isCurrentToolSession(appSessionId, pendingLiveSession),
    };
    try {
      this.assertResumableSession(requestedAppSessionId, providerSessionId, historical);
      // Resolved before any resource starts, so a session bound to a provider
      // this build cannot route fails before it costs anything. A summary that
      // predates the binding has none and resumes on the default provider.
      const kind = requireProviderKind(historical?.provider);
      // A chat saved as a family ("opus") or on the default takes its exact version here.
      if (historical && kind === 'claude')
        Object.assign(historical, modelToRun(d.providerStatus?.(kind), historical));
      const mcp = await this.startMcp(ref, kind, historical?.cwd);
      pendingMcpServers = mcp.servers;
      if (mcp.validateWorkspace) await mcp.validateWorkspace(historical?.cwd ?? '');
      const projectTools = mcp.projectRole && projectToolSet(mcp.projectRole);
      // A Codex thread keeps the tools it started with, even after its Project
      // is archived or deleted; with another set it would act on the Project
      // through tools DROIDEX no longer answers.
      if (kind === 'codex' && historical?.projectTools !== projectTools)
        throw new Error(
          historical?.projectTools
            ? "This Codex thread holds Project tools its Project no longer gives it, so it can't be resumed."
            : "This chat's Codex thread has no Project tools, so it can't be resumed as a Project chat.",
        );
      if (historical && projectToolRole(historical) === 'worker' && !projectTools)
        throw new Error('This Project worker is no longer active.');
      const runtimeCwd = await sessionRuntimeCwd(historical?.cwd, historical?.teammate);
      const appDesignSystem =
        historical?.cwd && hasCanvas(kind, historical.sessionPurpose)
          ? await readDesignSystemManifest(historical.cwd)
          : undefined;
      requireCurrentResume();
      workerPorts = await mcp.retainWorkerPorts?.();
      requireCurrentResume();
      const restoredContext =
        mcp.projectRole || mcp.botTools
          ? undefined
          : withoutUnusableMemory(
              kind,
              d.restoreSessionLaunch?.({
                appSessionId,
                provider: kind,
                cwd: historical?.cwd && historical.cwd.length > 0 ? historical.cwd : runtimeCwd,
                teammate: historical?.teammate !== undefined,
              }),
            );
      const openInput = this.buildProviderResumeOptions({
        appSessionId,
        historical,
        kind,
        ref,
        runtimeCwd,
        appDesignSystem,
        restoredContext,
        mcp,
        extraEnv: workerPorts?.extraEnv ?? restoredContext?.extraEnv,
      });
      const providerSession = await d.provider(kind).resume(providerSessionId, openInput);
      pendingSession = providerSession;
      requireCurrentResume();
      const session = droidSessionOf(providerSession);
      const summary = await this.resumedSummary(session, {
        requireCurrent: requireCurrentResume,
        historical,
        appSessionId,
        providerSessionId,
        isCurrent: () => !d.isShutdownStarted() && pendingSession === providerSession,
      });
      // A closed settings write must settle before registration changes its target.
      await d.waitForSettingsMutations?.(appSessionId);
      if (mcp.validateWorkspace) await mcp.validateWorkspace(historical?.cwd ?? '');
      requireCurrentResume();
      const projectedSummary = this.projectResumedSummary(appSessionId, summary, {
        projectTools,
        botTools: mcp.botTools,
        autonomy: providerSession.autonomy,
      });
      const liveSession = createLiveSession(
        projectedSummary,
        providerSession,
        session,
        mcp,
        openInput,
        workerPorts,
      );
      liveSession.isResumed = true;
      if (projectedSummary.contextWindowTokens !== historical?.contextWindowTokens)
        liveSession.restartBeforeNextTurn = true;
      pendingLiveSession = liveSession;
      await this.installLiveSession(liveSession, requireCurrentResume, () => {
        this.preserveProviderResumeUsage(kind, appSessionId, projectedSummary);
      });
      this.publishResumedSession(appSessionId, projectedSummary, liveSession);
      return liveSession;
    } catch (error) {
      await this.cleanupFailedOpen(
        pendingMcpServers,
        pendingSession,
        pendingLiveSession,
        workerPorts,
      );
      if (!isOpenAdmissionClosed(error)) {
        this.resumeErrors.set(appSessionId, errMsg(error));
        d.emitError({
          code: 'session.resume_failed',
          appSessionId,
          providerSessionId,
          message: errMsg(error),
        });
      }
      return undefined;
    }
  }

  // Droid reads its own resumed state back from the daemon and arms the
  // auto-compaction the summary then advertises. Every other provider keeps no
  // session file of its own, so the stored summary is its whole record.
  private async resumedSummary(
    session: FactorySession | undefined,
    input: {
      historical: SessionSummary | undefined;
      appSessionId: string;
      providerSessionId: string;
      isCurrent: () => boolean;
      requireCurrent: () => void;
    },
  ): Promise<SessionSummary> {
    if (!session) return buildResumedProviderSummary(input.historical, input.appSessionId);
    const d = this.dependencies;
    const defaults = await this.savedDefaults(input.historical?.droidProfile);
    const resumed = buildResumedSession({
      init: session.initResult,
      historical: input.historical,
      appSessionId: input.appSessionId,
      providerSessionId: input.providerSessionId,
      defaults,
      maxContextTokensForModel: d.maxContextTokensForModel,
      isTeammate: d.isTeammate,
      now: Date.now(),
    });
    const summary = resumed.summary;
    const projectedModel = d.applyPendingSettingsToSummary({ ...summary }).modelId;
    const limit = await d.compaction.resolveLimit({
      modelId: projectedModel,
      exposed: resumed.exposedCompaction,
      defaults,
    });
    input.requireCurrent();
    if (
      await d.compaction.arm(
        { appSessionId: input.appSessionId, session, isCurrent: input.isCurrent },
        limit,
      )
    ) {
      summary.compactionTokenLimit = limit;
    }
    return summary;
  }

  private subscribeCatalog(liveSession: LiveSession): void {
    const { session } = liveSession;
    if (!session.catalogItems) return;
    const publish = (items: SkillInfo[]) => {
      if (
        this.dependencies.registry.getLive(liveSession.summary.appSessionId) === liveSession &&
        liveSession.session === session &&
        !liveSession.turn.closeMode
      )
        this.dependencies.catalogUpdated(liveSession, items);
    };
    liveSession.catalogUnsubscribe = session.onCatalogUpdated?.(publish);
    void session.catalogItems().then(publish, (error: unknown) => {
      if (this.dependencies.registry.getLive(liveSession.summary.appSessionId) !== liveSession)
        return;
      this.dependencies.emitError({
        appSessionId: liveSession.summary.appSessionId,
        code: 'catalog.skills_failed',
        message: `Could not load this session's provider catalog: ${errMsg(error)}`,
        recoverable: true,
      });
    });
  }

  deliverScheduled(
    appSessionId: string,
    prompt: string,
    isCurrent: () => boolean,
    { wakingProjectLead, autoFix, deliveryId, prepare }: ScheduledTurnOptions = {},
  ): Promise<AutomationDeliveryReceipt> {
    // Lead wakes bypass the soft cap so workers waiting on the lead cannot deadlock.
    const automatic = !wakingProjectLead;
    return this.dependencies.holdRuntime(appSessionId, () =>
      deliverScheduledMessage(
        {
          dependencies: this.dependencies,
          canResume: () => !automatic || this.canStartAutomaticRuntime(appSessionId),
          makeRoom: (id) => this.dependencies.releaseRuntimeForCapacity(id),
          resume: (id) => this.resume(id, automatic),
          resumeError: (id) => this.resumeErrors.get(id),
          release: (id) => this.close(id, 'preserve-pending'),
          prepare,
          stopCount: (id) => this.stopCount(id),
          start: (id, text, delivery, idForDelivery) =>
            this.driveInBackground(
              id,
              {
                ...sessionPrompt(text),
                announce: true,
                autoFix,
                ...(idForDelivery ? { deliveryId: idForDelivery } : {}),
              },
              delivery,
            ),
        },
        appSessionId,
        prompt,
        isCurrent,
        deliveryId,
      ),
    );
  }

  /**
   * Steers a prompt nobody typed into the turn a live session is running, as
   * the user's Steer does: the harness takes it in at its own next step, and
   * one the turn cannot take waits behind it. Resolves once the chat has taken
   * the prompt, never waiting for the delivery. False when no turn is running
   * or the prompt was not taken, so the caller delivers it another way.
   * `isCurrent` turning false withdraws it: this resolves false while the chat
   * has not taken it, and one that went on behind the turn is dropped there.
   * `now` sends it as Send now does: the turn stops and the prompt runs next.
   * With a delivery report, wait for the provider outcome and never join that queue.
   */
  private canAdmitRunningSteer(
    liveSession: LiveSession | undefined,
    isCurrent: () => boolean,
    delivery?: SteeredReportDelivery,
  ): liveSession is LiveSession {
    if (delivery && (!liveSession || !this.canReceiveReport(liveSession) || !isCurrent())) {
      delivery.declined('stale');
      return false;
    }
    return Boolean(liveSession && !liveSession.turn.closeMode && this.isSessionBusy(liveSession));
  }

  async steerRunningTurn(
    appSessionId: string,
    text: string,
    isCurrent: () => boolean,
    now = false,
    delivery?: SteeredReportDelivery,
  ): Promise<boolean> {
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (!this.canAdmitRunningSteer(liveSession, isCurrent, delivery)) return false;
    const steerId = randomUUID();
    const prompt = { ...sessionPrompt(text, undefined, steerId), isCurrent, delivery };
    // Reports stay with their sender while the chat is unavailable; they never
    // resume a runtime or join a typed prompt's relaunch queue.
    const admitted = delivery
      ? { liveSession, stops: this.stopCount(appSessionId) }
      : await this.admitPrompt(appSessionId, prompt);
    if (admitted === 'held') return true;
    if (admitted?.stops !== this.stopCount(appSessionId) || !isCurrent()) {
      delivery?.declined('stale');
      return false;
    }
    if (now && !delivery) {
      return this.enqueueSteerNow(appSessionId, admitted.liveSession, prompt, steerId);
    }
    const handoff = this.handOver(appSessionId, admitted, prompt).catch((error: unknown) => {
      if (!this.dependencies.isShutdownStarted())
        this.dependencies.emitError({ appSessionId, message: errMsg(error) });
    });
    if (delivery) await handoff;
    return true;
  }

  private enqueueSteerNow(
    appSessionId: string,
    liveSession: LiveSession,
    prompt: SessionPrompt,
    steerId: string,
  ): boolean {
    // A runtime replaced during admission would carry the prompt off with it.
    if (this.dependencies.registry.getLive(appSessionId) !== liveSession) return false;
    liveSession.turn.queueSend(prompt);
    this.updateQueuedSends(liveSession);
    // Not awaited: a turn that ended meanwhile runs this one at once, and the
    // caller may be the chat that turn needs an answer from.
    void this.sendNow(appSessionId, steerId).catch((error: unknown) => {
      this.dependencies.emitError({ appSessionId, message: errMsg(error) });
    });
    return true;
  }

  async send(
    requestedAppSessionId: string,
    text: string,
    mentions?: ProviderMention[],
    steerId?: string,
    canvasContext?: CanvasTurnContext,
    sender?: Pick<SessionPrompt, 'onUserDelivery' | 'isCurrent'>,
    attachments?: readonly TurnAttachment[],
  ): Promise<void> {
    await this.sendPrompt(requestedAppSessionId, {
      ...sessionPrompt(text, mentions, steerId, canvasContext, attachments),
      onUserAdmission: this.dependencies.onUserPrompt,
      ...sender,
    });
  }

  /**
   * The answer to a question the agent did not stop for: steers the running
   * turn, or starts the next one. Another chat's answer is not the user typing.
   */
  async sendAnswer(
    appSessionId: string,
    text: string,
    fromUser: boolean,
    onUnsent: () => void,
  ): Promise<void> {
    await this.sendPrompt(appSessionId, {
      ...sessionPrompt(text, undefined, randomUUID()),
      onQuestionRow: { unsent: onUnsent },
      ...(fromUser ? { onUserAdmission: this.dependencies.onUserPrompt } : {}),
    });
  }

  // A redelivered prompt keeps what it was sent with, so one nobody typed is
  // still drawn when it finally runs.
  private async sendPrompt(requestedAppSessionId: string, prompt: SessionPrompt): Promise<void> {
    const admitted = await this.admitPrompt(requestedAppSessionId, prompt);
    if (admitted === 'held') return;
    // A Stop can land between admission and this line.
    if (this.stopCount(requestedAppSessionId) !== admitted?.stops) {
      prompt.onQuestionRow?.unsent();
      return;
    }
    prompt.onUserAdmission?.(admitted.liveSession.summary.appSessionId);
    delete prompt.onUserAdmission;
    await this.handOver(requestedAppSessionId, admitted, prompt);
  }

  // Gives an admitted prompt to the chat: into the running turn, behind it, or
  // as the next turn.
  private async handOver(
    requestedAppSessionId: string,
    admitted: AdmittedPrompt,
    prompt: SessionPrompt,
  ): Promise<void> {
    const { liveSession } = admitted;
    if (prompt.steerId) {
      if ((await this.steer(liveSession, prompt)) || prompt.delivery) return;
      // A Stop, a new runtime, or its sender withdrawing it since it was sent
      // takes it back.
      if (
        this.stopCount(requestedAppSessionId) !== admitted.stops ||
        this.dependencies.registry.getLive(liveSession.summary.appSessionId) !== liveSession ||
        isWithdrawn(prompt)
      )
        return;
    }
    // A steer the turn could not take goes on as an ordinary message: behind
    // the turn, or as the next turn if this one settled meanwhile.
    if (this.isSessionBusy(liveSession)) {
      liveSession.turn.queueSend(prompt);
      this.updateQueuedSends(liveSession);
      return;
    }
    await this.drive(liveSession.summary.appSessionId, prompt);
  }

  private canSteerLiveSession(
    liveSession: LiveSession,
    prompt: SessionPrompt,
    isCurrent: () => boolean,
  ): boolean {
    // Prompts carrying structured Library attachments run as the next full turn so
    // native image/file delivery is preserved rather than downgraded to text-only steer.
    if (prompt.attachments?.some((att) => !isTurnPicture(att))) return false;
    if (!prompt.steerId || !isCurrent() || !liveSession.turn.streaming) return false;
    if (
      liveSession.compacting ||
      liveSession.autoCompacting ||
      liveSession.turn.interrupting ||
      liveSession.turn.interruptingToSend
    ) {
      return false;
    }
    return !prompt.delivery || this.canReceiveReport(liveSession);
  }

  private async applyDeliveredSteer(input: {
    liveSession: LiveSession;
    session: ProviderSession;
    canvasTurn: LiveSession['canvasTurn'];
    prompt: SessionPrompt;
    steerId: string;
    outcome: Exclude<SteerOutcome, false>;
    isCurrent: () => boolean;
  }): Promise<void> {
    const { liveSession, session, canvasTurn, prompt, steerId, outcome, isCurrent } = input;
    const appSessionId = liveSession.summary.appSessionId;
    // Send now may have queued it again just as the harness delivered it. It
    // leaves the queue at once, so a turn settling while the row is written
    // cannot send it a second time; the list is published after the row, since
    // the chat drops its pending bubble once the steer leaves it.
    liveSession.turn.removePending(prompt);
    this.rememberSteerOutcome(
      liveSession,
      prompt,
      outcome === 'withdrawn' ? 'withdrawn' : 'delivered',
    );
    if (outcome === true) prompt.delivery?.acknowledged?.();
    if (outcome === true) prompt.onUserDelivery?.(appSessionId);
    // The original turn may have settled or its provider been replaced while
    // steer delivery awaited. Only that turn's handle can mint this lease.
    if (
      outcome !== 'withdrawn' &&
      this.dependencies.registry.getLive(appSessionId) === liveSession &&
      liveSession.session === session &&
      liveSession.canvasTurn === canvasTurn
    ) {
      canvasTurn?.addSteer(prompt.canvasContext);
    }
    if (outcome !== 'withdrawn' && !prompt.onQuestionRow) {
      liveSession.turn.recordSteer();
      await this.dependencies.appendSteer(appSessionId, prompt.text, steerId);
    }
    if (
      prompt.delivery
        ? isCurrent()
        : this.dependencies.registry.getLive(appSessionId) === liveSession
    ) {
      this.updateQueuedSends(liveSession);
    }
  }

  private async sendProviderSteer(
    session: ProviderSession,
    prompt: SessionPrompt,
    steerId: string,
  ): Promise<SteerOutcome> {
    try {
      return await session.steer(prompt.text, prompt.mentions, steerId, prompt.attachments);
    } catch {
      return prompt.delivery ? 'unconfirmed' : false;
    }
  }

  // Reports settle at handoff and never enter the typed-message queues.
  private async steer(liveSession: LiveSession, prompt: SessionPrompt): Promise<boolean> {
    const appSessionId = liveSession.summary.appSessionId;
    const session = liveSession.session;
    const canvasTurn = liveSession.canvasTurn;
    const steerId = prompt.steerId;
    const stops = this.stopCount(appSessionId);
    const turn = liveSession.turn.turnPromise;
    const delegatedTurn = liveSession.turn.delegatedTurn;
    const isCurrent = () =>
      this.dependencies.registry.getLive(appSessionId) === liveSession &&
      liveSession.session === session &&
      liveSession.turn.turnPromise === turn &&
      liveSession.turn.isCurrentDelegated(delegatedTurn) &&
      this.stopCount(appSessionId) === stops &&
      !isWithdrawn(prompt);
    if (!steerId || !this.canSteerLiveSession(liveSession, prompt, isCurrent)) {
      prompt.delivery?.declined('stale');
      return false;
    }
    if (!prompt.delivery) {
      liveSession.turn.holdSteer(prompt);
      this.updateQueuedSends(liveSession);
    }
    prompt.delivery?.accepted();
    const outcome = await this.sendProviderSteer(session, prompt, steerId);
    if (outcome === false && prompt.delivery) {
      prompt.delivery.declined('refused');
      return true;
    }
    // Compaction can replace the provider while this live session still owns the steer.
    if (this.dependencies.registry.getLive(appSessionId) !== liveSession) return true;
    const held = liveSession.turn.removeSteer(prompt);
    if (outcome === false) {
      if (!liveSession.turn.pendingSends.includes(prompt)) return !held;
      this.updateQueuedSends(liveSession);
      return true;
    }
    if (prompt.delivery && !isCurrent()) return true;
    if (this.stopCount(appSessionId) !== stops || isWithdrawn(prompt)) return true;
    await this.applyDeliveredSteer({
      liveSession,
      session,
      canvasTurn,
      prompt,
      steerId,
      outcome,
      isCurrent,
    });
    return true;
  }

  // Resolves to the prompt's full text once the model can no longer see it,
  // so a window that no longer holds the draft can still give it back whole.
  async withdrawSteer(
    appSessionId: string,
    steerId: string,
  ): Promise<Pick<SessionPrompt, 'text' | 'mentions'> | undefined> {
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (!liveSession) return undefined;
    const prompt = liveSession.turn.untaken.find((pending) => pending.steerId === steerId);
    if (!prompt) {
      const outcome = this.steerOutcomes.get(liveSession)?.get(steerId);
      return outcome === 'delivered' ? undefined : outcome;
    }
    if (!liveSession.turn.steers.includes(prompt)) {
      liveSession.turn.removePending(prompt);
      this.rememberSteerOutcome(liveSession, prompt, 'withdrawn');
      this.updateQueuedSends(liveSession);
      return prompt;
    }
    const session = liveSession.session;
    if (!session.withdrawSteer) return undefined;
    const withdrawn = await session.withdrawSteer(steerId).catch(() => false);
    if (!withdrawn) return undefined;
    // Harness confirmation reclaims this prompt even if its runtime closed meanwhile.
    this.rememberSteerOutcome(liveSession, prompt, 'withdrawn');
    return prompt;
  }

  // A lost bridge answer can be requested again without guessing from the pending list.
  private rememberSteerOutcome(
    liveSession: LiveSession,
    prompt: SessionPrompt,
    outcome: 'withdrawn' | 'delivered',
  ): void {
    if (prompt.delivery || !prompt.steerId) return;
    let outcomes = this.steerOutcomes.get(liveSession);
    if (!outcomes) {
      outcomes = new Map();
      this.steerOutcomes.set(liveSession, outcomes);
    }
    outcomes.delete(prompt.steerId);
    outcomes.set(
      prompt.steerId,
      outcome === 'withdrawn'
        ? { text: prompt.text, ...(prompt.mentions ? { mentions: prompt.mentions } : {}) }
        : 'delivered',
    );
    if (outcomes.size > MAX_RECENT_STEER_OUTCOMES) {
      const oldest = outcomes.keys().next().value;
      if (oldest !== undefined) outcomes.delete(oldest);
    }
  }

  // Stops the running turn so this steer runs next. The interrupt drops every
  // steer the harness has not delivered, so the rest of the queue follows it
  // in the order it was sent. A steer the model already took in has nothing
  // left to send.
  async sendNow(appSessionId: string, steerId: string): Promise<void> {
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (!liveSession || !steerId) return;
    const prompt = liveSession.turn.prioritizeForSendNow(steerId);
    if (!prompt) return;
    this.updateQueuedSends(liveSession);
    // Compaction is never cut short, and an interrupt already in flight sends
    // the front of the queue when the turn it stops settles.
    if (
      liveSession.compacting ||
      liveSession.autoCompacting ||
      liveSession.turn.interrupting ||
      liveSession.turn.interruptingToSend
    )
      return;
    // Nothing to stop: it runs now, as a send to an idle chat does.
    if (!liveSession.turn.streaming) {
      liveSession.turn.takeNext();
      this.updateQueuedSends(liveSession);
      await this.drive(appSessionId, prompt);
      return;
    }
    liveSession.turn.requestSendNow();
    // As for a Stop: the turn's authority ends before the interrupt is awaited,
    // and one the provider refuses leaves the turn running without it.
    liveSession.canvasTurn?.revoke();
    this.dependencies.cancelSecrets(appSessionId);
    this.dependencies.appendProgress(appSessionId, 'Stopping the turn to send now...');
    // A refusal is reported first, so the turn settling after it sees it.
    const interrupt = liveSession.session.interrupt().catch((error: unknown) => {
      liveSession.turn.refuseSendNow();
      this.dependencies.emitError({
        code: 'session.send_now_failed',
        appSessionId,
        message: `Could not stop the turn to send now: ${errMsg(error)}`,
      });
    });
    // Capped, like the settlement that waits on it, so a harness that never
    // answers cannot hold the command either.
    const settled = new Promise<void>((resolve) => {
      setTimeout(resolve, SEND_NOW_INTERRUPT_WAIT_MS).unref();
      void interrupt.then(resolve);
    });
    liveSession.turn.trackSendNowInterrupt(settled);
    await settled;
    liveSession.turn.releaseSendNowInterrupt(settled);
  }

  // Where a prompt the user sent goes: the live session to send it to, 'held'
  // when it now waits for a chat that is relaunching, or nowhere, because a
  // Stop or its sender took it back or the chat could not take it. A relaunch
  // can begin while the send is being prepared. The caller checks the Stop
  // count again once this resolves.
  private async admitPrompt(
    id: string,
    prompt: SessionPrompt,
  ): Promise<AdmittedPrompt | 'held' | undefined> {
    if (this.waitForRelaunch(id, prompt)) return 'held';
    const stops = this.stopCount(id);
    const liveSession = await this.prepareRuntime(id);
    if (this.stopCount(id) !== stops || isWithdrawn(prompt)) return undefined;
    if (!liveSession) {
      if (this.waitForRelaunch(id, prompt)) return 'held';
      return undefined;
    }
    return { liveSession, stops };
  }

  // Acceptance transfers the wave to the background-turn error owner. Compaction
  // defers acceptance; an ordinary active/queued turn already carries the results.
  wakeForSettledAgents(appSessionId: string, prompt: string, notice: string): boolean {
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (!liveSession || liveSession.turn.closeMode || this.dependencies.isShutdownStarted())
      return false;
    if (liveSession.turn.interrupting || liveSession.turn.interruptingToSend) return false;
    if (liveSession.compacting || liveSession.autoCompacting) return false;
    if (liveSession.turn.streaming || liveSession.turn.pendingSends.length > 0) return true;
    void this.continueTurn(liveSession.summary.appSessionId, prompt, notice);
    return true;
  }

  // A turn nobody typed: the chat never shows its prompt, only the notice if one is given.
  continueTurn(appSessionId: string, prompt: string, notice?: string): Promise<void> {
    return this.driveInBackground(appSessionId, {
      ...sessionPrompt(prompt),
      appStarted: notice ? { notice } : {},
    });
  }

  async interrupt(requestedAppSessionId: string): Promise<void> {
    this.noteStop(requestedAppSessionId);
    const key = this.chatKey(requestedAppSessionId);
    const waiting = this.relaunches.get(key)?.waiting.splice(0);
    const liveSession = this.dependencies.registry.getLive(requestedAppSessionId);
    for (const { onQuestionRow } of [...(waiting ?? []), ...(liveSession?.turn.untaken ?? [])])
      onQuestionRow?.unsent();
    if (!liveSession) {
      const { registry } = this.dependencies;
      if (waiting?.length)
        await registry.updateStoredSummary(key, { stopped: true }, { touchActivity: false });
      return;
    }
    const appSessionId = liveSession.summary.appSessionId;
    // The harness drops the steers it holds when the turn stops.
    liveSession.turn.clearQueue();
    // A secret card can outlive its turn, so Stop ends it even mid-compaction.
    this.dependencies.cancelSecrets(appSessionId);
    if (liveSession.compacting) {
      // Clearing the queue mid-compaction is bookkeeping, not activity.
      this.dependencies.registry.updateSummary(
        appSessionId,
        liveSession.turn.summaryFields(!!liveSession.session.withdrawSteer),
        {
          touchActivity: false,
        },
      );
      return;
    }
    const wasAutoCompacting = liveSession.autoCompacting;
    const compactionTarget = this.primaryAutomaticCompactionTarget(liveSession);
    const session = liveSession.session;
    const isCurrent = () =>
      !this.dependencies.isShutdownStarted() &&
      this.dependencies.registry.getLive(appSessionId) === liveSession &&
      !liveSession.turn.closeMode &&
      liveSession.session === session;
    const stop = liveSession.turn.requestStop(liveSession.summary.phase === 'intake');
    // Before the external cleanup await: a Stop ends the turn's authority at
    // once, even while the provider is still unwinding it. A Stop the provider
    // refuses leaves the turn running without one, which is the safe direction.
    liveSession.canvasTurn?.revoke();
    // An answer still being applied, such as a plan leaving Spec, must not
    // land after the Stop either.
    this.dependencies.cancelPending(appSessionId);
    try {
      await liveSession.session.interrupt();
    } catch (error) {
      liveSession.turn.clearStop();
      throw error;
    }
    if (!isCurrent()) {
      liveSession.turn.clearStop();
      return;
    }
    if (wasAutoCompacting && compactionTarget) {
      this.dependencies.compaction.cancel(compactionTarget);
    }
    // A turn started while the receipt was on its way is not the one this Stop stopped.
    if (!liveSession.turn.acknowledgeStop(stop)) {
      this.dependencies.registry.updateSummary(
        appSessionId,
        liveSession.turn.summaryFields(!!liveSession.session.withdrawSteer),
      );
      return;
    }
    this.dependencies.registry.updateSummary(
      appSessionId,
      liveSession.turn.summaryFields(!!liveSession.session.withdrawSteer, 'stop-receipt'),
    );
    // A wave that finished during the Stop was held back; the Stop is over.
    if (!liveSession.turn.interrupting)
      this.dependencies.childSessions.retryAgentWave(appSessionId);
  }

  async settleAfterCompaction(
    appSessionId: string,
    previousLiveSession?: LiveSession,
  ): Promise<void> {
    if (this.dependencies.isShutdownStarted()) return;
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (!liveSession) {
      if (previousLiveSession && previousLiveSession.turn.closeMode !== 'discard-pending') {
        const queued = previousLiveSession.turn.takeAllPending();
        await this.redeliverQueuedSends(appSessionId, queued);
      }
      return;
    }
    if (liveSession.turn.closeMode) return;
    this.dependencies.childSessions.retryAgentWave(appSessionId);
    if (liveSession.turn.streaming || liveSession.compacting || liveSession.autoCompacting) return;
    const next = liveSession.turn.takeNext();
    if (next === undefined) {
      this.dependencies.onSessionAvailable?.(appSessionId);
      return;
    }
    this.updateQueuedSends(liveSession);
    await this.drive(liveSession.summary.appSessionId, next);
  }

  waitForPendingClose(requestedId: string): Promise<void> | undefined {
    const appSessionId = this.chatKey(requestedId);
    const first = this.pendingCloseFor(appSessionId);
    if (!first) return undefined;
    return (async () => {
      let previous: Promise<void> | undefined;
      for (
        let closing: Promise<void> | undefined = first;
        closing && closing !== previous;
        closing = this.pendingCloseFor(appSessionId)
      ) {
        previous = closing;
        await closing.catch(() => undefined);
      }
    })();
  }

  private pendingCloseFor(appSessionId: string): Promise<void> | undefined {
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    return (
      liveSession?.providerClosePromise ??
      liveSession?.closePromise ??
      this.activeCloses.get(appSessionId)
    );
  }

  async close(
    requestedId: string,
    mode: SessionCloseMode = 'discard-pending',
    options?: SessionCloseOptions,
  ): Promise<void> {
    // A resume in flight is filed under the chat's own id.
    const appSessionId = this.chatKey(requestedId);
    this.closedAt.set(appSessionId, ++this.closeGeneration);
    this.resumeErrors.delete(appSessionId);
    // Closing a chat for good takes back whatever was about to be sent to it,
    // and stops its exports to project, whether or not a runtime is live.
    if (mode === 'discard-pending') {
      this.noteStop(appSessionId);
      this.dependencies.projectExports.endSession(appSessionId);
      const relaunch = this.relaunches.get(appSessionId);
      this.relaunches.delete(appSessionId);
      relaunch?.waiting.splice(0);
    }
    const pendingResume = this.resumeOperations.get(appSessionId);
    if (mode === 'discard-pending' && this.forkOpens.has(appSessionId))
      this.forkOpens.set(appSessionId, 'closed');
    const liveSession = this.dependencies.registry.getLive(appSessionId);
    if (!liveSession) {
      await pendingResume;
      return;
    }
    const operation = this.beginClose(liveSession, mode, options);
    if (operation.created || operation.deferred.retryTimer) await this.finishClose(liveSession);
    await operation.deferred.promise;
  }

  private beginClose(
    liveSession: LiveSession,
    mode: SessionCloseMode,
    options?: SessionCloseOptions,
  ): CloseOperation {
    // Before any external cleanup await, and before a resume can mint again.
    liveSession.createAdmission?.cancel();
    this.dependencies.canvasTurns.endSession(liveSession.summary.appSessionId);
    this.dependencies.cancelSecrets(liveSession.summary.appSessionId);
    liveSession.turn.beginClose(mode);
    const existing = this.deferredCloses.get(liveSession);
    if (existing) {
      if (!options?.abortIfOwnedProcesses) existing.abortIfOwnedProcesses = false;
      return { deferred: existing, created: false };
    }

    let resolve = (): void => undefined;
    let reject = (error: unknown): void => {
      void error;
    };
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise;
      reject = rejectPromise;
    });
    const deferred: DeferredClose = {
      promise,
      resolve,
      reject,
      started: false,
      abortIfOwnedProcesses: options?.abortIfOwnedProcesses === true,
    };
    this.deferredCloses.set(liveSession, deferred);
    liveSession.closePromise = promise;
    this.activeCloses.set(liveSession.summary.appSessionId, promise);
    return { deferred, created: true };
  }

  private async finishClose(liveSession: LiveSession): Promise<void> {
    const deferred = this.deferredCloses.get(liveSession);
    if (!deferred || deferred.started) return;
    clearTimeout(deferred.retryTimer);
    deferred.started = true;
    try {
      await this.closeSessionResources(liveSession, deferred);
      deferred.resolve();
    } catch (error) {
      if (this.dependencies.registry.getLive(liveSession.summary.appSessionId) === liveSession) {
        if (deferred.retryOnFailure && !this.dependencies.isShutdownStarted()) {
          if (!deferred.retryTimer) console.warn(`Session cleanup deferred: ${errMsg(error)}`);
          deferred.started = false;
          deferred.retryTimer = setTimeout(() => {
            void this.finishClose(liveSession);
          }, 5000);
          deferred.retryTimer.unref();
          return;
        }
        liveSession.turn.reopenAfterFailedClose();
        liveSession.closePromise = undefined;
      }
      deferred.reject(error);
    } finally {
      if (deferred.started) {
        this.deferredCloses.delete(liveSession);
        const appSessionId = liveSession.summary.appSessionId;
        if (this.activeCloses.get(appSessionId) === deferred.promise) {
          this.activeCloses.delete(appSessionId);
        }
      }
    }
  }

  private async closeSessionResources(
    liveSession: LiveSession,
    deferred: DeferredClose,
  ): Promise<void> {
    const d = this.dependencies;
    const { appSessionId } = liveSession.summary;
    const closedProviderSessionId = liveSession.session.providerSessionId;
    let firstError: unknown;
    const run = async (action: () => void | Promise<void>): Promise<void> => {
      try {
        await action();
      } catch (error) {
        firstError ??= error;
      }
    };

    await liveSession.createAdmission?.drain(() => {
      d.emitError({
        appSessionId: liveSession.summary.appSessionId,
        code: 'canvas.close_pending',
        message:
          "Close is waiting for this chat's Canvas write to finish. If storage remains stuck, restart DROIDEX to recover the saved board.",
        recoverable: true,
      });
    });
    await run(() => d.stopVoiceSession(liveSession.summary.appSessionId));
    await run(() =>
      d.settleStreaming(liveSession.summary.appSessionId, liveSession.summary.appSessionId),
    );

    // First, while every provider process of this session is still alive and
    // still the parent of what it spawned: the dev servers are descendants of
    // `droid`, and once it exits they are reparented to launchd and no longer
    // reachable from its pid. Child runtimes are tracked under this same
    // session id, so this takes their servers too.
    try {
      await d.agentProcesses.killSession(
        liveSession.summary.appSessionId,
        deferred.abortIfOwnedProcesses ? { abortIfOwned: true } : undefined,
      );
    } catch (error) {
      if (error instanceof OwnedProcessesFoundError && !deferred.abortIfOwnedProcesses) {
        await d.agentProcesses.killSession(liveSession.summary.appSessionId);
      } else {
        throw error;
      }
    }
    let unregistered: LiveSession | undefined;
    try {
      await run(() => d.childSessions.closeParent(appSessionId));
      await run(() => {
        d.context.stopSession(liveSession);
      });
      await run(() => {
        const compactionTarget = this.primaryAutomaticCompactionTarget(liveSession);
        if (compactionTarget) d.compaction.cancel(compactionTarget);
      });
      await run(() => {
        d.compaction.forgetSession(appSessionId);
      });
      await run(() => {
        liveSession.unsubscribe?.();
        liveSession.catalogUnsubscribe?.();
      });
      for (const server of liveSession.mcpServers) {
        await run(() => server.close());
      }
      const untrack = this.untrackProviderProcess(appSessionId, liveSession.session);
      await run(() => liveSession.session.close());
      if (untrack) await run(untrack);
      await run(() => d.closeBrowserSession(appSessionId));
      await run(() => {
        d.context.forgetSession(liveSession);
      });
      await run(() => d.forgetProviderTranscript(appSessionId));
      await run(async () => {
        if (d.registry.getLive(appSessionId) === liveSession)
          unregistered = await d.registry.unregister(appSessionId);
      });
    } finally {
      if (liveSession.releaseWorkerPorts && d.registry.getLive(appSessionId) !== liveSession)
        await run(liveSession.releaseWorkerPorts);
    }
    if (unregistered) {
      await run(() => {
        d.forgetPendingSettings(liveSession.summary.appSessionId);
      });
      d.emit({ type: 'session.closed', appSessionId: liveSession.summary.appSessionId });
      await run(() => {
        d.forgetInteractions(liveSession.summary.appSessionId);
      });
      await run(() => {
        d.forgetEventFlow(liveSession.summary.appSessionId);
      });
    }
    await run(() => d.emitSessionList(closedProviderSessionId));
    if (firstError !== undefined) throw errorFromUnknown(firstError);
  }

  async closeAll(): Promise<void> {
    for (const removal of this.worktreeRemovals.values()) removal.cancel();
    const snapshot = this.dependencies.registry.liveSessionsSnapshot();
    // A failed process kill skips beginClose below, but cannot leave a tool
    // lease usable while shutdown waits or after it reports the failure.
    for (const liveSession of snapshot) {
      liveSession.createAdmission?.cancel();
      this.dependencies.canvasTurns.endSession(liveSession.summary.appSessionId);
      this.dependencies.cancelSecrets(liveSession.summary.appSessionId);
    }
    this.dependencies.projectExports.endAll();
    this.forkOpens.clear();
    if (this.dependencies.isShutdownStarted()) {
      for (const liveSession of snapshot)
        clearTimeout(this.deferredCloses.get(liveSession)?.retryTimer);
    }
    // One concurrent kill pass before the serialized closes. Each close kills
    // its own processes too (idempotent, and the only owner when a single
    // session closes), but paying the kill grace one session at a time would
    // overrun the sidecar's force-exit budget and leave the last session's
    // dev server running — and its history unflushed.
    const live = snapshot.map((liveSession) => liveSession.summary.appSessionId);
    const killed = await Promise.allSettled(
      live.map((id) => this.dependencies.agentProcesses.killSession(id)),
    );
    const failed = new Set(live.filter((_id, index) => killed[index].status === 'rejected'));
    let firstError: unknown = killed.find((result) => result.status === 'rejected')?.reason;
    // Re-read: the kill pass awaited, so the live set may have moved.
    const scheduled = this.dependencies.registry
      .liveSessionsSnapshot()
      .filter((liveSession) => !failed.has(liveSession.summary.appSessionId))
      .map((liveSession) => ({
        liveSession,
        close: this.beginClose(liveSession, 'discard-pending'),
      }));
    const closed = await Promise.allSettled(
      scheduled.map(async ({ liveSession, close }) => {
        if (close.created || close.deferred.retryTimer) await this.finishClose(liveSession);
        await close.deferred.promise;
      }),
    );
    firstError ??= closed.find((result) => result.status === 'rejected')?.reason;
    if (firstError !== undefined) throw errorFromUnknown(firstError);
  }

  // Every live provider process of a session must be a tracked root, so the
  // monitor can find (and later kill) whatever that process spawns.
  private trackProviderProcess(
    appSessionId: string,
    session: ProviderSession,
    mcpConfigs: readonly McpServerConfig[],
  ): void {
    const d = this.dependencies;
    // Before the first scan, so the provider's own plumbing never reaches the list.
    const mcpCommandLines = stdioMcpCommandLines(mcpConfigs);
    d.agentProcesses.setIgnoredCommands(
      appSessionId,
      (command) =>
        mcpCommandLines.some((line) => commandLineContains(command, line)) ||
        (session.isHarnessProcess?.(command) ?? false),
    );
    const process = session.process;
    if (process) d.agentProcesses.track(appSessionId, process.pid, () => process.isAlive());
    this.subscribeProcessRoots(appSessionId, session);
  }

  rebindProviderProcesses(liveSession: LiveSession, previous: ProviderSession): void {
    const appSessionId = liveSession.summary.appSessionId;
    const previousSub = this.processSubscriptions.get(previous);
    this.processSubscriptions.delete(previous);
    previousSub?.release();
    this.subscribeProcessRoots(appSessionId, liveSession.session);
  }

  private subscribeProcessRoots(appSessionId: string, session: ProviderSession): void {
    const d = this.dependencies;
    if (!session.onProcessRootsChanged) return;
    let active = true;
    let unsubscribe: () => void = () => undefined;
    const pids = new Set<number>();
    const stop = () => {
      if (!active) return;
      active = false;
      unsubscribe();
    };
    this.processSubscriptions.set(session, {
      stop,
      release: () => {
        stop();
        for (const pid of pids) d.agentProcesses.untrack(pid, appSessionId);
        pids.clear();
      },
    });
    unsubscribe = session.onProcessRootsChanged((roots) => {
      if (!active || d.registry.getLive(appSessionId)?.session !== session) return;
      const live = roots.filter((root) => root.isAlive());
      const next = new Set(live.map((root) => root.pid));
      for (const pid of pids) {
        if (next.has(pid)) continue;
        d.agentProcesses.untrack(pid, appSessionId);
        pids.delete(pid);
      }
      for (const root of live) {
        pids.add(root.pid);
        d.agentProcesses.track(appSessionId, root.pid, () => root.isAlive(), {
          kind: 'work',
          displayCommand: root.displayCommand,
          startedAt: root.startedAt,
          terminate: root.terminate,
        });
      }
    });
  }

  // The pid has to be read while the session still holds it, but released only
  // after it closes, so this hands back the release for the caller to run then.
  private untrackProviderProcess(
    appSessionId: string,
    session: ProviderSession,
  ): (() => void) | undefined {
    const subscription = this.processSubscriptions.get(session);
    this.processSubscriptions.delete(session);
    subscription?.stop();
    const processId = session.process?.pid;
    if (processId === undefined && !subscription) return undefined;
    return () => {
      if (processId !== undefined)
        this.dependencies.agentProcesses.untrack(processId, appSessionId);
      subscription?.release();
    };
  }

  private requireOpenAdmission(): void {
    if (this.dependencies.isShutdownStarted()) throw new OpenAdmissionClosedError();
  }

  // Context stats and compaction are Droid's own; a session on any other
  // provider has no target and every caller skips that work.
  private primaryContextTarget(liveSession: LiveSession): LiveOperationTarget | undefined {
    const d = this.dependencies;
    const droid = liveSession.droid;
    if (!droid) return undefined;
    const appSessionId = liveSession.summary.appSessionId;
    const session = liveSession.session;
    return {
      appSessionId,
      providerSessionId: session.providerSessionId,
      sourceSessionId: appSessionId,
      session: droid,
      isCurrent: () =>
        !d.isShutdownStarted() &&
        d.registry.getLive(appSessionId) === liveSession &&
        !liveSession.turn.closeMode &&
        liveSession.session === session,
    };
  }

  private primaryAutomaticCompactionTarget(
    liveSession: LiveSession,
  ): PrimaryAutomaticCompactionTarget | undefined {
    const target = this.primaryContextTarget(liveSession);
    return target ? { ...target, kind: 'primary', liveSession } : undefined;
  }

  private subscribeAutomaticCompaction(liveSession: LiveSession): void {
    const target = this.primaryAutomaticCompactionTarget(liveSession);
    if (target) this.dependencies.compaction.subscribePrimary(target);
  }

  private subscribeBackgroundEvents(liveSession: LiveSession): void {
    const appSessionId = liveSession.summary.appSessionId;
    const session = liveSession.session;
    let resolveDelegatedTurn: (() => void) | undefined;
    let delegatedTurn: DelegatedTurn | undefined;
    let usageLimitAtStart: SessionSummary['usageLimit'];
    const releaseDelegatedTurn = () => {
      if (liveSession.session === session) liveSession.turn.releaseDelegatedTurn(delegatedTurn);
      resolveDelegatedTurn?.();
    };
    void session.closed?.then(releaseDelegatedTurn);
    const isCurrent = () =>
      !this.dependencies.isShutdownStarted() &&
      !liveSession.turn.closeMode &&
      liveSession.session === session &&
      this.dependencies.registry.getLive(appSessionId) === liveSession;
    const events = session.onBackgroundEvent?.((normalized) => {
      if (!isCurrent()) return;
      if (liveSession.turn.delegatedTurnOpen)
        liveSession.turn.recordReportEvent(delegatedTurn, normalized);
      const event = withMissingConnectors(normalized, liveSession.connectors);
      this.dependencies.eventFlow.apply(appSessionId, appSessionId, 'primary', event);
    });
    // A turn the provider started by itself is the session's turn like any
    // other: it streams, it can be stopped, and a typed prompt waits behind it.
    let delegatedCanvasTurn: CanvasTurnLeases | undefined;
    const applyDelegated = (running: boolean, end: DelegatedTurnEnd | undefined): void => {
      if (!isCurrent()) return;
      if (running) {
        usageLimitAtStart = liveSession.summary.usageLimit;
        resolveDelegatedTurn?.();
        const settled = new Promise<void>((resolve) => {
          resolveDelegatedTurn = resolve;
        });
        delegatedTurn = liveSession.turn.beginDelegatedTurn(settled);
        this.dependencies.agentProcesses.noteActivity();
        // A settled turn leaves the chat's own source closed, and nothing else
        // reopens it for a turn the provider started: without this the spoken
        // request's work is dropped as post-turn noise.
        this.dependencies.eventFlow.beginTurn(appSessionId, appSessionId);
        // Nobody composed this turn, so it pins nothing; it still owns steers.
        // A typed turn still running keeps the leases it pinned.
        delegatedCanvasTurn?.revoke();
        delegatedCanvasTurn = liveSession.turn.hasTypedTurn
          ? undefined
          : this.dependencies.canvasTurns.beginTurn(appSessionId, undefined);
        if (delegatedCanvasTurn) liveSession.canvasTurn = delegatedCanvasTurn;
        this.dependencies.registry.updateSummary(appSessionId, {
          phase: 'running',
          interruptReason: undefined,
          ...liveSession.turn.summaryFields(!!liveSession.session.withdrawSteer),
        });
        return;
      }
      liveSession.turn.endDelegatedTurn();
      delegatedCanvasTurn?.revoke();
      if (liveSession.canvasTurn === delegatedCanvasTurn) liveSession.canvasTurn = undefined;
      delegatedCanvasTurn = undefined;
      // Its rows are all in: anything later is noise, as after a typed turn's
      // end. A typed turn still draining its rows closes the source itself.
      if (!liveSession.turn.hasTypedTurn)
        this.dependencies.eventFlow.apply(appSessionId, appSessionId, 'primary', { done: true });
      // The chat stays busy until the turn's last words are written, so what
      // reads its reply as it settles (a project report) has them, and until
      // Send now's interrupt settles, so nothing new starts under it.
      const turn = delegatedTurn;
      const resolve = resolveDelegatedTurn;
      const usageLimit = usageLimitAtStart;
      void this.dependencies
        .settleStreaming(appSessionId, appSessionId)
        .then(
          () => this.afterDelegatedFlush(liveSession, turn, isCurrent, end, usageLimit),
          (error: unknown) => {
            if (!isCurrent()) return;
            this.dependencies.emitError({
              appSessionId,
              message: `Could not settle the session transcript: ${errMsg(error)}`,
            });
            // A reply that was not written did not complete, as for a typed turn.
            const failed = error instanceof Error ? error : new Error(errMsg(error));
            return this.afterDelegatedFlush(
              liveSession,
              turn,
              isCurrent,
              end?.status === 'completed' ? { status: 'failed', error: failed } : end,
              usageLimit,
            );
          },
        )
        .catch((error: unknown) => {
          this.dependencies.emitError({ appSessionId, message: errMsg(error) });
        })
        .finally(() => {
          // Released however the settle ended, so a waiting typed turn never spins.
          liveSession.turn.releaseDelegatedTurn(turn);
          resolve?.();
        });
    };
    const admission = liveSession.createAdmission;
    const delegated = session.onDelegatedTurn?.((running, end) => {
      if (!admission) {
        applyDelegated(running, end);
        return;
      }
      admission.onDelegatedTurn(() => {
        applyDelegated(running, end);
      });
    });
    if (events ?? delegated)
      liveSession.unsubscribe = () => {
        events?.();
        delegated?.();
        releaseDelegatedTurn();
      };
  }

  // Send now can begin while the transcript flushes, so its interrupt is read
  // only once the flush is done.
  private async afterDelegatedFlush(
    liveSession: LiveSession,
    turn: DelegatedTurn | undefined,
    isCurrent: () => boolean,
    end: DelegatedTurnEnd | undefined,
    usageLimitAtStart: SessionSummary['usageLimit'],
  ): Promise<void> {
    if (liveSession.turn.sendNowInterrupt) await liveSession.turn.sendNowInterrupt;
    if (!isCurrent()) return;
    if (liveSession.turn.isCurrentDelegated(turn)) {
      liveSession.turn.releaseDelegatedTurn(turn);
      this.settleDelegatedTurn(liveSession, turn, end, usageLimitAtStart);
    }
    // A newer turn owns the chat now, but a refusal still holds it.
    else if (end?.status === 'failed' && end.error instanceof UsageLimitError)
      this.holdOnRefusal(liveSession, end.error);
  }

  private holdOnRefusal(liveSession: LiveSession, refusal: UsageLimitError): void {
    const appSessionId = liveSession.summary.appSessionId;
    this.dependencies.registry.updateSummary(appSessionId, failedTurnSummary(refusal));
    // A refusal leaves no row of its own; the typed path writes this notice too.
    // A notice that cannot be written must not leave the turn unsettled.
    try {
      this.dependencies.appendError(appSessionId, refusal.message, usageLimitDetails(refusal));
    } catch (error) {
      this.dependencies.emitError({ appSessionId, message: errMsg(error) });
    }
  }

  private applyDelegatedTurnOutcome(
    liveSession: LiveSession,
    end: DelegatedTurnEnd | undefined,
    stopped: boolean,
    usageLimitAtStart: SessionSummary['usageLimit'],
  ): void {
    const appSessionId = liveSession.summary.appSessionId;
    // A finished reply can lift an existing hold, but never a refusal that
    // arrived while it ran, including from an overlapping typed turn. Writing
    // the outcome can fail; the chat still settles below.
    try {
      if (end?.status === 'failed') {
        if (end.error instanceof UsageLimitError) this.holdOnRefusal(liveSession, end.error);
        else this.dependencies.registry.updateSummary(appSessionId, failedTurnSummary(end.error));
      } else if (
        end?.status === 'completed' &&
        !stopped &&
        liveSession.summary.usageLimit === usageLimitAtStart &&
        liveSession.summary.usageLimit
      ) {
        this.dependencies.registry.updateSummary(appSessionId, { usageLimit: undefined });
      }
    } catch (error) {
      this.dependencies.emitError({ appSessionId, message: errMsg(error) });
    }
  }

  private settleDelegatedTurn(
    liveSession: LiveSession,
    turn: DelegatedTurn | undefined,
    end: DelegatedTurnEnd | undefined,
    usageLimitAtStart: SessionSummary['usageLimit'],
  ): void {
    const appSessionId = liveSession.summary.appSessionId;
    // A Stop lands before the turn reports itself finished, so the flags it
    // set are cleared here as they are for a typed turn.
    const stopped = liveSession.turn.interrupting || liveSession.turn.interruptingToSend;
    this.applyDelegatedTurnOutcome(liveSession, end, stopped, usageLimitAtStart);
    // If the reservation never dispatches, this reply still owns completion.
    const typed = liveSession.turn.typedTurn;
    if (typed) {
      if (turn && !stopped && end?.status !== 'interrupted')
        typed.deferredEnd = {
          turn,
          error: end?.status === 'failed' ? end.error.message : undefined,
        };
      return;
    }
    if (!liveSession.turn.settle()) return;
    this.publishTurnSettled(liveSession);
    if (!stopped && end?.status !== 'interrupted' && !liveSession.turn.pendingSends.length)
      this.dependencies.onTurnEnded?.(
        liveSession,
        turn,
        end?.status === 'failed' ? end.error.message : undefined,
      );
    if (stopped) this.dependencies.childSessions.retryAgentWave(appSessionId);
    // A runtime that has gone takes the queue with it through the close
    // path, which reopens and redelivers. Taking a prompt off it here would
    // spend it on a client that cannot run it.
    if (liveSession.session.isClosed) return;
    const next = liveSession.turn.takeNext();
    if (next !== undefined) void this.driveInBackground(appSessionId, next);
  }

  observeProviderClosure(liveSession: LiveSession): void {
    const d = this.dependencies;
    const session = liveSession.session;
    const appSessionId = liveSession.summary.appSessionId;
    const isCurrent = () =>
      !d.isShutdownStarted() &&
      d.registry.getLive(appSessionId) === liveSession &&
      liveSession.session === session &&
      !liveSession.turn.closeMode;
    const closeAfterTurn = async (error: Error | undefined): Promise<void> => {
      const turn = liveSession.turn.turnPromise;
      const typed = liveSession.turn.typedTurn;
      // The turn owns its diagnostic and transcript settlement. Wait for it
      // without taking over its error handling before releasing the runtime.
      if (turn) await turn.catch(() => undefined);
      if (!isCurrent()) return;
      // A turn refused before dispatch never reports the provider failure.
      if (error && (!turn || typed?.refused)) {
        d.appendError(appSessionId, error.message);
        d.emitError({ appSessionId, message: error.message });
      }
      const { deferred } = this.beginClose(liveSession, 'preserve-pending');
      // Keep ownership until cleanup succeeds; sends must not reuse a dead runtime.
      deferred.retryOnFailure = true;
      await this.finishClose(liveSession);
      await deferred.promise;
    };
    void session.closed
      ?.then((error) => {
        if (!isCurrent()) return;
        liveSession.providerClosePromise = closeAfterTurn(error).finally(() => {
          liveSession.providerClosePromise = undefined;
        });
        return liveSession.providerClosePromise;
      })
      .catch((error: unknown) => {
        d.emitError({ appSessionId, message: `Could not release session: ${errMsg(error)}` });
      });
  }

  private refreshContext(liveSession: LiveSession): void {
    const target = this.primaryContextTarget(liveSession);
    if (target) void this.dependencies.context.refresh(target);
  }

  private refuseTurn(
    appSessionId: string,
    live?: LiveSession,
    delivery?: ScheduledTurnDelivery,
  ): boolean {
    const d = this.dependencies;
    const unleased = live && projectToolRole(live.summary) === 'worker' && !live.releaseWorkerPorts;
    if (delivery) {
      if (unleased) delivery.declined('stale');
      return !!unleased;
    }
    const message =
      d.refusedTurn?.(appSessionId) ??
      (unleased ? 'This worker has no reserved port range.' : undefined);
    if (!message) return false;
    if (live?.turn.pendingSends.length) {
      live.turn.clearPending();
      this.updateQueuedSends(live);
    }
    d.emitError({ appSessionId, message });
    return true;
  }

  private async resolveLiveSessionForTurn(appSessionId: string): Promise<LiveSession | undefined> {
    let liveSession = this.dependencies.registry.getLive(appSessionId);
    // A send that lands while the runtime is being released must wait for that
    // close and reopen, not vanish. Retirement makes this window reachable.
    const closing = this.waitForPendingClose(appSessionId);
    if (closing) {
      await closing;
      if (this.dependencies.isShutdownStarted() || this.refuseTurn(appSessionId)) return undefined;
      liveSession = this.dependencies.registry.getLive(appSessionId);
    }
    if (!liveSession) {
      const resumed = await this.resume(appSessionId);
      if (!resumed || this.refuseTurn(appSessionId)) return undefined;
      liveSession = this.dependencies.registry.getLive(appSessionId);
    }
    if (liveSession?.turn.closeMode) return undefined;
    if (!liveSession) {
      this.dependencies.emitError({
        appSessionId,
        message: `Session ${appSessionId} is not resumable`,
      });
      return undefined;
    }
    return liveSession;
  }

  private async prepareRuntime(appSessionId: string): Promise<LiveSession | undefined> {
    if (this.refuseTurn(appSessionId)) return undefined;
    const stops = this.stopCount(appSessionId);
    const syncing = this.dependencies.syncOutsideTurns?.(appSessionId);
    if (syncing) {
      await syncing;
      // The user closed the chat meanwhile, so it must not be opened again.
      if (this.stopCount(appSessionId) !== stops) return undefined;
    }
    const liveSession = await this.resolveLiveSessionForTurn(appSessionId);
    if (!liveSession) return undefined;
    const admission = liveSession.createAdmission;
    if (admission && (!(await admission.ready) || !admission.isCurrent())) return undefined;
    if (liveSession.turn.streaming && liveSession.summary.provider === 'claude')
      return this.refuseTurn(appSessionId, liveSession) ? undefined : liveSession;
    const provider = liveSession.session;
    const settingsApplied = await this.dependencies.applyPendingSessionSettings(
      liveSession.summary.appSessionId,
    );
    return settingsApplied &&
      this.isLiveRuntimeCurrent(liveSession, provider) &&
      !this.refuseTurn(appSessionId, liveSession)
      ? liveSession
      : undefined;
  }

  // Voice needs the runtime before it can send anything. Typed prompts queue
  // through startDriveTurn, which relaunches with the prompt in its original place.
  async prepareTurn(appSessionId: string): Promise<LiveSession | undefined> {
    const liveSession = await this.prepareRuntime(appSessionId);
    if (!liveSession || !this.isLiveRuntimeCurrent(liveSession, liveSession.session))
      return undefined;
    if (!liveSession.restartBeforeNextTurn) return liveSession;
    if (liveSession.turn.streaming || this.relaunches.has(appSessionId)) return undefined;
    const reopened = await this.relaunch(liveSession);
    return reopened &&
      this.isLiveRuntimeCurrent(reopened, reopened.session) &&
      !reopened.restartBeforeNextTurn &&
      !this.refuseTurn(appSessionId, reopened)
      ? reopened
      : undefined;
  }

  /** False when the session's processes could not be stopped, so nothing it holds is released. */
  private async releaseUnregisteredFailedOpen(
    mcpServers: LocalMcpResource[],
    session: ProviderSession | undefined,
    liveSession: LiveSession | undefined,
  ): Promise<boolean> {
    if (liveSession) {
      liveSession.turn.beginFailedOpenCleanup();
      try {
        await this.dependencies.agentProcesses.killSession(liveSession.summary.appSessionId);
      } catch (error) {
        liveSession.turn.reopenAfterFailedClose();
        console.warn(`Failed-open provider cleanup deferred: ${errMsg(error)}`);
        return false;
      }
      liveSession.unsubscribe?.();
      liveSession.catalogUnsubscribe?.();
      await runBestEffortAsync(() =>
        this.dependencies.childSessions.closeParent(liveSession.summary.appSessionId),
      );
      this.dependencies.compaction.forgetSession(liveSession.summary.appSessionId);
    }
    await Promise.all(mcpServers.map((server) => runBestEffortAsync(() => server.close())));
    if (session) {
      const untrack = liveSession
        ? this.untrackProviderProcess(liveSession.summary.appSessionId, session)
        : undefined;
      await runBestEffortAsync(() => session.close());
      untrack?.();
    }
    if (
      liveSession &&
      this.dependencies.registry.getLive(liveSession.summary.appSessionId) === liveSession
    ) {
      this.dependencies.context.forgetSession(liveSession);
      if (await this.dependencies.registry.unregister(liveSession.summary.appSessionId)) {
        this.dependencies.forgetInteractions(liveSession.summary.appSessionId);
        this.dependencies.forgetEventFlow(liveSession.summary.appSessionId);
        await this.dependencies.forgetProviderTranscript(liveSession.summary.appSessionId);
        this.dependencies.forgetPendingSettings(liveSession.summary.appSessionId);
      }
    }
    return true;
  }

  private async cleanupFailedOpen(
    mcpServers: LocalMcpResource[],
    session: ProviderSession | undefined,
    liveSession: LiveSession | undefined,
    workerPorts: WorkerPortUse | undefined,
  ): Promise<void> {
    const admission = liveSession?.createAdmission;
    admission?.cancel();
    if (liveSession && session && liveSession.session !== session) {
      if (liveSession.createAdmission === admission) liveSession.createAdmission = undefined;
      await runBestEffortAsync(() => session.close());
      return;
    }
    if (liveSession?.closePromise) {
      await liveSession.closePromise;
      return;
    }
    if (
      liveSession &&
      this.dependencies.registry.getLive(liveSession.summary.appSessionId) === liveSession
    ) {
      const { deferred } = this.beginClose(liveSession, 'discard-pending');
      deferred.retryOnFailure = true;
      void deferred.promise.catch((error: unknown) => {
        console.warn(`Failed-open provider cleanup failed: ${errMsg(error)}`);
      });
      await this.finishClose(liveSession);
      return;
    }
    let stopped = true;
    try {
      stopped = await this.releaseUnregisteredFailedOpen(mcpServers, session, liveSession);
    } finally {
      // A process that outlived its failed open keeps its ports until it is gone.
      if (
        workerPorts &&
        stopped &&
        (!liveSession ||
          this.dependencies.registry.getLive(liveSession.summary.appSessionId) !== liveSession)
      )
        await runBestEffortAsync(workerPorts.release);
    }
  }

  private startDriveTurn(
    liveSession: LiveSession,
    appSessionId: string,
    prompt: SessionPrompt,
    delivery?: ScheduledTurnDelivery,
  ): Promise<void> {
    if (liveSession.turn.streaming) {
      // Scheduled work keeps its receipt and cancellation guard outside the user queue.
      if (delivery) {
        delivery.declined('stale');
        return Promise.resolve();
      }
      liveSession.turn.queueSend(prompt);
      this.updateQueuedSends(liveSession);
      return Promise.resolve();
    }
    // Its sender withdrew it while it waited, so what was queued behind it runs instead.
    if (isWithdrawn(prompt)) {
      delivery?.declined('stale');
      const next = liveSession.turn.takeNext();
      if (next === undefined) return Promise.resolve();
      this.updateQueuedSends(liveSession);
      return this.drive(appSessionId, next);
    }
    // A scheduled prompt keeps the runtime it reserved; the new window waits
    // for the next message the user sends.
    if (liveSession.restartBeforeNextTurn && !delivery) {
      return this.relaunch(liveSession, prompt).then(() => undefined);
    }
    return this.runTurn(liveSession, prompt, delivery);
  }

  private finishDrive(
    appSessionId: string,
    liveSession: LiveSession,
    prompt: SessionPrompt,
    delivery?: ScheduledTurnDelivery,
  ): Promise<void> {
    if (
      this.dependencies.registry.getLive(appSessionId) !== liveSession ||
      liveSession.turn.closeMode
    ) {
      delivery?.declined('stale');
      // The runtime was released under this send. A prompt the user typed
      // reopens the chat, as a send to any released chat does.
      if (liveSession.turn.closeMode === 'preserve-pending' && !delivery && !prompt.appStarted)
        return this.sendPrompt(appSessionId, prompt);
      return Promise.resolve();
    }
    if (this.refuseTurn(appSessionId, liveSession, delivery)) return Promise.resolve();
    return this.startDriveTurn(liveSession, appSessionId, prompt, delivery);
  }

  private async driveAfterPendingChecks(
    appSessionId: string,
    liveSession: LiveSession,
    prompt: SessionPrompt,
    delivery?: ScheduledTurnDelivery,
  ): Promise<void> {
    const d = this.dependencies;
    const stops = this.stopCount(appSessionId);
    const admission = liveSession.createAdmission;
    if (admission && (!(await admission.ready) || !admission.isCurrent())) {
      delivery?.declined('stale');
      return;
    }
    if (liveSession.summary.provider === 'claude' && !liveSession.turn.closeMode) {
      await d.waitForSettingsMutations?.(appSessionId);
      if (d.isShutdownStarted()) {
        delivery?.declined('stale');
        return;
      }
      if (this.stopCount(appSessionId) !== stops) {
        delivery?.declined('stopped');
        return;
      }
    }
    await this.finishDrive(appSessionId, liveSession, prompt, delivery);
  }

  private async drive(
    appSessionId: string,
    prompt: SessionPrompt,
    delivery?: ScheduledTurnDelivery,
  ): Promise<void> {
    const d = this.dependencies;
    const liveSession = d.registry.getLive(appSessionId);
    if (!liveSession || d.isShutdownStarted()) {
      delivery?.declined('stale');
      return;
    }
    if (
      liveSession.createAdmission ||
      (liveSession.summary.provider === 'claude' && !liveSession.turn.closeMode)
    ) {
      await this.driveAfterPendingChecks(appSessionId, liveSession, prompt, delivery);
      return;
    }
    await this.finishDrive(appSessionId, liveSession, prompt, delivery);
  }

  private buildPrimaryTurnRequest(
    prompt: SessionPrompt,
    delivery?: ScheduledTurnDelivery,
  ): Omit<PrimaryTurnRequest, 'refuseTurn'> {
    return {
      prompt: prompt.text,
      onTurnStart: prompt.onUserDelivery,
      autoFix: prompt.autoFix,
      ...(prompt.mentions ? { mentions: prompt.mentions } : {}),
      ...(prompt.attachments?.length ? { attachments: prompt.attachments } : {}),
      ...(delivery ? { delivery } : {}),
      ...(prompt.appStarted ? { appStarted: prompt.appStarted } : {}),
      ...(prompt.onQuestionRow ? { appStarted: {} } : {}),
      ...(prompt.steerId || prompt.announce ? { announce: true as const } : {}),
      ...(prompt.steerId ? { steerId: prompt.steerId } : {}),
      ...(prompt.deliveryId ? { deliveryId: prompt.deliveryId } : {}),
      ...(prompt.isCurrent ? { stillAllowed: prompt.isCurrent } : {}),
    };
  }

  private finishPrimaryTurnSource(
    liveSession: LiveSession,
    stableAppSessionId: string,
    turn: Promise<void> | undefined,
  ): void {
    const d = this.dependencies;
    // This turn's rows are all in. One the provider started meanwhile, and
    // still running, keeps the source open; one that ended left it to us,
    // unless the next typed turn it started already owns the source.
    if (
      d.registry.getLive(stableAppSessionId) === liveSession &&
      !liveSession.turn.closeMode &&
      !d.isShutdownStarted() &&
      !liveSession.turn.delegatedTurnOpen &&
      liveSession.turn.turnPromise === turn
    ) {
      d.eventFlow.apply(stableAppSessionId, stableAppSessionId, 'primary', { done: true });
    }
  }

  // Marks the chat as streaming before it first yields, so a send that arrives
  // meanwhile queues behind this turn.
  private runTurn(
    liveSession: LiveSession,
    prompt: SessionPrompt,
    delivery?: ScheduledTurnDelivery,
  ): Promise<void> {
    const canvasTurn = this.dependencies.canvasTurns.beginTurn(
      liveSession.summary.appSessionId,
      prompt.canvasContext,
    );
    const ownership = liveSession.turn.beginTypedTurn(prompt.onUserDelivery ? prompt.text : '');
    if (prompt.autoFix) {
      const url = autoFixPrompt.exec(prompt.text)?.[1];
      if (url) ownership.watchedPr = canonicalPrUrl(url);
    }
    return this.runReservedTurn(liveSession, prompt, delivery, canvasTurn, ownership);
  }

  private async runReservedTurn(
    liveSession: LiveSession,
    prompt: SessionPrompt,
    delivery: ScheduledTurnDelivery | undefined,
    canvasTurn: CanvasTurnLeases,
    ownership: TypedTurn,
  ): Promise<void> {
    const d = this.dependencies;
    const stableAppSessionId = liveSession.summary.appSessionId;
    let turn: Promise<void> | undefined;
    const previous = liveSession.summary;
    d.agentProcesses.noteActivity();
    try {
      this.rememberSteerOutcome(liveSession, prompt, 'delivered');
      liveSession.canvasTurn = canvasTurn;
      // Persist resumed activity immediately so the chat stays near the top
      // even if the app closes mid-turn. The renderer suppresses unread while
      // streaming; completion advances the timestamp again for review.
      d.registry.updateSummary(stableAppSessionId, {
        phase: 'running',
        interruptReason: undefined,
        ...liveSession.turn.summaryFields(!!liveSession.session.withdrawSteer),
      });
      turn = d.runPrimaryTurn(liveSession, {
        ...this.buildPrimaryTurnRequest(prompt, delivery),
        refuseTurn: () => {
          ownership.refused = this.refuseTurn(stableAppSessionId, liveSession, delivery);
          return ownership.refused;
        },
      });
      liveSession.turn.attachTypedPromise(ownership, turn);
      await turn;
    } finally {
      // First in the finally: the turn's authority ends before anything here
      // awaits, and before the queue can advance to the next turn.
      canvasTurn.revoke();
      if (liveSession.canvasTurn === canvasTurn) liveSession.canvasTurn = undefined;
      delivery?.declined('unknown', ownership.reportError);
      this.finishPrimaryTurnSource(liveSession, stableAppSessionId, turn);
      if (liveSession.turn.sendNowInterrupt) await liveSession.turn.sendNowInterrupt;
      // Keep the reservation through the interrupt so delegated settlement cannot also drain.
      // Only the last owner advances the queue, after both streams have flushed.
      if (liveSession.turn.endTypedTurn(ownership, liveSession.summary.phase === 'failed'))
        await this.settleTypedTurn(
          liveSession,
          stableAppSessionId,
          ownership,
          ownership.refused ? previous : undefined,
        );
    }
  }

  private async settleTypedTurn(
    liveSession: LiveSession,
    stableAppSessionId: string,
    turn: TypedTurn,
    refusedFrom?: SessionSummary,
  ) {
    const d = this.dependencies;
    const stopped = liveSession.turn.interrupting || liveSession.turn.interruptingToSend;
    const completion = refusedFrom ? turn.deferredEnd : { turn, error: undefined };
    const notifyEnded = () => {
      if (!stopped && completion) d.onTurnEnded?.(liveSession, completion.turn, completion.error);
    };
    if (completion) refusedFrom = undefined;
    if (!liveSession.turn.settle()) return;
    // A wave held back while the Stop was outstanding is owed once it is over.
    if (stopped) d.childSessions.retryAgentWave(stableAppSessionId);
    // Let the closure observer claim cleanup before advancing the queue.
    if (liveSession.session.isClosed) await liveSession.session.closed;
    // Set only when the provider ended on its own, not for a close the user asked for.
    const providerExited = liveSession.providerClosePromise !== undefined;
    if (liveSession.providerClosePromise) {
      if (d.registry.getLive(stableAppSessionId) === liveSession)
        this.publishTurnSettled(liveSession, refusedFrom);
      // The closure observer reports cleanup failures; keep queued sends here
      // until the runtime can actually be released.
      await liveSession.providerClosePromise.catch(() => undefined);
    }
    if (d.isShutdownStarted() || liveSession.turn.closeMode === 'discard-pending') {
      liveSession.turn.clearPending();
    } else if (d.registry.getLive(stableAppSessionId) !== liveSession) {
      const queued = liveSession.turn.takeAllPending();
      if (queued.length > 0) void this.redeliverQueuedSends(stableAppSessionId, queued);
      // Whoever started the chat still hears that its provider died under the turn.
      else if (providerExited) notifyEnded();
    } else if (liveSession.autoCompacting) {
      const compactionTarget = this.primaryAutomaticCompactionTarget(liveSession);
      if (compactionTarget) d.compaction.afterTurn(compactionTarget);
      this.publishTurnSettled(liveSession, refusedFrom);
      if (!liveSession.turn.pendingSends.length) notifyEnded();
    } else {
      // A prompt queued just before a worker finished must not run in the checkout it handed off.
      if (liveSession.turn.pendingSends.length) this.refuseTurn(stableAppSessionId, liveSession);
      const next = liveSession.turn.takeNext();
      this.publishTurnSettled(liveSession, refusedFrom);
      if (next !== undefined) void this.driveInBackground(stableAppSessionId, next);
      else notifyEnded();
    }
  }

  // Returns the turn so a scheduled delivery can await the settlement it
  // reserved; ordinary callers discard it.
  private driveInBackground(
    appSessionId: string,
    prompt: SessionPrompt | string,
    delivery?: ScheduledTurnDelivery,
  ): Promise<void> {
    const input = typeof prompt === 'string' ? sessionPrompt(prompt) : prompt;
    return this.drive(appSessionId, input, delivery).catch((error: unknown) => {
      this.reportTurnError(appSessionId, error);
    });
  }

  /** Once no first prompt is on its way, the chat takes deliveries as any idle one does. */
  private endIntake(liveSession: LiveSession): void {
    const { appSessionId, phase } = liveSession.summary;
    if (phase === 'intake' && this.dependencies.registry.getLive(appSessionId) === liveSession)
      this.dependencies.registry.updateSummary(
        appSessionId,
        { phase: 'paused' },
        { touchActivity: false },
      );
  }

  private reportTurnError(appSessionId: string, error: unknown): void {
    if (!this.dependencies.isShutdownStarted())
      this.dependencies.emitError({ appSessionId, message: errMsg(error) });
  }

  // Queue/steer bookkeeping: never moves updatedAt on its own.
  private updateQueuedSends(liveSession: LiveSession): void {
    this.publishTurnState(liveSession, false);
  }

  // The turn ended (completed, failed, or stopped): this is the "model has
  // finally responded" moment, so the summary's updatedAt moves now.
  private publishTurnSettled(liveSession: LiveSession, refusedFrom?: SessionSummary): void {
    this.publishTurnState(liveSession, true, refusedFrom);
  }

  private publishTurnState(
    liveSession: LiveSession,
    turnSettled: boolean,
    refusedFrom?: SessionSummary,
  ): void {
    const restore = refusedFrom && liveSession.summary.phase === 'running';
    if (restore) liveSession.turn.setStopped(Boolean(refusedFrom.stopped));
    this.dependencies.registry.updateSummary(
      liveSession.summary.appSessionId,
      {
        ...liveSession.turn.summaryFields(!!liveSession.session.withdrawSteer),
        ...(restore
          ? { phase: refusedFrom.phase, interruptReason: refusedFrom.interruptReason }
          : {}),
      },
      { touchActivity: turnSettled },
    );
  }

  private canReceiveReport(liveSession: LiveSession): boolean {
    return (
      !this.dependencies.isShutdownStarted() &&
      liveSession.turn.streaming &&
      !liveSession.session.isClosed &&
      !liveSession.turn.closeMode &&
      !liveSession.compacting &&
      !liveSession.autoCompacting &&
      !liveSession.turn.interrupting &&
      !liveSession.turn.interruptingToSend &&
      !this.relaunches.has(liveSession.summary.appSessionId)
    );
  }

  private async dispatchRelaunchedPrompts(
    liveSession: LiveSession,
    waiting: SessionPrompt[],
  ): Promise<void> {
    // A prompt its sender withdrew while the chat restarted is not sent.
    const wanted = waiting.filter((queued) => !isWithdrawn(queued));
    const { appSessionId } = liveSession.summary;
    if (wanted.length === 0 || this.refuseTurn(appSessionId, liveSession)) return;
    for (const queued of wanted) {
      queued.onUserAdmission?.(appSessionId);
      delete queued.onUserAdmission;
    }
    const [first, ...rest] = wanted;
    liveSession.turn.requeueFirst(liveSession.turn.streaming ? wanted : rest);
    if (liveSession.turn.streaming) this.updateQueuedSends(liveSession);
    else if (liveSession.restartBeforeNextTurn) await this.relaunch(liveSession, first);
    else await this.runTurn(liveSession, first);
  }

  // A chat whose context window, launch-fixed effort or MCP servers changed runs
  // on a new process. The runtime is released and reopened the way an idle one
  // is. The prompt that found it stale, what was queued behind it and what is
  // sent meanwhile wait here in order, because for that long the chat has no
  // runtime to queue them on.
  private async relaunch(
    stale: LiveSession,
    prompt?: SessionPrompt,
  ): Promise<LiveSession | undefined> {
    const d = this.dependencies;
    const appSessionId = stale.summary.appSessionId;
    const usage = { tokensIn: stale.summary.tokensIn, tokensOut: stale.summary.tokensOut };
    const waiting = stale.turn.takeAllPending();
    if (prompt) waiting.unshift(prompt);
    const relaunch = { waiting, usageLimit: stale.summary.usageLimit };
    this.relaunches.set(appSessionId, relaunch);
    // A discarding close removes the queue; a Stop only empties it.
    const abandoned = () => d.isShutdownStarted() || this.relaunches.get(appSessionId) !== relaunch;
    let liveSession: LiveSession | undefined;
    let reason = '';
    try {
      await this.close(appSessionId, 'preserve-pending');
      if (abandoned()) return;
      const resumed = await this.resume(appSessionId);
      if (resumed) {
        if (abandoned() || !this.isLiveRuntimeCurrent(resumed, resumed.session)) return;
        d.context.preserveUsage(appSessionId, usage);
        // A preference accepted while the chat was relaunching belongs to the
        // turn about to start.
        const provider = resumed.session;
        if (
          (await d.applyPendingSessionSettings(appSessionId)) &&
          this.isLiveRuntimeCurrent(resumed, provider)
        )
          liveSession = resumed;
      }
      if (abandoned()) return;
    } catch (error) {
      if (abandoned()) return;
      reason = ` (${errMsg(error)})`;
    } finally {
      if (this.relaunches.get(appSessionId) === relaunch) this.relaunches.delete(appSessionId);
    }
    // From here to the turn nothing yields: a send that arrives later finds a
    // chat that is streaming and queues behind it.
    if (!liveSession || liveSession.turn.closeMode) {
      // Said even when a Stop took every message back: the runtime is still
      // the stale one.
      const lost = waiting.length > 0 ? `, so ${unsent(waiting.length)} not sent` : '';
      d.emitError({
        appSessionId,
        message: `The chat could not restart${reason}${lost}.`,
      });
      return;
    }
    await this.dispatchRelaunchedPrompts(liveSession, waiting);
    return liveSession;
  }

  // A relaunch queues typed prompts; reports stay pending with their sender.
  private waitForRelaunch(id: string, prompt: SessionPrompt): boolean {
    const relaunch = this.relaunches.get(this.chatKey(id));
    if (!relaunch) return false;
    if (prompt.delivery) prompt.delivery.declined('stale');
    else relaunch.waiting.push(prompt);
    return true;
  }

  /** How many Stops this chat has had, so a caller can tell whether one landed meanwhile. */
  stopCount(id: string): number {
    return this.stops.get(this.chatKey(id)) ?? 0;
  }

  // A close can arrive while reconciliation has not yet exposed the stable id.
  captureCloseAdmission(requestedId: string): (appSessionId: string) => boolean {
    const generation = this.closeGeneration;
    return (appSessionId) =>
      !this.dependencies.isShutdownStarted() &&
      (this.closedAt.get(requestedId) ?? 0) <= generation &&
      (this.closedAt.get(appSessionId) ?? 0) <= generation;
  }

  private noteStop(id: string): void {
    this.stops.set(this.chatKey(id), this.stopCount(id) + 1);
  }

  // A chat is addressed by its own id or by its provider's, and one that is
  // resuming or relaunching has no live session to resolve either through.
  private chatKey(id: string): string {
    return this.dependencies.registry.getCanonicalSummary(id)?.appSessionId ?? id;
  }

  private async redeliverQueuedSends(appSessionId: string, queued: SessionPrompt[]): Promise<void> {
    for (const prompt of queued) {
      if (this.dependencies.isShutdownStarted()) continue;
      try {
        await this.sendPrompt(appSessionId, prompt);
      } catch (error) {
        this.dependencies.emitError({
          appSessionId,
          message: `Could not deliver a queued message after compaction recovery: ${errMsg(error)}`,
        });
      }
    }
  }
}

function unsent(count: number): string {
  return count === 1 ? 'your message was' : `${String(count)} messages were`;
}

let promptOrder = 0;

function sessionPrompt(
  text: string,
  mentions?: ProviderMention[],
  steerId?: string,
  canvasContext?: CanvasTurnContext,
  attachments?: readonly TurnAttachment[],
): SessionPrompt {
  return {
    text,
    ...(mentions?.length ? { mentions } : {}),
    ...(steerId ? { steerId } : {}),
    ...(canvasContext ? { canvasContext } : {}),
    ...(attachments?.length ? { attachments } : {}),
    order: ++promptOrder,
  };
}

function isWithdrawn(prompt: SessionPrompt): boolean {
  return prompt.isCurrent?.() === false;
}

function passes(check: () => void): boolean {
  try {
    check();
    return true;
  } catch {
    return false;
  }
}

function validateCreateCommand(command: SessionCreateCommand): {
  autonomy: ReturnType<typeof requireAutonomyForCommand>;
  kind: ProviderKind;
} {
  // Validate the required autonomy snapshot and the provider binding before
  // any slow or fallible discovery work so a bad command always gets its own
  // diagnostic instead of failing mid-open.
  const autonomy = requireAutonomyForCommand(command);
  // Resolved here so an unroutable provider fails before any resource starts.
  const kind = requireProviderKind(command.provider);
  requireDroidReasoningSupported(kind, command);
  if (command.droidProfile !== undefined) {
    if (kind !== 'droid') throw new Error('A Factory account profile requires Droid.');
    droidHome(command.droidProfile);
  }
  if (kind === 'droid' && command.fastMode !== undefined)
    throw new Error('Droid does not support fast mode.');
  if (command.fastMode !== undefined && !HARNESSES[kind].models.fastMode)
    throw new Error(`Fast mode is supported only for ${harnessesWithModels('fastMode')} chats.`);
  if (command.ultracode !== undefined && !HARNESSES[kind].models.ultracode)
    throw new Error(ULTRACODE_UNSUPPORTED);
  if (command.reasoningEffort === 'ultra' && kind === 'claude')
    throw new Error('Claude Code has no reasoning level ultra. Turn on ultracode instead.');
  if (command.contextWindowTokens !== undefined && !HARNESSES[kind].models.contextWindow)
    throw new Error(CONTEXT_WINDOW_UNSUPPORTED);
  return { autonomy, kind };
}

function assertTranscriptReadable(transcriptPath: string | undefined): void {
  if (!transcriptPath) return;
  try {
    accessSync(transcriptPath, constants.R_OK);
  } catch {
    throw new Error(
      'This chat’s provider transcript is unavailable. Restore the transcript or reconnect the provider account, then try again.',
    );
  }
}

function createLiveSession(
  summary: SessionSummary,
  session: ProviderSession,
  droid: FactorySession | undefined,
  mcp: StartedLocalMcpResources,
  { appDesignSystem, systemPromptAppend }: NonNullable<LiveSession['told']>,
  workerPorts?: WorkerPortUse,
): LiveSession {
  if (mcp.connectors?.missing.length) summary.failedMcpServers = [...mcp.connectors.missing];
  return {
    summary,
    session,
    ...(workerPorts
      ? { extraEnv: workerPorts.extraEnv, releaseWorkerPorts: workerPorts.release }
      : {}),
    ...(droid ? { droid } : {}),
    turn: new PrimaryTurnState(summary.stopped),
    mcpServers: mcp.servers,
    mcpConfigs: mcp.configs,
    told: { appDesignSystem, systemPromptAppend },
    ...(mcp.mcpChange === undefined ? {} : { mcpChange: mcp.mcpChange }),
    ...(mcp.connectors ? { connectors: mcp.connectors } : {}),
    autoCompacting: false,
  };
}

// The command line `droid` spawns for each stdio MCP server, in the shape a
// process table prints it.
function stdioMcpCommandLines(configs: readonly McpServerConfig[]): string[] {
  return configs.flatMap((config) =>
    'command' in config ? [[config.command, ...config.args].join(' ')] : [],
  );
}

async function runBestEffortAsync(action: () => Promise<void> | void): Promise<void> {
  try {
    await action();
  } catch {
    // Cleanup continues through the remaining resources.
  }
}

class OpenAdmissionClosedError extends Error {}

function isOpenAdmissionClosed(error: unknown): boolean {
  return error instanceof OpenAdmissionClosedError;
}

function errorFromUnknown(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
