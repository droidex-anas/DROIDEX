import { BotChats } from './BotChats.js';
import { botRefusal, commandTarget, MANAGED_BY_BOT } from './ownedSession.js';
import type { ServeBotSession } from './bot/botMcpServer.js';
import type { PrWatchService } from './pullRequests/PrWatchService.js';
import { TemporaryWorktreeCleanup } from './TemporaryWorktreeCleanup.js';
import {
  clearRemovalIntent,
  clearRemovalIntentsForTarget,
  writeRemovalIntent,
} from './worktreeRemovalIntents.js';
import { removeTemporaryWorktree } from '../../electron/gitWorktrees.cjs';
import { relocateClaudeTranscripts } from './providers/claude/claudeTranscriptReanchor.js';

import { CanvasScopes } from './canvas/canvasScopes.js';
import { CanvasTurns } from './canvas/canvasTurnContext.js';
import { ProjectExports, type ProjectExportAdmission } from './canvas/projectExports.js';
import type { CanvasWorkspace } from './canvas/CanvasWorkspace.js';
import type { CanvasCapture } from './canvas/canvasCaptures.js';
import type { ImportProjectImage } from './canvas/desktopImageChannel.js';
import { canvasError } from './canvas/canvasError.js';
import type { KitPreviews } from './canvas/kitPreviews.js';
import { type McpServerConfig } from '@factory/droid-sdk';
import type { DroidTool } from '@factory/droid-sdk/node';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  agentName,
  catalogModel,
  isRecord,
  OUTSIDE_CHATS_SERVER,
  OUTSIDE_SECRETS_SERVER,
} from '@droidex/protocol';
import type {
  AutomationBridgeCommand,
  BotCommand,
  CanvasCommand,
  ComputerUsePictureEvent,
  LibraryCommand,
  ProjectCommand,
  Autonomy,
  BridgeRuntimeSnapshot,
  ClientCommand,
  DroidProfile,
  FactoryDefaultSettings,
  InstallChannel,
  HistorySearchReply,
  PermissionOutcome,
  PersistenceRecovery,
  ProviderStatus,
  SessionSummary,
  ModelInfo,
  ModelSwitch,
  ReasoningEffort,
  ResponseFormat,
  ServerEvent,
  SessionInteractionMode,
  SessionPurpose,
  TranscriptEvent,
  ProviderKind,
} from '@droidex/protocol';
import { isAbsolute, resolve } from 'node:path';
import { errMsg } from './errors.js';
import { canonicalPath, pathWithin } from './filesystemPaths.js';
import { reasoningValue } from './modelCatalog.js';
import { defaultsModeForSummary, modelDefaultForMode } from './modeDefaults.js';
import { boundedInt, normalizeAutonomy } from './values.js';
import {
  DroidRuntime,
  type FactoryRuntime,
  type FactorySession,
  type SessionInitResult,
} from './DroidRuntime.js';
import { detectEnvironment } from './Environment.js';
import { droidHome } from './droidProfiles.js';
import { hasDroidLogin } from './providers/droid/droidLogin.js';
import { buildInstallCommand, buildUpdateCommand, runStreaming } from './CliInstaller.js';
import { type HistoryIndex, type PersistedChildSession, readFactoryDefaults } from './history.js';
import { loadMissionControlSessions } from './historyMissions.js';
import { HistoryPersistence } from './HistoryPersistence.js';
import { serverEventForHistoryStatus } from './historyStatusEvents.js';
import { LiveRuntimeJournal, liveRuntimeJournalPath } from './liveRuntimeJournal.js';
import type { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';
import {
  createAgentProcessMonitor,
  type AgentProcessHost,
} from './processes/createAgentProcessMonitor.js';
import { SessionAdoption } from './sessionAdoption.js';
import { buildRuntimeSnapshot } from './runtimeSnapshot.js';
import { droidexUserDataDir } from './droidexPaths.js';
import type { SessionFileChange } from './sessionFileCache.js';
import { SessionBrowser, type SessionBrowsers } from './SessionBrowser.js';
import { appendSessionNotice } from './sessionNotices.js';
import type { RequestBrowser } from './browser/desktopBrowserChannel.js';
import { ComputerUse } from './computerUse/ComputerUse.js';
import type { AgentDesktopFiles } from './computerUse/agentDesktop.js';
import type { SecretsChannel } from './secrets/secretsChannel.js';
import type { SecretToolsHost } from './secrets/secretTools.js';
import { ChatOrganizationStore, isHidden } from './sidebar/chatOrganization.js';
import { SidebarSessions } from './sidebar/SidebarSessions.js';
import type { OutsideCaller } from './sidebar/sessionCaller.js';
import { SpawnedChats } from './sidebar/spawnedChats.js';
import { ProjectSessions } from './projects/sessions.js';
import type { ProjectRole } from './projects/projectMcpPolicy.js';
import {
  projectToolRole,
  type ProjectMcpServerResource,
  type ProjectSessionRef,
  type ProjectSessionTools,
} from './projects/projectSessionTools.js';
import type { ProjectService } from './projects/ProjectService.js';
import type { LibraryService } from './library/LibraryService.js';
import {
  captureFile,
  profileFiles,
  SessionFiles,
  sessionOrigin,
} from './library/libraryCapture.js';
import { SessionHistoryQueries } from './SessionHistoryQueries.js';
import {
  startSessionFileWatcher,
  type SessionFileWatcher,
  type SessionFileWatcherOptions,
} from './sessionFileWatcher.js';
import { SessionFileServing } from './SessionFileServing.js';
import { SessionForks } from './SessionForks.js';
import { SessionLineageStore, sessionLineagePath } from './sessionLineage.js';
import { DroidModelCatalog } from './DroidModelCatalog.js';
import {
  startFactorySettingsWatcher,
  type FactorySettingsWatcher,
} from './FactorySettingsWatch.js';
import { BrowserSessionManager } from './browser/BrowserSessionManager.js';
import { isUnattendedAutomationSession } from './automations/automationSessionLookup.js';
import {
  normalizeMcpServerName,
  shouldAttachAutomationMcp,
} from './automations/permissionPolicy.js';
import { canOpenSessionInBackground, SessionRegistry } from './SessionRegistry.js';
import { mergeModelCatalog } from './modelCatalog.js';
import { SessionEventFlow, type NormalizedSideEffects } from './SessionEventFlow.js';
import { SessionInteractions, type OwnerInteractions } from './SessionInteractions.js';
import { SessionTimeline } from './SessionTimeline.js';
import { SessionContext, type LiveOperationTarget } from './SessionContext.js';
import {
  SessionCompaction,
  type AutomaticCompactionTarget,
  type CompactionResourceKey,
  type CompactionRetuneTarget,
  type PrimaryAutomaticCompactionTarget,
  type PrimaryCompactionTarget,
} from './SessionCompaction.js';
import {
  SessionLifecycle,
  type SessionCreateCommand,
  type SessionLifecycleDependencies,
  type LiveSession,
  type StartedLocalMcpResources,
} from './SessionLifecycle.js';
import { ChildSessions } from './ChildSessions.js';
import { ChildHistoryWatch } from './ChildHistoryWatch.js';
import type { ChildSettings } from './ChildSessionState.js';
import { CHILD_RUNTIME_IDLE_RETIREMENT_MS } from './childRuntimeRetirement.js';
import {
  SESSION_RUNTIME_IDLE_RETIREMENT_MS,
  SessionRuntimeRetirement,
} from './sessionRuntimeRetirement.js';
import { SessionRuntimeWarmUp } from './sessionRuntimeWarmUp.js';
import { MissionControlPolicy } from './MissionControlPolicy.js';
import {
  startupFactoryDefaults,
  validateFactoryDefaults,
  validReasoning,
} from './factoryDefaults.js';
import type { HotPathResourceCounts } from './telemetry/hotPathMetrics.js';
import { DroidMcpConfiguration, type McpConfiguration } from './DroidMcpConfiguration.js';
import { McpSettings } from './McpSettings.js';
import { loadFactoryMcpServers } from './FactoryMcpConfig.js';
import { assertValidResponseFormat, formatAppPrompt, formatAppRepairPrompt } from './appPrompt.js';
import { formatSideChatPrompt } from './sideChatPrompt.js';
import { harnessCommand } from './providers/codex/codexTurn.js';
import { AccountUsage } from './providers/accountUsage.js';
import { HarnessLimits } from './providers/harnessLimits.js';
import { droidCatalogItems, droidCommandItems } from './providers/catalog.js';
import { DroidProvider } from './providers/droid/DroidProvider.js';
import { runPrimaryTurn, type PrimaryTurnRequest } from './providers/primaryTurn.js';
import { agentWakePrompt, AGENT_WAKE_NOTICE } from './childWaveWake.js';
import {
  assertProviderUnchanged,
  DEFAULT_PROVIDER,
  harnessNames,
} from './providers/providerKind.js';
import { HarnessCliInstaller } from './providers/harnessCli.js';
import { DroidProxyController } from './droidproxy/droidProxyController.js';
import { LazyProvider } from './providers/lazyProvider.js';
import { requireDroidSession } from './providers/droid/DroidProviderSession.js';
import {
  ProviderProbes,
  type ProviderProbe,
  type ProviderProbeMap,
  DeferredStartupWork,
} from './providers/providerProbes.js';
import {
  ProviderTranscriptFile,
  readProviderTranscript,
} from './providers/ProviderTranscriptFile.js';
import { SessionVoice } from './providers/SessionVoice.js';
import { SessionModelSettings } from './SessionModelSettings.js';
import { modelToRun, providerStatuses } from './providers/providerStatus.js';
import type { Provider } from './providers/session.js';

type Emit = (event: ServerEvent) => void;

function formatResponsePrompt(text: string, responseFormat?: ResponseFormat): string {
  assertValidResponseFormat(responseFormat);
  if (!responseFormat) return text;
  return formatAppPrompt(text, responseFormat === 'app-create' ? 'create' : 'followup');
}

type SessionHistoryBase = Pick<
  HistoryIndex,
  | 'summaryPatchesAndHidden'
  | 'listHistoricalSessions'
  | 'sessionFileCacheSize'
  | 'appSessionIds'
  | 'sessionLaunchSettings'
  | 'childSessions'
  | 'childSession'
> & {
  close(): void | Promise<void>;
  onDurable?: (() => void) | undefined;
  syncSummaries(summaries: SessionSummary[]): boolean | undefined;
  upsertChildSession(child: PersistedChildSession): boolean | undefined;
  recordEvent(event: TranscriptEvent): void;
  flush?: () => Promise<void>;
  sessionNativeBindings?: () => ReturnType<HistoryIndex['sessionNativeBindings']>;
  persistenceRecovery?(): PersistenceRecovery;
};

type SessionHistory = SessionHistoryBase & {
  searchSessions(
    query: string,
    isStale?: () => boolean,
    hidden?: readonly string[],
  ): Promise<HistorySearchReply>;
  setIndexingIdle(isIdle: boolean): Promise<void>;
  reconcileSessionFiles(): Promise<number>;
  reconcileSessionFilePaths(changes: SessionFileChange[]): Promise<number>;
};

export interface StartableLocalMcpResource {
  start(): Promise<McpServerConfig>;
  close(): Promise<void>;
}

export interface SessionManagerDependencies {
  runtime: FactoryRuntime;
  history: SessionHistory;
  browsers: SessionBrowsers;
  createLocalMcpResource: (appSessionId: () => string) => StartableLocalMcpResource;
  createAutomationMcpResource?: (appSessionId: () => string) => StartableLocalMcpResource;
  createSessionsMcpResource?: (appSessionId: () => string) => StartableLocalMcpResource;
  mcpConfiguration: McpConfiguration;
  loadConfiguredMcpServers: (cwd: string | undefined) => McpServerConfig[];
  getFactoryDefaults?: () => Promise<FactoryDefaultSettings>;
  nextChildSessionId?: () => string;
  // Injectable so tests can capture the republish callback instead of
  // watching the real sessions directory. Defaults to a no-op when other
  // dependencies are faked.
  startSessionFileWatcher?: (options: SessionFileWatcherOptions) => SessionFileWatcher | null;
  // Injectable so tests can drive Factory settings changes without fs events.
  startFactorySettingsWatcher?: typeof startFactorySettingsWatcher;
  // Injectable so integration tests can disable (0) the timer-based streaming
  // delta coalescing and assert appended events synchronously; the merge
  // behavior itself is covered by SessionTimeline unit tests.
  streamingCoalesceMs?: number;
  agentProcessHost?: AgentProcessHost;
  maxLiveRuntimes?: number;
  maxQueuedRuntimes?: number;
  childRuntimeIdleMs?: number;
  sessionRuntimeIdleMs?: number;
}

export interface SessionManagerOptions {
  loadProjects?: () => Promise<ProjectService>;
  beforeFirstTurn?: SessionLifecycleDependencies['beforeFirstTurn'];
  /** Explicit Factory key handed down by the desktop parent before adoption can resume sessions. */
  initialFactoryApiKey?: string;
  // The Canvas lease owner turns mint into. The sidecar entry passes the one the
  // Canvas workspace checks; a harness that opens no workspace gets its own, so
  // turns still mint and revoke exactly as they do in production.
  canvasTurns?: CanvasTurns;
  canvasWorkspace?: () => Promise<CanvasWorkspace>;
  // Asks the renderer pages showing a canvas for an inspect screenshot.
  canvasCapture?: CanvasCapture;
  // Compiles a kit an agent saves before it is written.
  kitPreviews?: Pick<KitPreviews, 'check'>;
  // Asks the desktop app's main process to import an image from a chat's project.
  importProjectImage?: ImportProjectImage;
  onUserPrompt?: (appSessionId: string) => void;
  onSessionAvailable?: (appSessionId: string) => void;
  onScheduledCapacityChanged?: () => void;
  library?: LibraryService;
  projectForSession?: ProjectService['projectForSession'];
  dependencies?: SessionManagerDependencies;
  initialModels?: ModelInfo[];
  // Injectable because a real probe starts the provider's CLI, which keeps
  // writing under $HOME long after the answer arrives. A test that pins $HOME
  // to a temp directory must pass its own probes — usually none at all.
  providerProbes?: ProviderProbeMap;
  /** The desktop app's browser channel; without one, browser actions fail. */
  requestBrowser?: RequestBrowser;
  /** The desktop app's secrets channel; without one, secret tools fail. */
  secretsChannel?: SecretsChannel;
  agentDesktop?: AgentDesktopFiles | undefined;
  /** Finds a session's Project role; without it every session opens as an ordinary chat. */
  projectTools?: ProjectSessionTools;
  prWatch?: PrWatchService;
  /** Whether a window is connected, so a chat can be on screen; without it one always is. */
  windowOpen?: () => boolean;
}

const OUTSIDE_SERVER_NAMES = new Set(
  [OUTSIDE_SECRETS_SERVER, OUTSIDE_CHATS_SERVER].map(normalizeMcpServerName),
);
// The renderer caps chat titles the same way (MAX_CHAT_TITLE_LENGTH).
const MAX_SESSION_TITLE_LENGTH = 200;
const MAX_OPEN_CHILD_SESSIONS = boundedInt(
  process.env.DROID_CONTROL_MAX_OPEN_CHILD_SESSIONS,
  4,
  1,
  24,
);
const MAX_LIVE_CHILD_RUNTIMES = boundedInt(
  process.env.DROID_CONTROL_MAX_LIVE_CHILD_RUNTIMES,
  MAX_OPEN_CHILD_SESSIONS,
  1,
  MAX_OPEN_CHILD_SESSIONS,
);
const MAX_QUEUED_CHILD_RUNTIMES = boundedInt(
  process.env.DROID_CONTROL_MAX_QUEUED_CHILD_RUNTIMES,
  16,
  0,
  64,
);
// Production runtime limits. The overrides exist so tests can drive admission,
// queueing, and retirement without waiting on a clock.
function runtimeLimits(dependencies: SessionManagerDependencies | undefined) {
  return {
    maxLiveRuntimes: dependencies?.maxLiveRuntimes ?? MAX_LIVE_CHILD_RUNTIMES,
    maxQueuedRuntimes: dependencies?.maxQueuedRuntimes ?? MAX_QUEUED_CHILD_RUNTIMES,
    childRuntimeIdleMs: dependencies?.childRuntimeIdleMs ?? CHILD_RUNTIME_IDLE_RETIREMENT_MS,
    sessionRuntimeIdleMs: dependencies?.sessionRuntimeIdleMs ?? SESSION_RUNTIME_IDLE_RETIREMENT_MS,
  };
}

const STARTUP_BACKGROUND_WORK_DELAY_MS = 4_000;
const CATALOG_REFRESH_SHUTDOWN_DRAIN_MS = 500;

const ignoreError = (): undefined => undefined;

const nextChildSessionId = () => `child-${randomUUID()}`;

// MCP settings commands run in a throwaway session; without a workspace they
// still need a directory to read user-level configuration from. A blank cwd on
// the wire means the same as none, as it does everywhere else this is read.
const mcpSettingsCwd = (cwd?: string): string => (cwd === undefined || cwd === '' ? tmpdir() : cwd);

type UpstreamCommand =
  | BotCommand
  | CanvasCommand
  | LibraryCommand
  | ProjectCommand
  | AutomationBridgeCommand
  | Extract<ClientCommand, { type: 'child.watchHistory' | 'computerUse.picture' }>;

type HandledCommand = Exclude<ClientCommand, UpstreamCommand>;
type CommandHandlers = {
  [K in HandledCommand['type']]: (cmd: Extract<HandledCommand, { type: K }>) => unknown;
};
type ErrorPayload = Omit<Extract<ServerEvent, { type: 'error' }>, 'type'>;

export class SessionManager {
  private ready = false;
  private readonly droidModels: DroidModelCatalog;
  private readonly factorySettingsWatch: FactorySettingsWatcher | null;
  private readonly shutdownController = new AbortController();
  private modelRefresh: Promise<ModelInfo[] | null> | null = null;
  private readonly startupCatalogDeferral = new DeferredStartupWork(() => {
    void this.refreshModelCatalog();
  });
  private factoryRefresh: Promise<void> | null = null;
  private factoryRefreshDirty = false;
  // Context windows observed from provider stats for catalog-missing models.
  private readonly learnedModelContextWindows = new Map<string, number>();
  private readonly runtime: FactoryRuntime;
  readonly history: SessionHistory;
  readonly registry: SessionRegistry<LiveSession>;
  readonly botChats: BotChats;
  readonly timeline: SessionTimeline;
  readonly interactions: SessionInteractions;
  private readonly eventFlow: SessionEventFlow;
  private readonly context: SessionContext;
  private readonly compaction: SessionCompaction;
  readonly childSessions: ChildSessions;
  readonly childHistoryWatch: ChildHistoryWatch;
  private readonly missionControlPolicy: MissionControlPolicy;
  readonly lifecycle: SessionLifecycle;
  private readonly removalIntentsBaseDir = droidexUserDataDir();
  private readonly worktreeCleanup = new TemporaryWorktreeCleanup({
    reserve: (cwd, cancel) => this.lifecycle.reserveWorktreeRemoval(cwd, cancel),
    remove: (root, cwd, commit, requireActive) =>
      this.removeWorktree(root, cwd, commit, requireActive),
  });
  readonly runtimeRetirement: SessionRuntimeRetirement;
  readonly runtimeWarmUp: SessionRuntimeWarmUp;
  private readonly adoption: SessionAdoption;
  private readonly continuedTurns = new Map<string, Promise<void>>();
  readonly agentProcesses: AgentProcessMonitor;
  readonly sessionFiles: SessionFileServing;
  private readonly sessionBrowser: SessionBrowser;
  private readonly secretTools: SecretToolsHost;
  /** Absent where DROIDEX ships no agent-desktop, such as a sidecar with no app around it. */
  private readonly computerUse?: ComputerUse;
  readonly chatOrganization: ChatOrganizationStore;
  private readonly windowOpen: SessionManagerOptions['windowOpen'];
  /** Opens the chats DROIDEX starts on its own; the sidecar entry feeds it events and first turns. */
  readonly chatLaunches = new ProjectSessions(this);
  private readonly loadProjects: SessionManagerOptions['loadProjects'];
  private projects?: ProjectService;
  private projectLoadFailed = false;

  chatGeneration(id: string): object | undefined {
    const live = this.registry.getLive(id);
    return live && !live.turn.closeMode && !this.shutdownPromise ? live.session : undefined;
  }

  /** A Project session, including one still being bound to its Project. */
  private isProjectSession(id: string): boolean {
    if (this.projects?.hasSession(id)) return true;
    const live = this.registry.getLive(id);
    return !!live?.createAdmission && live.summary.projectTools !== undefined;
  }

  serveBot?: ServeBotSession; // Set once Bot runs; without it no Bot chat opens.
  botTurnEnded?: (appSessionId: string, reply: string, error?: string) => void;

  isBotSession(id: string): boolean {
    return this.botChats.has(id);
  }

  /** An ordinary send or resume's guard: it is dropped wherever it waits once the chat is the Bot's. */
  private stillOrdinary(id: string): () => boolean {
    return () => !this.isBotSession(id);
  }

  /** A session a Project or the Bot owns: ordinary chats and tools neither list nor reach it. */
  private isOwnedSession(id: string): boolean {
    return this.isProjectSession(id) || this.isBotSession(id);
  }

  altCatalog(profile: DroidProfile) {
    const home = droidHome(profile);
    return {
      models: this.altModels(profile),
      defaultModelId: readFactoryDefaults(home).modelId,
      renewableLogin: hasDroidLogin(home),
    };
  }

  /** The same as Droid lists it for the account now, which needs no open chat but may take seconds. */
  async readAltCatalog(profile: DroidProfile) {
    const { models, ...defaults } = await this.runtime.readLoginModels(profile);
    return { ...defaults, models: mergeModelCatalog([...models]) };
  }

  altModels(profile: DroidProfile): ModelInfo[] {
    const live = this.registry
      .liveSessionsSnapshot()
      .findLast(
        (chat) =>
          chat.summary.droidProfile === profile && chat.droid?.initResult.availableModels?.length,
      );
    return mergeModelCatalog(live?.droid?.initResult.availableModels ?? []);
  }

  private readonly spawnedChats = new SpawnedChats({
    get: (id) => (this.isOwnedSession(id) ? undefined : this.sessionSummary(id)),
    live: () => this.registry.liveSessionsSnapshot().map((live) => live.summary),
    altModels: (profile) => this.altModels(profile).map((model) => model.id),
    generation: (id) => this.chatGeneration(id),
    catalog: () => this.chatProviderCatalog(),
    create: (input, checkOwner, id) => this.chatLaunches.create(input, undefined, id, checkOwner),
    failed: (appSessionId, message) => {
      this.emitError({ appSessionId, message });
    },
  });
  // Its host reaches the collaborators the constructor builds, and only once
  // a session tool is called.
  private readonly sidebarSessions = new SidebarSessions({
    listChats: () =>
      this.registry.listSummaries().sessions.filter((chat) => this.registry.isAppOwned(chat)),
    workspaces: () => this.chatOrganization.workspaces(),
    organization: (appSessionId) => this.chatOrganization.get(appSessionId),
    organize: (appSessionId, change) => this.chatOrganization.organize(appSessionId, change),
    onScreen: (appSessionId) =>
      (this.windowOpen?.() ?? true) && !!this.context.onScreenSessions()?.has(appSessionId),
    pendingApproval: (appSessionId) => this.interactions.pendingApproval(appSessionId),
    pendingQuestion: (appSessionId) => this.interactions.pendingQuestion(appSessionId),
    awaitingAnswer: (appSessionId) => this.interactions.isAwaitingAnswer(appSessionId),
    summary: (appSessionId) => this.registry.resolveSummary(appSessionId),
    canOpenInBackground: (summary) =>
      canOpenSessionInBackground(summary, this.registry, this.lineage),
    generation: (id) => this.chatGeneration(id),
    isOwnedSession: (id) => this.isOwnedSession(id),
    whenChatsKnown: () => this.sessionFiles.whenBootReconciled(),
    coPilot: (id, starter) => {
      const binding = this.sessionSummary(id)?.startedBy;
      if (
        binding?.by !== 'chat' ||
        binding.appSessionId !== starter ||
        !binding.reportBack ||
        binding.coPiloted
      )
        return;
      const patch = { startedBy: { ...binding, coPiloted: true as const } };
      if (!this.registry.updateSummary(id, patch, { touchActivity: false }))
        void this.registry.updateStoredSummary(id, patch).catch((error: unknown) => {
          this.emitError({ appSessionId: id, message: errMsg(error) });
        });
    },
    reportsChanged: (id) => {
      const session = this.sessionSummary(id);
      if (session) this.emit({ type: 'session.updated', session });
    },
    setReportWakes: (id, wakes) => {
      const patch = { reportWakes: wakes };
      if (!this.registry.updateSummary(id, patch, { touchActivity: false }))
        void this.registry.updateStoredSummary(id, patch).catch((error: unknown) => {
          this.emitError({ appSessionId: id, message: errMsg(error) });
        });
    },
    isAutomationRun: (appSessionId) => isUnattendedAutomationSession(appSessionId),
    isBlocked: (appSessionId) => this.interactions.hasPending(appSessionId),
    transcriptTail: (appSessionId, limit) => this.timeline.tail(appSessionId, limit, true),
    steerRunningTurn: (appSessionId, prompt, isCurrent) =>
      this.lifecycle.steerRunningTurn(appSessionId, prompt, isCurrent),
    deliver: (appSessionId, prompt, isCurrent) =>
      this.lifecycle.deliverScheduled(appSessionId, prompt, isCurrent),
    answerQuestion: (appSessionId, requestId, answers) =>
      this.answerQuestion(appSessionId, requestId, answers),
    note: (appSessionId, text) => {
      this.timeline.appendStatus(appSessionId, text);
    },
    // Not the user's Stop, so it never holds a project the way theirs does.
    interrupt: (appSessionId) => this.handle({ type: 'session.interrupt', appSessionId }),
    respondToApproval: (appSessionId, requestId, decision) => {
      const request = this.interactions.pendingApproval(appSessionId, requestId);
      let approve: PermissionOutcome = 'proceed_once';
      // A plan runs at the autonomy its own card's Implement starts on.
      if (request?.kind === 'spec') approve = 'proceed_auto_run_high';
      // Access to an app is for good, as its own card's Allow gives it.
      if (request?.access) approve = 'proceed_always';
      const outcome = decision === 'approve' ? approve : 'refuse';
      return this.interactions.respondToApproval(appSessionId, requestId, outcome, true);
    },
    respondToQuestion: (appSessionId, requestId, answers) => {
      this.interactions.respondToQuestion(appSessionId, requestId, false, answers, true);
    },
    needsYouChanged: (items) => {
      this.emitStored(() => ({ type: 'needsYou.items', items }));
    },
  });
  private readonly sessionVoice: SessionVoice;
  private readonly historyQueries: SessionHistoryQueries;
  private readonly modelSettings: SessionModelSettings;
  private readonly lineage = new SessionLineageStore(sessionLineagePath(droidexUserDataDir()));
  private readonly forks: SessionForks;
  private shutdownPromise?: Promise<void>;
  private shutdownStarted = false;
  private isShuttingDown(): boolean {
    return this.shutdownStarted;
  }
  // Providers serialize native writes; this tracks outstanding changes so
  // delivery and retirement cannot outlive them.
  private readonly autonomyMutationTails = new Map<string, Promise<boolean>>();
  private readonly onSessionAvailable: SessionManagerOptions['onSessionAvailable'];
  private readonly library?: LibraryService;
  private readonly projectForSession: SessionManagerOptions['projectForSession'];
  private readonly turnFiles = new WeakMap<LiveSession, SessionFiles>();
  private readonly canvasTurns: CanvasTurns;
  private readonly projectExports = new ProjectExports();
  private readonly canvasWorkspace: () => Promise<CanvasWorkspace>;
  private readonly canvasCapture: CanvasCapture;
  private readonly importProjectImage: ImportProjectImage;
  private readonly prWatch?: PrWatchService;
  private readonly projectTools: ProjectSessionTools | undefined;
  private readonly kitPreviews: Pick<KitPreviews, 'check'>;
  private readonly browsers: SessionBrowsers;
  private readonly createLocalMcpResource:
    | SessionManagerDependencies['createLocalMcpResource']
    | undefined;
  private readonly createAutomationMcpResource: SessionManagerDependencies['createAutomationMcpResource'];
  private readonly createSessionsMcpResource: SessionManagerDependencies['createSessionsMcpResource'];
  // The browser MCP factory needs the concrete manager, which exists only in
  // the production branch — the only branch the factory fallback can reach.
  private browserSessionManager: BrowserSessionManager | undefined;
  private readonly mcpConfiguration: McpConfiguration;
  private readonly loadConfiguredMcpServers: SessionManagerDependencies['loadConfiguredMcpServers'];
  private readonly mcpSettings: McpSettings;
  private readonly factoryDefaultsOverride: SessionManagerDependencies['getFactoryDefaults'];
  private readonly nextChildSessionId: () => string;
  // Loaded with their first probe or session, after the sidecar is ready.
  private readonly lazyProviders: readonly LazyProvider[] = [
    new LazyProvider('claude', async () => {
      const { ClaudeProvider } = await import('./providers/claude/ClaudeProvider.js');
      return new ClaudeProvider((meters) => {
        this.accountUsage.pushed('claude', meters);
      });
    }),
    new LazyProvider('codex', async () => {
      const { CodexProvider } = await import('./providers/codex/CodexProvider.js');
      return new CodexProvider((meters) => {
        this.accountUsage.pushed('codex', meters);
      });
    }),
    new LazyProvider('devin', async () => {
      const { DevinProvider } = await import('./providers/devin/DevinProvider.js');
      return new DevinProvider();
    }),
    new LazyProvider('opencode', async () => {
      const { OpenCodeProvider } = await import('./providers/opencode/OpenCodeProvider.js');
      return new OpenCodeProvider();
    }),
  ];
  private readonly providers: Record<ProviderKind, Provider>;
  private readonly accountUsage = new AccountUsage({
    // A chat that has begun closing still holds a connection, but not for long.
    liveSession: (provider) =>
      this.registry
        .liveSessionsSnapshot()
        .find(
          (live) =>
            live.summary.provider === provider &&
            live.summary.droidProfile === undefined &&
            live.turn.closeMode === undefined &&
            !live.session.isClosed,
        )?.session,
    readWithoutSession: (provider, signal) => this.providers[provider].readUsage(signal),
    emit: (event) => {
      this.emit(event);
    },
  });
  readonly harnessLimits = new HarnessLimits(
    this.accountUsage,
    (provider) => this.providerProbes.status(provider)?.readiness === 'ready',
    () => !!this.runtime.factoryApiKey(),
  );
  private readonly providerProbes: ProviderProbes;
  private readonly harnessClis = new HarnessCliInstaller(
    (event) => {
      this.emit(event);
    },
    () => this.providerProbes.refresh(),
  );
  private readonly droidProxy = new DroidProxyController(
    (event) => {
      this.emit(event);
    },
    () => {
      void this.refreshModelsAfterFactoryChange();
    },
  );
  private readonly commandHandlers: CommandHandlers;

  // Retries an interrupted removal through the fully revalidating path. A
  // missing target only needs its fence cleared; the scan is the backstop
  // for a retry the orphan's own Git process makes fail transiently.
  // Returns true only when nothing recoverable remains: the target is gone,
  // orphaned chats are reanchored, and every intent for it is retired.
  async reconcileInterruptedRemoval(cwd: string, root: string): Promise<boolean> {
    if (!existsSync(cwd)) {
      // Without the boot mirror the reanchor below would update nothing and
      // still retire the intent, permanently stranding chats on the deleted
      // directory — the same ordering the removal path enforces.
      await this.sessionFiles.whenBootReconciled();
      if (this.botChats.worksIn(cwd)) return false;
      try {
        await this.registry.prepareCwdReanchor(cwd, root)();
        // The crash may have come after the chats moved but before their
        // transcripts did, so relocation runs whether or not anything moved now.
        relocateClaudeTranscripts(this.registry.summariesWithin(root), cwd, root);
      } catch {
        return false;
      }
      clearRemovalIntentsForTarget(this.removalIntentsBaseDir, cwd);
      this.lifecycle.clearOrphanedRemovalTarget(cwd);
      return true;
    }
    await this.worktreeCleanup.remove(`interrupted-${randomUUID()}`, cwd, root, 10_000);
    return false;
  }

  private readonly emit: Emit;

  constructor(publish: Emit, options: SessionManagerOptions = {}) {
    this.loadProjects = options.loadProjects;
    this.windowOpen = options.windowOpen;
    this.chatOrganization = new ChatOrganizationStore((event) => {
      this.emitStored(() => event);
      this.sidebarSessions.needsYou.organizationChanged();
      // A hidden chat stops following its PRs, with or without a window.
      for (const [appSessionId, chat] of Object.entries(event.chats))
        if (isHidden(chat)) this.prWatch?.remove(appSessionId);
    });
    this.emit = (event) => {
      publish(event);
      switch (event.type) {
        case 'session.updated':
          if (!event.session.streaming) {
            this.sidebarSessions.changed(event.session.appSessionId);
          }
          break;
        case 'session.closed':
          this.sidebarSessions.changed(event.appSessionId);
          break;
        case 'secret.requested':
        case 'approval.requested':
          this.sidebarSessions.changed(event.request.appSessionId);
          break;
        case 'question.requested':
          this.sidebarSessions.changed(event.question.appSessionId);
          break;
        case 'secret.run_requested':
          this.sidebarSessions.changed(event.run.appSessionId);
          break;
      }
    };
    const emit = this.emit;
    const emitError = (error: ErrorPayload) => {
      emit({ type: 'error', ...error });
    };
    const isShutdownStarted = () => this.isShuttingDown();
    const whenBootReconciled = () => this.sessionFiles.whenBootReconciled();
    const getFactoryDefaults = () => this.getFactoryDefaults();
    const maxContextTokensForModel = (modelId?: string) => this.maxContextTokensForModel(modelId);

    this.providerProbes = new ProviderProbes(
      options.providerProbes ??
        new Map<ProviderKind, ProviderProbe>(
          this.lazyProviders.map((p) => [
            p.kind,
            (signal, publish, publishModels) => p.probe(signal, publish, publishModels),
          ]),
        ),
      () => {
        void this.emitProviderStatus();
      },
    );
    this.onSessionAvailable = (id) => {
      options.onSessionAvailable?.(id);
      this.sidebarSessions.reports.available(id);
    };
    this.library = options.library;
    this.projectForSession = options.projectForSession;
    this.projectTools = options.projectTools;
    this.prWatch = options.prWatch;
    const canvasHost = resolveCanvasHost(options);
    this.canvasTurns = canvasHost.canvasTurns;
    this.canvasWorkspace = canvasHost.canvasWorkspace;
    this.canvasCapture = canvasHost.canvasCapture;
    this.kitPreviews = canvasHost.kitPreviews;
    this.importProjectImage = canvasHost.importProjectImage;
    const deps = options.dependencies;
    const limits = runtimeLimits(deps);
    const resolved = resolveDependencies(
      options,
      emit,
      (browserSessionId, viewport, appSessionId) =>
        this.sessionBrowser.createRuntime(browserSessionId, viewport, appSessionId),
    );
    this.runtime = resolved.runtime;
    this.history = resolved.history;
    this.browsers = resolved.browsers;
    this.browserSessionManager = resolved.browserSessionManager;
    this.createLocalMcpResource = resolved.createLocalMcpResource;
    this.createAutomationMcpResource = resolved.createAutomationMcpResource;
    this.createSessionsMcpResource = resolved.createSessionsMcpResource;
    this.mcpConfiguration = resolved.mcpConfiguration;
    this.loadConfiguredMcpServers = resolved.loadConfiguredMcpServers;
    this.factoryDefaultsOverride = resolved.factoryDefaultsOverride;
    this.nextChildSessionId = resolved.nextChildSessionId;
    const { startWatcher, startFactoryWatcher } = resolved;

    this.droidModels = new DroidModelCatalog(
      () => this.runtime.status().droidPath,
      options.initialModels,
    );
    this.factorySettingsWatch = startFactoryWatcher({
      onSettingsChanged: () => {
        void this.refreshModelsAfterFactoryChange();
      },
    });
    const droidProvider = new DroidProvider(this.runtime, (models) => {
      this.adoptSessionModels(models);
    });
    const [claude, codex, devin, opencode] = this.lazyProviders;
    this.providers = { droid: droidProvider, claude, codex, devin, opencode };

    this.agentProcesses = createAgentProcessMonitor({
      ...deps?.agentProcessHost,
      hasActiveTurns: () =>
        this.registry
          .liveSessionsSnapshot()
          .some((live) => live.turn.streaming || live.summary.streaming === true) ||
        this.childSessions.counts().working > 0,
      onSnapshotChanged: () => {
        this.adoption.persistLiveSet();
      },
      emit: (appSessionId, processes) => {
        try {
          emit({ type: 'session.processes', appSessionId, processes });
        } finally {
          this.runtimeRetirement.arm();
        }
      },
    });
    this.mcpSettings = new McpSettings(
      (cwd) =>
        this.runtime.createSession({
          cwd: mcpSettingsCwd(cwd),
          interactionMode: 'auto',
          autonomyLevel: 'low',
          mcpServers: this.loadConfiguredMcpServers(cwd),
        }),
      (cwd) => this.loadConfiguredMcpServers(cwd),
      this.mcpConfiguration,
      emit,
    );
    this.history.onDurable = () => {
      if (this.shutdownStarted) return;
      this.registry.retryPendingDurability();
      this.childSessions.retryPendingDurability();
    };
    this.registry = new SessionRegistry({
      history: this.history,
      loadOrdinarySessions: (listOptions) => this.history.listHistoricalSessions(listOptions),
      loadMissionControlSessions,
      projectSummary: (summary) =>
        this.lineage.project(
          this.modelSettings.project({
            ...summary,
            ...(this.sidebarSessions.reports.held(summary) ? { reportsHeld: true } : {}),
          }),
        ),
      onSummaryUpdated: (summary) => {
        this.emit({ type: 'session.updated', session: summary });
        if (!summary.streaming) this.sidebarSessions.reports.available(summary.appSessionId);
        this.adoption.observeSummary(summary);
        if (summary.streaming) this.agentProcesses.noteActivity();
        this.runtimeRetirement.arm();
      },
      onLiveProviderReplaced: (providerSessionId) => {
        this.sessionFiles.finalizeReplacedProvider(providerSessionId);
      },
      onLiveSetChanged: () => {
        this.spawnedChats.capacityChanged();
        this.adoption.persistLiveSet();
        this.runtimeRetirement.arm();
      },
      now: Date.now,
    });
    this.botChats = new BotChats(this.registry);
    this.historyQueries = new SessionHistoryQueries({
      searchSessions: (query, isStale) =>
        this.history.searchSessions(query, isStale, this.botChats.aliases()),
      resolveSummary: (id) => this.registry.resolveSummary(id),
      isBotSession: (id) => this.isBotSession(id),
      botSessionAliases: () => this.botChats.aliases(),
      whenBootReconciled: () => this.sessionFiles.whenBootReconciled(),
      nativeSessionLookup: (options) => this.registry.nativeSessionLookup(options),
      indexSessionFiles: (change) => this.sessionFiles.indexNow(change),
      updateStoredSummary: (id, patch) => this.registry.updateStoredSummary(id, patch),
      emit,
    });
    this.context = new SessionContext({
      registry: this.registry,
      runtime: this.runtime,
      emit,
      maxContextTokensForSummary: (summary) =>
        summary.provider === 'droid'
          ? this.maxContextTokensForModel(summary.modelId)
          : summary.maxContextTokens,
      noteContextWindow: (modelId, contextWindowTokens) => {
        this.noteModelContextWindow(modelId, contextWindowTokens);
      },
    });
    this.timeline = new SessionTimeline({
      registry: this.registry,
      history: this.history,
      getChildSessions: (appSessionId) => this.childSessions.list(appSessionId),
      emit: (event) => {
        if (
          this.library &&
          event.type === 'event.appended' &&
          (event.event.kind === 'tool_call' ||
            event.event.kind === 'tool_result' ||
            event.event.kind === 'text')
        ) {
          const live = this.registry.getLive(event.event.appSessionId);
          if (live) this.turnFiles.get(live)?.observe(event.event);
        }
        emit(event);
      },
      emitError,
      now: Date.now,
      liveSessionFile: (providerSessionId) => this.sessionFiles.liveSessionFile(providerSessionId),
      ...(deps?.streamingCoalesceMs !== undefined
        ? { streamingCoalesceMs: deps.streamingCoalesceMs }
        : {}),
    });
    this.interactions = new SessionInteractions({
      onSessionAvailable: this.onSessionAvailable,
      getLiveSession: (id) => this.registry.getLive(id),
      updateSummary: (id, patch) => {
        this.registry.updateSummary(id, patch);
      },
      emit,
      // An approved Spec plan runs in Auto; a failed approval returns to planning.
      setProviderSpecMode: async (appSessionId, spec) => {
        await this.registry
          .getLive(appSessionId)
          ?.session.setInteractionMode?.(spec ? 'spec' : 'auto');
      },
      setAutonomy: (appSessionId, autonomy) => this.setAutonomy(appSessionId, autonomy),
      emitError,
      requestOpened: (appSessionId, requestId, ask) => {
        this.sidebarSessions.needsYou.asked(appSessionId, requestId, ask);
      },
      requestClosed: (appSessionId, requestId) => {
        this.sidebarSessions.needsYou.settled(appSessionId, requestId);
      },
      requestAnswered: (appSessionId, requestId) => {
        this.sidebarSessions.needsYou.answeredInChat(appSessionId, requestId);
      },
    });
    this.compaction = new SessionCompaction({
      registry: this.registry,
      context: this.context,
      timeline: this.timeline,
      runtime: this.runtime,
      agentProcesses: this.agentProcesses,
      canvasTurns: this.canvasTurns,
      interactionsFor: (ref) => this.interactions.interactionsFor(ref),
      emitError,
      observeProviderClosure: (liveSession) => {
        this.lifecycle.observeProviderClosure(liveSession);
      },
      rebindProviderProcesses: (liveSession, previous) => {
        this.lifecycle.rebindProviderProcesses(liveSession, previous);
      },
      isShutdownStarted,
      getFactoryDefaults,
      maxContextTokensForModel,
      resolveAutomaticTarget: (key) => this.resolveAutomaticCompactionTarget(key),
      settleAutomatic: (settlement) => {
        if (settlement.kind === 'primary') {
          void this.lifecycle.settleAfterCompaction(settlement.appSessionId);
          return;
        }
        this.childSessions.settleAutomatic(settlement);
      },
      onPrimaryNotification: (target, notification) => {
        this.eventFlow.applyNotification(
          target.appSessionId,
          target.providerSessionId,
          'primary',
          notification,
        );
      },
    });
    this.eventFlow = new SessionEventFlow({
      appendTranscript: (event) => {
        this.timeline.appendStreaming(event);
      },
      flushTranscript: (appSessionId, sourceSessionId) => {
        this.timeline.flushStreamingFor(appSessionId, sourceSessionId);
      },
      applySideEffects: (appSessionId, sideEffects) => {
        this.applyEventSideEffects(appSessionId, sideEffects);
      },
      resolveChildScope: (appSessionId, owner) =>
        owner.kind === 'provider-session'
          ? this.childSessions.childScopeForProvider(appSessionId, owner.id)
          : this.childSessions.childScopeForSpawn(appSessionId, owner),
      recordUsage: (appSessionId, sourceProviderSessionId, usage) => {
        if (!this.childSessions.recordUsage(appSessionId, sourceProviderSessionId, usage))
          this.context.recordUsage(appSessionId, sourceProviderSessionId, usage);
      },
    });
    this.childSessions = new ChildSessions({
      runtime: this.runtime,
      agentProcesses: this.agentProcesses,
      registry: this.registry,
      history: this.history,
      timeline: this.timeline,
      eventFlow: this.eventFlow,
      interactions: this.interactions,
      context: this.context,
      compaction: this.compaction,
      onAgentWaveSettled: (parentAppSessionId, agents) =>
        this.lifecycle.wakeForSettledAgents(
          parentAppSessionId,
          agentWakePrompt(agents),
          AGENT_WAKE_NOTICE,
        ),
      onParentClosing: (parentAppSessionId) => {
        this.childHistoryWatch.parentClosing(parentAppSessionId);
      },
      onParentAttached: (parentAppSessionId) => {
        this.childHistoryWatch.parentAttached(parentAppSessionId);
      },
      resolveDefaultSettings: (summary, initResult, role) =>
        this.resolveChildDefaultSettings(summary, initResult, role),
      isShutdownStarted,
      emit: (event) => {
        emit(event);
        if (event.type !== 'session.child') return;
        if (event.child.status === 'running') this.agentProcesses.noteActivity();
        this.adoption.persistLiveSet();
        this.runtimeRetirement.arm();
      },
      nextChildSessionId: this.nextChildSessionId,
      maxOpenSessions: MAX_OPEN_CHILD_SESSIONS,
      maxLiveRuntimes: limits.maxLiveRuntimes,
      maxQueuedRuntimes: limits.maxQueuedRuntimes,
      childRuntimeIdleMs: limits.childRuntimeIdleMs,
      now: Date.now,
    });
    this.childHistoryWatch = new ChildHistoryWatch({
      fileHistorySource: (identity, limit) => this.childSessions.fileHistorySource(identity, limit),
      whenHistoryReady: whenBootReconciled,
      isBotSession: (id) => this.isBotSession(id),
      reportError: ({ parentAppSessionId, childSessionId }, error) => {
        emit({
          type: 'session.history.error',
          appSessionId: parentAppSessionId,
          childSessionId,
          message: errMsg(error),
        });
      },
    });
    this.sessionFiles = new SessionFileServing({
      history: this.history,
      startWatcher,
      isLiveSession: (providerSessionId) => this.registry.isCurrentLiveProvider(providerSessionId),
      isShutdownStarted,
      retryPendingLaunchSettings: (providerSessionIds) => {
        this.childSessions.retryPendingLaunchSettings(providerSessionIds);
      },
      onFilesReconciled: (changes) => {
        this.childHistoryWatch.filesReconciled(changes);
      },
      onSessionFileWrite: (providerSessionId) => {
        this.childHistoryWatch.fileWritten(providerSessionId);
      },
      // Bot chats are always app-owned, so dropping them leaves the withheld counts right.
      listSummaries: (listOptions) => {
        const page = this.registry.listSummaries(listOptions);
        return { ...page, sessions: page.sessions.filter((chat) => !this.botChats.owns(chat)) };
      },
      emitList: ({ sessions, earlierSessionsByCwd, catalogComplete }) => {
        emit({
          type: 'sessions.list',
          sessions,
          earlierSessionsByCwd,
          ...(catalogComplete === true ? { catalogComplete: true } : {}),
        });
      },
    });
    this.missionControlPolicy = new MissionControlPolicy({
      registry: this.registry,
      childSessions: this.childSessions,
      resolveCatalogDefaultSettings: () => this.resolveCatalogDefaultSettings(),
      emit,
    });
    this.modelSettings = new SessionModelSettings({
      validateModelSettings: async (summary, settings) => {
        if (settings.contextWindowTokens !== undefined)
          await this.providers[summary.provider].validateModelSettings?.({
            ...settings,
            modelId: modelToRun(this.providerProbes.status(summary.provider), {
              modelId: settings.modelId ?? undefined,
            }).modelId,
          });
      },
      registry: this.registry,
      runtime: this.runtime,
      getFactoryDefaults,
      providerDefaultModelId: (provider) => this.providerProbes.status(provider)?.defaultModelId,
      knownModel: (provider, modelId) =>
        catalogModel(
          provider === DEFAULT_PROVIDER
            ? this.droidModels.known()
            : (this.providerProbes.status(provider)?.models ?? []),
          modelId,
        ),
      maxContextTokensForModel,
      isShutdownStarted,
      refreshPrimary: async (live, modelChanged) => {
        if (modelChanged && live.summary.provider === 'claude')
          this.context.invalidateWindow(live.summary.appSessionId);
        const session = live.session;
        const compactionTarget = this.primaryCompactionTarget(live);
        if (modelChanged && compactionTarget) await this.compaction.rearmPrimary(compactionTarget);
        if (!this.isCurrentPrimarySession(live) || live.session !== session) return;
        const target = this.primaryContextTarget(live);
        if (target) await this.context.refresh(target);
      },
      onPrimaryModelChanged: (summary, modelSwitch) => this.appendModelSwitch(summary, modelSwitch),
      onSettled: (appSessionId) => {
        this.runtimeRetirement.arm();
        // A settled write is one of the states that made this session refuse a
        // turn, so a scheduled delivery waiting on it can be rearmed.
        if (!this.autonomyMutationTails.has(appSessionId)) this.onSessionAvailable?.(appSessionId);
      },
      emitError,
    });
    // A spoken turn co-pilots a chat as a typed one does.
    const userPrompted = (id: string) => {
      this.sidebarSessions.reports.userMessage(id);
      this.sidebarSessions.needsYou.userMessage(id);
      options.onUserPrompt?.(id);
    };
    this.sessionVoice = new SessionVoice({
      liveSession: (appSessionId) => this.registry.getLive(appSessionId)?.session,
      appendTranscript: (event) => {
        this.timeline.append(event);
      },
      ensureRunning: async (appSessionId) =>
        (await this.lifecycle.prepareTurn(appSessionId))?.session,
      emit,
      liveChanged: () => {
        this.runtimeRetirement.arm();
      },
      userSpoke: userPrompted,
    });
    this.lifecycle = new SessionLifecycle({
      whenSessionHistoryReady: whenBootReconciled,
      onUserPrompt: userPrompted,
      refusedTurn: (requestedAppSessionId) => {
        const summary = this.registry.resolveSummary(requestedAppSessionId);
        return summary?.projectTools
          ? this.projectTools?.refusedTurn(summary.appSessionId, summary.projectTools)
          : undefined;
      },
      onTurnEnded: ({ summary }, turn, error) => {
        const reply = turn?.reportReply ?? '';
        // A failure the chat already showed in another way leaves no text on the turn.
        const failure =
          error ??
          (summary.phase === 'failed' ? (turn?.reportError ?? 'The turn failed.') : undefined);
        this.sidebarSessions.reports.turnEnded(summary, reply, failure);
        if (summary.botTools) this.botTurnEnded?.(summary.appSessionId, reply, failure);
      },
      beforeFirstTurn: options.beforeFirstTurn,
      provider: (kind) => this.providers[kind],
      providerStatus: (kind) => this.providerProbes.status(kind),
      prepareSessionLaunch: ({ appSessionId, provider, cwd }) =>
        this.prepareSessionLaunch(appSessionId, provider, cwd),
      restoreSessionLaunch: ({ appSessionId, provider, cwd }) =>
        this.restoreSessionLaunch(appSessionId, provider, cwd),
      registry: this.registry,
      ensureConnected: () => {
        if (!this.ready) this.connect();
      },
      getFactoryDefaults,
      maxContextTokensForModel,
      startLocalMcpServers: (ref, kind, cwd) => this.startLocalMcpServers(ref, kind, cwd),
      interactionsFor: (ref) => this.interactions.interactionsFor(ref),
      compaction: this.compaction,
      isShutdownStarted,
      childSessions: this.childSessions,
      agentProcesses: this.agentProcesses,
      applyPendingSettingsToSummary: (summary) =>
        this.lineage.project(this.modelSettings.project(summary)),
      recordLineage: (appSessionId, lineage) => {
        this.lineage.record(appSessionId, lineage);
      },
      applyPendingSessionSettings: (appSessionId) => this.modelSettings.applyPending(appSessionId),
      waitForSettingsMutations: async (appSessionId) => {
        do {
          await Promise.all([
            this.modelSettings.waitForMutations(appSessionId),
            this.autonomyMutationTails.get(appSessionId),
          ]);
        } while (
          this.modelSettings.hasActiveMutations(appSessionId) ||
          this.autonomyMutationTails.has(appSessionId)
        );
      },
      runPrimaryTurn: (liveSession, request) => this.runPrimaryTurn(liveSession, request),
      canvasTurns: this.canvasTurns,
      projectExports: this.projectExports,
      eventFlow: this.eventFlow,
      settleStreaming: (appSessionId, sourceSessionId) =>
        this.timeline.settleStreaming(appSessionId, sourceSessionId),
      releaseRuntimeForCapacity: (excludedAppSessionId) =>
        this.runtimeRetirement.releaseOldestForCapacity(excludedAppSessionId),
      hasPendingInteractions: (appSessionId) => this.interactions.hasPending(appSessionId),
      hasActiveSettingsChanges: (appSessionId) =>
        this.modelSettings.hasActiveMutations(appSessionId) ||
        this.autonomyMutationTails.has(appSessionId),
      onSessionAvailable: this.onSessionAvailable,
      onScheduledCapacityChanged: () => {
        this.spawnedChats.capacityChanged();
        options.onScheduledCapacityChanged?.();
      },
      context: this.context,
      forgetInteractions: (appSessionId) => {
        this.interactions.forgetSession(appSessionId);
      },
      cancelSecrets: (appSessionId) => {
        this.interactions.cancelSecrets(appSessionId);
      },
      cancelPending: this.interactions.cancelPending.bind(this.interactions),
      forgetEventFlow: (appSessionId) => {
        this.eventFlow.forgetSession(appSessionId);
      },
      openProviderTranscript: (summary) => {
        this.openProviderTranscript(summary);
      },
      forgetProviderTranscript: (appSessionId) => this.timeline.releaseTranscript(appSessionId),
      forgetMissionControl: (appSessionId) => {
        this.missionControlPolicy.forget(appSessionId);
      },
      forgetPendingSettings: (appSessionId) => {
        this.modelSettings.forget(appSessionId);
      },
      // A browser closed with its chat's runtime goes from the app too, with
      // its marks, while its pane stays for a new page. One closed by a
      // shutdown is kept for the next sidecar to take up.
      closeBrowserSession: async (appSessionId) => {
        await this.browsers.close(appSessionId);
        await this.computerUse?.closeChat(appSessionId);
        if (!this.shutdownStarted && !this.browsers.hasSession(appSessionId))
          emit({ type: 'browser.closed', appSessionId, keepPane: true });
      },
      stopVoiceSession: (appSessionId) => this.sessionVoice.closeSession(appSessionId),
      emit,
      emitError,
      appendProgress: (appSessionId, text) => {
        this.timeline.appendProgress(appSessionId, text);
      },
      appendError: (appSessionId, message, details) => {
        this.timeline.appendError(appSessionId, message, details);
      },
      appendSteer: (appSessionId, text, steerId) =>
        this.timeline.announcePrompt(appSessionId, text, true, steerId),
      catalogUpdated: (liveSession, items) => {
        if (
          this.registry.getLive(liveSession.summary.appSessionId) !== liveSession ||
          this.botChats.owns(liveSession.summary)
        )
          return;
        emit({
          type: 'catalog.updated',
          catalog: 'skills',
          items,
          providerSessionId: liveSession.session.providerSessionId,
        });
      },
      emitSessionList: async (closedProviderSessionId) => {
        await this.sessionFiles.finalizeClosedProvider(closedProviderSessionId);
      },
    });
    this.runtimeRetirement = new SessionRuntimeRetirement({
      liveSessions: () => this.registry.liveSessionsSnapshot(),
      onScreenAppSessionIds: () => this.context.onScreenSessions(),
      isWindowHidden: () => this.context.backgroundTier() !== 'interactive',
      hasUnsettledChildren: (id) => this.childSessions.hasUnsettledChildren(id),
      hasOpenBrowser: (id) => this.browsers.hasSession(id),
      hasPendingSettings: (id) =>
        this.modelSettings.hasPending(id) || this.autonomyMutationTails.has(id),
      hasAgentProcesses: (id) => this.agentProcesses.hasProcesses(id),
      hasOwnedProcesses: (id) => this.agentProcesses.hasOwnedProcesses(id).catch(() => true),
      hasLiveVoice: (id) => this.sessionVoice.isLive(id),
      retire: (id) => this.lifecycle.close(id, 'preserve-pending', { abortIfOwnedProcesses: true }),
      emitError: (appSessionId, message) => {
        emitError({ appSessionId, message });
      },
      idleMs: limits.sessionRuntimeIdleMs,
      now: Date.now,
    });
    // Focus warm-up and crash adoption never reopen a Bot chat: only the Bot does.
    const canOpenInBackground = (summary: SessionSummary): boolean =>
      !this.botChats.owns(summary) &&
      canOpenSessionInBackground(summary, this.registry, this.lineage);
    this.runtimeWarmUp = new SessionRuntimeWarmUp({
      ready: whenBootReconciled,
      waitForPendingClose: (id) => this.lifecycle.waitForPendingClose(id),
      isResumable: (id) => {
        const summary = this.registry.getCanonicalSummary(id);
        return summary !== undefined && canOpenInBackground(summary);
      },
      isLive: (id) => this.registry.getLive(id) !== undefined,
      resume: (id) => this.lifecycle.resume(id),
    });
    this.adoption = new SessionAdoption({
      journal: new LiveRuntimeJournal(liveRuntimeJournalPath(droidexUserDataDir())),
      historyReady: whenBootReconciled,
      isShutdownStarted,
      registry: this.registry,
      canOpenInBackground,
      mayContinue: async (summary) =>
        !summary.projectTools ||
        (await this.projectTools?.mayContinue(summary.appSessionId, summary.projectTools)) !==
          false,
      lifecycle: {
        resume: (id) => this.lifecycle.resume(id, true),
        continueTurn: (id, prompt) => {
          this.continuedTurns.set(id, this.lifecycle.continueTurn(id, prompt));
        },
      },
      liveChildren: () =>
        this.childSessions.liveChildSummaries().map((child) => ({
          parentAppSessionId: child.parentAppSessionId,
          childSessionId: child.childSessionId,
          status: child.status,
        })),
      recordedProcesses: () => this.agentProcesses.snapshotPids(),
      reapProcesses: (entries) => this.agentProcesses.killRecorded(entries),
      persistSummaries: async (summaries) => {
        this.history.syncSummaries(summaries);
        await this.history.flush?.();
        if (this.shutdownStarted) return;
        for (const session of summaries) {
          if (!this.registry.getLive(session.appSessionId))
            emit({ type: 'session.updated', session });
        }
      },
      appendStatus: (appSessionId, text) => {
        this.timeline.appendStatus(appSessionId, text);
      },
      sessionRuntimeIdleMs: limits.sessionRuntimeIdleMs,
      now: Date.now,
    });
    this.forks = new SessionForks({
      provider: (kind) => this.providers[kind],
      registry: this.registry,
      lineage: this.lineage,
      indexSessionFiles: (change) => this.sessionFiles.indexNow(change),
      readTranscript: (appSessionId) =>
        this.timeline.readTranscript(appSessionId) ?? readProviderTranscript(appSessionId),
      updateModel: (appSessionId, settings) =>
        this.modelSettings.update(appSessionId, 'primary', settings),
      admitForkOpen: (cwd) => this.lifecycle.admitForkOpen(cwd),
      beginForkOpen: (appSessionId) => {
        this.lifecycle.beginForkOpen(appSessionId);
      },
      endForkOpen: (appSessionId) => {
        this.lifecycle.endForkOpen(appSessionId);
      },
      isCloseRequested: (appSessionId) => this.lifecycle.isCloseRequested(appSessionId),
      isShutdownStarted,
      create: (command, branch) => this.lifecycle.create(command, branch),
      send: (appSessionId, text) => this.lifecycle.send(appSessionId, text),
      emit,
      emitError,
    });
    this.sessionBrowser = new SessionBrowser({
      browsers: this.browsers,
      emit,
      framePrompt: (appSessionId, text, responseFormat) =>
        this.sessionPrompt(appSessionId, text, responseFormat),
      sendPrompt: async (appSessionId, prompt, mentions, canvasContext) => {
        // Checked again once stored chats are known, as the send itself waits for them.
        await this.sessionFiles.whenBootReconciled();
        if (this.isBotSession(appSessionId)) throw new Error(MANAGED_BY_BOT);
        await this.lifecycle.send(appSessionId, prompt, mentions, undefined, canvasContext, {
          isCurrent: this.stillOrdinary(appSessionId),
        });
      },
      waitForPendingClose: (appSessionId) => this.lifecycle.waitForPendingClose(appSessionId),
      requestBrowser: (request) => {
        if (!options.requestBrowser)
          return Promise.reject(
            new Error('The browser is only available in the DROIDEX desktop app.'),
          );
        const cursor = this.computerUse?.cursorLook(request.appSessionId);
        return options.requestBrowser({ ...request, cursor });
      },
    });
    const noSecrets = () => Promise.reject(new Error('Secrets need the DROIDEX desktop app.'));
    this.secretTools = {
      channel: options.secretsChannel ?? { request: noSecrets, waitForDecision: noSecrets },
      interactions: this.interactions,
      projectFolder: (appSessionId) => this.projectFolder(appSessionId),
      emit,
    };
    if (options.agentDesktop)
      this.computerUse = new ComputerUse(options.agentDesktop, {
        interactionsFor: (id) => this.interactions.interactionsFor({ id }),
        agentName: (id) => this.cursorName(id),
        changed: () => {
          this.emitComputerUseApps().catch((error: unknown) => {
            console.error('Could not list the apps for computer use:', error);
          });
        },
      });
    this.commandHandlers = this.buildCommandHandlers();
  }

  setChildHistoryWatch(
    owner: object,
    command: Extract<ClientCommand, { type: 'child.watchHistory' }>,
  ): void {
    if (this.shutdownStarted) return;
    const parent = command.target?.parentAppSessionId;
    this.childHistoryWatch.set(
      owner,
      parent && this.isBotSession(parent) ? { ...command, target: null } : command,
    );
  }

  /**
   * Resolves once session history knows every stored conversation. Call it
   * after sessionFiles.start(), since it starts that work itself otherwise.
   */
  async whenSessionHistoryReady(): Promise<void> {
    await this.sessionFiles.whenBootReconciled();
    await this.adoption.adopt();
  }

  /** Resolves once every stored conversation is known, without waiting for boot adoption. */
  whenSessionsKnown(): Promise<void> {
    return this.sessionFiles.whenBootReconciled();
  }

  /** The turns the last run cut off that carry on, by chat, once boot adoption has settled. */
  async turnsContinuedAtStart(): Promise<ReadonlyMap<string, Promise<void>>> {
    await this.adoption.adopt();
    return this.continuedTurns;
  }

  /** Delivers the chat reports the last run left undelivered, once every chat is known. */
  async resumeReports(): Promise<void> {
    await this.whenSessionsKnown();
    if (!this.shutdownStarted) this.sidebarSessions.reports.start();
  }

  appSessionIds(): string[] {
    return this.history.appSessionIds();
  }

  sessionSummary(appSessionId: string): SessionSummary | undefined {
    return this.registry.resolveSummary(appSessionId);
  }

  connect(apiKey?: string): void {
    const factoryApiKey = this.runtime.factoryApiKey();
    this.runtime.connect(apiKey);
    if (this.runtime.factoryApiKey() !== factoryApiKey) this.accountUsage.factoryKeyChanged();
    this.ready = true;
    void this.adoption.adopt().catch((error: unknown) => {
      this.emit({
        type: 'error',
        message: `Could not restore the sessions that were running: ${errMsg(error)}`,
        recoverable: true,
      });
    });
    this.emit({ type: 'connection', status: 'connected' });
    this.emit({ type: 'runtime.updated', status: this.runtime.status() });
    void this.emitProviderStatus();
    this.providerProbes.scheduleStartup(STARTUP_BACKGROUND_WORK_DELAY_MS);
    this.startupCatalogDeferral.schedule(STARTUP_BACKGROUND_WORK_DELAY_MS);
    const recovery = this.history.persistenceRecovery?.();
    if (recovery?.unavailableReason !== undefined) {
      this.emit(
        serverEventForHistoryStatus({ state: 'unavailable', message: recovery.unavailableReason }),
      );
    }
    if (recovery?.searchUnavailableReason !== undefined) {
      this.emit(
        serverEventForHistoryStatus({
          state: 'search_unavailable',
          message: recovery.searchUnavailableReason,
        }),
      );
    }
    if (recovery?.hadUnflushedWork) {
      this.emit({
        type: 'error',
        code: 'history.unflushed_work',
        message:
          recovery.message ??
          'The previous agent runtime exited with unflushed history. Restored sessions use the last durable snapshot.',
        recoverable: true,
      });
    }
  }

  // What quitting now would cut off: turns and compactions in progress, closed
  // chats being compacted, and children still at work.
  workingSessionCount(): number {
    const sessions = this.registry
      .liveSessionsSnapshot()
      .filter(
        (live) =>
          live.turn.streaming ||
          live.summary.streaming === true ||
          live.compacting === true ||
          live.autoCompacting,
      ).length;
    return (
      sessions + this.compaction.historicalCompactionCount() + this.childSessions.counts().working
    );
  }

  /** Chats a report is about to wake. They keep a windowless sidecar running, but a quit need not ask: the reports survive it. */
  reportWakesDue(): number {
    return this.sidebarSessions.reports.wakesDue();
  }

  async runtimeSnapshot(): Promise<BridgeRuntimeSnapshot> {
    let persistence = this.history.persistenceRecovery?.() ?? {
      durable: true,
      hadUnflushedWork: false,
    };
    // Adoption needs canonical history; its failure must not hide storage health.
    if (persistence.unavailableReason === undefined) {
      await this.adoption.adopt();
      persistence = this.history.persistenceRecovery?.() ?? persistence;
    }
    const ordinary = (id: string) => !this.isBotSession(id);
    return buildRuntimeSnapshot({
      runtime: this.runtime.status(),
      sessions: this.registry
        .liveSessionsSnapshot()
        .filter((live) => !this.botChats.owns(live.summary))
        .map((live) => ({ ...live.summary })),
      children: this.childSessions
        .liveChildSummaries()
        .filter((child) => ordinary(child.parentAppSessionId)),
      processes: Object.fromEntries(
        Object.entries(this.agentProcesses.snapshot()).filter(([id]) => ordinary(id)),
      ),
      persistence,
      interrupted: [...this.adoption.records()].filter((record) => ordinary(record.appSessionId)),
      ...this.interactions.waiting(ordinary),
    });
  }

  resourceCounts(): HotPathResourceCounts {
    const children = this.childSessions.counts();
    const pollers = this.context.pollerCounts();
    return {
      livePrimarySessions: this.registry.liveCount,
      childAgentsTotal: children.total,
      childAgentsActive: children.active,
      childAgentsLive: children.live,
      childAgentsQueued: children.queued,
      contextPollers: pollers.total,
      contextPollersActive: pollers.active,
      autoCompactionWatchdogs: this.compaction.watchdogCount(),
      sessionFileWatchers: this.sessionFiles.watcherCount(),
    };
  }

  private async releaseWorktreeRuntimes(
    fromCwd: string,
    requireActive: () => void,
  ): Promise<boolean> {
    if (this.botChats.worksIn(fromCwd)) return false;
    const root = canonicalPath(fromCwd);
    for (const live of this.registry.liveSessionsSnapshot()) {
      if (!live.summary.cwd || !pathWithin(root, canonicalPath(live.summary.cwd))) continue;
      requireActive();
      const released = await this.runtimeRetirement.releaseIfRetirable(
        live.summary.appSessionId,
        requireActive,
      );
      requireActive();
      if (!released) return false;
    }
    // Processes can work in a different checkout from the chat that owns them.
    const inUse = await this.processUsesWorktree(fromCwd);
    requireActive();
    return !inUse && !this.botChats.worksIn(fromCwd);
  }

  private async processUsesWorktree(cwd: string): Promise<boolean> {
    try {
      return await this.agentProcesses.usesWorktree(cwd);
    } catch {
      // Ownership changed underneath discovery or OS evidence is unavailable:
      // unknown means in use, so cleanup skips instead of becoming a failure.
      return true;
    }
  }

  private async removeWorktree(
    root: string,
    cwd: string,
    commit: () => void,
    requireActive: () => void,
  ) {
    // Historical cwds are captured before deletion, so startup cleanup must
    // not race the first session-file reconcile.
    await this.sessionFiles.whenBootReconciled();
    requireActive();
    // Releasing only retirable warm runtimes preserves active work while
    // still letting cleanup reclaim the resource the user asked to remove.
    if (!(await this.releaseWorktreeRuntimes(cwd, requireActive)))
      return { ok: false, reason: 'unsafe' } as const;
    const reanchor = this.registry.prepareCwdReanchor(cwd, root);
    const op = randomUUID();
    const recordIntent = () => {
      writeRemovalIntent(this.removalIntentsBaseDir, {
        op,
        target: cwd,
        root,
        startedAt: Date.now(),
      });
    };
    const removal = await removeTemporaryWorktree(
      root,
      cwd,
      () => {
        // Durable before admission commits: no crash after this point can
        // lose the evidence that Git may still be deleting this checkout.
        recordIntent();
        commit();
      },
      async () => !(await this.processUsesWorktree(cwd)),
    );
    const targetGone = !existsSync(cwd);
    // Git can delete the whole tree and still fail administrative cleanup;
    // once the target is gone the deletion is confirmed whatever the exit
    // status was, so the outcome normalizes around the evidence rather
    // than reporting a successful deletion as a failure.
    const settled = targetGone ? { ...removal, ok: true } : removal;
    if (targetGone) {
      // Another operation can delete the target before this one commits its
      // admission; operation-keyed writes are idempotent so rewriting here
      // guarantees recovery intent exists if reanchoring fails.
      recordIntent();
    }
    if (!settled.ok) {
      // This generation reaped its own Git whatever the outcome, so this
      // operation's intent never represents orphan risk anymore.
      clearRemovalIntent(this.removalIntentsBaseDir, op);
      return removal;
    }
    try {
      await reanchor();
      relocateClaudeTranscripts(this.registry.summariesWithin(root), cwd, root);
    } catch {
      // The op intent is deliberately retained: startup reconciliation
      // finishes moving orphaned chats once the target is confirmed gone.
      return { ...settled, reanchored: false };
    }
    // Retirement waits for durable reanchoring and transcript relocation so
    // a crash cannot lose the chats' new home and the record to recover it.
    clearRemovalIntent(this.removalIntentsBaseDir, op);
    // A gone target resolves every intent and fence for it, whatever
    // generation they came from; a remaining one keeps inherited fencing.
    if (targetGone) {
      clearRemovalIntentsForTarget(this.removalIntentsBaseDir, cwd);
      this.lifecycle.clearOrphanedRemovalTarget(cwd);
    }
    return { ...settled, reanchored: true };
  }

  /**
   * Throws when a command from a window or ordinary tool names a Bot chat: the
   * Bot reaches its chats itself. Synchronous for a known chat, so the
   * command's own effect starts in the same tick.
   */
  refuseBotTarget(cmd: ClientCommand): Promise<void> | undefined {
    const target = commandTarget(cmd);
    if (target === undefined) return;
    const refuse = () => {
      if (this.isBotSession(target)) throw new Error(botRefusal(cmd));
    };
    // A chat restored only from its transcript is known once boot reconciles.
    // A browser can open beside a chat not created yet, so it does not wait.
    if (this.sessionSummary(target) || cmd.type.startsWith('browser.')) refuse();
    else return this.sessionFiles.whenBootReconciled().then(refuse);
  }

  /** What a chat's agent is called beside its cursor. */
  private cursorName(appSessionId: string): string {
    const chat = this.sessionSummary(appSessionId);
    if (!chat) return 'Agent';
    const live = this.registry.liveSessionsSnapshot().map(({ summary }) => summary);
    return agentName(chat, live, harnessNames[chat.provider]);
  }

  async computerUsePicture({
    appSessionId,
    app,
  }: Extract<ClientCommand, { type: 'computerUse.picture' }>): Promise<ComputerUsePictureEvent> {
    return {
      type: 'computerUse.picture',
      appSessionId,
      app,
      agent: this.cursorName(appSessionId),
      ...((await this.computerUse?.picture(appSessionId, app)) ?? { picture: null }),
    };
  }

  /** Starts a chat. DROIDEX's own, such as an automation's, come straight here: nobody typed their prompt. */
  async startChat(command: SessionCreateCommand): Promise<void> {
    if (this.shutdownStarted) throw new Error('Session manager is shutting down.');
    await this.lifecycle.create({
      ...command,
      goal: this.sessionPrompt('', command.goal, command.responseFormat),
    });
  }

  async handle(cmd: ClientCommand): Promise<void> {
    if (this.shutdownStarted) throw new Error('Session manager is shutting down.');
    if (!Object.hasOwn(this.commandHandlers, cmd.type)) {
      this.handleUnknownCommand(cmd);
      return;
    }
    const refusing = this.refuseBotTarget(cmd);
    if (refusing) await refusing;
    const fn = this.commandHandlers[cmd.type as HandledCommand['type']] as (
      command: ClientCommand,
    ) => unknown;
    await fn(cmd);
  }

  private buildCommandHandlers(): CommandHandlers {
    const harness = (cmd: Parameters<HarnessCliInstaller['handle']>[0]) =>
      this.harnessClis.handle(cmd);
    const proxy = (cmd: Parameters<DroidProxyController['handle']>[0]) =>
      this.droidProxy.handle(cmd);
    const mcp = async (cmd: Parameters<McpSettings['handle']>[0]) => {
      if (!this.ready) this.connect();
      await this.mcpSettings.handle(cmd);
    };
    const interaction = (cmd: Parameters<SessionInteractions['handle']>[0]) =>
      this.interactions.handle(cmd);
    const browser = (cmd: Parameters<SessionBrowser['handle']>[0]) =>
      this.sessionBrowser.handle(cmd);
    return {
      'harness.cli.check': harness,
      'harness.cli.install': harness,
      'harness.cli.update': harness,
      'droidproxy.status': proxy,
      'droidproxy.launch': proxy,
      'droidproxy.login': proxy,
      'droidproxy.login.cancel': proxy,
      'droidproxy.account.setEnabled': proxy,
      'droidproxy.install': proxy,
      'droidproxy.install.cancel': proxy,
      'droidproxy.factoryModels.apply': proxy,
      'mcp.list': mcp,
      'mcp.add': mcp,
      'mcp.remove': mcp,
      'mcp.toggle': mcp,
      'mcp.authenticate': mcp,
      'approval.respond': interaction,
      'question.respond': interaction,
      'voice.voices': (cmd) => this.sessionVoice.handle(cmd),
      'voice.start': async (cmd) => {
        await this.sessionVoice.handle(cmd);
        this.runtimeRetirement.arm();
      },
      'voice.stop': async (cmd) => {
        // Stopping clears the live flag before Codex acknowledges the request.
        // Recheck retirement now so a missing acknowledgement cannot pin it.
        const stoppingVoice = this.sessionVoice.handle(cmd);
        this.runtimeRetirement.arm();
        await stoppingVoice;
      },
      'browser.open': browser,
      'browser.restore': async (cmd) => {
        await this.sessionFiles.whenBootReconciled();
        const browsers = cmd.browsers.filter((entry) => !this.isBotSession(entry.appSessionId));
        await browser({ ...cmd, browsers });
      },
      'browser.reload': browser,
      'browser.resizeViewport': browser,
      'browser.design.addReference': browser,
      'browser.design.removeReferences': browser,
      'browser.design.sendPrompt': browser,
      'browser.close': async (cmd) => {
        await this.sessionBrowser.close(cmd);
        // Closing the last resource a session was holding can make it retirable.
        this.runtimeRetirement.arm();
      },
      'session.create': (cmd) =>
        this.startChat({
          ...cmd,
          onUserDelivery: (appSessionId) => {
            this.followAppPermissions(appSessionId, cmd.goal);
          },
        }),
      'session.send': (cmd) =>
        this.lifecycle.send(
          cmd.appSessionId,
          this.sessionPrompt(cmd.appSessionId, cmd.text, cmd.responseFormat),
          cmd.mentions,
          cmd.steerId,
          cmd.canvasContext,
          {
            onUserDelivery: (appSessionId) => {
              this.projectTools?.heardUser(appSessionId, cmd.text);
              this.followAppPermissions(appSessionId, cmd.text);
            },
            isCurrent: this.stillOrdinary(cmd.appSessionId),
          },
        ),
      'session.repairApp': (cmd) =>
        this.lifecycle.send(
          cmd.appSessionId,
          formatAppRepairPrompt(cmd.error, cmd.source),
          undefined,
          undefined,
          undefined,
          { isCurrent: this.stillOrdinary(cmd.appSessionId) },
        ),
      'session.sendNow': (cmd) => this.lifecycle.sendNow(cmd.appSessionId, cmd.steerId),
      'session.withdrawSteer': async (cmd) => {
        const prompt = await this.lifecycle.withdrawSteer(cmd.appSessionId, cmd.steerId);
        this.emit({
          type: 'session.steerWithdrawn',
          appSessionId: cmd.appSessionId,
          steerId: cmd.steerId,
          requestId: cmd.requestId,
          withdrawn: prompt !== undefined,
          ...(prompt ? { text: prompt.text } : {}),
          ...(prompt?.mentions ? { mentions: prompt.mentions } : {}),
        });
      },
      'session.interrupt': async (cmd) => {
        this.spawnedChats.userStopped(cmd.appSessionId);
        await Promise.all([
          this.chatLaunches.onWorkerStop?.(cmd.appSessionId),
          this.lifecycle.interrupt(cmd.appSessionId),
        ]);
      },
      'session.resume': (cmd) =>
        this.lifecycle.resume(cmd.appSessionId, false, this.stillOrdinary(cmd.appSessionId)),
      'session.close': async (cmd) => {
        this.prWatch?.remove(cmd.appSessionId);
        await this.retireSession(cmd.appSessionId);
      },
      'session.processes.stop': async (cmd) => {
        await this.agentProcesses.stop(cmd.appSessionId, cmd.pid, cmd.managedId);
        // Stopping the last process a session was holding can make it retirable.
        this.runtimeRetirement.arm();
      },
      'session.updateSettings': async (cmd) => {
        assertProviderUnchanged(cmd);
        // Permission decisions cannot wait for a model change to finish the turn.
        await Promise.all([
          this.updatePrimaryModel(cmd),
          cmd.autonomy !== undefined
            ? this.setAutonomy(cmd.appSessionId, cmd.autonomy, cmd.requestId)
            : undefined,
        ]);
        if (cmd.interactionMode !== undefined) {
          await this.setInteractionMode(cmd.appSessionId, cmd.interactionMode);
        }
      },
      'session.compact': (cmd) => this.compactSession(cmd.appSessionId, cmd.customInstructions),
      'session.fork': (cmd) => this.forks.fork(cmd),
      'session.rename': (cmd) => this.renameSession(cmd.appSessionId, cmd.title),
      'session.exportMarkdown': (cmd) => this.historyQueries.exportMarkdown(cmd),
      'settings.defaults': () => {
        this.emit({
          type: 'settings.defaults',
          defaults: startupFactoryDefaults(readFactoryDefaults(), this.droidModels.known()),
        });
      },
      'settings.agent.update': (cmd) => {
        assertProviderUnchanged(cmd);
        return this.modelSettings.updateAgent(cmd);
      },
      'settings.compaction.update': (cmd) =>
        this.compaction.updateLimits(cmd, this.compactionRetuneTargets()),
      'child.open': (cmd) => this.childSessions.open(cmd),
      'child.send': (cmd) =>
        this.childSessions.send(
          cmd,
          this.sessionPrompt(cmd.parentAppSessionId, cmd.text, cmd.responseFormat),
        ),
      'child.interrupt': (cmd) => this.childSessions.interrupt(cmd),
      'child.loadHistory': async (cmd) => {
        await this.sessionFiles.whenBootReconciled();
        await this.childSessions.loadHistory(cmd);
      },
      'child.updateSettings': (cmd) => this.childSessions.updateSettings(cmd),
      'sessions.worktreeRemoval.remove': async (cmd) => {
        if (!isAbsolute(cmd.fromCwd) || !isAbsolute(cmd.repositoryRoot))
          throw new Error('Worktree cleanup requires absolute checkout and repository paths.');
        const result = await this.worktreeCleanup.remove(
          cmd.requestId,
          resolve(cmd.fromCwd),
          resolve(cmd.repositoryRoot),
          cmd.budgetMs,
        );
        this.emit({ type: 'sessions.worktreeRemoved', requestId: cmd.requestId, result });
      },
      'sessions.worktreeRemoval.cancel': (cmd) => {
        this.worktreeCleanup.cancel(cmd.requestId);
      },
      'sessions.reanchorCwd': (cmd) => this.handleReanchorCwd(cmd),
      'pr_watch.set': async (cmd) => {
        try {
          await this.prWatch?.set(cmd);
        } catch (error) {
          this.emitError({
            code: 'pr_watch.set_failed',
            message: `Could not change the PR watch. ${errMsg(error)}`,
            recoverable: true,
          });
        }
      },
      'pr_watch.check': () => this.prWatch?.check(),
      'sessions.list': async (cmd) => {
        if (cmd.workspaceCwds) this.chatOrganization.rememberWorkspaces(cmd.workspaceCwds);
        await this.sessionFiles.list(cmd);
        this.emit({ type: 'sessions.processes', processes: this.agentProcesses.snapshot() });
      },
      'history.list': async () => {
        await this.sessionFiles.whenBootReconciled();
        this.timeline.list();
      },
      'session.loadHistory': async (cmd) => {
        await this.sessionFiles.whenBootReconciled();
        await this.timeline.load(cmd.appSessionId, cmd.cursor, cmd.limit, cmd.turnRange);
      },
      'sessions.search': (cmd) => this.historyQueries.search(cmd),
      'sessions.listNative': (cmd) => this.historyQueries.listNative(cmd),
      'sessions.importNative': (cmd) => this.historyQueries.importNative(cmd),
      'history.indexingIdle': (cmd) => this.history.setIndexingIdle(cmd.isIdle),
      'app.backgroundWork': (cmd) => {
        this.handleBackgroundWork(cmd);
      },
      connect: (cmd) => {
        this.connect(cmd.apiKey);
      },
      'runtime.status': () => {
        this.emit({ type: 'runtime.updated', status: this.runtime.status() });
      },
      'env.detect': () => this.emitEnvironment(),
      'cli.install': (cmd) => this.runCliAction('install', buildInstallCommand(cmd.channel)),
      'cli.update': (cmd) => this.runCliUpdate(cmd.channel),
      'catalog.models': async (cmd) => {
        if (!this.modelRefresh || this.droidModels.hasSessionCatalog()) {
          this.emit({
            type: 'catalog.updated',
            catalog: 'models',
            items: this.droidModels.known(),
          });
        }
        await this.emitProviderStatus();
        this.requestModelCatalogRefresh(cmd.passive === true);
      },
      'provider.refresh': async () => {
        await this.emitProviderStatus();
        await this.providerProbes.refresh();
      },
      'usage.refresh': (cmd) => this.accountUsage.refresh(cmd.provider, cmd),
      'catalog.skills': (cmd) => this.emitSkillCatalog(cmd.providerSessionId),
      'chats.organize': (cmd) => {
        this.chatOrganization.handle(cmd);
      },
      'chats.import': async (cmd) => {
        await this.sessionFiles.whenBootReconciled();
        const chats = Object.entries(cmd.chats).filter(([id]) => !this.isBotSession(id));
        this.chatOrganization.handle({ ...cmd, chats: Object.fromEntries(chats) });
      },
      'needsYou.settle': async (cmd) => {
        await this.sessionFiles.whenBootReconciled();
        await this.sidebarSessions.needsYou.settle(cmd.itemId, cmd);
      },
      'computerUse.list': () => this.emitComputerUseApps(),
      'computerUse.setLevel': (cmd) => this.computerUse?.setLevel(cmd.app),
      'computerUse.setOthers': (cmd) => this.computerUse?.setOthers(cmd.level),
      'computerUse.setCursor': (cmd) => this.computerUse?.setCursor(cmd.cursor),
      'computerUse.dismiss': (cmd) => this.computerUse?.dismiss(cmd.bundleId),
    };
  }

  private async handleReanchorCwd(
    cmd: Extract<ClientCommand, { type: 'sessions.reanchorCwd' }>,
  ): Promise<void> {
    try {
      // Which chats here are the Bot's is known once boot reconciles.
      await this.sessionFiles.whenBootReconciled();
      const fromCwd = resolve(cmd.fromCwd);
      let cancelled = false;
      const reservation = this.lifecycle.reserveWorktreeRemoval(fromCwd, () => {
        cancelled = true;
        reservation?.release();
      });
      if (!reservation) throw new Error('A session is opening in this worktree. Try again.');
      const requireActive = () => {
        if (cancelled || this.shutdownStarted)
          throw new Error('A session opened during cleanup. Try again.');
        if (this.botChats.worksIn(fromCwd)) throw new Error(MANAGED_BY_BOT);
      };
      let sessions: SessionSummary[];
      try {
        if (!(await this.releaseWorktreeRuntimes(fromCwd, requireActive)))
          throw new Error('A live session is still using this worktree.');
        requireActive();
        sessions = await this.registry.prepareCwdReanchor(cmd.fromCwd, cmd.toCwd)(requireActive);
      } finally {
        reservation.release();
      }
      this.emit({
        type: 'sessions.cwdReanchored',
        requestId: cmd.requestId,
        ok: true,
        count: sessions.length,
      });
    } catch (error) {
      this.emit({
        type: 'sessions.cwdReanchored',
        requestId: cmd.requestId,
        ok: false,
        count: 0,
        message: errMsg(error),
      });
    }
  }

  private handleBackgroundWork(cmd: Extract<ClientCommand, { type: 'app.backgroundWork' }>): void {
    const previouslyFocused = this.context.focusedSession();
    const previouslyOnScreen = this.context.onScreenSessions();
    const previouslyInteractive = this.context.backgroundTier() === 'interactive';
    this.context.setBackgroundWork(cmd.tier, cmd.focusedAppSessionId, cmd.visibleAppSessionIds);
    this.runtimeRetirement.noteOnScreen(previouslyOnScreen);
    if (cmd.tier === 'interactive' && !previouslyInteractive) this.prWatch?.resume();
    if (cmd.tier !== 'interactive') {
      this.runtimeWarmUp.selected(null);
    } else if (cmd.focusedAppSessionId !== previouslyFocused || !previouslyInteractive) {
      this.runtimeWarmUp.selected(cmd.focusedAppSessionId);
    }
  }

  private handleUnknownCommand(cmd: unknown): void {
    // The bridge does not reject unknown command types, so reply explicitly to newer renderers.
    const unknown = isRecord(cmd) ? cmd : {};
    const commandType = typeof unknown.type === 'string' ? unknown.type : 'unknown';
    // Echo the command's requestId so a waiter rejects only for its own
    // unsupported command, not a foreign one failing concurrently.
    const requestId = typeof unknown.requestId === 'string' ? unknown.requestId : undefined;
    this.emit({
      type: 'error',
      code: 'bridge.unsupported_command',
      ...(requestId !== undefined ? { requestId } : {}),
      message: `This DROIDEX build does not support the "${commandType}" command. Restart the app to pick up the current sidecar.`,
    });
  }

  private async emitComputerUseApps(): Promise<void> {
    if (this.computerUse) this.emit(await this.computerUse.apps());
  }

  /** A new window starts from the chats' current organization and Needs You. */
  windowConnected(): void {
    this.emitStored(() => this.chatOrganization.event());
    this.emitStored(() => ({
      type: 'needsYou.items',
      items: this.sidebarSessions.needsYou.items(),
    }));
  }

  /** Publishes stored organization or Needs You once boot knows every chat the Bot owns. */
  private emitStored(event: () => ServerEvent): void {
    void this.sessionFiles
      .whenBootReconciled()
      .catch(() => undefined)
      .then(() => {
        if (!this.shutdownStarted) this.emit(event());
      });
  }

  async automationSessionContext(appSessionId: string): Promise<{
    cwd: string | null;
    modelId: string | null;
    reasoningEffort: ReasoningEffort | null;
    autonomy: Autonomy;
  } | null> {
    const summary =
      this.registry.getLive(appSessionId)?.summary ?? this.registry.resolveSummary(appSessionId);
    if (!summary) return null;
    const [defaults, models] = await Promise.all([this.getFactoryDefaults(), this.getModels()]);
    const mode = defaultsModeForSummary(summary);
    const modelId = summary.modelId ?? modelDefaultForMode(mode, defaults) ?? null;
    const defaultReasoning =
      mode === 'spec' ? defaults.specReasoningEffort : defaults.reasoningEffort;
    return {
      cwd: summary.cwd.trim() || null,
      modelId,
      reasoningEffort:
        summary.reasoningEffort ??
        validReasoning(modelId ?? undefined, defaultReasoning, models) ??
        null,
      autonomy: summary.autonomy,
    };
  }

  /** The chat's project folder, or null for a chat started outside a project. */
  projectFolder(appSessionId: string): string | null {
    const summary = this.registry.resolveSummary(appSessionId);
    if (!summary || summary.workspaceKind === 'none' || summary.cwd.trim() === '') return null;
    return summary.cwd;
  }

  /** Admits an export into the chat's project folder while the chat is open; null otherwise. */
  admitProjectExport(appSessionId: string): ProjectExportAdmission | null {
    if (this.shutdownStarted) return null;
    // A closed chat keeps its summary, and its exports were already ended.
    const liveSession = this.registry.getLive(appSessionId);
    if (!liveSession || liveSession.turn.closeMode === 'discard-pending') return null;
    if (this.isBotSession(appSessionId)) return null;
    const folder = this.projectFolder(appSessionId);
    return folder === null ? null : this.projectExports.admit(appSessionId, folder);
  }

  async retireSession(appSessionId: string): Promise<void> {
    this.spawnedChats.userStopped(appSessionId);
    this.childHistoryWatch.clearParent(appSessionId);
    await Promise.all([
      this.chatLaunches.onWorkerStop?.(appSessionId),
      this.lifecycle.close(appSessionId),
    ]);
  }

  interruptProjectTurn(appSessionId: string): Promise<void> {
    return this.lifecycle.interrupt(appSessionId);
  }

  get projectInteractions(): OwnerInteractions {
    return this.interactions;
  }

  /** Saves what the user's own message says about using an app from now on, and shows it in the chat. */
  private followAppPermissions(appSessionId: string, message: string): void {
    const follow = async () => {
      const changes = await this.computerUse?.heardUser(message).catch((error: unknown) => {
        console.error('Could not save what the user said about using an app:', error);
        return ['Could not save that. You can change it in Settings > Computer use.'];
      });
      for (const change of changes ?? [])
        await this.appendStoredStatus(appSessionId, change, { newSetting: true });
    };
    follow().catch((error: unknown) => {
      console.error('Could not show what changed about using an app:', error);
    });
  }

  /** A row the chat's stored conversation keeps, open or closed, such as a Project answer. */
  async appendStoredStatus(
    appSessionId: string,
    text: string,
    mark: Pick<TranscriptEvent, 'newSetting'> = {},
  ): Promise<void> {
    const summary = this.registry.resolveSummary(appSessionId);
    if (!summary) return;
    const event: TranscriptEvent = {
      id: randomUUID(),
      appSessionId,
      sourceSessionId: appSessionId,
      role: 'primary',
      ts: Date.now(),
      kind: 'status',
      text,
      ...mark,
    };
    // Droid's own session file takes no app rows; its notices file keeps them.
    if (summary.provider === DEFAULT_PROVIDER) {
      appendSessionNotice(summary.providerSessionId ?? appSessionId, event);
      this.timeline.append(event);
      return;
    }
    // A closing chat has already let its writer go while it still reads as live.
    const opened = !this.timeline.hasTranscript(appSessionId);
    if (opened) this.openProviderTranscript(summary);
    try {
      this.timeline.append(event);
    } finally {
      if (opened) await this.timeline.releaseTranscript(appSessionId);
    }
  }

  canOpenInBackground(appSessionId: string): boolean {
    const summary = this.registry.getCanonicalSummary(appSessionId);
    return (
      this.isSessionLive(appSessionId) ||
      (summary !== undefined && canOpenSessionInBackground(summary, this.registry, this.lineage))
    );
  }

  canRunOutsideWatch(
    id: string,
    clientId: string | undefined,
    chatCap: (client: string) => Autonomy | 'pending' | undefined,
  ) {
    if (this.isBotSession(id)) return false;
    if (!clientId) {
      const starter = this.sessionSummary(id)?.startedBy;
      if (starter?.by !== 'outside') return true;
      clientId = starter.clientId;
    }
    const cap = chatCap(clientId);
    return cap === 'pending' ? undefined : this.sidebarSessions.canRunWatch(id, clientId, cap);
  }

  /** Whether Auto-fix, not the user, started the turn the chat is running. */
  isAutoFixTurn(appSessionId: string): boolean {
    return !!this.registry.getLive(appSessionId)?.turn.typedTurn?.autoFix;
  }

  /** Whether the user archived or deleted the chat. */
  isChatHidden(appSessionId: string): boolean {
    return isHidden(this.chatOrganization.get(appSessionId));
  }

  /** Whether this conversation is open right now, rather than merely known. */
  isSessionLive(appSessionId: string): boolean {
    return this.registry.getLive(appSessionId) !== undefined;
  }

  /**
   * Answers a question a session is blocked on, for callers that must know
   * whether it landed: false when the question was already settled elsewhere.
   * The window asking it did not answer, so it is told to stop asking.
   */
  answerQuestion(
    appSessionId: string,
    requestId: string,
    answers: { index: number; question: string; answer: string }[],
  ): boolean {
    // Another chat answers in its own words rather than by picking an option.
    const typed = answers.map(({ answer, ...asked }) => ({
      ...asked,
      selected: [],
      custom: answer,
    }));
    const landed = this.interactions.respondToQuestion(appSessionId, requestId, false, typed);
    if (landed) this.emit({ type: 'question.answered', appSessionId, requestId });
    return landed;
  }

  /** What each provider can run right now, for callers that must validate a choice. */
  async providerCatalog(droidDefaultModelId?: string): Promise<ProviderStatus[]> {
    return providerStatuses(
      this.runtime.status().droidPath,
      await this.getModels(),
      droidDefaultModelId,
      (provider) => this.providerProbes.status(provider),
    );
  }

  /** Resolves once this harness's sign-in was checked, without waiting for startup discovery. */
  whenHarnessChecked(provider: ProviderKind): Promise<void> {
    return this.providerProbes.whenChecked(provider);
  }

  async chatProviderCatalog(): Promise<ProviderStatus[]> {
    const catalog = await this.providerCatalog(
      modelDefaultForMode('auto', await this.getFactoryDefaults()),
    );
    const status = this.runtime.status();
    return catalog.map((item) =>
      item.provider === 'droid' &&
      item.readiness === 'ready' &&
      !status.apiKeyConfigured &&
      !hasDroidLogin(droidHome())
        ? { ...item, readiness: 'unauthenticated' }
        : item,
    );
  }

  async validateAutomationSelection(
    modelId: string,
    reasoningEffort: ReasoningEffort,
  ): Promise<void> {
    assertAutomationSelectionSupported(modelId, reasoningEffort, await this.getModels());
  }

  // Every path that turns composer text into a provider prompt — top-level
  // sends, child sends, and the creation goal — shares the same formatting.
  private sessionPrompt(
    appSessionId: string,
    text: string,
    responseFormat?: ResponseFormat,
  ): string {
    const summary = this.registry.resolveSummary(appSessionId);
    // Codex owns these operations in the sidecar, so they never depend on the
    // renderer catalog or tolerate formatting prefixes.
    if (summary?.provider === 'codex' && harnessCommand(text)) return text;
    if (!responseFormat && summary?.lineage?.kind === 'side') {
      return formatSideChatPrompt(text);
    }
    return formatResponsePrompt(text, responseFormat);
  }

  private async getModels(): Promise<ModelInfo[]> {
    const known = this.droidModels.known();
    if (known.length > 0) return known;
    return (await this.refreshModelCatalog()) ?? [];
  }

  private requestModelCatalogRefresh(passive: boolean): void {
    if (passive && this.startupCatalogDeferral.pending) {
      this.startupCatalogDeferral.request();
      return;
    }
    void this.refreshModelCatalog();
  }

  private refreshModelCatalog(freshSession = false): Promise<ModelInfo[] | null> {
    this.startupCatalogDeferral.cancel();
    if (this.modelRefresh) return this.modelRefresh;
    if (this.shutdownStarted) return Promise.resolve(null);
    this.modelRefresh = (async () => {
      let catalogChanged = false;
      let failure: unknown;
      try {
        const help = await this.droidModels.readHelp(this.shutdownController.signal);
        catalogChanged = help.changed;
        if (this.isShuttingDown()) return help.models;
        if (this.droidModels.needsSessionCatalog()) {
          const freshCatalogSession = freshSession || this.droidModels.isSessionInvalidated();
          const { session, close } = await this.catalogSession(undefined, freshCatalogSession);
          try {
            if (
              !this.isShuttingDown() &&
              this.droidModels.adoptSession(session.initResult.availableModels ?? [], {
                clearInvalidation: freshCatalogSession,
              })
            ) {
              catalogChanged = true;
            }
          } finally {
            await close();
          }
        }
        return this.droidModels.known();
      } catch (err) {
        failure = err;
        return null;
      } finally {
        this.modelRefresh = null;
        if (!this.isShuttingDown()) {
          if (catalogChanged) {
            this.emit({
              type: 'catalog.updated',
              catalog: 'models',
              items: this.droidModels.known(),
            });
          }
          await this.emitProviderStatus();
          if (failure !== undefined) {
            this.emitError({ message: `catalog.models failed: ${errMsg(failure)}` });
          }
        }
      }
    })();
    return this.modelRefresh;
  }

  private refreshModelsAfterFactoryChange(): Promise<void> {
    if (this.factoryRefresh) {
      this.factoryRefreshDirty = true;
      return this.factoryRefresh;
    }
    this.factoryRefresh = (async () => {
      try {
        let dirty = true;
        while (dirty && !this.isShuttingDown()) {
          this.factoryRefreshDirty = false;
          if (this.modelRefresh) await this.modelRefresh;
          if (!this.isShuttingDown()) {
            this.droidModels.invalidate();
            await this.refreshModelCatalog(true);
          }
          dirty = this.factoryRefreshDirty;
        }
      } finally {
        this.factoryRefresh = null;
        this.factoryRefreshDirty = false;
      }
    })();
    return this.factoryRefresh;
  }

  private adoptSessionModels(available: readonly Record<string, unknown>[]): void {
    if (!this.droidModels.adoptSession(available)) return;
    this.emit({ type: 'catalog.updated', catalog: 'models', items: this.droidModels.known() });
    void this.emitProviderStatus();
  }

  // Droid's readiness follows the resolved CLI path and the catalog this
  // manager already caches; every other provider's comes from its last probe.
  // The default model is the one a new chat would open with, resolved through
  // the very defaults the lifecycle uses, so the two can never disagree.
  private async emitProviderStatus(): Promise<void> {
    // Status publication must never wait for a catalog probe or scratch session;
    // it validates defaults against only what the catalog already knows.
    let modelId: string | undefined;
    try {
      const defaults = await this.factoryDefaultsForModels(this.droidModels.known());
      // A Factory default configured for Spec names its own model, and that is
      // the mode a new chat opens in, so the same selection answers here.
      modelId = modelDefaultForMode(defaults.interactionMode ?? 'auto', defaults);
    } catch (error) {
      this.emitError({ message: `Could not read the Droid defaults: ${errMsg(error)}` });
    }
    if (this.shutdownStarted) return;
    this.emit({
      type: 'provider.status',
      statuses: providerStatuses(
        this.runtime.status().droidPath,
        this.droidModels.known(),
        modelId,
        (provider) => this.providerProbes.status(provider),
      ),
    });
  }

  private async emitEnvironment(): Promise<void> {
    const report = await detectEnvironment(this.runtime.status().apiKeyConfigured);
    this.emit({ type: 'env.report', report });
  }

  private async runCliAction(
    phase: 'install' | 'update',
    cmd: ReturnType<typeof buildInstallCommand>,
  ): Promise<void> {
    const exitCode = await runStreaming(cmd, ({ stream, line }) => {
      this.emit({ type: 'cli.install.progress', phase, stream, line });
    });
    this.emit({ type: 'cli.install.done', phase, ok: exitCode === 0, exitCode });
    this.emit({ type: 'runtime.updated', status: this.runtime.status() });
    // The resolved droid path may have changed, and Droid's readiness follows it.
    await this.emitProviderStatus();
    await this.emitEnvironment();
  }

  private async runCliUpdate(channel?: InstallChannel): Promise<void> {
    const status = this.runtime.status();
    const env = await detectEnvironment(status.apiKeyConfigured);
    // status.droidPath can be a bare `droid` name that relies on PATH, which
    // GUI-launched apps don't populate (packaged builds), so spawning it
    // fails outright. env.cli.path is the absolute executable detection just
    // verified — use it as the update command's target.
    await this.runCliAction('update', buildUpdateCommand(channel, env.cli.path, env.cli.present));
  }

  private async getFactoryDefaults(): Promise<FactoryDefaultSettings> {
    return this.factoryDefaultsForModels(await this.getModels());
  }

  private async factoryDefaultsForModels(models: ModelInfo[]): Promise<FactoryDefaultSettings> {
    if (this.factoryDefaultsOverride) return this.factoryDefaultsOverride();
    return validateFactoryDefaults(readFactoryDefaults(), models);
  }

  /**
   * The session tools tell Project sessions apart from ordinary chats, so they
   * serve nobody until Projects have loaded. False when they could not.
   */
  private async projectsKnown(): Promise<boolean> {
    if (this.loadProjects && !this.projects) {
      try {
        this.projects = await this.loadProjects();
        this.projectLoadFailed = false;
      } catch (error) {
        if (!this.projectLoadFailed) {
          this.projectLoadFailed = true;
          this.emitError({ message: `Session tools unavailable: ${errMsg(error)}` });
        }
      }
    }
    return !this.projectLoadFailed;
  }

  /** The session tools an agent outside DROIDEX uses, acting as that agent. */
  async outsideSessionTools(caller: OutsideCaller): Promise<DroidTool[]> {
    const { outsideSessionTools } = await import('./sessionsMcpServer.js');
    if (!(await this.projectsKnown()))
      throw new Error('DROIDEX could not load Projects, so its chats cannot be told apart.');
    return outsideSessionTools(
      caller,
      this.sidebarSessions,
      this.spawnedChats,
      this.harnessLimits,
      this.prWatch,
    );
  }

  private async startLocalMcpServers(
    ref: ProjectSessionRef & Pick<SessionSummary, 'botTools'> & { purpose?: SessionPurpose },
    kind: ProviderKind,
    cwd?: string,
  ): Promise<StartedLocalMcpResources> {
    if (ref.botTools || (ref.id && this.isBotSession(ref.id))) {
      const { startBotSessionMcp } = await import('./bot/botMcpServer.js');
      return startBotSessionMcp(ref, kind, (mcp) => this.startListeners(mcp, []), this.serveBot);
    }
    const project = await this.projectTools?.serve(ref);
    if (project) {
      const mcp = await this.startProjectMcpServers(
        project.server,
        project.caller.role,
        kind,
        ref,
        cwd,
      );
      return { ...mcp, retainWorkerPorts: project.retainWorkerPorts };
    }
    // In-app MCP server modules pull in the provider SDKs and the canvas kit
    // chain; they load with the first session that needs them, not at boot.
    const [{ createAutomationMcpServer }, { createSessionsMcpServer }, { createLibraryMcpServer }] =
      await Promise.all([
        import('./automations/automationMcpServer.js'),
        import('./sessionsMcpServer.js'),
        import('./library/libraryMcpServer.js'),
      ]);
    const appSessionId = () => ref.id;
    const libraryServer = this.library
      ? createLibraryMcpServer(
          this.library,
          appSessionId,
          (sessionId) => {
            const summary = this.sessionSummary(sessionId);
            return summary
              ? {
                  cwd: this.projectFolder(sessionId) ?? undefined,
                  title: summary.title,
                  provider: summary.provider,
                  modelId: summary.modelId,
                }
              : undefined;
          },
          ref.clientRef,
        )
      : undefined;
    const attended = shouldAttachAutomationMcp(
      ref.clientRef,
      await isUnattendedAutomationSession(ref.id),
    );
    // The session tools start and steer chats a person watches. An unattended
    // run has nobody watching, and only an ordinary chat may call them, so no
    // other session carries their schemas.
    const ordinary = attended && (ref.purpose === undefined || ref.purpose === 'chat');
    const managesChats = ordinary && (await this.projectsKnown()) && !this.isOwnedSession(ref.id);
    const canvas = await this.canvasMcpServer(kind, ref);
    const makeSessionsServer = () =>
      createSessionsMcpServer(
        appSessionId,
        this.sidebarSessions,
        this.spawnedChats,
        this.harnessLimits,
        this.secretTools,
        this.prWatch,
      );
    if (kind === 'codex') {
      const inAppServers = [
        ...(managesChats ? [makeSessionsServer()] : []),
        ...(attended ? [createAutomationMcpServer(appSessionId)] : []),
        ...(libraryServer ? [libraryServer] : []),
        canvas,
        ...(await this.agentToolServers(appSessionId)),
      ];
      requireUniqueMcpNames(inAppServers.map((server) => server.name));
      return { servers: [], configs: [], inAppServers };
    }
    const servers: StartableLocalMcpResource[] = [
      canvas,
      ...(await this.localAgentToolServers(kind, appSessionId)),
      ...(libraryServer ? [libraryServer] : []),
    ];
    if (attended) {
      servers.push((this.createAutomationMcpResource ?? createAutomationMcpServer)(appSessionId));
    }
    if (managesChats) {
      servers.push(
        this.createSessionsMcpResource
          ? this.createSessionsMcpResource(appSessionId)
          : makeSessionsServer(),
      );
    }
    return this.startListeners(servers, this.configuredMcpServers(cwd));
  }

  /**
   * A Project session gets only what its role allows: the lead and a rescue
   * the droidex-project server alone, a worker also the browser, Canvas and the
   * user's own servers. None of them gets the session or automation tools.
   */
  private async startProjectMcpServers(
    project: ProjectMcpServerResource,
    role: ProjectRole['role'],
    kind: ProviderKind,
    ref: { id: string; purpose?: SessionPurpose },
    cwd?: string,
  ): Promise<StartedLocalMcpResources> {
    if (role !== 'worker') {
      if (kind === 'codex')
        return { servers: [], configs: [], inAppServers: [project], projectRole: role };
      return { ...(await this.startListeners([project], [])), projectRole: role };
    }
    const appSessionId = () => ref.id;
    const canvas = await this.canvasMcpServer(kind, ref);
    if (kind === 'codex')
      return {
        servers: [],
        configs: [],
        inAppServers: [project, canvas, ...(await this.agentToolServers(appSessionId))],
        projectRole: role,
      };
    const servers = [project, canvas, ...(await this.localAgentToolServers(kind, appSessionId))];
    return {
      ...(await this.startListeners(servers, this.configuredMcpServers(cwd))),
      projectRole: role,
    };
  }

  /** The browser and computer use: the same tools, whatever harness the chat runs on. */
  private async agentToolServers(appSessionId: () => string) {
    const [{ createBrowserMcpServer }, { createComputerUseMcpServer }] = await Promise.all([
      import('./browser/browserMcpServer.js'),
      import('./computerUse/computerUseMcpServer.js'),
    ]);
    return [
      ...(this.browserSessionManager
        ? [
            createBrowserMcpServer(this.browserSessionManager, appSessionId, (id) =>
              this.projectFolder(id),
            ),
          ]
        : []),
      ...(this.computerUse ? [createComputerUseMcpServer(this.computerUse, appSessionId)] : []),
    ];
  }

  private async localAgentToolServers(
    kind: ProviderKind,
    appSessionId: () => string,
  ): Promise<StartableLocalMcpResource[]> {
    if (this.createLocalMcpResource) return [this.createLocalMcpResource(appSessionId)];
    const servers = await this.agentToolServers(appSessionId);
    const { lightMcpServer } = await import('./onDemandMcpServer.js');
    return servers.map((server) => lightMcpServer(kind, server));
  }

  private async canvasMcpServer(kind: ProviderKind, ref: { id: string; purpose?: SessionPurpose }) {
    const { createCanvasMcpServer, canvasMcpInstructions } =
      await import('./canvas/canvasMcpServer.js');
    return createCanvasMcpServer(
      this.canvasWorkspace,
      this.canvasTurns,
      this.canvasCapture,
      this.kitPreviews,
      () => ref.id,
      (appSessionId) => this.projectFolder(appSessionId),
      this.importProjectImage,
      canvasMcpInstructions(kind, ref.purpose),
    );
  }

  // A folderless session has no project scope: user-level config only, the
  // same rule the MCP settings flows follow. The servers an agent outside
  // DROIDEX reaches it through are never a chat's: through them a chat could
  // pass as that agent.
  private configuredMcpServers(cwd: string | undefined) {
    const workspace = cwd?.trim();
    return this.loadConfiguredMcpServers(
      workspace !== undefined && workspace.length > 0 ? workspace : undefined,
    ).filter((server) => !OUTSIDE_SERVER_NAMES.has(normalizeMcpServerName(server.name)));
  }

  private async startListeners(
    servers: StartableLocalMcpResource[],
    configured: readonly McpServerConfig[],
  ): Promise<StartedLocalMcpResources> {
    const configs: StartedLocalMcpResources['configs'] = [...configured];
    const ownedMcpServerNames: string[] = [];
    try {
      for (const server of servers) {
        const config = await server.start();
        ownedMcpServerNames.push(config.name);
        const collision = configs.find(
          (candidate) =>
            normalizeMcpServerName(candidate.name) === normalizeMcpServerName(config.name),
        );
        if (collision) {
          throw new Error(
            configured.includes(collision)
              ? `Droid MCP server "${collision.name}" collides with "${config.name}", which is reserved by DROIDEX. Rename it in your Droid MCP configuration and start the session again.`
              : `DROIDEX in-app MCP servers "${collision.name}" and "${config.name}" share a reserved name.`,
          );
        }
        configs.push(config);
      }
      return { servers, configs, ownedMcpServerNames };
    } catch (err) {
      await Promise.all(servers.map((server) => server.close().catch(ignoreError)));
      throw err;
    }
  }

  private maxContextTokensForModel(modelId?: string): number | undefined {
    if (!modelId) return undefined;
    return (
      this.droidModels.known().find((model) => model.id === modelId)?.maxContextTokens ??
      this.learnedModelContextWindows.get(modelId)
    );
  }

  // Custom and BYOK models are often missing from the catalog, so their
  // compaction limits initially arm without a window ceiling. The provider's
  // own context stats reveal the window; remember it and retune thresholds.
  private noteModelContextWindow(modelId: string, contextWindowTokens: number): void {
    if (!Number.isFinite(contextWindowTokens) || contextWindowTokens <= 0) return;
    const window = Math.floor(contextWindowTokens);
    if (this.droidModels.known().some((model) => model.id === modelId && model.maxContextTokens))
      return;
    if (this.learnedModelContextWindows.get(modelId) === window) return;
    this.learnedModelContextWindows.set(modelId, window);
    void this.compaction.retuneAll(this.compactionRetuneTargets());
  }

  private compactionRetuneTargets(): CompactionRetuneTarget[] {
    const targets: CompactionRetuneTarget[] = [...this.childSessions.compactionRetuneTargets()];
    for (const liveSession of this.registry.liveSessionsSnapshot()) {
      const target = this.primaryCompactionTarget(liveSession);
      if (target) targets.push(target);
    }
    return targets;
  }

  private async appendModelSwitch(
    summary: SessionSummary,
    modelSwitch: ModelSwitch,
  ): Promise<void> {
    this.harnessLimits.modelChanged(summary, modelSwitch);
    const id = summary.appSessionId;
    const closed = !this.registry.getLive(id);
    if (closed) this.openProviderTranscript(summary);
    try {
      this.timeline.append({
        id: randomUUID(),
        appSessionId: id,
        sourceSessionId: id,
        role: 'primary',
        ts: Date.now(),
        kind: 'status',
        text: `Model switched: ${modelSwitch.from} → ${modelSwitch.to}`,
        modelSwitch,
      });
    } finally {
      if (closed) await this.timeline.releaseTranscript(id);
    }
  }

  // Droid keeps its own session file under ~/.factory/sessions; a session on any
  // other provider is invisible in the sidebar and empty after a restart unless
  // DROIDEX writes one for it.
  private openProviderTranscript(summary: SessionSummary): void {
    if (summary.provider === DEFAULT_PROVIDER) return;
    const appSessionId = summary.appSessionId;
    this.timeline.useTranscript(
      appSessionId,
      new ProviderTranscriptFile(
        appSessionId,
        () => this.registry.getLive(appSessionId)?.summary ?? summary,
      ),
    );
  }

  private async runPrimaryTurn(
    liveSession: LiveSession,
    request: PrimaryTurnRequest,
  ): Promise<void> {
    const turnStarted = Date.now();
    if (this.library) this.turnFiles.set(liveSession, new SessionFiles());
    await runPrimaryTurn(
      {
        eventFlow: this.eventFlow,
        context: this.context,
        timeline: this.timeline,
        contextTarget: (target) => this.primaryContextTarget(target),
        isCurrent: (target) => this.isCurrentPrimarySession(target),
        applyDesignToolPolicy: (target, design) => this.applyDesignToolPolicy(target, design),
        updateSummary: (appSessionId, patch) => {
          this.registry.updateSummary(appSessionId, patch);
        },
        emitError: (error) => {
          this.emitError(error);
        },
      },
      liveSession,
      request,
    );
    if (!liveSession.summary.droidProfile)
      this.accountUsage.afterTurn(liveSession.summary.provider);
    const liveForId = this.registry.getLive(liveSession.summary.appSessionId);
    if (
      this.library &&
      !this.shutdownPromise &&
      !this.library.closed &&
      (liveForId === undefined || liveForId === liveSession)
    ) {
      try {
        const { summary } = liveSession;
        const project = this.projectForSession?.(summary.appSessionId);
        const files = this.turnFiles.get(liveSession);
        files?.capture(this.library, summary, project);
        this.library.captureOutputsDir(sessionOrigin(summary, project), files);
        const projects = new Map<string, string>();
        if (project) projects.set(project.id, project.title);
        for (const [file, origin] of profileFiles(
          this.library,
          turnStarted - 60_000,
          projects,
          summary,
        ))
          captureFile(this.library, file, origin);
      } catch (error) {
        console.warn('Library could not capture all turn files:', errMsg(error));
      } finally {
        this.turnFiles.delete(liveSession);
      }
    }
  }

  private prepareSessionLaunch(
    appSessionId: string | undefined,
    provider: ProviderKind,
    cwd: string | undefined,
  ) {
    if (!this.library) return {};
    const contextId = appSessionId ?? randomUUID();
    const ctx = this.library.prepareSessionContext({
      appSessionId: contextId,
      workspaceKey: cwd?.trim() ? cwd.trim() : undefined,
    });
    return {
      bindSession: (id: string) => this.library?.bindSessionContext(contextId, id),
      ...this.library.launchOptions(provider, ctx),
    };
  }

  private restoreSessionLaunch(
    appSessionId: string,
    provider: ProviderKind,
    cwd: string | undefined,
  ) {
    if (!this.library) return {};
    const ctx =
      this.library.getSessionContext(appSessionId) ??
      this.library.prepareSessionContext({
        appSessionId,
        workspaceKey: cwd?.trim() ? cwd.trim() : undefined,
      });
    return this.library.launchOptions(provider, ctx);
  }
  private isCurrentPrimarySession(liveSession: LiveSession): boolean {
    return (
      !this.shutdownStarted &&
      this.registry.getLive(liveSession.summary.appSessionId) === liveSession &&
      liveSession.turn.closeMode === undefined
    );
  }

  // Context stats and compaction are Droid's own; a session on any other
  // provider has no target and every caller skips that work.
  private primaryContextTarget(liveSession: LiveSession): LiveOperationTarget | undefined {
    const droid = liveSession.droid;
    if (!droid) return undefined;
    const session = liveSession.session;
    return {
      appSessionId: liveSession.summary.appSessionId,
      providerSessionId: session.providerSessionId,
      sourceSessionId: liveSession.summary.appSessionId,
      session: droid,
      isCurrent: () => this.isCurrentPrimarySession(liveSession) && liveSession.session === session,
    };
  }

  private primaryAutomaticCompactionTarget(
    liveSession: LiveSession,
  ): PrimaryAutomaticCompactionTarget | undefined {
    const target = this.primaryContextTarget(liveSession);
    return target ? { ...target, kind: 'primary', liveSession } : undefined;
  }

  private primaryCompactionTarget(liveSession: LiveSession): PrimaryCompactionTarget | undefined {
    const target = this.primaryAutomaticCompactionTarget(liveSession);
    if (!target) return undefined;
    const configuredModelId = liveSession.summary.modelId;
    const defaultsMode = defaultsModeForSummary(liveSession.summary);
    return {
      ...target,
      configuredModelId,
      defaultsMode,
      isCurrent: () =>
        target.isCurrent() &&
        liveSession.summary.modelId === configuredModelId &&
        defaultsModeForSummary(liveSession.summary) === defaultsMode,
    };
  }

  // Design turns are a single focused task (extra prompts queue), so the model
  // does not need TodoWrite — it otherwise loops updating the list after it has
  // already answered. A project's lead keeps its list in the project plan, and
  // Droid adds a model round to every turn that ends with TodoWrite items
  // open, which a lead waiting on its threads always has. Disable TodoWrite for
  // both and restore it for normal turns, calling updateSettings only when the
  // policy changes.
  private async applyDesignToolPolicy(liveSession: LiveSession, design: boolean): Promise<boolean> {
    // When the in-memory flag is unset (cold start / page reload) we don't
    // know the session's current disabledToolIds, so always call updateSettings
    // to synchronize. Once the flag is set we skip redundant calls.
    const droid = liveSession.droid;
    // The design tool policy is a Droid setting; other providers run design
    // turns with their own tool set, so there is nothing to apply.
    if (!droid) return true;
    // A lead's built-in tools stay removed; this policy would restore them.
    if (projectToolRole(liveSession.summary) === 'lead') return true;
    const todoDisabled = design;
    if (liveSession.todoDisabled === todoDisabled) return true;
    if (!this.isCurrentPrimarySession(liveSession)) return false;
    try {
      await droid.updateSettings({ disabledToolIds: todoDisabled ? ['TodoWrite'] : [] });
      if (!this.isCurrentPrimarySession(liveSession)) return false;
      liveSession.todoDisabled = todoDisabled;
      return true;
    } catch (err) {
      if (!this.isCurrentPrimarySession(liveSession)) return false;
      this.emitError({
        appSessionId: liveSession.summary.appSessionId,
        message: `Could not update design tool policy: ${errMsg(err)}`,
      });
      return false;
    }
  }

  private resolveChildDefaultSettings(
    summary: SessionSummary,
    initResult: SessionInitResult,
    role: 'worker' | 'validator',
  ): ChildSettings {
    if (summary.sessionPurpose === 'mission-control')
      return this.missionControlPolicy.resolveDefaultSettings(summary.appSessionId, role);
    const roleModelId = role === 'validator' ? summary.validatorModelId : summary.workerModelId;
    const roleReasoningEffort =
      role === 'validator' ? summary.validatorReasoningEffort : summary.workerReasoningEffort;
    const catalogDefault = this.resolveCatalogDefaultSettings();
    return {
      modelId:
        summary.modelId ?? initResult.settings?.modelId ?? roleModelId ?? catalogDefault.modelId,
      reasoningEffort:
        summary.reasoningEffort ??
        reasoningValue(initResult.settings?.reasoningEffort) ??
        roleReasoningEffort ??
        catalogDefault.reasoningEffort,
    };
  }

  private resolveCatalogDefaultSettings(): ChildSettings {
    const models = this.droidModels.known();
    const model =
      models.find((candidate) => candidate.isDefault && !candidate.isCustom) ??
      models.find((candidate) => !candidate.isCustom) ??
      models.at(0);
    return {
      modelId: model?.id,
      reasoningEffort: model?.defaultReasoningEffort,
    };
  }

  private applyEventSideEffects(appSessionId: string, n: NormalizedSideEffects): void {
    this.missionControlPolicy.apply(appSessionId, n);
    if (n.harnessModelSwitch)
      this.modelSettings.adoptHarnessModel(appSessionId, n.harnessModelSwitch);
    // A name is not activity: it must not lift the chat in the sidebar.
    if (n.sessionTitle)
      this.registry.updateSummary(
        appSessionId,
        { title: n.sessionTitle.slice(0, MAX_SESSION_TITLE_LENGTH) },
        { touchActivity: false },
      );
    if (n.failedMcpServers)
      this.registry.updateSummary(
        appSessionId,
        { failedMcpServers: n.failedMcpServers.length > 0 ? n.failedMcpServers : undefined },
        { touchActivity: false },
      );
    if (n.childSession) {
      const { toolUseId, ...childSession } = n.childSession;
      this.childSessions.admitChildObservation({
        parentAppSessionId: appSessionId,
        role: 'worker',
        ...childSession,
        requiresExactLaunchSettings: true,
        ...(toolUseId ? { spawnLink: { kind: 'tool-use', id: toolUseId } } : {}),
      });
    }
  }

  private resolveAutomaticCompactionTarget(
    key: CompactionResourceKey,
  ): AutomaticCompactionTarget | undefined {
    if (key.kind === 'child') return this.childSessions.resolveAutomaticTarget(key);
    const parent = this.registry.getLive(key.appSessionId);
    if (!parent || parent.turn.closeMode !== undefined) return undefined;
    return this.primaryAutomaticCompactionTarget(parent);
  }

  private canonicalSessionId(requestedAppSessionId: string, live?: LiveSession): string {
    return (
      live?.summary.appSessionId ??
      this.registry.getCanonicalSummary(requestedAppSessionId)?.appSessionId ??
      requestedAppSessionId
    );
  }

  private async compactSession(
    requestedAppSessionId: string,
    customInstructions?: string,
  ): Promise<void> {
    const isAdmitted = this.lifecycle.captureCloseAdmission(requestedAppSessionId);
    if (!this.registry.getLive(requestedAppSessionId)) {
      await this.sessionFiles.whenBootReconciled();
    }
    if (!isAdmitted(requestedAppSessionId)) return;
    const previousLiveSession = this.registry.getLive(requestedAppSessionId);
    const appSessionId = this.canonicalSessionId(requestedAppSessionId, previousLiveSession);
    if (!isAdmitted(appSessionId)) return;
    const blocked = compactionBlockReason(previousLiveSession);
    if (blocked) {
      this.timeline.appendProgress(appSessionId, blocked);
      return;
    }
    let readyToSettle = false;
    try {
      const result = await this.compaction.compact(appSessionId, customInstructions, () =>
        isAdmitted(appSessionId),
      );
      if (!isAdmitted(appSessionId)) return;
      if (result.kind === 'close-and-resume') {
        const closeError = await this.closeCompactedSession(result);
        readyToSettle = true;
        this.emitCompactionReloadErrors(result, previousLiveSession, closeError);
      } else {
        readyToSettle = true;
      }
    } finally {
      if (readyToSettle && previousLiveSession) {
        await this.lifecycle.settleAfterCompaction(appSessionId, previousLiveSession);
      } else if (!readyToSettle && isAdmitted(appSessionId)) {
        this.onSessionAvailable?.(appSessionId);
      }
    }
  }

  private async closeCompactedSession(
    result: Extract<
      Awaited<ReturnType<SessionCompaction['compact']>>,
      { kind: 'close-and-resume' }
    >,
  ): Promise<unknown> {
    let closeError: unknown;
    try {
      await this.lifecycle.close(result.appSessionId, 'preserve-pending');
    } catch (error) {
      closeError = error;
    }
    this.context.preserveUsage(result.appSessionId, result.carryover);
    return closeError;
  }

  private emitCompactionReloadErrors(
    result: Extract<
      Awaited<ReturnType<SessionCompaction['compact']>>,
      { kind: 'close-and-resume' }
    >,
    previousLiveSession: LiveSession | undefined,
    closeError: unknown,
  ): void {
    if (closeError !== undefined) {
      this.emitError({
        appSessionId: result.appSessionId,
        providerSessionId: previousLiveSession?.session.providerSessionId,
        message: `Could not fully close the compacted session: ${errMsg(closeError)}`,
        recoverable: true,
      });
    }
    this.emitError({
      appSessionId: result.appSessionId,
      providerSessionId: result.providerSessionId,
      message: `Compaction moved this conversation to a new session but reloading it failed: ${result.reloadError}. It will reload on your next message.`,
      recoverable: true,
    });
  }

  /** Moves a chat to another model on its harness, as its model chip does; false when a restart or close interrupted it. */
  setChatModel(
    appSessionId: string,
    settings: { modelId: string; reasoningEffort?: ReasoningEffort | null },
  ): Promise<boolean> {
    return this.modelSettings.update(appSessionId, 'primary', settings);
  }

  // The renderer shows a model change before it is confirmed and holds it until
  // its latest request settles, so every outcome echoes the request id.
  private async updatePrimaryModel(
    cmd: Extract<ClientCommand, { type: 'session.updateSettings' }>,
  ): Promise<void> {
    const { appSessionId, requestId } = cmd;
    let message: string;
    try {
      if (await this.modelSettings.update(appSessionId, 'primary', cmd)) {
        if (requestId) this.emit({ type: 'session.model_update_applied', appSessionId, requestId });
        return;
      }
      message = 'The settings change was interrupted by a session restart or close.';
    } catch (error) {
      message = `Could not change the chat's settings: ${errMsg(error)}`;
    }
    this.emitError({
      code: 'session.model_update_failed',
      appSessionId,
      requestId,
      message,
      recoverable: true,
    });
  }

  setAutonomy(appSessionId: string, autonomy: Autonomy, requestId?: string): Promise<boolean> {
    const tail = this.autonomyMutationTails.get(appSessionId);
    const applied = this.applyAutonomy(appSessionId, autonomy, requestId);
    const next = tail ? Promise.all([tail, applied]).then(([, result]) => result) : applied;
    this.autonomyMutationTails.set(appSessionId, next);
    return next.finally(() => {
      if (this.autonomyMutationTails.get(appSessionId) === next) {
        this.autonomyMutationTails.delete(appSessionId);
        this.runtimeRetirement.arm();
        if (!this.modelSettings.hasActiveMutations(appSessionId))
          this.onSessionAvailable?.(appSessionId);
      }
    });
  }

  private async applyAutonomy(
    appSessionId: string,
    autonomy: Autonomy,
    requestId: string = randomUUID(),
  ): Promise<boolean> {
    const emitFailure = (message: string) => {
      this.emitError({
        code: 'session.autonomy_update_failed',
        requestId,
        appSessionId,
        message,
        recoverable: true,
      });
    };
    const liveSession = this.registry.getLive(appSessionId);
    if (!liveSession) {
      emitFailure('Autonomy can only be changed on a live session.');
      return false;
    }
    // At Full access Codex stops asking, so a worker's gated steps would never
    // reach the user. Its Project sets its autonomy.
    if (projectToolRole(liveSession.summary) === 'worker') {
      emitFailure("A Project worker's autonomy is set by its Project.");
      return false;
    }
    const nextAutonomy = normalizeAutonomy(autonomy);
    if (!nextAutonomy) {
      emitFailure(`Unsupported autonomy level: ${autonomy}`);
      return false;
    }
    const session = liveSession.session;
    const isCurrent = () =>
      this.isCurrentPrimarySession(liveSession) &&
      liveSession.session === session &&
      !session.isClosed;
    const publishAutonomy = () => {
      if (liveSession.summary.autonomy === session.autonomy) return;
      this.registry.updateSummary(appSessionId, { autonomy: session.autonomy });
    };
    try {
      const applied = session.setAutonomy(nextAutonomy);
      // Save revocations before the native acknowledgement, including refusals.
      try {
        publishAutonomy();
      } finally {
        await applied;
      }
      // Native acknowledgements belong only to the runtime that received them.
      if (!isCurrent()) {
        throw new Error('Autonomy change was interrupted by a session restart or close.');
      }
      publishAutonomy();
      this.emit({ type: 'session.autonomy_update_applied', appSessionId, requestId });
      return true;
    } catch (err) {
      try {
        if (isCurrent()) publishAutonomy();
      } finally {
        emitFailure(`Could not change autonomy: ${errMsg(err)}`);
      }
      return false;
    }
  }

  private async setInteractionMode(
    appSessionId: string,
    mode: SessionInteractionMode,
  ): Promise<void> {
    const liveSession = this.registry.getLive(appSessionId);
    if (!liveSession) {
      this.emitError({
        appSessionId,
        message: 'Interaction mode can only be changed on a live session.',
      });
      return;
    }
    const stableAppSessionId = liveSession.summary.appSessionId;
    const session = liveSession.session;
    // A provider without a planning mode of its own runs in Auto always, and
    // the composer offers it no Spec toggle.
    if (!session.setInteractionMode) return;
    // Compaction or a close can replace the session, or its provider session,
    // while the provider is answering; the mode belongs to the session that
    // asked for it, not to whatever took its place.
    const stillThisSession = () =>
      this.isCurrentPrimarySession(liveSession) && liveSession.session === session;
    try {
      await session.setInteractionMode(mode);
      if (!stillThisSession()) return;
      // Spec-mode turns run on specModeModelId; align it with the session's
      // visible model so toggling into spec never switches models silently.
      if (liveSession.droid && mode === 'spec' && liveSession.summary.modelId) {
        const specSettings: Record<string, unknown> = {
          specModeModelId: liveSession.summary.modelId,
        };
        if (liveSession.summary.reasoningEffort)
          specSettings.specModeReasoningEffort = liveSession.summary.reasoningEffort;
        await liveSession.droid.updateSettings(specSettings);
      }
      if (!stillThisSession()) return;
      this.registry.updateSummary(stableAppSessionId, { interactionMode: mode });
      // The mode determines the default model when none is pinned, so the
      // auto-compaction threshold must be recomputed for the new mode.
      const compactionTarget = this.primaryCompactionTarget(liveSession);
      if (compactionTarget) await this.compaction.rearmPrimary(compactionTarget);
    } catch (err) {
      this.emitError({
        appSessionId: stableAppSessionId,
        message: `Could not switch interaction mode: ${errMsg(err)}`,
      });
    }
  }

  private async renameSession(requestedAppSessionId: string, title: string): Promise<void> {
    // The bridge is the trusted boundary, so clamp here too before forwarding
    // to the harness.
    const safeTitle = title.trim().slice(0, MAX_SESSION_TITLE_LENGTH);
    // Droid keeps the title in its own session file and has to be told; every
    // other provider's title is DROIDEX's alone, so only the daemon call is
    // skipped and the chat is still renamed.
    const provider = this.sessionProvider(requestedAppSessionId);
    if (provider === DEFAULT_PROVIDER) {
      await this.withSession(requestedAppSessionId, (session) =>
        session.renameSession({ title: safeTitle }),
      );
    } else {
      const live = this.registry.getLive(requestedAppSessionId);
      if (live?.session.rename) {
        await live.session.rename(safeTitle).catch(() => undefined);
      }
    }
    const appSessionId =
      this.registry.getLive(requestedAppSessionId)?.summary.appSessionId ??
      this.registry.resolveSummary(requestedAppSessionId)?.appSessionId;
    if (appSessionId) this.registry.updateSummary(appSessionId, { title: safeTitle });
  }

  private sessionProvider(appSessionId: string): ProviderKind {
    return (
      this.registry.getLive(appSessionId)?.summary.provider ??
      this.registry.resolveSummary(appSessionId)?.provider ??
      DEFAULT_PROVIDER
    );
  }

  // Runs a Droid-only operation against the session's daemon: the live one, or
  // a loaded copy when the session is closed. A session on another provider has
  // no daemon behind it, so the operation is refused with its reason.
  private async withSession<T>(
    appSessionId: string,
    fn: (session: FactorySession) => Promise<T>,
  ): Promise<T | undefined> {
    const liveSession = this.registry.getLive(appSessionId);
    if (liveSession) return fn(requireDroidSession(liveSession.session));
    const provider = this.sessionProvider(appSessionId);
    if (provider !== DEFAULT_PROVIDER)
      throw new Error(`This is not supported for sessions on the ${provider} provider.`);
    const providerSessionId =
      this.registry.resolveSummary(appSessionId)?.providerSessionId ?? appSessionId;
    const droidProfile = this.registry.resolveSummary(appSessionId)?.droidProfile;
    const session = await this.runtime.loadSession(providerSessionId, { droidProfile });
    try {
      return await fn(session);
    } finally {
      await session.close();
    }
  }

  private async catalogSession(
    providerSessionId?: string,
    freshSession = false,
  ): Promise<{ session: FactorySession; close: () => Promise<void> }> {
    if (!freshSession) {
      const first = this.registry
        .liveSessionsSnapshot()
        .find(
          (entry) => entry.summary.droidProfile === undefined && !this.botChats.owns(entry.summary),
        );
      const live = providerSessionId
        ? this.registry.getLive(providerSessionId)?.droid
        : first?.droid;
      if (live) return { session: live, close: () => Promise.resolve() };
    }
    const droidProfile = providerSessionId
      ? this.registry.resolveSummary(providerSessionId)?.droidProfile
      : undefined;
    const session = await this.runtime.createSession({
      cwd: tmpdir(),
      interactionMode: 'auto',
      autonomyLevel: 'low',
      ...(droidProfile ? { droidProfile } : {}),
    });
    return { session, close: () => session.close() };
  }

  private async emitSkillCatalog(providerSessionId?: string): Promise<void> {
    const isBotTarget = (): boolean =>
      providerSessionId !== undefined && this.isBotSession(providerSessionId);
    if (isBotTarget()) return;
    const liveSession = providerSessionId ? this.registry.getLive(providerSessionId) : undefined;
    const provider = providerSessionId ? this.sessionProvider(providerSessionId) : DEFAULT_PROVIDER;
    if (provider !== DEFAULT_PROVIDER) {
      const session = liveSession?.session;
      const items = session?.catalogItems
        ? await session.catalogItems()
        : (this.providerProbes.status(provider)?.items ?? []);
      if (isBotTarget()) return;
      if (
        liveSession &&
        (this.registry.getLive(liveSession.summary.appSessionId) !== liveSession ||
          liveSession.session !== session)
      )
        return;
      this.emit({
        type: 'catalog.updated',
        catalog: 'skills',
        items,
        providerSessionId: providerSessionId ?? null,
      });
      return;
    }
    const { session, close } = await this.catalogSession(providerSessionId);
    try {
      const [skills, commands] = await Promise.all([session.listSkills(), session.listCommands()]);
      if (isBotTarget()) return;
      this.emit({
        type: 'catalog.updated',
        catalog: 'skills',
        items: [
          ...droidCatalogItems(arrayItems(skills, 'skills')),
          ...droidCommandItems(arrayItems(commands, 'commands')),
        ],
        providerSessionId: providerSessionId ?? null,
      });
    } finally {
      await close();
    }
  }

  private emitError(error: ErrorPayload): void {
    this.emit({ type: 'error', ...error });
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutdownStarted = true;
    this.shutdownPromise = this.performShutdown();
    return this.shutdownPromise;
  }

  private async performShutdown(): Promise<void> {
    this.spawnedChats.userStopped();
    const closingReports = this.sidebarSessions.close();
    this.startupCatalogDeferral.cancel();
    this.shutdownController.abort();
    this.factorySettingsWatch?.close();
    const catalogRefresh = this.modelRefresh;
    const stoppingCleanup = this.worktreeCleanup.stop();
    this.childHistoryWatch.close();
    this.history.onDurable = undefined;
    this.historyQueries.forget();
    this.runtimeRetirement.stop();
    this.runtimeWarmUp.stop();
    this.providerProbes.cancel();
    this.accountUsage.close();
    let firstError: unknown;
    const run = async (action: () => void | Promise<void>): Promise<void> => {
      try {
        await action();
      } catch (error) {
        firstError ??= error;
      }
    };

    // First, since closing a session ends its turn.
    void run(() => {
      this.adoption.persistForQuit();
    });
    const closingSessions = run(() => this.lifecycle.closeAll());
    await stoppingCleanup;
    await run(() => this.sessionFiles.close());
    await closingSessions;
    // Closing the sessions settles any report delivery's receipt.
    await run(() => closingReports);
    await run(() => this.childSessions.shutdown());
    await run(() => this.runtime.shutdown?.());
    // After closeAll: every session's close is what kills its processes.
    await run(() => {
      this.agentProcesses.dispose();
    });
    await run(() => {
      this.missionControlPolicy.clear();
    });
    await run(() => {
      this.context.clearAll();
    });
    await run(() => {
      this.compaction.clearAll();
    });
    await run(() => this.browsers.closeAll());
    await run(() => this.computerUse?.close());
    await run(() => {
      this.timeline.flushStreaming();
    });
    await run(() => this.history.close());
    await run(() => this.chatOrganization.flush());
    if (catalogRefresh) {
      await run(async () => {
        let drainTimer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            catalogRefresh,
            new Promise<void>((resolve) => {
              drainTimer = setTimeout(resolve, CATALOG_REFRESH_SHUTDOWN_DRAIN_MS);
              drainTimer.unref();
            }),
          ]);
        } finally {
          if (drainTimer !== undefined) clearTimeout(drainTimer);
        }
      });
    }
    if (firstError !== undefined)
      throw firstError instanceof Error ? firstError : new Error(errMsg(firstError));
  }
}

