import type { PrWatch, PrWatchEvent } from './pullRequests.js';
import type { ChildSessionSummary, ProviderUsage, SessionSummary } from './sessions.js';
import type { CanvasEvent } from './canvas.js';
import type {
  ComputerUseAppsEvent,
  ComputerUseInstalledEvent,
  ComputerUsePictureEvent,
} from './computerUse.js';
import type { ProjectEvent } from './projects.js';
import type { SuggestionsEvent } from './suggestions.js';
import type { TeammatesEvent } from './teammates.js';
import type { McpServerEvent } from './mcp.js';
import type {
  OutsideSecretCard,
  SecretConnection,
  SecretRequest,
  SecretRun,
  SignInRequest,
} from './secrets.js';
import type { AutomationBridgeEvent } from './automations.js';
import type { BotReply, BotServerEvent } from './bot.js';
import type { LibraryEvent } from './library.js';
import type {
  ContextStatsSnapshot,
  DroidProxyInstallPhase,
  DroidProxyProviderKey,
  DroidProxyStatus,
  EnvironmentReport,
  FactoryDefaultSettings,
  HarnessCliState,
  NativeSessionCandidate,
  NativeSessionExactLookup,
  ProviderStatus,
  SessionHistoryEntry,
  SessionSearchResult,
} from './environment.js';
import type { HarnessCliProvider, NativeImportProvider } from './harnessLists.js';
import type { ProviderMention } from './catalog.js';
import type {
  AgentProcess,
  PermissionRequest,
  SessionQuestion,
  TimedPullRequestUpdate,
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
} from './transcript.js';
import type { BrowserState } from './browser.js';
import type { ChatOrganizationMap, NeedsYouItem } from './sidebar.js';

export type ChildUpdatedEvent =
  | {
      type: 'child.updated';
      parentAppSessionId: string;
      childSessionId: string;
      requestId: string;
      access: 'ready';
      runtimeGeneration: number;
    }
  | {
      type: 'child.updated';
      parentAppSessionId: string;
      childSessionId: string;
      requestId: string;
      access: 'history';
    };

export interface SessionChildEvent {
  type: 'session.child';
  event: 'upserted';
  child: ChildSessionSummary;
  runtimeAvailable: boolean;
  runtimeGeneration: number;
}

export interface ChildErrorEvent {
  type: 'child.error';
  parentAppSessionId: string;
  childSessionId: string;
  operation: 'open' | 'loadHistory' | 'send' | 'interrupt' | 'settings';
  requestId: string | null;
  code: string;
  message: string;
  recoverable: boolean;
}

// ── Sidecar -> Frontend ──────────────────────────────────────────────
// How much of the agent's work a voice session speaks while it runs.
export type VoiceNarration = 'brief' | 'commentary';

export interface WorktreeCleanupResult {
  status: 'removed' | 'removedWithoutReanchor' | 'skipped' | 'failed';
}

