import {
  teammateOf,
  type PrWatchEvent,
  type ServerEvent,
  type TimedPullRequestUpdate,
} from '@droidex/protocol';
import { withPullRequestUpdates } from '../lib/pullRequestNews';
import type { ReactNode } from 'react';
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { bridge } from '../lib/bridge';
import type { ChatExecutionMode } from '../lib/chatWorkspace';
import { updateCompactionSettings } from '../lib/commands';
import { reducePrInbox, type PrInboxAction } from '../features/pull-requests/lib/prInboxState';
import {
  reducePrReview,
  type PrReviewAction,
  type PrReviewSlice,
} from '../features/pull-requests/lib/prReviewState';
import {
  activeDraftTileId,
  composeOrigin,
  enteredPlaceNavigation,
  showView,
  withComposeTileClosed,
  type ComposeOrigin,
} from '../features/tabs/tabNavigation';
import { activeTabDraft, loadTabStrip } from '../features/tabs/tabStorage';
import {
  activeProduct,
  chatsOnScreen,
  fillsTab,
  isChatInView,
  newDraft,
  reduceTabStrip,
  selectedChats,
  withoutChats,
  withoutOtherTabsShowing,
  type ProductMode,
  type TabAction,
  type TabStrip,
} from '../features/tabs/tabStrip';
import { reduceVoice, type VoiceAction, type VoiceSessions } from '../features/voice/voiceSessions';
import { removeCustomTheme, upsertCustomTheme, type ThemePreset } from '../lib/theme';
import { loadCustomThemes, loadTheme, type ThemeConfig } from './persistedThemePreferences';
import {
  loadCompactionModel,
  loadDefaultVoice,
  loadKnownVoices,
  loadDiffView,
  loadHarnessModels,
  loadImagePasteQuality,
  loadLiveEnterBehavior,
  loadNarrationMode,
  loadPersistedUiState,
  loadReviewScope,
  loadSessionLastSeen,
  loadShortcutBindings,
  loadSideChatPlacement,
  loadWorkspaceCwds,
  type DiffViewMode,
  type HarnessModels,
  type LiveEnterBehavior,
  type MainView,
  type SideChatDefaultPlacement,
} from './persistedUiPreferences';
import type { ShortcutAction, ShortcutBindings } from '../lib/shortcuts';
import type { DesignModes } from './designModeState';
import type {
  BotSuggestedTask,
  AgentProcess,
  Autonomy,
  ContextWindowTokens,
  SessionLineage,
  SessionSummary,
  TranscriptEvent,
  TranscriptTurnOutline,
  TranscriptTurnRange,
  PermissionRequest,
  SessionQuestion,
  NeedsYouItem,
  HiddenTask,
  LastGuess,
  SuggestionSettings,
  SuggestionsEvent,
  ModelInfo,
  ProviderKind,
  ProviderStatus,
  ProviderUsage,
  ChildSessionSummary,
  SkillInfo,
  ContextStatsSnapshot,
  BrowserState,
  VoiceNarration,
  OutsideSecretCard,
} from '@droidex/protocol';
import { addWorkspaceCwd, removeWorkspaceCwd, reorderWorkspaceCwds } from '../lib/workspaces';
import type { QueuedPrompt } from '../lib/promptQueue';
import { createOrderedActionBatcher } from './orderedActionBatcher';
import {
  createStreamingPublicationBatcher,
  type StreamingPublicationBatcher,
} from './streamingPublicationBatcher';
import { isDeferrableOffScreenTranscript } from './streamingPublication';
import { applyHistoryServerEvent } from '../lib/historyHealth';
import { adaptEvent, toastMessageForEvent } from './storeEvents';
import { loadDefaultPermissionMode } from '../lib/permissionSemantics';
import type { SessionTurnHistory } from '../lib/transcriptTurnOutline';
import type { PendingModelUpdate } from '../lib/pendingModelSettings';
import { loadDraftProvider } from '../features/providers/providerDraft';
import { loadToolActivity, type ToolActivitySettings } from '../lib/toolActivity';
import {
  compactionSettingsSnapshot,
  loadCompactionTokenLimit,
  loadCompactionTokenLimitPerModel,
} from '../lib/compactionSettings';
import { sanitizeForLog } from '../lib/sensitiveLogRedaction';
import {
  localSessionsAwaitingCatalog,
  sameSessionsExceptTelemetry,
  sessionIsLive,
} from '../lib/sessions';
import { noteStoreCommitted, discardPendingBridgeEvent } from '../lib/rendererPerf';
import {
  isChatHidden,
  loadChatMetadata,
  linkChatsPullRequest,
  refreshPullRequestLinks,
  markDesignChat,
  type ChatPullRequest,
  type ChatMetadataMap,
  chatOrganization,
  withChatOrganization,
} from '../lib/chatMetadata';
import type { PrWatches } from '../lib/prWatches';
import { createSnapshotScheduler, loadSessionSnapshot } from '../lib/sessionSnapshot';
import { createComposerSeed, type ComposerSeed } from '../lib/composerReset';
import { pushToast, toast } from '../lib/toast';
import { type DiffScope } from '../types/vcs';
import { removeSessionPanel, type UtilityPanelState } from '../lib/utilityPanel';
import type { SideChatPanel } from '../lib/sideChats';
import type { FileChange } from '../lib/diff';
import type { ImagePasteQuality } from '../lib/images';
import { estimateTranscriptCost, VIEWPORT_TRANSCRIPT_POLICY } from '../lib/transcriptWindow';
import {
  enforceInactiveTranscriptCache,
  withInactiveTranscriptVisit,
} from '../lib/inactiveTranscriptCache';
import {
  appendTranscriptEvent,
  applyMemoryPressureRelease,
  releaseSessionTranscriptWindow,
} from '../lib/transcriptStoreMemory';
import { type TranscriptMutation } from '../lib/transcriptMutation';
import {
  reduceSessions,
  withInactiveTranscriptTileVisits,
  type SessionsAction,
} from './storeSessions';
import { closeLiveChat, withChatsSeen, withTilesSeen } from './storeSessionNavigation';
import { withoutKey } from '../lib/records';
import { reduceSessionChildren } from './storeSessionChildren';
import { reduceStoreActionBatch } from './storeActionBatch';
import { reduceAgentSettings, type AgentSettingsAction } from './storeAgentSettings';
import {
  reduceSessionInteractions,
  type PendingSecret,
  type SessionInteractionsAction,
} from './storeSessionInteractions';
import { reduceOutsideSecrets, type OutsideSecretsAction } from './storeOutsideSecrets';
import { reduceSideChats, withFailedSideChatStart, type SideChatAction } from './storeSideChats';
import { reduceQueue, type QueueAction } from './storeQueue';
import { reduceUtilityPanels, type UtilityPanelsAction } from './storeUtilityPanels';
import { persistStoreChanges } from './storePersistence';
import { loadFoundTasks, type FoundTasks } from '../features/suggestions/taskStorage';
import {
  reduceComposerDraftWrite,
  reduceComposerDraftsHydrate,
  withoutChatComposerDrafts,
  useComposerDraftStoreEffects,
  withoutLeftDrafts,
  type ComposerDraftWriteAction,
} from './storeComposerDrafts';
import {
  markComposerDraftRemoved,
  type ComposerDraftHydrationMarks,
  type ComposerDraftKey,
  type ComposerDrafts,
} from '../features/composer-drafts/composerDrafts';
import { settleComposerDraftLifecycle } from '../features/composer-drafts/composerDraftLifecycle';
import { SIDEBAR_DEFAULT_WIDTH_PX, clampSidebarWidth } from '../lib/sidebarWidth';
import {
  reduceChildSession,
  releaseInactiveChildTranscript,
  type ChildHistoryState,
  type ChildRuntimeState,
  type ChildSessionAction,
  type ChildSessionInfo,
  type SessionRestore,
} from './storeChildSession';
import {
  reduceSessionHistory,
  reduceSessionHistoryFailed,
  reduceSessionHistoryLoadingOlder,
  reduceSessionRestoreStart,
} from './storeSessionRestore';

export type { ImagePasteQuality } from '../lib/images';

/** What a design draft's next prompt owes Canvas (spec §4). */
export interface CanvasDraft {
  /** Null asks for a new canvas; otherwise the chat joins that one. */
  canvasId: string | null;
}

/** The pane to open once this submitted Design create names its chat. */
export interface CanvasChatRequest {
  /** Null until `session.created` names the chat this request made. */
  appSessionId: string | null;
}

/** When the reader last saw a chat they opened with unread replies, and when they opened it. */
export interface UnreadMark {
  appSessionId: string;
  lastSeenAt: number;
  openedAt: number;
}

export interface AppState {
  /** Every watched pull request, by its canonical URL. */
  prWatches: PrWatches;
  // What chats started by other chats wait on the user for, as the sidecar
  // lists it; each starter shows its own in a Needs You list.
  needsYou: NeedsYouItem[];
  // Null until the sidecar, which owns them, has sent them.
  suggestionSettings: SuggestionSettings | null;
  /** Null until the sidecar has asked for one since it started. */
  lastGuess: LastGuess | null;
  /** What was learned of how the user works, as Settings last asked for it. */
  habits: string[];
  /** Work the chats of a folder's repository left open. */
  suggestedTasks: FoundTasks;
  /** The best of every repository, for Bot's panel. */
  botTasks: readonly BotSuggestedTask[];
  hiddenTasks: HiddenTask[];
  /** The next prompt guessed for a chat, by app session id. In Bot's chat several, best first. */
  promptPredictions: Partial<Record<string, readonly string[]>>;
  pullRequestUpdates: Partial<Record<string, ReadonlyMap<string, TimedPullRequestUpdate>>>;
  // Connection
  connection: 'idle' | 'connecting' | 'connected' | 'error';
  connectionError?: string;