function compactionBlockReason(liveSession: LiveSession | undefined): string | undefined {
  if (liveSession?.createAdmission && !liveSession.createAdmission.canChangeProvider()) {
    return 'This chat is still opening. Wait for it to finish before compacting.';
  }
  if (liveSession?.turn.streaming || liveSession?.compacting || liveSession?.autoCompacting) {
    return 'Cannot compact while a turn is active. Try again when the model is idle.';
  }
  return undefined;
}

function resolveDependencies(
  options: SessionManagerOptions,
  emit: Emit,
  runtimeFactory: NonNullable<
    ConstructorParameters<typeof BrowserSessionManager>[0]
  >['runtimeFactory'],
) {
  const deps = options.dependencies;
  if (deps) {
    return {
      runtime: deps.runtime,
      history: deps.history,
      browsers: deps.browsers,
      browserSessionManager: undefined,
      createLocalMcpResource: deps.createLocalMcpResource,
      createAutomationMcpResource: deps.createAutomationMcpResource,
      createSessionsMcpResource: deps.createSessionsMcpResource,
      mcpConfiguration: deps.mcpConfiguration,
      loadConfiguredMcpServers: deps.loadConfiguredMcpServers,
      factoryDefaultsOverride: deps.getFactoryDefaults,
      nextChildSessionId: deps.nextChildSessionId ?? nextChildSessionId,
      startWatcher: deps.startSessionFileWatcher ?? (() => null),
      startFactoryWatcher: deps.startFactorySettingsWatcher ?? (() => null),
    };
  }
  const browsers = new BrowserSessionManager({ emit, runtimeFactory });
  return {
    runtime: new DroidRuntime(options.initialFactoryApiKey),
    history: new HistoryPersistence({
      onStatusChanged: (status) => {
        emit(serverEventForHistoryStatus(status));
      },
    }),
    browsers,
    browserSessionManager: browsers,
    createLocalMcpResource: undefined,
    createAutomationMcpResource: undefined,
    createSessionsMcpResource: undefined,
    mcpConfiguration: new DroidMcpConfiguration(),
    loadConfiguredMcpServers: loadFactoryMcpServers,
    factoryDefaultsOverride: undefined,
    nextChildSessionId,
    startWatcher: startSessionFileWatcher,
    startFactoryWatcher: startFactorySettingsWatcher,
  };
}