export type ServerEvent =
  | CanvasEvent
  | ProjectEvent
  | PrWatchEvent
  | { type: 'voice.answer'; appSessionId: string; sdp: string; attempt: string }
  | { type: 'voice.state'; appSessionId: string; status: 'live' | 'closed' }
  | {
      type: 'voice.transcript';
      appSessionId: string;
      role: 'user' | 'assistant';
      text: string;
      final: boolean;
    }
  | { type: 'voice.voices'; appSessionId: string; voices: string[]; defaultVoice?: string }
  | { type: 'voice.error'; appSessionId: string; message: string }
  | McpServerEvent
  | AutomationBridgeEvent
  | BotServerEvent
  | LibraryEvent
  | { type: 'connection'; status: 'connected' | 'error'; message?: string }
  | {
      type: 'runtime.updated';
      status: { mode: 'cli_auth'; droidPath: string; apiKeyConfigured: boolean };
    }
  | { type: 'env.report'; report: EnvironmentReport }
  | {
      type: 'cli.install.progress';
      phase: 'install' | 'update';
      stream: 'stdout' | 'stderr';
      line: string;
    }
  | { type: 'cli.install.done'; phase: 'install' | 'update'; ok: boolean; exitCode: number }
  | { type: 'harness.cli.report'; clis: HarnessCliState[] }
  | {
      type: 'harness.cli.install.progress';
      provider: HarnessCliProvider;
      stream: 'stdout' | 'stderr';
      line: string;
    }
  | {
      type: 'harness.cli.install.done';
      provider: HarnessCliProvider;
      ok: boolean;
      exitCode: number;
    }
  | {
      type: 'harness.cli.update.done';
      provider: HarnessCliProvider;
      ok: boolean;
      previousVersion?: string;
      version?: string;
    }
  | { type: 'droidproxy.report'; status: DroidProxyStatus }
  | { type: 'droidproxy.login.started'; provider: DroidProxyProviderKey }
  | {
      type: 'droidproxy.account.updated';
      provider: DroidProxyProviderKey;
      id: string;
      enabled: boolean;
      ok: boolean;
      message?: string;
    }
  | {
      type: 'droidproxy.login.done';
      provider: DroidProxyProviderKey;
      ok: boolean;
      cancelled?: boolean;
      message?: string;
    }
  | {
      type: 'droidproxy.install.progress';
      phase: DroidProxyInstallPhase;
      receivedBytes?: number;
      totalBytes?: number;
    }
  | {
      type: 'droidproxy.install.done';
      ok: boolean;
      cancelled?: boolean;
      message?: string;
    }
  | {
      type: 'droidproxy.factoryModels.applied';
      ok: boolean;
      applied: number;
      removed: number;
      backupPath?: string;
      message?: string;
    }
  | { type: 'session.created'; clientRef: string; session: SessionSummary }
  // A copied session, stored and closed; its first send resumes it.
  | { type: 'session.forked'; clientRef: string; session: SessionSummary }
  | { type: 'session.model_update_applied'; appSessionId: string; requestId: string }
  | { type: 'session.autonomy_update_applied'; appSessionId: string; requestId: string }
  | { type: 'session.updated'; session: SessionSummary }
  | {
      type: 'session.steerWithdrawn';
      appSessionId: string;
      steerId: string;
      requestId: string;
      withdrawn: boolean;
      // The prompt's full text and catalog mentions, sent when it was withdrawn.
      text?: string;
      mentions?: ProviderMention[];
    }
  | { type: 'session.closed'; appSessionId: string }
  | { type: 'session.processes'; appSessionId: string; processes: AgentProcess[] }
  | { type: 'sessions.processes'; processes: Record<string, AgentProcess[]> }
  | {
      type: 'sessions.cwdReanchored';
      requestId: string;
      ok: boolean;
      count: number;
      message?: string;
    }
  | {
      type: 'sessions.worktreeRemoved';
      requestId: string;
      result: WorktreeCleanupResult;
    }
  // Null when none of the chats asked for is on this computer any more.
  | { type: 'session.found'; requestId: string; session: SessionSummary | null }
  // "Copy as Markdown" reply: success and failure carry disjoint payloads.
  | {
      type: 'session.markdownExported';
      requestId: string;
      ok: true;
      markdown: string;
    }
  | {
      type: 'session.markdownExported';
      requestId: string;
      ok: false;
      message: string;
    }
  | ChildUpdatedEvent
  | ChildErrorEvent
  | { type: 'event.appended'; event: TranscriptEvent }
  | { type: 'approval.requested'; request: PermissionRequest }
  | { type: 'question.requested'; question: SessionQuestion }
  // A secret or a sign-in an agent waits on the user for; retired with
  // interaction.cancelled. Display only: decisions go through the desktop app.
  | { type: 'secret.requested'; request: SecretRequest }
  | { type: 'secret.run_requested'; run: SecretRun }
  | { type: 'secret.connection_requested'; connection: SecretConnection }
  | { type: 'secret.sign_in_requested'; signIn: SignInRequest }
  // The same for an agent outside DROIDEX; retired with secret.outside_closed.
  | { type: 'secret.outside_opened'; card: OutsideSecretCard }
  | { type: 'secret.outside_closed'; requestId: string }
  // Removes a settled or abandoned approval or question.
  | {
      type: 'interaction.cancelled';
      appSessionId: string;
      requestId: string;
      answeredByUser?: true;
    }
  // A question answered outside its chat, so the window stops asking it.
  | { type: 'question.answered'; appSessionId: string; requestId: string }
  | {
      type: 'context.updated';
      appSessionId: string;
      sourceSessionId: string;
      parentAppSessionId?: string;
      childSessionId?: string;
      stats: ContextStatsSnapshot;
      breakdown?: unknown;
    }
  | {
      type: 'catalog.updated';
      catalog: 'models' | 'skills';
      items: unknown[];
      providerSessionId?: string | null;
    }
  | { type: 'provider.status'; statuses: ProviderStatus[] }
  | { type: 'usage.updated'; usage: ProviderUsage }
  | { type: 'settings.defaults'; defaults: FactoryDefaultSettings }
  | {
      type: 'error';
      code?: string;
      clientRef?: string;
      // Echoed from the offending command when it carried one, so requesters
      // can tell their own failure apart from a foreign command's.
      requestId?: string;
      appSessionId?: string;
      providerSessionId?: string;
      message: string;
      recoverable?: boolean;
    }
  | SessionChildEvent
  | {
      type: 'sessions.list';
      sessions: SessionSummary[];
      // True only for an unfiltered catalog of every session the sidecar knows.
      catalogComplete?: boolean;
      // Set once on upgrade when outside Droid CLI sessions were removed from
      // the sidebar, cache, and index so the UI can show one short notice.
      outsideDroidSessionsPruned?: number;
    }
  | {
      type: 'session.history';
      appSessionId: string;
      childSessionId?: string;
      transcripts: TranscriptEvent[];
      childSessions?: ChildSessionSummary[];
      // Latest primary notice per PR across the full chain on initial history load.
      pullRequestUpdates?: TimedPullRequestUpdate[];
      mode?: 'replace' | 'prepend' | 'refresh' | 'slice';
      olderCursor?: string;
      // Full-session turn outline for paged primary sessions so the piano rail
      // and virtualized skeleton timeline are complete from initial open.
      turnOutline?: TranscriptTurnOutline[];
      // Inclusive 0-based turn range hydrated by a mode: 'slice' response.
      turnRange?: TranscriptTurnRange;
      // Restore telemetry: how many transcript events this page delivered and
      // whether older history remains to page in. Lets the client show an
      // explicit restoring/partial/complete state instead of guessing.
      loadedCount?: number;
      hasMore?: boolean;
    }
  | {
      type: 'session.history.error';
      appSessionId: string;
      childSessionId?: string;
      message: string;
      // Set when a random-access turn-slice fetch failed so the client can
      // settle and retry that slice without marking the session failed.
      turnRange?: TranscriptTurnRange;
    }
  | {
      type: 'sessions.searchResults';
      requestId: string;
      results: SessionSearchResult[];
      indexingIncomplete: boolean;
    }
  | {
      type: 'sessions.nativeList';
      requestId: string;
      sessions: NativeSessionCandidate[];
      exactLookup?: NativeSessionExactLookup;
      /** Harnesses yet to answer. The whole list follows under the same request. */
      stillReading?: NativeImportProvider[];
      /** Harnesses that failed to list theirs. */
      unread?: NativeImportProvider[];
    }
  | {
      type: 'sessions.nativeImported';
      requestId: string;
      ok: true;
      session: SessionSummary;
      alreadyImported?: boolean;
    }
  | {
      type: 'sessions.nativeImported';
      requestId: string;
      ok: false;
      message: string;
    }
  | { type: 'history.persistenceRecovered' }
  | { type: 'history.list'; sessions: SessionHistoryEntry[] }
  | { type: 'browser.updated'; state: BrowserState }
  /** Every chat's organization; `imported` once a window's older saved copy was taken in. */
  | { type: 'chats.organization'; chats: ChatOrganizationMap; imported: boolean }
  | ComputerUseAppsEvent
  | ComputerUseInstalledEvent
  /** The project folders whose apps agents may build and use in the simulator, on each change too. */
  | { type: 'simulator.folders'; folders: string[] }
  | SuggestionsEvent
  | TeammatesEvent
  | ComputerUsePictureEvent
  /** Every Needs You item, sent on each change and to a window that connects. */
  | { type: 'needsYou.items'; items: NeedsYouItem[] }
  | {
      type: 'browser.closed';
      appSessionId: string;
      /** Closed with the chat's runtime, not by the user: the pane stays open for a new page. */
      keepPane?: boolean;
    }
  | { type: 'browser.error'; appSessionId?: string; message: string };