  // Sessions domain
  sessions: Record<string, SessionSummary>;
  sessionOrder: string[];
  // Ids vouched for by the last authoritative listing: the boot snapshot
  // before the first SESSION_LIST, then the sessions of the most recent
  // SESSION_LIST. A SESSION_LIST prunes confirmed rows it no longer reports,
  // so a session deleted outside the app disappears on the next list push.
  // Rows added locally this run (SESSION_CREATED/SESSION_UPDATED) are not in
  // the set and survive lists that do not mention them yet.
  listConfirmedSessionIds: string[] | null;
  activeAppSessionId: string | null;
  // appSessionId -> last time the user viewed it. A session reads as "unread" when
  // its updatedAt (latest model activity) is newer than this. Internal only:
  // surfaced as a bold row in the sidebar, never shown as a timestamp.
  sessionLastSeen: Record<string, number>;
  // The Bot's chat covers the open chats, so what reaches them is not seen.
  chatsCovered: boolean;
  // The chat opened with replies its reader had not seen. Its transcript marks
  // where the new replies start until the reader leaves the chat or writes in it.
  unreadMark: UnreadMark | null;
  // App-level pin/archive/delete organization per chat. Pure renderer metadata,
  // persisted in localStorage; the harness session data is never touched.
  chatMetadata: ChatMetadataMap;
  transcripts: Record<string, TranscriptEvent[]>;
  // Exact provenance for the latest transcript change. Derived renderers use
  // the revision chain to update a safe suffix or rebuild on any uncertainty.
  transcriptMutations: Record<string, TranscriptMutation>;
  // Relative retained-payload estimate for each in-memory transcript window.
  // This is budgeting telemetry, not a claim about exact V8 heap bytes.
  transcriptRetainedCost: Record<string, number>;
  // Primary transcript viewport state. Normal eviction is allowed only after
  // the viewport is bottom-pinned; scrolled-up reading stays resident.
  transcriptViewportPinned: Partial<Record<string, boolean>>;
  // Most-recently inactive first. This is cache eviction order only; unread
  // state stays owned by sessionLastSeen.
  inactiveTranscriptOrder: string[];
  childSessions: Record<string, Record<string, ChildSessionInfo>>;
  agentsWorkingByParent: Partial<Record<string, true>>;
  historyLoaded: Record<string, boolean>;
  // Cursor for the next older page of primary-session scrollback;
  // undefined/absent once the oldest compaction segment has been loaded.
  historyCursor: Record<string, string | undefined>;
  // Whether an older-history page is currently in flight (prevents duplicate
  // prefetches while the user keeps scrolling up).
  historyLoadingOlder: Record<string, boolean>;
  // Full-session turn outline and hydrated slice ranges for paged primary chats.
  historyTurnOutline: Partial<Record<string, SessionTurnHistory>>;
  // Explicit transcript-restore state per session: whether the initial replay
  // is loading, partially loaded (older pages remain), fully loaded, or failed.
  // Lets the chat show an honest restoring/partial/retry surface instead of a
  // blank or silently truncated transcript (#29).
  sessionRestore: Partial<Record<string, SessionRestore>>;
  // Child transcripts share the parent event array for live rendering, but
  // each logical child owns an independent persisted-history cursor and
  // viewport lifecycle.
  childHistory: Record<string, Record<string, ChildHistoryState>>;
  childRuntime: Record<string, Record<string, ChildRuntimeState>>;
  // Pending permission requests are scoped to the session that asked, so a
  // request from one chat never appears (or gets answered) in another.
  pendingPermissions: Partial<Record<string, PermissionRequest[]>>;
  // Same scoping for AskUser questions: keyed by the asking session.
  pendingQuestions: Partial<Record<string, SessionQuestion[]>>;
  // Secret requests and runs, keyed by the asking session. Display only: the
  // answers go to the desktop app, never through this store.
  pendingSecrets: Partial<Record<string, PendingSecret[]>>;
  // Cards from agents outside DROIDEX, and whether their sheet is open.
  outsideSecrets: OutsideSecretCard[];
  outsideSecretsShown: boolean;
  contextStats: {
    primary: Record<string, ContextStatsSnapshot>;
    child: Record<string, Record<string, ContextStatsSnapshot>>;
  };
  specPlans: Record<string, string>; // latest ExitSpecMode plan per session
  // Persisted spec per session (file path + rendered content). Survives exiting
  // spec mode so the inline card, mermaid, and the wiki reader stay available.
  sessionSpecs: Record<string, { path?: string; title: string; content: string }>;
  // Which session's spec is open in the full wiki reader (null = closed).
  specWikiAppSessionId: string | null;
  // Held locally until the current turn finishes, then delivered one at a time.
  promptQueue: Record<string, QueuedPrompt[]>;
  // Committed composer drafts keyed chat:<appSessionId> or draft:<tileId>.
  composerDrafts: ComposerDrafts;
  // In-memory rekeys from an unsent draft tile to the chat it became. Async
  // paste work uses these to settle into the surviving key.
  composerDraftAliases: Partial<Record<string, ComposerDraftKey>>;
  // Dev-server / background processes reported by the daemon per session.
  // Runtime-only: not persisted.
  agentProcesses: Record<string, AgentProcess[]>;

  // UI flags
  rightPanelOpen: boolean;
  utilityPanels: Record<string, UtilityPanelState>;
  // Ephemeral full-row utility expansion; stored here because transcript
  // visibility depends on whether an expanded browser covers a floating side chat.
  expandedUtilityPaneAppSessionId: string | null;
  // The canvas each chat is attached to, as the sidecar last reported it. A
  // missing entry means nobody has asked yet. The manifest owns the attachment,
  // so this is only what keeps a reopened Canvas pane from blinking through its
  // empty state; everything else about a canvas is feature-local.
  canvasAttachments: Record<string, string | null>;
  // The pane requests a Design send has handed to a create request, keyed
  // by that request's `clientRef`. `appSessionId` is null until `session.created`
  // names the chat. Navigation and later drafts never touch one: only its own
  // settlement, a create that failed, or deleting its chat discharges it.
  canvasChatRequests: Record<string, CanvasChatRequest>;
  // The chat Chat returns to after a visit to Design, captured on the way in so
  // the design draft cannot lose it (spec §4). Runtime-only: a restarted window
  // in Design has no chat to go back to.
  chatModeAppSessionId: string | null;
  // The Review diff tab: a wide right-side pane, opened from the Context panel's
  // changes button. Scope + view mode persist; open state is per-session — we
  // track the session it was opened for so switching chats doesn't carry it over.
  reviewOpenAppSessionId: string | null;
  reviewScope: DiffScope;
  // A file path the Review pane should jump to once its list loads, set when a
  // per-turn changes summary (or diff card) is clicked. Cleared after the jump.
  reviewFocusPath: string | null;
  // The change captured in the transcript when the focus request came from a
  // diff card. Review falls back to rendering it when no git scope lists the
  // file (folderless session, or the edit was reverted since the turn).
  reviewFocusChange: FileChange | null;
  // Generation counter for focus requests: every OPEN_REVIEW_AT bumps it so
  // the Review pane can tell a fresh click apart from a re-render of the
  // previous request (a repeated click must re-arm the scope-fallback dedupe).
  reviewFocusRequestId: number;
  diffView: DiffViewMode;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  sidebarProjectsCollapsed: boolean;
  mainView: MainView;
  // The Project the 'project' view shows; kept while another view is in front.
  activeProjectId: string | null;
  // The teammate the 'teammates' view shows; null until one was opened.
  activeTeammateId: string | null;
  // The one chat of that teammate's shown in place of its conversation.
  activeTeammateWorkId: string | null;
  // The view it was opened from.
  activeTeammateWorkFrom: MainView;
  // The chats a Project or Teammates conversation is showing.
  projectFeeds: string[];
  // Header tabs. The active tab's page, or its focused tile, is the live one
  // above (mainView, activeAppSessionId, draftChat); see features/tabs/tabStrip.
  tabStrip: TabStrip;
  automationEditorRequest: AutomationEditorRequest | null;
  // Counts each time Library is asked for; the next one starts on its first page.
  libraryVisit: number;
  prWorkspaceCwd: string | null;
  prWorkspaceNumber: number | null;
  prBacklogIds: string[];
  prReviewDrafts: PrReviewSlice['prReviewDrafts'];
  specMode: boolean;
  settingsOpen: boolean;
  /** Where Settings opens when something outside it asks for a specific place. */
  settingsRequest: SettingsRequest | null;
  commandPaletteOpen: boolean;
  importSessionOpen: boolean;
  theme: ThemeConfig;
  // User-saved theme presets (built-ins live in lib/theme). Persisted to
  // localStorage; the active one is referenced by theme.presetId.
  customThemes: ThemePreset[];
  draftChat: {
    cwd: string;
    executionMode: ChatExecutionMode;
    branch?: string;
    /**
     * A design draft: its chat attaches to this canvas, or to a new one when
     * `canvasId` is null. It travels with the draft's tab (spec §4).
     */
    canvas?: CanvasDraft;
  } | null;
  // Persisted app-wide default autonomy for new sessions. Owned by Settings;
  // factory-default reloads and draft/session changes never overwrite it.
  defaultAutonomy: Autonomy;
  // How much detail chat tool activity renders: one aggregate line per run
  // (compact), one line per tool (balanced), or lines with bodies inline
  // (detailed); plus whether folded diff runs default to expanded.
  toolActivity: ToolActivitySettings;
  // Autonomy override for the current unsent draft. Null means no picked level;
  // the composer applies the surface's default. Reset with the draft lifecycle.
  draftAutonomy: Autonomy | null;
  // Fast mode the current unsent draft will be created with. A new chat never
  // inherits it, so it resets with the rest of the draft lifecycle.
  draftFastMode: boolean;
  // Context window the current unsent draft will be created with. Null means
  // the provider's own, and it resets with the rest of the draft lifecycle.
  draftContextWindowTokens: ContextWindowTokens | null;
  // Only the latest request can settle the autonomy shown ahead of confirmation.
  pendingAutonomy: Partial<Record<string, { requestId: string; autonomy: Autonomy }>>;
  // Chat model/effort changes shown ahead of confirmation, keyed by appSessionId.
  pendingModelUpdates: Partial<Record<string, PendingModelUpdate>>;
  // One-shot text seeded into a composer (welcome-screen suggestion cards,
  // saved-note clicks, the browser's prompt box), in arrival order. Each seed
  // belongs to one chat, or one new-chat draft, and waits until its composer
  // takes it.
  composerSeeds: ComposerSeed[];
  workspaceCwds: string[];
  // Per-session browser-pane open state, keyed by browser key (the chat/session
  // id). Presence means "open"; absence means "closed". Persisted so a session
  // resumes where it left off after an app restart, unless it was fully closed.
  browsers: Record<string, BrowserState>;
  browserErrors: Record<string, string>;
  browserGlobalError?: string;
  designModes: DesignModes;
  // Live voice conversations, keyed by appSessionId. Never persisted: a voice
  // session ends with the window that held it.
  voiceSessions: VoiceSessions;

  // Models, and the model each harness starts a new chat on.
  models: ModelInfo[];
  harnessModels: HarnessModels;

  // What each provider can do for the user right now, as last reported by the
  // sidecar, and the provider the next new session is created on. The draft
  // pick is sticky: it survives session switches and restarts.
  providerStatuses: ProviderStatus[];
  draftProvider: ProviderKind;
  // Each harness account's usage, as the sidecar last reported it.
  usage: Partial<Record<ProviderKind, ProviderUsage>>;

  // Global compaction model applied to every session. 'current-model' = use
  // each session's active model; otherwise a specific model id.
  compactionModel: string;

  // Global default compaction token limit applied to every session. Undefined
  // means "use Factory's model-dependent default".
  compactionTokenLimit?: number;
  // Per-model overrides for the compaction token limit, keyed by model id.
  compactionTokenLimitPerModel: Record<string, number>;
  // Bumped on every compaction-settings change (including clears that leave
  // the values structurally identical, e.g. undefined -> cleared undefined) so
  // the push effect always re-fires and the sidecar snapshot never goes stale.
  compactionSettingsRev: number;
  liveEnterBehavior: LiveEnterBehavior;
  // Fidelity tier for images pasted or dropped into the composer.
  imagePasteQuality: ImagePasteQuality;
  // Voice mode: which voice speaks, and how much of the work it narrates while
  // the agent runs. An empty voice leaves the choice to the harness.
  defaultVoice: string;
  /** The voices the harness last reported, for the picker in Settings. */
  knownVoices: string[];
  narrationMode: VoiceNarration;
  // Chord bound to each rebindable app action (see lib/shortcuts).
  shortcutBindings: ShortcutBindings;

  // Skills catalog (for / invocation)
  skills: SkillInfo[];
  skillsProviderSessionId?: string | null;