function resolveCanvasHost(options: SessionManagerOptions) {
  return {
    canvasTurns: options.canvasTurns ?? new CanvasTurns(new CanvasScopes(), () => null),
    canvasWorkspace:
      options.canvasWorkspace ??
      (() => Promise.reject(new Error('Canvas storage is unavailable.'))),
    canvasCapture:
      options.canvasCapture ??
      (() =>
        Promise.reject(
          canvasError('capture_unavailable', 'No DROIDEX window can capture this design.'),
        )),
    kitPreviews: options.kitPreviews ?? {
      check: () => Promise.reject(new Error('Design system builds are unavailable.')),
    },
    importProjectImage:
      options.importProjectImage ??
      (() =>
        Promise.reject(
          canvasError('storage_failed', 'Importing project images needs the DROIDEX desktop app.'),
        )),
  };
}

function requireUniqueMcpNames(names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    const normalized = normalizeMcpServerName(name);
    if (seen.has(normalized))
      throw new Error(`DROIDEX MCP server "${name}" has a reserved-name collision.`);
    seen.add(normalized);
  }
}

function arrayItems(result: unknown, key: string): unknown[] {
  const value = isRecord(result) ? result[key] : undefined;
  return Array.isArray(value) ? value : [result];
}

/**
 * Guards an automation's model selection. Custom and BYOK models are absent
 * from the CLI catalog, so an unknown id stays valid and a reasoning level is
 * rejected only when the catalog actually declares the supported levels.
 */
function assertAutomationSelectionSupported(
  modelId: string,
  reasoningEffort: ReasoningEffort,
  models: ModelInfo[],
): void {
  if (!modelId.trim()) throw new Error('Choose a model for this automation.');
  const model = models.find((candidate) => candidate.id === modelId);
  const supported = model?.supportedReasoningEfforts;
  if (model && supported?.length && !supported.includes(reasoningEffort)) {
    throw new Error(
      `${model.displayName} does not support ${reasoningEffort} reasoning. Pick one of: ${supported.join(', ')}.`,
    );
  }
}