export const BRIDGE_PROTOCOL_VERSION = 18 as const;

export interface SequencedServerEvent {
  seq: number;
  event: ServerEvent;
}

export interface ServerEventBatch {
  type: 'events.batch';
  generation: string;
  firstSeq: number;
  lastSeq: number;
  events: SequencedServerEvent[];
}

export interface PersistenceRecovery {
  durable: boolean;
  hadUnflushedWork: boolean;
  message?: string;
  unavailableReason?: string;
  searchUnavailableReason?: string;
}

export interface InterruptedSessionRecord {
  appSessionId: string;
  childSessionId?: string;
  reason: string;
}

/** The event that puts a chat's secret card on screen: one to paste, a use of saved ones, or a sign-in. */
export type SecretCardEvent = Extract<
  ServerEvent,
  {
    type:
      | 'secret.requested'
      | 'secret.run_requested'
      | 'secret.connection_requested'
      | 'secret.sign_in_requested';
  }
>;

export interface BridgeRuntimeSnapshot {
  prWatches?: PrWatch[];
  runtime: { mode: 'cli_auth'; droidPath: string; apiKeyConfigured: boolean };
  sessions: SessionSummary[];
  children: ChildSessionSummary[];
  processes: Record<string, AgentProcess[]>;
  persistence: PersistenceRecovery;
  interrupted: InterruptedSessionRecord[];
  /** What still waits on the user, for a window that missed the event asking it. */
  approvals: PermissionRequest[];
  questions: SessionQuestion[];
  secrets: SecretCardEvent[];
}

export interface BridgeResetMessage {
  type: 'bridge.reset';
  generation: string;
  lastSeq: number;
  reason: 'invalid_resume';
}

export interface BridgeSnapshotMessage {
  type: 'bridge.snapshot';
  generation: string;
  lastSeq: number;
  /** `no_cursor`: a page that has seen nothing yet, such as one just loaded. */
  reason: 'generation_changed' | 'replay_unavailable' | 'no_cursor';
  snapshot: BridgeRuntimeSnapshot;
}

export type ServerWireMessage =
  | Extract<ServerEvent, { type: 'error' }>
  | ComputerUsePictureEvent
  | LibraryEvent
  | BotReply
  | ServerEventBatch
  | BridgeResetMessage
  | BridgeSnapshotMessage;