  // Attachments for the first message of a not-yet-created session, keyed by clientRef.
  // `origin` is the place the compose was sent from; its chat opens there. It
  // is null once that tile has closed.
  pendingCompose: Partial<
    Record<
      string,
      { text: string; skills: string[]; files: string[]; origin: ComposeOrigin | null }
    >
  >;
  // Where each send was made from while it prepares, before it has a pending
  // compose, keyed by hold id. Null once that tile has closed.
  heldComposeOrigins: Partial<Record<string, ComposeOrigin | null>>;
  // Bounded settlement identity for the latest successful foreground create.
  // PromptInput uses it to distinguish that activation from a failure followed
  // by the user selecting an unrelated existing session.
  lastCreatedSessionRequest: { clientRef: string; appSessionId: string } | null;
  // Forks this renderer asked for and has not heard back about, keyed by clientRef.
  pendingForks: Partial<Record<string, PendingFork>>;
  // Each session's side-chat surface, keyed by the session they branch from.
  sideChats: Partial<Record<string, SideChatPanel>>;
  sideChatDefaultPlacement: SideChatDefaultPlacement;
}

// `prompt` is the copy's first message, which the sidecar sends once it exists.
interface PendingFork {
  kind: SessionLineage['kind'];
  sourceAppSessionId: string;
  prompt?: string;
}

export type Action =
  | PrWatchEvent
  | { type: 'BATCH'; actions: Action[] }
  // Connection
  | {
      type: 'SET_CONNECTION';
      status: 'idle' | 'connecting' | 'connected' | 'error';
      message?: string;
    }

  // Session lifecycle
  | { type: 'SESSION_CREATED'; clientRef: string; session: SessionSummary }
  | { type: 'FORK_REQUESTED'; clientRef: string; fork: PendingFork }
  | { type: 'SESSION_FORKED'; clientRef: string; session: SessionSummary }
  | SideChatAction
  | {
      type: 'SET_PENDING_COMPOSE';
      clientRef: string;
      text: string;
      skills: string[];
      files: string[];
      // The hold whose place the compose takes, read here rather than by the
      // caller so a tile closed in the meantime is already forgotten.
      originHoldId: string | null;
      // The draft captured by this send, before asynchronous preparation.
      canvas?: CanvasDraft;
    }
  // A send holds the place it was made from until its pending compose takes it.
  | { type: 'HOLD_COMPOSE_ORIGIN'; holdId: string }
  | { type: 'RELEASE_COMPOSE_ORIGIN'; holdId: string }
  | { type: 'SESSION_UPDATED'; session: SessionSummary }
  | { type: 'SESSION_CLOSED'; appSessionId: string }
  | { type: 'SESSION_PROCESSES'; appSessionId: string; processes: AgentProcess[] }
  | { type: 'SESSIONS_PROCESSES'; processes: Record<string, AgentProcess[]> }
  // What the app keeps per chat; see lib/chatMetadata. The user's organization
  // arrives from the sidecar, which owns it; organizeChat sends changes.
  | { type: 'LINK_CHATS_PR'; appSessionIds: readonly string[]; cwd: string; pr: ChatPullRequest }
  | { type: 'SET_CHAT_METADATA'; chatMetadata: ChatMetadataMap }
  | Extract<ServerEvent, { type: 'chats.organization' }>
  | Extract<ServerEvent, { type: 'needsYou.items' }>
  | SuggestionsEvent
  // A chat shown through Design opens as a design from then on.
  | { type: 'MARK_DESIGN_CHAT'; appSessionId: string }
  | {
      type: 'SESSION_CHILD';
      child: ChildSessionSummary;
      runtimeAvailable: boolean;
      runtimeGeneration: number;
    }
  | ChildSessionAction
  | {
      type: 'CONTEXT_UPDATED';
      appSessionId: string;
      sourceSessionId: string;
      parentAppSessionId?: string;
      childSessionId?: string;
      stats: ContextStatsSnapshot;
    }
  | { type: 'SESSION_TRANSCRIPT'; event: TranscriptEvent }
  | { type: 'TRANSCRIPT_VIEWPORT'; appSessionId: string; pinned: boolean }
  | { type: 'TRANSCRIPT_RELEASE_VIEWPORT'; appSessionId: string }
  | { type: 'MEMORY_PRESSURE' }
  | ComposerDraftWriteAction
  | {
      type: 'COMPOSER_HYDRATE';
      merge: (current: ComposerDrafts, marks: ComposerDraftHydrationMarks) => ComposerDrafts;
    }
  | QueueAction
  | SessionInteractionsAction
  | OutsideSecretsAction
  | {
      type: 'SESSION_ERROR';
      appSessionId?: string;
      providerSessionId?: string;
      message: string;
    }
  | { type: 'SESSION_CREATE_FAILED'; clientRef: string; message: string }
  | {
      type: 'SESSION_LIST';
      sessions: SessionSummary[];
      catalogComplete?: boolean;
    }
  | {
      type: 'SESSION_HISTORY';
      appSessionId: string;
      childSessionId?: string;
      transcripts: TranscriptEvent[];
      childSessions?: ChildSessionSummary[];
      pullRequestUpdates?: TimedPullRequestUpdate[];
      mode?: 'replace' | 'prepend' | 'refresh' | 'slice';
      olderCursor?: string;
      turnOutline?: TranscriptTurnOutline[];
      turnRange?: TranscriptTurnRange;
      loadedCount?: number;
      hasMore?: boolean;
    }
  | { type: 'SESSION_RESTORE_START'; appSessionId: string }
  | {
      type: 'SESSION_HISTORY_FAILED';
      appSessionId: string;
      childSessionId?: string;
      message: string;
      turnRange?: TranscriptTurnRange;
    }
  | { type: 'SESSION_HISTORY_LOADING_OLDER'; appSessionId: string }

  // UI
  | { type: 'SET_ACTIVE_SESSION'; id: string | null }
  | { type: 'MARK_ALL_SESSIONS_READ'; seenAt: number }
  | { type: 'CHATS_COVERED'; covered: boolean; at: number }
  | UtilityPanelsAction
  | { type: 'SET_UTILITY_PANE_EXPANDED'; appSessionId: string | null }
  | { type: 'SET_CANVAS_ATTACHMENT'; appSessionId: string; canvasId: string | null }
  // The design bootstrap finished with this chat, either way; it must not run again.
  | { type: 'CANVAS_CHAT_SETTLED'; appSessionId: string }
  | { type: 'SET_PRODUCT_MODE'; mode: ProductMode }
  | { type: 'SET_DRAFT_PRODUCT'; mode: ProductMode }
  | { type: 'TOGGLE_COMMAND_PALETTE' }
  | { type: 'CLOSE_COMMAND_PALETTE' }
  | { type: 'OPEN_SIDEBAR_SEARCH' }
  | { type: 'OPEN_IMPORT_SESSION' }
  | { type: 'CLOSE_IMPORT_SESSION' }
  | { type: 'TOGGLE_SIDEBAR' }
  | { type: 'COLLAPSE_SIDEBAR' }
  | { type: 'SET_SIDEBAR_WIDTH'; widthPx: number }
  | { type: 'TOGGLE_SIDEBAR_PROJECTS' }
  | { type: 'TOGGLE_SETTINGS' }
  | { type: 'OPEN_SETTINGS'; request: SettingsRequest }
  | { type: 'OPEN_AUTOMATIONS'; automationId?: string }
  | { type: 'CLOSE_AUTOMATIONS' }
  | { type: 'OPEN_PROJECT'; projectId: string }
  | { type: 'PROJECT_FEED_SHOWN'; appSessionId: string; shown: boolean }
  | { type: 'AUTOMATION_EDITOR_REQUEST_HANDLED'; requestId: number }
  | { type: 'OPEN_LIBRARY' }
  // Without an id, the teammate shown last.
  | { type: 'OPEN_TEAMMATES'; teammateId?: string; workId?: string }
  | { type: 'CLOSE_TEAMMATES' }
  | { type: 'OPEN_PROFILE' }
  | { type: 'CLOSE_PROFILE' }
  | { type: 'CLOSE_LIBRARY' }
  | PrInboxAction
  | PrReviewAction
  | TabAction
  // A chat dropped on a tile's center shows in that tile; a null tile is the
  // whole page of a tab that is not split.
  | { type: 'DROP_CHAT'; tileId: string | null; appSessionId: string }
  | VoiceAction
  | {
      type: 'START_CHAT';
      cwd: string;
      executionMode: ChatExecutionMode;
      branch?: string;
      // Absent for an ordinary New chat, which starts with no canvas at all.
      canvas?: CanvasDraft;
    }
  // Moves the current unsent draft without resetting its draft-scoped settings.
  | {
      type: 'SET_DRAFT_WORKSPACE';
      cwd: string;
      executionMode: ChatExecutionMode;
      branch?: string;
    }
  | {
      type: 'SEED_COMPOSER';
      text: string;
      replace?: boolean;
      /** Replaces the draft only if it is still exactly this text. */
      inPlaceOf?: string;
      appSessionId?: string;
      /** A chat that has not begun, by its draft. */
      draftKey?: ComposerDraftKey;
      send?: boolean;
      focus?: boolean;
      prompt?: QueuedPrompt;
    }
  | { type: 'CONSUME_COMPOSER_SEED'; id: number }
  | { type: 'ADD_WORKSPACE'; cwd: string }
  | { type: 'REMOVE_WORKSPACE'; cwd: string }
  | { type: 'SET_WORKSPACE_CWDS'; cwds: string[] }
  | { type: 'REORDER_WORKSPACES'; cwds: string[] }
  | { type: 'SET_THEME'; theme: Partial<ThemeConfig> }
  | { type: 'SAVE_CUSTOM_THEME'; preset: ThemePreset }
  | { type: 'DELETE_CUSTOM_THEME'; id: string }
  | AgentSettingsAction
  | { type: 'SET_LIVE_ENTER_BEHAVIOR'; behavior: LiveEnterBehavior }
  | { type: 'SET_IMAGE_PASTE_QUALITY'; quality: ImagePasteQuality }
  | { type: 'SET_DEFAULT_VOICE'; voice: string }
  | { type: 'SET_NARRATION_MODE'; mode: VoiceNarration }
  | { type: 'SET_SHORTCUT_BINDING'; shortcut: ShortcutAction; chord: string }
  | { type: 'SET_TOOL_ACTIVITY'; settings: ToolActivitySettings };

// Loaded once at module scope so the theme loader can match saved colors
// against custom presets when recovering a missing presetId.
const initialCustomThemes = loadCustomThemes();

const persistedUiState = loadPersistedUiState();
const sessionSnapshot = loadSessionSnapshot();
const restoredTabStrip = loadTabStrip();
const restoresNewChat =
  (persistedUiState.mainView ?? 'session') === 'session' && !persistedUiState.activeAppSessionId;

/** A Settings destination outside the normal navigation flow. */
export type SettingsRequest =
  | { tab: 'Connections'; start?: boolean }
  | { tab: 'Worktrees' }
  | { tab: 'MCP servers' }
  | { tab: 'Suggestions' }
  | { tab: 'Computer use' }
  | { tab: 'Passwords & keys' };

export interface AutomationEditorRequest {
  automationId: string;
  requestId: number;
}

let automationEditorRequestSequence = 0;

function createAutomationEditorRequest(automationId: string): AutomationEditorRequest {
  automationEditorRequestSequence += 1;
  return { automationId, requestId: automationEditorRequestSequence };
}

