import type { FactoryRuntime, SessionInitResult } from './DroidRuntime.js';
import type { HistoryIndex, PersistedChildSession } from './history.js';
import type { ClientCommand, DroidProfile, ServerEvent, SessionSummary } from '@droidex/protocol';
import type { SessionRegistry } from './SessionRegistry.js';
import type { SessionTimeline } from './SessionTimeline.js';
import type { SessionEventFlow } from './SessionEventFlow.js';
import type { SessionInteractions } from './SessionInteractions.js';
import type { SessionContext } from './SessionContext.js';
import type { SessionCompaction } from './SessionCompaction.js';
import type { ChildParentLease, ChildRuntimeTarget, ChildSettings } from './ChildSessionState.js';
import type { AgentProcessMonitor } from './processes/AgentProcessMonitor.js';
import type { SettledAgent } from './childWaveWake.js';

export interface ChildFileHistorySource {
  isCurrent(): boolean;
  containsProvider(providerSessionId: string): boolean;
  refresh(isSelected: () => boolean): Promise<void>;
}

export type ChildOperation = 'open' | 'loadHistory' | 'send' | 'interrupt' | 'settings';

export type ChildSettingsCommand = Extract<ClientCommand, { type: 'child.updateSettings' }>;

export type ChildSettingsTarget = ChildRuntimeTarget & {
  parentGeneration: number;
  runtimeGeneration: number;
  configurationGeneration?: number;
};

export interface ChildSessionsDependencies {
  runtime: Pick<FactoryRuntime, 'loadSession' | 'processIdOf' | 'isProcessAlive' | 'onProcessExit'>;
  // Child runtimes are tracked under their parent session, so the parent's
  // close takes their processes with it.
  agentProcesses: Pick<
    AgentProcessMonitor,
    'track' | 'untrack' | 'adoptDescendantsAsRoots' | 'noteActivity'
  >;
  registry: Pick<SessionRegistry<ChildParentLease>, 'getLive'>;
  history: Pick<HistoryIndex, 'childSessions' | 'childSession' | 'sessionLaunchSettings'> & {
    // Mirrors HistoryIndex.upsertChildSession: false means the child update is
    // queued behind durability and must not be published yet; true/undefined
    // both mean the update is safe to publish immediately.
    upsertChildSession(child: PersistedChildSession): boolean | undefined;
  };
  timeline: Pick<
    SessionTimeline,
    | 'append'
    | 'appendPrompt'
    | 'appendStatus'
    | 'loadChildHistory'
    | 'flushStreamingFor'
    | 'settleStreaming'
  >;
  eventFlow: Pick<SessionEventFlow, 'beginTurn' | 'applyNotification' | 'applyStreamEvent'>;
  interactions: Pick<SessionInteractions, 'interactionsFor'>;
  context: Pick<SessionContext, 'forgetChild' | 'refresh' | 'startPolling' | 'stopPolling'>;
  compaction: Pick<
    SessionCompaction,
    | 'afterTurn'
    | 'arm'
    | 'cancel'
    | 'forgetChild'
    | 'handleChildNotification'
    | 'rearmModelChangedChild'
    | 'resolveLimit'
  >;
  // True transfers the wave to the parent turn; false retains it for retry.
  onAgentWaveSettled(parentAppSessionId: string, agents: readonly SettledAgent[]): boolean;
  // A harness said something about this agent, so its own record may have grown.
  onAgentReported?(providerSessionId: string): void;
  // A newly spawned Droid child needs launch settings from a file that may
  // have landed on disk before its ID was announced to the watcher.
  onPendingChildFileNeeded?(providerSessionId: string, droidProfile?: DroidProfile): void;
  onParentClosing?(parentAppSessionId: string): void;
  onParentAttached?(parentAppSessionId: string): void;
  resolveDefaultSettings(
    summary: SessionSummary,
    initResult: SessionInitResult,
    role: PersistedChildSession['role'],
  ): ChildSettings;
  isShutdownStarted(): boolean;
  emit(event: ServerEvent): void;
  nextChildSessionId(): string;
  maxOpenSessions: number;
  maxLiveRuntimes: number;
  maxQueuedRuntimes: number;
  childRuntimeIdleMs: number;
  now(): number;
}