export const initialState: AppState = {
  prWatches: {},
  needsYou: [],
  suggestionSettings: null,
  lastGuess: null,
  habits: [],
  suggestedTasks: loadFoundTasks(),
  botTasks: [],
  hiddenTasks: [],
  promptPredictions: {},
  pullRequestUpdates: {},
  connection: 'idle',
  sessions: sessionSnapshot?.sessions ?? {},
  sessionOrder: sessionSnapshot?.sessionOrder ?? [],
  listConfirmedSessionIds: sessionSnapshot?.listConfirmedSessionIds ?? null,
  activeAppSessionId: persistedUiState.activeAppSessionId ?? null,
  sessionLastSeen: loadSessionLastSeen(),
  chatsCovered: false,
  unreadMark: null,
  chatMetadata: loadChatMetadata(),
  transcripts: sessionSnapshot?.transcript
    ? { [sessionSnapshot.transcript.appSessionId]: sessionSnapshot.transcript.events }
    : {},
  transcriptMutations: {},
  transcriptRetainedCost: sessionSnapshot?.transcript
    ? {
        [sessionSnapshot.transcript.appSessionId]: estimateTranscriptCost(
          sessionSnapshot.transcript.events,
        ),
      }
    : {},
  transcriptViewportPinned: {},
  inactiveTranscriptOrder: [],
  childSessions: {},
  agentsWorkingByParent: {},
  historyLoaded: {},
  historyCursor: {},
  historyLoadingOlder: {},
  historyTurnOutline: {},
  sessionRestore: {},
  childHistory: {},
  childRuntime: {},
  pendingPermissions: {},
  pendingQuestions: {},
  pendingSecrets: {},
  outsideSecrets: [],
  outsideSecretsShown: false,
  contextStats: { primary: {}, child: {} },
  specPlans: {},
  sessionSpecs: {},
  specWikiAppSessionId: null,
  promptQueue: {},
  composerDrafts: {},
  composerDraftAliases: {},
  agentProcesses: {},
  rightPanelOpen: persistedUiState.rightPanelOpen ?? true,
  utilityPanels: persistedUiState.utilityPanels ?? {},
  expandedUtilityPaneAppSessionId: null,
  canvasAttachments: {},
  canvasChatRequests: {},
  chatModeAppSessionId: null,
  sidebarCollapsed: persistedUiState.sidebarCollapsed ?? false,
  sidebarWidth: persistedUiState.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH_PX,
  sidebarProjectsCollapsed: persistedUiState.sidebarProjectsCollapsed ?? false,
  mainView: persistedUiState.mainView ?? 'session',
  activeProjectId: persistedUiState.activeProjectId ?? null,
  activeTeammateId: null,
  activeTeammateWorkId: null,
  activeTeammateWorkFrom: 'teammates',
  projectFeeds: [],
  tabStrip: restoredTabStrip,
  automationEditorRequest: null,
  libraryVisit: 0,
  prWorkspaceCwd: persistedUiState.prWorkspaceCwd ?? null,
  prWorkspaceNumber: persistedUiState.prWorkspaceNumber ?? null,
  prBacklogIds: persistedUiState.prBacklogIds ?? [],
  prReviewDrafts: {},
  specMode: persistedUiState.specMode ?? false,
  settingsOpen: false,
  settingsRequest: null,
  commandPaletteOpen: false,
  importSessionOpen: false,
  theme: loadTheme(initialCustomThemes),
  customThemes: initialCustomThemes,
  draftChat: restoresNewChat ? activeTabDraft(restoredTabStrip) : null,
  defaultAutonomy: loadDefaultPermissionMode(),
  toolActivity: loadToolActivity(),
  draftAutonomy: null,
  draftFastMode: false,
  draftContextWindowTokens: null,
  pendingAutonomy: {},
  pendingModelUpdates: {},
  composerSeeds: [],
  workspaceCwds: loadWorkspaceCwds(),
  browsers: persistedUiState.browsers ?? {},
  browserErrors: {},
  browserGlobalError: undefined,
  designModes: {},
  voiceSessions: {},
  models: [],
  providerStatuses: [],
  draftProvider: loadDraftProvider(),
  usage: {},
  compactionModel: loadCompactionModel(),
  compactionTokenLimit: loadCompactionTokenLimit(),
  compactionTokenLimitPerModel: loadCompactionTokenLimitPerModel(),
  compactionSettingsRev: 0,
  liveEnterBehavior: loadLiveEnterBehavior(),
  imagePasteQuality: loadImagePasteQuality(),
  defaultVoice: loadDefaultVoice(),
  knownVoices: loadKnownVoices(),
  narrationMode: loadNarrationMode(),
  shortcutBindings: loadShortcutBindings(),
  reviewOpenAppSessionId: null,
  reviewScope: loadReviewScope(),
  reviewFocusPath: null,
  reviewFocusChange: null,
  reviewFocusRequestId: 0,
  diffView: loadDiffView(),
  skills: [],
  skillsProviderSessionId: undefined,
  harnessModels: loadHarnessModels(),
  pendingCompose: {},
  heldComposeOrigins: {},
  lastCreatedSessionRequest: null,
  pendingForks: {},
  sideChats: {},
  sideChatDefaultPlacement: loadSideChatPlacement(),
};

// An archived or deleted chat leaves every tab, and cannot be reopened. The
// tab or tile showing it closes, as a browser tab does when its page goes away.
function withoutChatTabs(state: AppState, appSessionId: string): AppState {
  const close = closeLiveChat(state, appSessionId);
  const closed = close ? reducer(state, close) : state;
  const tabStrip = withoutChats(closed.tabStrip, (id) => id === appSessionId);
  const dropped = tabStrip === closed.tabStrip ? closed : { ...closed, tabStrip };
  // Deleting a chat removes its attachment, not its designs (spec §4). The
  // sidecar owns that removal; this only drops the cache that pointed at it,
  // any attachment still on its way to that chat, and its claim on Chat.
  const canvasChatRequests = withoutCanvasRequests(
    dropped.canvasChatRequests,
    (request) => request.appSessionId === appSessionId,
  );
  const chatModeAppSessionId =
    dropped.chatModeAppSessionId === appSessionId ? null : dropped.chatModeAppSessionId;
  const canvasAttachments = withoutKey(dropped.canvasAttachments, appSessionId);
  if (
    canvasChatRequests === dropped.canvasChatRequests &&
    chatModeAppSessionId === dropped.chatModeAppSessionId &&
    canvasAttachments === dropped.canvasAttachments
  )
    return dropped;
  return { ...dropped, canvasAttachments, canvasChatRequests, chatModeAppSessionId };
}

/** The pane requests left once the ones this names are settled. */
function withoutCanvasRequests(
  requests: Record<string, CanvasChatRequest>,
  settled: (request: CanvasChatRequest, clientRef: string) => boolean,
): Record<string, CanvasChatRequest> {
  const remaining = Object.entries(requests).filter(
    ([clientRef, request]) => !settled(request, clientRef),
  );
  if (remaining.length === Object.keys(requests).length) return requests;
  return Object.fromEntries(remaining);
}

export function reducer(state: AppState, action: Action): AppState {
  const next = withoutLeftDrafts(reduceAction(state, action), state);
  if (
    next.utilityPanels === state.utilityPanels &&
    next.activeAppSessionId === state.activeAppSessionId
  )
    return next;
  const parentAppSessionId = state.activeAppSessionId;
  if (!parentAppSessionId) return next;
  const panel = Object.hasOwn(state.utilityPanels, parentAppSessionId)
    ? state.utilityPanels[parentAppSessionId]
    : undefined;
  if (!panel?.open) return next;
  const childSessionId = panel.tabs.find(
    (tab) => tab.id === panel.activeTabId && tab.tool === 'agents',
  )?.agentId;
  if (!childSessionId) return next;
  return releaseInactiveChildTranscript(next, parentAppSessionId, childSessionId);
}

type ActionOf<T extends Action['type']> = Extract<Action, { type: T }>;
type ActionByType<T extends readonly Action['type'][]> = ActionOf<T[number]>;

function isActionIn<const T extends readonly Action['type'][]>(
  action: Action,
  types: T,
): action is ActionByType<T> {
  return (types as readonly string[]).includes(action.type);
}

const SIDE_CHAT_ACTIONS = [
  'SHOW_SIDE_CHAT',
  'PLACE_SIDE_CHATS',
  'CLOSE_SIDE_CHAT',
  'SET_SIDE_CHAT_DEFAULT_PLACEMENT',
  'CHOOSE_SIDE_CHAT_HARNESS',
  'ATTACH_SIDE_CHAT_REPLY',
  'DETACH_SIDE_CHAT_REPLIES',
] as const satisfies readonly SideChatAction['type'][];

const CHILD_SESSION_ACTIONS = [
  'CHILD_ERROR',
  'CHILD_HISTORY_LOADING',
  'CHILD_HISTORY_LOADING_OLDER',
] as const satisfies readonly ChildSessionAction['type'][];

const QUEUE_ACTIONS = [
  'QUEUE_PROMPT',
  'REMOVE_QUEUED_PROMPT',
  'REORDER_QUEUE',
  'MOVE_QUEUE',
] as const satisfies readonly QueueAction['type'][];

const UTILITY_PANEL_ACTIONS = [
  'SET_RIGHT_PANEL',
  'OPEN_UTILITY_TOOL',
  'CLOSE_UTILITY_TAB',
  'ACTIVATE_UTILITY_TAB',
  'UPDATE_UTILITY_TAB',
  'SET_UTILITY_PANEL_OPEN',
  'SET_REVIEW_OPEN',
  'SET_REVIEW_SCOPE',
  'OPEN_REVIEW_AT',
  'CLEAR_REVIEW_FOCUS',
  'SET_DIFF_VIEW',
  'SET_BROWSER_OPEN',
  'BROWSER_UPDATED',
  'BROWSER_NAVIGATED',
  'BROWSER_TITLED',
  'BROWSER_CLOSED',
  'BROWSER_ERROR',
  'BROWSER_ERROR_DISMISSED',
  'TOGGLE_DESIGN_MODE',
  'SET_DESIGN_MODE',
] as const satisfies readonly UtilityPanelsAction['type'][];

const VOICE_ACTIONS = [
  'VOICE_CONNECTING',
  'VOICE_ANSWERED',
  'VOICE_STATE',
  'VOICE_ERROR',
  'VOICE_ENDED',
  'VOICE_VOICES',
  'VOICE_TRANSCRIPT',
] as const satisfies readonly VoiceAction['type'][];

const PR_REVIEW_ACTIONS = [
  'PR_REVIEW_NOTE_ADD',
  'PR_REVIEW_NOTE_UPDATE',
  'PR_REVIEW_NOTE_REMOVE',
  'PR_REVIEW_NOTES_CLEAR',
  'PR_FILE_VIEWED_TOGGLE',
] as const satisfies readonly PrReviewAction['type'][];

const OUTSIDE_SECRET_ACTIONS = [
  'OUTSIDE_SECRET_OPENED',
  'OUTSIDE_SECRET_CLOSED',
  'SHOW_OUTSIDE_SECRETS',
] as const satisfies readonly OutsideSecretsAction['type'][];

const PR_INBOX_ACTIONS = [
  'OPEN_PULL_REQUESTS',
  'CLOSE_PULL_REQUESTS',
  'MOVE_PR_TO_BACKLOG',
  'RESTORE_PR_FROM_BACKLOG',
] as const satisfies readonly PrInboxAction['type'][];

const TAB_STRIP_ACTIONS = [
  'OPEN_TAB',
  'OPEN_NEW_TAB',
  'ACTIVATE_TAB',
  'CLOSE_TAB',
  'REOPEN_CLOSED_TAB',
  'REORDER_TABS',
  'SPLIT_TILE',
  'MOVE_TILE',
  'FOCUS_TILE',
  'CLOSE_TILE',
  'RESIZE_TILE_COLUMNS',
  'RESIZE_TILE_ROWS',
] as const satisfies readonly TabAction['type'][];

type InlineReducerAction = ActionOf<
  | 'LINK_CHATS_PR'
  | 'SET_CHAT_METADATA'
  | 'chats.organization'
  | 'MARK_DESIGN_CHAT'
  | 'SET_CONNECTION'
  | 'FORK_REQUESTED'
  | 'SET_PENDING_COMPOSE'
  | 'HOLD_COMPOSE_ORIGIN'
  | 'RELEASE_COMPOSE_ORIGIN'
  | 'SESSION_CREATE_FAILED'
  | 'COMPOSER_EDIT'
  | 'COMPOSER_HYDRATE'
  | 'SEED_COMPOSER'
  | 'CONSUME_COMPOSER_SEED'
  | 'SESSIONS_PROCESSES'
  | 'SESSION_PROCESSES'
  | 'SESSION_CHILD'
  | 'CONTEXT_UPDATED'
  | 'SESSION_ERROR'
  | 'MARK_ALL_SESSIONS_READ'
  | 'CHATS_COVERED'
  | 'SET_CANVAS_ATTACHMENT'
  | 'CANVAS_CHAT_SETTLED'
  | 'SESSION_TRANSCRIPT'
  | 'TRANSCRIPT_VIEWPORT'
  | 'TRANSCRIPT_RELEASE_VIEWPORT'
  | 'MEMORY_PRESSURE'
  | 'SESSION_HISTORY_LOADING_OLDER'
  | 'SESSION_RESTORE_START'
  | 'SESSION_HISTORY_FAILED'
  | 'SESSION_HISTORY'
  | 'SET_PRODUCT_MODE'
  | 'SET_DRAFT_PRODUCT'
  | 'OPEN_PROJECT'
  | 'PROJECT_FEED_SHOWN'
  | 'pr_watch.snapshot'
  | 'pr_watch.updated'
  | 'needsYou.items'
  | SuggestionsEvent['type']
  | 'OPEN_AUTOMATIONS'
  | 'CLOSE_AUTOMATIONS'
  | 'OPEN_LIBRARY'
  | 'OPEN_TEAMMATES'
  | 'CLOSE_TEAMMATES'
  | 'OPEN_PROFILE'
  | 'CLOSE_PROFILE'
  | 'CLOSE_LIBRARY'
  | 'AUTOMATION_EDITOR_REQUEST_HANDLED'
  | 'DROP_CHAT'
  | 'SET_UTILITY_PANE_EXPANDED'
  | 'TOGGLE_COMMAND_PALETTE'
  | 'CLOSE_COMMAND_PALETTE'
  | 'OPEN_SIDEBAR_SEARCH'
  | 'OPEN_IMPORT_SESSION'
  | 'CLOSE_IMPORT_SESSION'
  | 'TOGGLE_SIDEBAR'
  | 'COLLAPSE_SIDEBAR'
  | 'SET_SIDEBAR_WIDTH'
  | 'TOGGLE_SIDEBAR_PROJECTS'
  | 'TOGGLE_SETTINGS'
  | 'OPEN_SETTINGS'
  | 'ADD_WORKSPACE'
  | 'REMOVE_WORKSPACE'
  | 'SET_WORKSPACE_CWDS'
  | 'REORDER_WORKSPACES'
  | 'SET_THEME'
  | 'SAVE_CUSTOM_THEME'
  | 'DELETE_CUSTOM_THEME'
  | 'SET_LIVE_ENTER_BEHAVIOR'
  | 'SET_DEFAULT_VOICE'
  | 'SET_NARRATION_MODE'
  | 'SET_IMAGE_PASTE_QUALITY'
  | 'SET_SHORTCUT_BINDING'
  | 'SET_TOOL_ACTIVITY'
>;

type RemainingAction = Exclude<
  Action,
  | { type: 'BATCH' }
  | SessionsAction
  | SideChatAction
  | ChildSessionAction
  | QueueAction
  | SessionInteractionsAction
  | OutsideSecretsAction
  | UtilityPanelsAction
  | VoiceAction
  | PrReviewAction
  | PrInboxAction
  | TabAction
  | AgentSettingsAction
  | InlineReducerAction
>;
// Compile-time guard: fails if a new Action variant is not assigned to a family above.
const _assertAllActionsRouted: RemainingAction extends never ? true : never = true;
void _assertAllActionsRouted;

// A chat that leaves the sidebar, from this window or from a session tool,
// leaves its panel and tabs too; a deleted one also drops its drafts.
// SESSION_CLOSED prunes no panels, because the sidecar retires idle runtimes
// while chats and their PTYs live on.
function retireChat(state: AppState, appSessionId: string, deleted: boolean): AppState {
  const utilityPanels = removeSessionPanel(state.utilityPanels, appSessionId);
  const closed = withoutChatTabs(
    utilityPanels === state.utilityPanels ? state : { ...state, utilityPanels },
    appSessionId,
  );
  if (!deleted) return closed;
  localSessionsAwaitingCatalog.delete(appSessionId);
  markComposerDraftRemoved(`chat:${appSessionId}`);
  markComposerDraftRemoved(`side:${appSessionId}`);
  const composerDrafts = withoutChatComposerDrafts(
    closed.composerDrafts,
    (id) => id === appSessionId,
  );
  return composerDrafts === closed.composerDrafts ? closed : { ...closed, composerDrafts };
}

function reduceChatOrganization(state: AppState, action: ActionOf<'chats.organization'>): AppState {
  // An older build kept the organization in this window; App sends that copy
  // to the sidecar, whose next broadcast says it was taken in.
  if (!action.imported) return state;
  const before: Partial<ChatMetadataMap> = state.chatMetadata;
  let next: AppState = {
    ...state,
    chatMetadata: withChatOrganization(state.chatMetadata, action.chats),
  };
  for (const [id, chat] of Object.entries(action.chats)) {
    const deleted = chat.deletedAt !== undefined && before[id]?.deletedAt === undefined;
    if (deleted || (isChatHidden(chat) && !isChatHidden(before[id])))
      next = retireChat(next, id, deleted);
  }
  return next;
}

function reduceChatOrg(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    // Another window's copy brings its local fields; organization comes only
    // from the sidecar, so a late copy cannot roll it back.
    case 'SET_CHAT_METADATA':
      return {
        ...state,
        chatMetadata: withChatOrganization(
          action.chatMetadata,
          chatOrganization(state.chatMetadata),
        ),
      };
    case 'chats.organization':
      return reduceChatOrganization(state, action);
    case 'LINK_CHATS_PR': {
      const sessions: Partial<AppState['sessions']> = state.sessions;
      const ids = action.appSessionIds.filter((id) => sessions[id]?.cwd === action.cwd);
      const chatMetadata = linkChatsPullRequest(
        state.chatMetadata,
        ids,
        action.pr,
        state.activeAppSessionId,
      );
      return chatMetadata ? { ...state, chatMetadata } : state;
    }
    case 'MARK_DESIGN_CHAT': {
      const chatMetadata = markDesignChat(state.chatMetadata, action.appSessionId);
      return chatMetadata ? { ...state, chatMetadata } : state;
    }
    default:
      return undefined;
  }
}

function reduceSetConnection(state: AppState, action: ActionOf<'SET_CONNECTION'>): AppState {
  if (action.status === 'connected') {
    // A restarted sidecar cannot take back a guess the last one made.
    return {
      ...state,
      promptPredictions: {},
      lastGuess: null,
      connection: action.status,
      connectionError: action.message,
    };
  }
  // A lost bridge never answers a fork either.
  const next = Object.keys(state.pendingForks).reduce(withFailedSideChatStart, state);
  return {
    ...next,
    pendingForks: {},
    suggestionSettings: null,
    promptPredictions: {},
    connection: action.status,
    connectionError: action.message,
    childRuntime: {},
    agentProcesses: {},
    // A lost bridge never settles in-flight changes, so fall back to the last confirmed values.
    pendingModelUpdates: {},
    contextStats: { ...next.contextStats, child: {} },
  };
}

function reduceSeedComposer(state: AppState, action: ActionOf<'SEED_COMPOSER'>): AppState {
  // A seed belongs to its chat from the moment it arrives: the one named, or
  // else the chat focused now, or else the draft in the focused tab.
  const { draftKey } = action;
  const appSessionId = draftKey ? null : (action.appSessionId ?? state.activeAppSessionId);
  const draftTileId = appSessionId || draftKey ? null : activeDraftTileId(state);
  if (!appSessionId && !draftTileId && !draftKey) return state;
  const seed = createComposerSeed(action.text, action.replace, {
    appSessionId,
    draftTileId,
    draftKey,
    send: action.send,
    focus: action.focus,
    inPlaceOf: action.inPlaceOf,
    prompt: action.prompt,
  });
  return { ...state, composerSeeds: [...state.composerSeeds, seed] };
}

function reduceConsumeComposerSeed(
  state: AppState,
  action: ActionOf<'CONSUME_COMPOSER_SEED'>,
): AppState {
  // The composer consumes each seed once; it must not linger, or remounting
  // the composer would re-apply stale text.
  const seed = state.composerSeeds.find((pending) => pending.id === action.id);
  if (!seed) return state;
  return { ...state, composerSeeds: state.composerSeeds.filter((s) => s !== seed) };
}

function reduceSetPendingCompose(
  state: AppState,
  action: ActionOf<'SET_PENDING_COMPOSE'>,
): AppState {
  const origin =
    action.originHoldId === null ? null : (state.heldComposeOrigins[action.originHoldId] ?? null);
  return {
    ...state,
    pendingCompose: {
      ...state.pendingCompose,
      [action.clientRef]: { text: action.text, skills: action.skills, files: action.files, origin },
    },
    canvasChatRequests: action.canvas
      ? { ...state.canvasChatRequests, [action.clientRef]: { appSessionId: null } }
      : state.canvasChatRequests,
  };
}

function reduceSessionCreateFailed(
  state: AppState,
  action: ActionOf<'SESSION_CREATE_FAILED'>,
): AppState {
  return {
    ...withFailedSideChatStart(state, action.clientRef),
    // No chat was made, so the canvas this prompt asked for is cancelled.
    canvasChatRequests: withoutCanvasRequests(
      state.canvasChatRequests,
      (_request, clientRef) => clientRef === action.clientRef,
    ),
    pendingCompose: withoutKey(state.pendingCompose, action.clientRef),
    pendingForks: withoutKey(state.pendingForks, action.clientRef),
    lastCreatedSessionRequest:
      state.lastCreatedSessionRequest?.clientRef === action.clientRef
        ? null
        : state.lastCreatedSessionRequest,
  };
}

function reduceConnectionAndCompose(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    case 'COMPOSER_EDIT':
      return reduceComposerDraftWrite(state, action);
    case 'COMPOSER_HYDRATE':
      return reduceComposerDraftsHydrate(state, action.merge);
    case 'SET_CONNECTION':
      return reduceSetConnection(state, action);
    case 'FORK_REQUESTED':
      return {
        ...state,
        pendingForks: { ...state.pendingForks, [action.clientRef]: action.fork },
      };
    case 'SET_PENDING_COMPOSE':
      return reduceSetPendingCompose(state, action);
    case 'HOLD_COMPOSE_ORIGIN':
      return {
        ...state,
        heldComposeOrigins: {
          ...state.heldComposeOrigins,
          [action.holdId]: composeOrigin(state.tabStrip),
        },
      };
    case 'RELEASE_COMPOSE_ORIGIN':
      return {
        ...state,
        heldComposeOrigins: withoutKey(state.heldComposeOrigins, action.holdId),
      };
    case 'SESSION_CREATE_FAILED':
      return reduceSessionCreateFailed(state, action);
    case 'SEED_COMPOSER':
      return reduceSeedComposer(state, action);
    case 'CONSUME_COMPOSER_SEED':
      return reduceConsumeComposerSeed(state, action);
    default:
      return undefined;
  }
}

function reduceContextUpdated(state: AppState, action: ActionOf<'CONTEXT_UPDATED'>): AppState {
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  const existing = sessionsById[action.appSessionId];
  if (action.parentAppSessionId && action.childSessionId) {
    const parent = state.contextStats.child[action.parentAppSessionId] ?? {};
    return {
      ...state,
      contextStats: {
        ...state.contextStats,
        child: {
          ...state.contextStats.child,
          [action.parentAppSessionId]: { ...parent, [action.childSessionId]: action.stats },
        },
      },
    };
  }
  return {
    ...state,
    contextStats: {
      ...state.contextStats,
      primary: { ...state.contextStats.primary, [action.appSessionId]: action.stats },
    },
    sessions: existing
      ? {
          ...state.sessions,
          [action.appSessionId]: {
            ...existing,
            contextTokens: action.stats.used,
            contextRemainingTokens: action.stats.remaining,
            maxContextTokens: action.stats.limit,
            contextAccuracy: action.stats.accuracy,
            contextUpdatedAt: action.stats.updatedAt,
          },
        }
      : state.sessions,
  };
}

function reduceMarkAllSessionsRead(
  state: AppState,
  action: ActionOf<'MARK_ALL_SESSIONS_READ'>,
): AppState {
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  const sessionLastSeen = { ...state.sessionLastSeen };
  let changed = false;
  for (const appSessionId of state.sessionOrder) {
    const session = sessionsById[appSessionId];
    // Persisted renderer state can briefly contain an order entry whose session was removed.
    if (!session) continue;
    const seenAt = Math.max(action.seenAt, session.updatedAt);
    if (sessionLastSeen[appSessionId] === seenAt) continue;
    sessionLastSeen[appSessionId] = seenAt;
    changed = true;
  }
  return changed ? { ...state, sessionLastSeen } : state;
}

function updateExistingSession(
  state: AppState,
  appSessionId: string,
  update: (session: SessionSummary) => SessionSummary,
): AppState {
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  const existing = sessionsById[appSessionId];
  if (!existing) return state;
  return { ...state, sessions: { ...state.sessions, [appSessionId]: update(existing) } };
}

function reduceSessionProcesses(state: AppState, action: ActionOf<'SESSION_PROCESSES'>): AppState {
  if (action.processes.length === 0 && !(action.appSessionId in state.agentProcesses)) return state;
  const agentProcesses =
    action.processes.length === 0
      ? withoutKey(state.agentProcesses, action.appSessionId)
      : { ...state.agentProcesses, [action.appSessionId]: action.processes };
  return { ...state, agentProcesses };
}

function reduceSetCanvasAttachment(
  state: AppState,
  action: ActionOf<'SET_CANVAS_ATTACHMENT'>,
): AppState {
  const { appSessionId, canvasId } = action;
  if (state.listConfirmedSessionIds !== null && !(appSessionId in state.sessions)) return state;
  if (state.canvasAttachments[appSessionId] === canvasId) return state;
  return {
    ...state,
    canvasAttachments: { ...state.canvasAttachments, [appSessionId]: canvasId },
  };
}

function reduceCanvasChatSettled(
  state: AppState,
  action: ActionOf<'CANVAS_CHAT_SETTLED'>,
): AppState {
  const canvasChatRequests = withoutCanvasRequests(
    state.canvasChatRequests,
    (request) => request.appSessionId === action.appSessionId,
  );
  return canvasChatRequests === state.canvasChatRequests ? state : { ...state, canvasChatRequests };
}

function reduceSessionData(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    case 'pr_watch.snapshot':
      return {
        ...state,
        prWatches: Object.fromEntries(action.prWatches.map((watch) => [watch.prUrl, watch])),
        chatMetadata: refreshPullRequestLinks(state.chatMetadata, action.prWatches),
      };
    case 'pr_watch.updated': {
      const prWatches = { ...state.prWatches };
      if (action.watch) prWatches[action.prUrl] = action.watch;
      else Reflect.deleteProperty(prWatches, action.prUrl);
      const read = action.watch ? [action.watch] : [];
      return {
        ...state,
        prWatches,
        chatMetadata: refreshPullRequestLinks(state.chatMetadata, read),
      };
    }
    case 'needsYou.items':
      return { ...state, needsYou: action.items };
    case 'suggestions.settings':
      return {
        ...state,
        suggestionSettings: action.settings,
        suggestedTasks:
          state.suggestedTasks.forgottenAt === action.settings.tasksForgottenAt
            ? state.suggestedTasks
            : { forgottenAt: action.settings.tasksForgottenAt, byFolder: {} },
      };
    case 'suggestions.tasks': {
      const { forgottenAt, byFolder } = state.suggestedTasks;
      return {
        ...state,
        suggestedTasks: { forgottenAt, byFolder: { ...byFolder, [action.cwd]: action.tasks } },
      };
    }
    case 'suggestions.botTasks':
      return { ...state, botTasks: action.tasks };
    case 'suggestions.hidden':
      return { ...state, hiddenTasks: action.tasks };
    case 'suggestions.lastGuess':
      return { ...state, lastGuess: action.lastGuess };
    case 'suggestions.habits':
      return { ...state, habits: action.habits };
    case 'suggestions.prediction':
      return {
        ...state,
        promptPredictions: action.prediction
          ? {
              ...state.promptPredictions,
              [action.appSessionId]: [action.prediction, ...(action.others ?? [])],
            }
          : withoutKey(state.promptPredictions, action.appSessionId),
      };

    case 'SESSIONS_PROCESSES':
      return { ...state, agentProcesses: action.processes };
    case 'SESSION_PROCESSES':
      return reduceSessionProcesses(state, action);
    case 'SESSION_CHILD':
      return reduceSessionChildren(state, [action]);
    case 'CONTEXT_UPDATED':
      return reduceContextUpdated(state, action);
    case 'SESSION_ERROR':
      return action.appSessionId
        ? updateExistingSession(state, action.appSessionId, (s) => ({ ...s, phase: 'failed' }))
        : state;
    case 'MARK_ALL_SESSIONS_READ':
      return reduceMarkAllSessionsRead(state, action);
    case 'CHATS_COVERED':
      // The open chats were read until now, and those in sight are read again.
      return withChatsSeen(
        { ...state, chatsCovered: action.covered },
        action.covered ? selectedChats(state) : chatsOnScreen(state),
        action.at,
      );
    case 'SET_CANVAS_ATTACHMENT':
      return reduceSetCanvasAttachment(state, action);
    case 'CANVAS_CHAT_SETTLED':
      return reduceCanvasChatSettled(state, action);
    default:
      return undefined;
  }
}

function reduceTranscriptReleaseViewport(state: AppState, appSessionId: string): AppState {
  if (!isChatInView(state, appSessionId)) return state;
  if (state.transcriptViewportPinned[appSessionId] === false) return state;
  const sessionsById: Partial<AppState['sessions']> = state.sessions;
  const session = sessionsById[appSessionId];
  if (!session || sessionIsLive(session)) return state;
  return releaseSessionTranscriptWindow(state, appSessionId, VIEWPORT_TRANSCRIPT_POLICY);
}

function reduceTranscriptAndHistory(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    case 'SESSION_TRANSCRIPT': {
      const { event } = action;
      const next = appendTranscriptEvent(state, event);
      if (event.role !== 'primary' || !event.pullRequestUpdate || next === state) return next;
      return withPullRequestUpdates(
        next,
        event.appSessionId,
        [{ ts: event.ts, update: event.pullRequestUpdate }],
        'live',
      );
    }

    case 'TRANSCRIPT_VIEWPORT':
      return state.transcriptViewportPinned[action.appSessionId] === action.pinned
        ? state
        : {
            ...state,
            transcriptViewportPinned: {
              ...state.transcriptViewportPinned,
              [action.appSessionId]: action.pinned,
            },
          };
    case 'TRANSCRIPT_RELEASE_VIEWPORT':
      return reduceTranscriptReleaseViewport(state, action.appSessionId);
    case 'MEMORY_PRESSURE':
      return applyMemoryPressureRelease(state);

    case 'SESSION_HISTORY_LOADING_OLDER':
      return reduceSessionHistoryLoadingOlder(state, action);
    case 'SESSION_RESTORE_START':
      return reduceSessionRestoreStart(state, action);
    case 'SESSION_HISTORY_FAILED':
      return reduceSessionHistoryFailed(state, action);
    case 'SESSION_HISTORY': {
      let restored = reduceSessionHistory(state, action);
      if (!action.childSessionId && action.pullRequestUpdates) {
        restored = withPullRequestUpdates(
          restored,
          action.appSessionId,
          action.pullRequestUpdates,
          'history',
        );
      }
      return enforceInactiveTranscriptCache(restored, (appSessionId) =>
        isChatInView(restored, appSessionId),
      );
    }
    default:
      return undefined;
  }
}

function reduceTabAction(state: AppState, action: TabAction): AppState {
  const tabStrip = reduceTabStrip(state, action);
  if (tabStrip === state.tabStrip) return state;
  // The navigation brings the live page to the place the new strip focuses. It
  // runs against the new strip so it sees which chats stay on screen; the strip
  // it computes for itself is replaced.
  const navigation = enteredPlaceNavigation(state, tabStrip);
  const composes =
    action.type === 'CLOSE_TILE' ? withComposeTileClosed(state, action.tileId) : null;
  const entered: AppState = { ...state, ...composes, tabStrip };
  const navigatesChat =
    navigation?.type === 'SET_ACTIVE_SESSION' || navigation?.type === 'START_CHAT';
  const staysInSession = navigation === null && state.mainView === 'session';
  let navigationSessionId: string | null = null;
  if (navigation?.type === 'SET_ACTIVE_SESSION') navigationSessionId = navigation.id;
  else if (staysInSession) navigationSessionId = state.activeAppSessionId;
  const withVisits =
    navigatesChat || staysInSession
      ? withInactiveTranscriptTileVisits(
          entered,
          state,
          { activeAppSessionId: navigationSessionId, tabStrip },
          navigationSessionId,
        )
      : entered;
  const navigated = navigation ? reducer(withVisits, navigation) : withVisits;
  return withTilesSeen({ ...navigated, tabStrip }, Date.now());
}

function reducePrInboxAction(state: AppState, action: PrInboxAction): AppState {
  if (action.type === 'OPEN_PULL_REQUESTS') {
    return {
      ...reducePrInbox(state, action),
      automationEditorRequest: null,
      tabStrip: showView(state, { kind: 'pull-requests' }),
    };
  }
  const next = reducePrInbox(state, action);
  return next.mainView === 'automations' || !state.automationEditorRequest
    ? next
    : { ...next, automationEditorRequest: null };
}

// The switch turns the focused place into the other product. Design remembers
// the chat it replaced; Chat goes back to it, or to a new chat.
function reduceSetProductMode(state: AppState, mode: ProductMode): AppState {
  if (activeProduct(state) === mode) return state;
  if (mode === 'design') {
    return reducer(
      { ...state, chatModeAppSessionId: state.activeAppSessionId },
      { type: 'START_CHAT', ...newDraft(state, 'design') },
    );
  }
  const target = state.chatModeAppSessionId;
  const chat: AppState = { ...state, chatModeAppSessionId: null };
  return target !== null && target in state.sessions
    ? reducer(chat, { type: 'SET_ACTIVE_SESSION', id: target })
    : reducer(chat, { type: 'START_CHAT', ...newDraft(state, 'chat') });
}

// The new-chat home's switch changes what its draft starts, in place: the
// composer and what was typed stay put, and no earlier chat is returned to.
function reduceSetDraftProduct(state: AppState, mode: ProductMode): AppState {
  if (state.activeAppSessionId !== null || activeProduct(state) === mode) return state;
  return reducer(
    { ...state, chatModeAppSessionId: null },
    { type: 'START_CHAT', ...newDraft(state, mode) },
  );
}

// The chat leaves any other tab first, so showing it lands here instead of
// switching to that tab. A mission or a design keeps a tab of its own.
function reduceDropChat(state: AppState, action: ActionOf<'DROP_CHAT'>): AppState {
  const tabStrip = fillsTab(state, action.appSessionId)
    ? state.tabStrip
    : withoutOtherTabsShowing(state.tabStrip, action.appSessionId);
  const moved: AppState = { ...state, tabStrip };
  const target = action.tileId
    ? reducer(moved, { type: 'FOCUS_TILE', tileId: action.tileId })
    : moved;
  return reducer(target, { type: 'SET_ACTIVE_SESSION', id: action.appSessionId });
}

function reduceViewNavigation(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    case 'SET_PRODUCT_MODE':
      return reduceSetProductMode(state, action.mode);
    case 'SET_DRAFT_PRODUCT':
      return reduceSetDraftProduct(state, action.mode);
    case 'OPEN_AUTOMATIONS':
      return {
        ...state,
        mainView: 'automations',
        automationEditorRequest: action.automationId
          ? createAutomationEditorRequest(action.automationId)
          : null,
        rightPanelOpen: false,
        tabStrip: showView(state, { kind: 'automations' }),
      };

    case 'OPEN_PROJECT':
      return {
        ...state,
        mainView: 'project',
        activeProjectId: action.projectId,
        automationEditorRequest: null,
        rightPanelOpen: false,
        tabStrip: showView(state, { kind: 'project', projectId: action.projectId }),
      };

    case 'PROJECT_FEED_SHOWN': {
      const sessionsById: Partial<AppState['sessions']> = state.sessions;
      const others = state.projectFeeds.filter((id) => id !== action.appSessionId);
      const shown = {
        ...state,
        projectFeeds: action.shown ? [...others, action.appSessionId] : others,
        // Showing a chat reads it, and so does leaving it.
        sessionLastSeen: {
          ...state.sessionLastSeen,
          [action.appSessionId]: Math.max(
            Date.now(),
            sessionsById[action.appSessionId]?.updatedAt ?? 0,
          ),
        },
      };
      if (action.shown) return shown;
      const left = withInactiveTranscriptVisit(
        shown,
        action.appSessionId,
        null,
        isChatInView(shown, action.appSessionId),
      );
      return enforceInactiveTranscriptCache(left, (appSessionId) =>
        isChatInView(left, appSessionId),
      );
    }

    case 'CLOSE_AUTOMATIONS':
      return state.mainView !== 'automations' && !state.automationEditorRequest
        ? state
        : { ...state, mainView: 'session', automationEditorRequest: null };
    case 'OPEN_LIBRARY':
      return {
        ...state,
        mainView: 'library',
        automationEditorRequest: null,
        libraryVisit: state.libraryVisit + 1,
        rightPanelOpen: false,
        tabStrip: showView(state, { kind: 'library' }),
      };
    case 'CLOSE_LIBRARY':
      return state.mainView === 'library' ? { ...state, mainView: 'session' } : state;
    case 'OPEN_TEAMMATES':
      return {
        ...state,
        mainView: 'teammates',
        activeTeammateId: action.teammateId ?? state.activeTeammateId,
        // Coming back to the page finds what it showed.
        activeTeammateWorkId:
          action.workId ?? (action.teammateId ? null : state.activeTeammateWorkId),
        activeTeammateWorkFrom: action.workId ? state.mainView : state.activeTeammateWorkFrom,
        automationEditorRequest: null,
        rightPanelOpen: false,
        tabStrip: showView(state, { kind: 'teammates' }),
      };
    case 'CLOSE_TEAMMATES':
      return state.mainView === 'teammates' ? { ...state, mainView: 'session' } : state;
    case 'OPEN_PROFILE':
      return {
        ...state,
        mainView: 'profile',
        automationEditorRequest: null,
        rightPanelOpen: false,
        tabStrip: showView(state, { kind: 'profile' }),
      };
    case 'CLOSE_PROFILE':
      return state.mainView === 'profile' ? { ...state, mainView: 'session' } : state;

    case 'AUTOMATION_EDITOR_REQUEST_HANDLED':
      return state.automationEditorRequest?.requestId === action.requestId
        ? { ...state, automationEditorRequest: null }
        : state;
    case 'DROP_CHAT':
      return reduceDropChat(state, action);
    default:
      return undefined;
  }
}

function reduceChrome(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    case 'SET_UTILITY_PANE_EXPANDED':
      return state.expandedUtilityPaneAppSessionId === action.appSessionId
        ? state
        : { ...state, expandedUtilityPaneAppSessionId: action.appSessionId };
    // The command palette and the session importer are modal; one replaces the other.
    case 'TOGGLE_COMMAND_PALETTE':
      return {
        ...state,
        commandPaletteOpen: !state.commandPaletteOpen,
        importSessionOpen: false,
      };
    case 'CLOSE_COMMAND_PALETTE':
      return { ...state, commandPaletteOpen: false };
    case 'OPEN_SIDEBAR_SEARCH':
      return {
        ...state,
        commandPaletteOpen: true,
        importSessionOpen: false,
      };
    case 'OPEN_IMPORT_SESSION':
      return {
        ...state,
        importSessionOpen: true,
        commandPaletteOpen: false,
      };
    case 'CLOSE_IMPORT_SESSION':
      return { ...state, importSessionOpen: false };
    case 'TOGGLE_SIDEBAR':
      return { ...state, sidebarCollapsed: !state.sidebarCollapsed };
    case 'COLLAPSE_SIDEBAR':
      return { ...state, sidebarCollapsed: true };
    case 'SET_SIDEBAR_WIDTH':
      return { ...state, sidebarWidth: clampSidebarWidth(action.widthPx) };
    case 'TOGGLE_SIDEBAR_PROJECTS':
      return { ...state, sidebarProjectsCollapsed: !state.sidebarProjectsCollapsed };
    case 'TOGGLE_SETTINGS':
      return { ...state, settingsOpen: !state.settingsOpen, settingsRequest: null };
    case 'OPEN_SETTINGS':
      return { ...state, settingsOpen: true, settingsRequest: action.request };
    default:
      return undefined;
  }
}

type WorkspaceAction = ActionOf<
  'ADD_WORKSPACE' | 'REMOVE_WORKSPACE' | 'SET_WORKSPACE_CWDS' | 'REORDER_WORKSPACES'
>;

function reduceWorkspaceAction(state: AppState, action: WorkspaceAction): AppState {
  switch (action.type) {
    case 'ADD_WORKSPACE':
      return { ...state, workspaceCwds: addWorkspaceCwd(state.workspaceCwds, action.cwd) };
    case 'REMOVE_WORKSPACE':
      return { ...state, workspaceCwds: removeWorkspaceCwd(state.workspaceCwds, action.cwd) };
    case 'SET_WORKSPACE_CWDS':
      return { ...state, workspaceCwds: action.cwds };
    case 'REORDER_WORKSPACES': {
      const workspaceCwds = reorderWorkspaceCwds(state.workspaceCwds, action.cwds);
      return workspaceCwds === state.workspaceCwds ? state : { ...state, workspaceCwds };
    }
  }
}

function reduceWorkspaceAndPrefs(state: AppState, action: Action): AppState | undefined {
  switch (action.type) {
    case 'ADD_WORKSPACE':
    case 'REMOVE_WORKSPACE':
    case 'SET_WORKSPACE_CWDS':
    case 'REORDER_WORKSPACES':
      return reduceWorkspaceAction(state, action);
    case 'SET_THEME':
      return { ...state, theme: { ...state.theme, ...action.theme } };
    // The dispatching handler has already saved the list (see persistCustomThemes).
    case 'SAVE_CUSTOM_THEME':
      return { ...state, customThemes: upsertCustomTheme(state.customThemes, action.preset) };
    case 'DELETE_CUSTOM_THEME':
      return { ...state, customThemes: removeCustomTheme(state.customThemes, action.id) };

    case 'SET_LIVE_ENTER_BEHAVIOR':
      return { ...state, liveEnterBehavior: action.behavior };
    case 'SET_DEFAULT_VOICE':
      return { ...state, defaultVoice: action.voice };
    case 'SET_NARRATION_MODE':
      return { ...state, narrationMode: action.mode };
    case 'SET_IMAGE_PASTE_QUALITY':
      return { ...state, imagePasteQuality: action.quality };
    case 'SET_SHORTCUT_BINDING':
      return {
        ...state,
        shortcutBindings: { ...state.shortcutBindings, [action.shortcut]: action.chord },
      };
    case 'SET_TOOL_ACTIVITY':
      return { ...state, toolActivity: action.settings };
    default:
      return undefined;
  }
}

function reduceCoreDomainAction(state: AppState, action: Action): AppState | undefined {
  if (action.type === 'BATCH') return reduceStoreActionBatch(state, action.actions, reducer);
  if (isActionIn(action, SIDE_CHAT_ACTIONS)) return reduceSideChats(state, action);
  if (isActionIn(action, CHILD_SESSION_ACTIONS)) return reduceChildSession(state, action);
  if (isActionIn(action, QUEUE_ACTIONS)) return reduceQueue(state, action);
  if (isActionIn(action, OUTSIDE_SECRET_ACTIONS)) return reduceOutsideSecrets(state, action);
  if (isActionIn(action, UTILITY_PANEL_ACTIONS)) return reduceUtilityPanels(state, action);
  if (isActionIn(action, VOICE_ACTIONS)) return reduceVoice(state, action);
  if (isActionIn(action, PR_REVIEW_ACTIONS)) return reducePrReview(state, action);
  if (isActionIn(action, PR_INBOX_ACTIONS)) return reducePrInboxAction(state, action);
  if (isActionIn(action, TAB_STRIP_ACTIONS)) return reduceTabAction(state, action);
  return (
    reduceSessions(state, action, reducer) ??
    reduceSessionInteractions(state, action) ??
    reduceAgentSettings(state, action)
  );
}

function reduceAction(state: AppState, action: Action): AppState {
  // A teammate's chat opens on its page, whoever asks for it.
  if (
    action.type === 'SET_ACTIVE_SESSION' &&
    action.id &&
    Object.hasOwn(state.sessions, action.id)
  ) {
    const session = state.sessions[action.id];
    const teammateId = teammateOf(session);
    if (teammateId)
      action = {
        type: 'OPEN_TEAMMATES',
        teammateId,
        ...(session.teammate?.own ? {} : { workId: action.id }),
      };
  }
  return (
    reduceCoreDomainAction(state, action) ??
    reduceChatOrg(state, action) ??
    reduceConnectionAndCompose(state, action) ??
    reduceSessionData(state, action) ??
    reduceTranscriptAndHistory(state, action) ??
    reduceViewNavigation(state, action) ??
    reduceChrome(state, action) ??
    reduceWorkspaceAndPrefs(state, action) ??
    state
  );
}

export interface StoreContextValue {
  getState: () => AppState;
  subscribe: (listener: () => void) => () => void;
  dispatch: React.Dispatch<Action>;
}

export const StoreContext = createContext<StoreContextValue | null>(null);

// Usage and context readings rewrite the sessions map on streaming frames,
// but they are not a session-list change worth snapshotting. Keep the input
// reference stable across telemetry-only commits so the debounced snapshot
// scheduler does not clear and restart its write timer once per frame.
function useSnapshotSessions(sessions: AppState['sessions']): AppState['sessions'] {
  const snapshotRef = useRef(sessions);
  const snapshot = sameSessionsExceptTelemetry(snapshotRef.current, sessions)
    ? snapshotRef.current
    : sessions;
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);
  return snapshot;
}

/**
 * `main` is the app's own window. A `companion` is a second window over the same
 * saved state, such as the menu bar panel: it reads what the app saved, saves
 * none of it, and leaves app-wide setup and notices to the main window.
 */
export type StoreRole = 'main' | 'companion';

/**
 * Everything the main window's store does beyond holding state: it saves what
 * changed, settles draft attachments and tells the sidecar the compaction limits.
 */
function StoreKeeper({ state, stateRef }: { state: AppState; stateRef: { current: AppState } }) {
  const dispatch = useStoreDispatch();

  const lifecycleStateRef = useRef(state);
  useLayoutEffect(() => {
    settleComposerDraftLifecycle(lifecycleStateRef.current, state);
    lifecycleStateRef.current = state;
  }, [state]);

  const persistedStateRef = useRef(state);
  useEffect(() => {
    persistStoreChanges(persistedStateRef.current, state);
    persistedStateRef.current = state;
  }, [state]);

  useComposerDraftStoreEffects(stateRef, dispatch);

  // Keep the sidecar's compaction-limit snapshot in sync so live sessions,
  // resumes, and model changes all follow these limits. The bridge queues
  // commands until the socket opens, so the mount-time push is safe. Keyed on
  // the settings revision rather than the values: a clear can leave the values
  // structurally identical (undefined -> undefined) while the user-configured
  // markers changed, and that must still reach the sidecar.
  useEffect(() => {
    updateCompactionSettings(compactionSettingsSnapshot(stateRef.current));
  }, [stateRef, state.compactionSettingsRev]);

  // Persist the reload snapshot only when the session list or the active
  // transcript actually changed (references are immutable), debounced so
  // streaming bursts coalesce into one write. The scheduler owns its timer,
  // so an unrelated state change can never cancel a pending write, and the
  // effect depends on the derived active transcript so background sessions'
  // transcript updates do not retrigger it.
  const [snapshotScheduler] = useState(() => createSnapshotScheduler(400));
  const snapshotSessions = useSnapshotSessions(state.sessions);
  const activeTranscriptEvents = state.activeAppSessionId
    ? state.transcripts[state.activeAppSessionId]
    : undefined;
  useEffect(() => {
    const activeId = state.activeAppSessionId;
    snapshotScheduler.push({
      sessions: snapshotSessions,
      sessionOrder: state.sessionOrder,
      listConfirmedSessionIds: state.listConfirmedSessionIds,
      activeTranscript:
        activeId !== null && activeTranscriptEvents !== undefined
          ? { appSessionId: activeId, events: activeTranscriptEvents }
          : undefined,
    });
  }, [
    snapshotScheduler,
    snapshotSessions,
    state.sessionOrder,
    state.listConfirmedSessionIds,
    state.activeAppSessionId,
    activeTranscriptEvents,
  ]);
  useEffect(
    () => () => {
      snapshotScheduler.cancel();
    },
    [snapshotScheduler],
  );

  return null;
}

export function StoreProvider({
  role = 'main',
  children,
}: {
  role?: StoreRole;
  children: ReactNode;
}) {
  const isMain = role === 'main';
  const [state, reduceDispatch] = useReducer(reducer, initialState);
  const stateRef = useRef(state);
  const listenersRef = useRef(new Set<() => void>());
  const bridgeActionBatcherRef = useRef<StreamingPublicationBatcher<Action> | null>(null);
  const dispatch = useCallback<React.Dispatch<Action>>((action) => {
    // A bridge event received before this local action must reduce first even
    // when it is waiting in the current frame's follower batch.
    const batcher = bridgeActionBatcherRef.current;
    if (batcher) batcher.dispatchLocal(action);
    else reduceDispatch(action);
  }, []);
  const [store] = useState<StoreContextValue>(() => ({
    getState: () => stateRef.current,
    subscribe: (listener) => {
      listenersRef.current.add(listener);
      return () => {
        listenersRef.current.delete(listener);
      };
    },
    dispatch,
  }));

  useLayoutEffect(() => {
    stateRef.current = state;
    // Closes the perf receive→commit leg for events reduced by this commit.
    noteStoreCommitted();
    for (const listener of listenersRef.current) listener();
  }, [state]);

  useEffect(() => {
    // Concurrent streams can deliver many bridge events per frame (token
    // deltas, usage and context telemetry, child updates), and every dispatch
    // still notifies each selective subscriber. Visible work keeps an
    // immediate leading edge with a 48ms (~21Hz) coalescing lane so sustained
    // bursts never force 60-100Hz full layout/paint/raster commits; off-screen
    // deltas coalesce on a slower lane, with every ordering barrier flushed first.
    const dispatchBatch = (actions: Action[]) => {
      reduceDispatch({ type: 'BATCH', actions });
    };
    const fastLane = createOrderedActionBatcher<Action, number>({
      dispatchOne: reduceDispatch,
      dispatchBatch,
      schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
      cancel: (timer) => {
        window.clearTimeout(timer);
      },
      delayMs: 48,
      burstDelayMs: 96,
      burstThreshold: 3,
    });
    const chatInView = (appSessionId: string) => isChatInView(stateRef.current, appSessionId);
    const batcher = createStreamingPublicationBatcher<Action, number>({
      fastLane,
      isDeferrable: (action) =>
        action.type === 'SESSION_TRANSCRIPT' &&
        isDeferrableOffScreenTranscript(action.event, stateRef.current.sessions, chatInView),
      dispatchOne: reduceDispatch,
      dispatchBatch,
      schedule: (callback, delayMs) => window.setTimeout(callback, delayMs),
      cancel: (timer) => {
        window.clearTimeout(timer);
      },
      delayMs: 240,
    });
    bridgeActionBatcherRef.current = batcher;
    const unsub = bridge.subscribeBatch((events, fromSnapshot) => {
      const actions: Action[] = fromSnapshot ? [{ type: 'BRIDGE_SNAPSHOT' }] : [];
      // Reducing the defaults saves the compaction limits, which are the main window's.
      const heard = isMain ? events : events.filter((ev) => ev.type !== 'settings.defaults');
      for (const ev of heard) {
        // Verbose per-event logging runs on every streaming token and eagerly
        // deep-clones + redacts the whole event, so keep it to dev builds only;
        // production strips this branch entirely.
        if (import.meta.env.DEV) console.log('[bridge]', ev.type, sanitizeForLog(ev));
        applyHistoryServerEvent(ev);
        const toastMessage = isMain ? toastMessageForEvent(ev) : undefined;
        if (toastMessage !== undefined) toast.error(toastMessage);
        if (isMain && ev.type === 'sessions.list' && ev.outsideDroidSessionsPruned) {
          pushToast(
            'Outside Droid chats are no longer listed here. Bring any back anytime.',
            'info',
            10_000,
            {
              label: 'Import Session',
              run: () => {
                reduceDispatch({ type: 'OPEN_IMPORT_SESSION' });
              },
            },
          );
        }
        const action = adaptEvent(ev);
        if (!action) {
          // No reducer work means no commit: drop the perf leg instead of
          // closing it against the next unrelated commit.
          discardPendingBridgeEvent(ev);
          continue;
        }
        actions.push(action);
      }
      batcher.pushBridgeBatch(actions);
    });
    // Queued ahead of the snapshot's own events, through the same batcher.
    const unsubReplaced = bridge.subscribeRuntimeReplaced((liveAppSessionIds, resentRequestIds) => {
      batcher.pushBridgeBatch([
        { type: 'SETTINGS_UPDATES_UNANSWERED', liveAppSessionIds, resentRequestIds },
      ]);
    });
    return () => {
      unsub();
      unsubReplaced();
      // StrictMode remounts this effect in dev; deliver anything in flight so
      // no event is lost across the resubscribe.
      batcher.dispose();
      if (bridgeActionBatcherRef.current === batcher) bridgeActionBatcherRef.current = null;
    };
  }, [isMain]);

  return (
    <StoreContext.Provider value={store}>
      {isMain && <StoreKeeper state={state} stateRef={stateRef} />}
      {children}
    </StoreContext.Provider>
  );
}

export function StaticStoreProvider({
  state,
  dispatch,
  children,
}: {
  state: AppState;
  dispatch: React.Dispatch<Action>;
  children: ReactNode;
}) {
  const stateRef = useRef(state);
  stateRef.current = state;
  const [store] = useState<StoreContextValue>(() => ({
    getState: () => stateRef.current,
    subscribe: () => () => undefined,
    dispatch,
  }));
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

export function useStoreContext(): StoreContextValue {
  const context = useContext(StoreContext);
  if (!context) throw new Error('useStore must be used within StoreProvider');
  return context;
}

export function useStoreApi(): Pick<StoreContextValue, 'getState' | 'subscribe'> {
  return useStoreContext();
}

export function useStoreDispatch(): React.Dispatch<Action> {
  return useStoreContext().dispatch;
}

export function useStoreSelector<Selected>(
  selector: (state: AppState) => Selected,
  isEqual: (left: Selected, right: Selected) => boolean = Object.is,
): Selected {
  const store = useStoreContext();
  const committedSelectionRef = useRef<{ hasValue: false } | { hasValue: true; value: Selected }>({
    hasValue: false,
  });
  const getSelection = useMemo(() => {
    let hasMemo = false;
    let memoizedState: AppState;
    let memoizedSelection: Selected;
    return () => {
      const nextState = store.getState();
      if (!hasMemo) {
        hasMemo = true;
        memoizedState = nextState;
        const nextSelection = selector(nextState);
        const committed = committedSelectionRef.current;
        if (committed.hasValue && isEqual(committed.value, nextSelection)) {
          memoizedSelection = committed.value;
          return committed.value;
        }
        memoizedSelection = nextSelection;
        return nextSelection;
      }
      if (Object.is(memoizedState, nextState)) return memoizedSelection;
      const nextSelection = selector(nextState);
      memoizedState = nextState;
      if (isEqual(memoizedSelection, nextSelection)) return memoizedSelection;
      memoizedSelection = nextSelection;
      return nextSelection;
    };
  }, [isEqual, selector, store]);
  const selection = useSyncExternalStore(store.subscribe, getSelection, getSelection);
  useEffect(() => {
    committedSelectionRef.current = { hasValue: true, value: selection };
  }, [selection]);
  return selection;
}

export function shallowEqual<T extends Record<string, unknown>>(left: T, right: T): boolean {
  if (Object.is(left, right)) return true;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.is(left[key], right[key]));
}

// Shallow equal with one key compared by a custom rule: selector baskets that
// carry a session object compare it telemetry-blind while every other key
// stays reference-equal.
export function shallowEqualExcept<T extends Record<string, unknown>, K extends keyof T>(
  key: K,
  equalKey: (left: T[K], right: T[K]) => boolean,
): (left: T, right: T) => boolean {
  return (left, right) => {
    if (Object.is(left, right)) return true;
    const leftKeys = Object.keys(left);
    if (leftKeys.length !== Object.keys(right).length) return false;
    if (!equalKey(left[key], right[key])) return false;
    return leftKeys.every((name) => name === String(key) || Object.is(left[name], right[name]));
  };
}
