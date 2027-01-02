import type { PublishedProfile } from '../../packages/remote/src/profile';
import type {
  RemoteInvite,
  RemoteSettings,
  RemoteSetup,
  RemoteState,
} from '../../packages/remote/src/desktop';
import type { ProfileUsageSnapshot } from '../features/profile/profileShare';
import type {
  NativeBrowserDesignEvent,
  NativeBrowserDesignState,
  NativeBrowserKeyPress,
  NativeBrowserLoadFailed,
  NativeBrowserLoaded,
  NativeBrowserAgentPoint,
  NativeBrowserAgentPress,
  NativeBrowserAgentTouch,
  NativeBrowserFrame,
  NativeBrowserWorking,
} from './nativeBrowser';
import type { NativeBrowserChord } from './shortcuts';
import type {
  BrowserViewportMode,
  CanvasErrorCode,
  DesignSystemRef,
  DesignSystemVersionRef,
  FigmaImport,
  OwnedAsset,
  RevisionRef,
  SecretRequest,
  SecretService,
  SecretSummary,
  OutsideAgentHarness,
  OutsideAgentSummary,
  OutsideChatAccess,
  SimulatorApp,
  SimulatorBody,
  SimulatorBox,
  SimulatorChoices,
  ListedSimulator,
  SimulatorDevice,
  SimulatorElement,
  SimulatorInput,
  SimulatorInUse,
  SimulatorPicture,
  SimulatorReference,
  SimulatorRun,
  SimulatorState,
  SimulatorSupport,
} from '@droidex/protocol';
import type { YourPcs, YourPcsAnswers, YourPcsReply, YourPcsRequest } from '@droidex/protocol/wire';
import type { EditorId, EditorTarget } from './editorOpen';
import type { RepoStatus } from './repoEnvironment';
import type { AppUpdate, AppUpdateCheckResult } from './appUpdate';
import type { OnboardingState } from './onboarding';
import type { AppIconMode } from './appIcon';
import type {
  CommitOptions,
  CreateBranchOptions,
  CreatePrOptions,
  CreatePrResult,
  CreateWorktreeOptions,
  DetectPrResult,
  DiffFileList,
  DiffScope,
  DiffStatMode,
  FileDiffOptions,
  FileDiffResult,
  GitActionResult,
  GitBranchList,
  GitDiffStat,
  GitEnvironment,
  GitWorktree,
  GitWorktreeCleanupSafety,
  GithubAvailability,
  GithubSetupResult,
  PostCommentResult,
  PrChecksResult,
  PrCommentsResult,
  PrMergeMethod,
  PrMergeResult,
  PullRequestDiffResult,
  PullRequestListResult,
  PullRequestViewResult,
  PushOptions,
} from '../types/vcs';

export type MacPermission = 'accessibility' | 'screenRecording' | 'fullDiskAccess';

/** Errors are sentences to show the user. */
export type SecretResult = { ok: true } | { ok: false; error: string };

export type SignInResult<Value = void> = { ok: true; value: Value } | { ok: false; error: string };

/** One profile of a browser on this Mac. */
export interface SignInSource {
  browser: string;
  profile: string;
}

export interface SignInBrowser {
  id: string;
  name: string;
  /** What its app is called, to find its icon by. */
  app: string;
  /** The last used first. */
  profiles: { id: string; name: string }[];
}

export interface SignInSite {
  site: string;
  /** It has a cookie of the kind that keeps someone signed in. */
  signedIn: boolean;
  usedAt: number;
}

/** One profile of DROIDEX's own browser, with sign-ins of its own. */
export interface BrowserProfile {
  id: string;
  name: string;
}

export interface BrowserProfiles {
  profiles: BrowserProfile[];
  /** The one that cannot be deleted. */
  firstId: string;
  /** The one picked last, which the next page opens with. */
  latest: string;
  /** The profile of each page, by browser session. */
  pages: Partial<Record<string, string>>;
}

/** A saved login, without its password. */
export interface SavedLogin {
  origin: string;
  username: string;
  /** Agents may use it on its site without asking. */
  always: boolean;
}

/** The agents outside DROIDEX that may use saved secrets. */
export interface OutsideAgentsListing {
  agents: OutsideAgentSummary[];
  /** Why the endpoint is not listening, when it should be. */
  listenError: string | null;
}

/**
 * The card a hovered link shows: what a page declares about itself (`image` is
 * a public HTTPS URL), or a GitHub pull request read from the GitHub API.
 */
export type LinkPreview =
  | { kind: 'page'; title: string; description: string | null; image: string | null }
  | {
      kind: 'pull-request';
      /** `owner/repo` as GitHub spells it. */
      repo: string;
      number: number;
      title: string;
      state: 'open' | 'draft' | 'merged' | 'closed';
      additions: number;
      deletions: number;
      changedFiles: number;
    };

export interface BridgeInfo {
  port: number;
  token: string;
}

export type SidecarLifecycle =
  | 'starting'
  | 'healthy'
  | 'degraded'
  | 'restarting'
  | 'recovery-required'
  | 'stopped';

export interface SidecarSupervisorSnapshot {
  lifecycle: SidecarLifecycle;
  processAlive: boolean;
  bridgeResponsive: boolean;
  lastHeartbeatAt: number | null;
  restartCount: number;
  reason?: string;
  port?: number;
}

export interface CanvasPreviewCaptureRequest {
  requestId: string;
  guestId: number;
  /** Null for a kit-bound guest, whose capture main returns but does not keep. */
  canvasId: string | null;
  designId: string;
  revisionId: string;
  generation: number;
  width: number;
  height: number;
  scaleFactor: number;
  /** Main keeps the capture for one `canvasImageSave` of this request ID. */
  retain: boolean;
}

export type CanvasPreviewCaptureResult =
  | { ok: true; mediaType: 'image/png'; bytes: Uint8Array }
  | { ok: false; error: { code: 'capture_unavailable'; message: string } };

/** A host export answers this way, so a refusal reaches the renderer as its own message. */
export type CanvasExportResult =
  /** `directory` is the folder main's chooser picked; an export to project has none. */
  | { ok: true; filesWritten: number; directory?: string }
  | { ok: false; cancelled: true }
  | { ok: false; code: CanvasErrorCode; message: string };

/** A new app's answer also names the folder the user chose for it. */
export type DesignSystemAppResult =
  | { ok: true; filesWritten: number; directory: string }
  | Extract<CanvasExportResult, { ok: false }>;

/** A folder inside a chat's project, named relative to the project folder. */
export interface ProjectExportTarget {
  appSessionId: string;
  folder: string;
}

export type CanvasImageSaveResult =
  | { ok: true }
  | { ok: false; cancelled: true }
  | { ok: false; code: 'capture_unavailable' | 'storage_failed'; message: string };

export interface TerminalSessionInfo {
  id: string;
  appSessionId: string;
  cwd: string;
  shell: string;
  cols: number;
  rows: number;
  exited?: boolean;
  exitCode?: number | null;
}

export type TerminalEvent =
  | {
      kind: 'replay';
      data: string;
      sequence: number;
      truncated: boolean;
      droppedBytes: number;
      byteOffset: number;
      totalEmittedBytes: number;
    }
  | {
      kind: 'data';
      data: string;
      sequence: number;
      byteOffset: number;
      truncated?: boolean;
      droppedBytes?: number;
      totalEmittedBytes?: number;
    }
  | {
      kind: 'exit';
      sequence: number;
      exitCode: number | null;
      signal: number | null;
    }
  | {
      kind: 'error';
      message: string;
    };

/** One picture of a simulator's screen, whole or as a change to the ones before it. */
export type SimulatorFrame =
  /** The H.264 settings the frames after it need (an `avcC` box). */
  { kind: 'config'; data: Uint8Array } | { kind: 'key' | 'delta' | 'jpeg'; data: Uint8Array };

export interface SimulatorStream {
  /** More frames wait in the simulator while the handler is behind with a few. */
  onFrame: (handler: (frame: SimulatorFrame) => Promise<void> | undefined) => void;
  /** Asks for JPEG pictures from here on, where this machine cannot decode the video. */
  useJpeg: () => void;
  close: () => void;
}

export interface SimulatorApi {
  support: () => Promise<SimulatorSupport>;
  /** Whether the folder holds an Xcode project, a few levels down at most. */
  hasProject: (folder: string) => Promise<boolean>;
  devices: () => Promise<ListedSimulator[]>;
  /** What the device looks like, one for each screen it has. */
  bodies: (udid: string) => Promise<SimulatorBody[]>;
  choices: () => Promise<SimulatorChoices>;
  add: (input: { typeId: string; runtimeId: string }) => Promise<SimulatorDevice>;
  shutDown: (udid: string) => Promise<void>;
  /** Shuts the chat's simulator down and starts it again, unless it has another by now. */
  restart: (appSessionId: string, udid: string) => Promise<void>;
  state: (appSessionId: string) => Promise<SimulatorState>;
  onState: (handler: (state: SimulatorState) => void) => () => void;
  attach: (
    appSessionId: string,
    udid: string,
    /** The chat the user lets it be taken from. */
    options?: { takeOverFrom?: string },
  ) => Promise<SimulatorState | SimulatorInUse>;
  detach: (appSessionId: string) => Promise<void>;
  /** Whether the chat's pane is showing it, which is when a prompt takes its picture along. */
  setShown: (appSessionId: string, shown: boolean) => void;
  stream: (appSessionId: string) => SimulatorStream;
  input: (appSessionId: string, event: SimulatorInput) => Promise<void>;
  /** Takes one of the agent's notes off the screen. */
  dismissNote: (appSessionId: string, id: string) => Promise<void>;
  /** Restarts the simulator's touch service after Device Hub took it. Its open apps close. */
  restoreInput: (appSessionId: string) => Promise<void>;
  read: (appSessionId: string) => Promise<SimulatorElement[]>;
  /** Where an element, or else what is in the middle of the box, comes from in the user's code. */
  sourceOf: (
    appSessionId: string,
    marked: { box: SimulatorBox; element?: SimulatorElement },
  ) => Promise<Pick<SimulatorReference, 'source' | 'candidates'>>;
  /** The app in front, or undefined on the Home Screen. */
  app: (appSessionId: string) => Promise<SimulatorApp | undefined>;
  screenshot: (appSessionId: string) => Promise<SimulatorPicture>;
  setAppearance: (appSessionId: string, appearance: 'light' | 'dark') => Promise<void>;
  setTextSize: (appSessionId: string, size: string) => Promise<void>;
  run: (appSessionId: string, input: { folder: string; scheme?: string }) => Promise<SimulatorRun>;
  cancelRun: (appSessionId: string) => Promise<void>;
}

export interface TerminalDataChannel {
  postInput: (data: string) => void;
  onEvent: (handler: (event: TerminalEvent) => void) => () => void;
  close: () => void;
}

// Stored values every copy of the app shares; the desktop app accepts no others.
export type SharedStorageKey = 'droid-workspaces' | 'droid-chat-metadata';

export interface SharedStorageChange {
  key: SharedStorageKey;
  value: string;
}

export interface DirectoryListing {
  path: string;
  parent: string | null;
  directories: string[];
}

export interface FilesEntry {
  name: string;
  kind: 'directory' | 'file';
}

export interface FilesListing {
  root: string;
  relative: string;
  entries: FilesEntry[];
  totalSeen: number;
  capped: boolean;
  permissionDenied: boolean;
}

export interface FilePreviewPayload {
  category: 'text' | 'image' | 'pdf' | 'docx' | 'xlsx' | 'video' | 'audio' | 'external';
  totalSize: number;
  ctimeMs: number;
  sizeCapBytes: number;
  previewable: boolean;
  oversize?: boolean;
  reason?: string;
  encoding?: 'utf8' | 'binary';
  text?: string;
  data?: Uint8Array;
  path: { root: string; relative: string };
}

export type FeedbackCategory = 'bug' | 'bad_result' | 'good_result' | 'safety' | 'other';

export interface FeedbackAttachments {
  sessionLog?: boolean;
  screenshot?: boolean;
  appState?: boolean;
}

export interface FeedbackReportRequest {
  category: FeedbackCategory;
  description: string;
  attachments?: FeedbackAttachments;
  attachmentData?: {
    sessionLog?: { category: string; message: string; level?: string; timestamp: number }[];
    appState?: Record<string, unknown>;
  };
}

export interface FeedbackReportReceipt {
  reportId: string;
  userId: string;
  eventId: string;
}

/** What was last sent, exactly. A picture or crash dump is named, not included. */
export interface SentRecord {
  at: string;
  content: unknown;
}

/** Everything DROIDEX sends about itself, for Settings. */
export interface AnonymousIdentity {
  /** Shared by the user's linked PCs. Null while none is stored. */
  userId: string | null;
  pcId: string | null;
  /** Null when nothing was sent under the stored user ID. */
  sent: {
    /** The daily count, to PostHog. */
    appActive: SentRecord | null;
    /** App session health, to Sentry. */
    appSession: SentRecord | null;
    crash: SentRecord | null;
    /** A `/bug` or `/feedback` report, to Sentry. */
    feedback: SentRecord | null;
  };
  usageAnalytics: { enabled: boolean };
  automaticDiagnostics: { enabled: boolean };
}

export interface NotifyOptions {
  /** When true, the OS notification plays without sound. */
  silent?: boolean;
  /** Session to open when the user clicks the notification. */
  appSessionId?: string;
  /** A PNG data URL to show in place of the app's icon. */
  picture?: string;
}

export type NotifyResult =
  | { shown: true }
  | {
      shown: false;
      reason: 'unsupported' | 'permission_denied' | 'failed' | 'timeout';
      message?: string;
    };

export type SaveImageResult = { saved: true; filePath: string } | { saved: false };
export type RemoteNotificationState =
  | 'on'
  | 'off'
  | 'unsupported'
  | 'needs-home-screen'
  | 'not-remembered';
/** How this browser can put DROIDEX on the Home Screen: the browser's own prompt, or Safari's Share sheet. */
export type RemoteHomeScreen = 'installed' | 'prompt' | 'share-sheet' | 'unavailable';
/** A Remote browser's own pairing with the laptop. */
export interface RemoteBrowserControls {
  handle: string;
  trustedUntil: () => number;
  notifications: () => Promise<RemoteNotificationState>;
  setNotifications: (enabled: boolean) => Promise<RemoteNotificationState>;
  homeScreen: () => RemoteHomeScreen;
  installHomeScreen: () => Promise<RemoteHomeScreen>;
  /** A Home Screen app on iPhone keeps its own storage, so it pairs from this link. */
  copyPairingLink: () => Promise<void>;
  forget: () => Promise<void>;
}
/** The part of a WebSocket the bridge uses; a Remote browser tunnels it to the laptop. */
export interface BridgeSocket {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
}
/** How tall the bot's menu bar panel stands: the latest messages, or a full chat. */
export type MenuBarBotSize = 'compact' | 'expanded';
/** What DROIDEX puts in the macOS menu bar. Main saves it and is its only owner. */
export interface MenuBarPreference {
  /** DROIDEX's own item, a menu of recent chats. */
  app: boolean;
  /** The bot's item, which drops down its chat. */
  bot: boolean;
  botSize: MenuBarBotSize;
  /** Whether a new message drops the panel down in place of a macOS notification. */
  botDropsDown: boolean;
}
export interface MenuBarChat {
  appSessionId: string;
  title: string;
  /** The project the chat is listed under, or null for one outside any project. */
  project: string | null;
  updatedAt: number;
}
export interface MenuBarIconImage {
  x1: string;
  x2: string;
}
/** Black template PNGs when unmarked, or light and dark PNGs when marked with a coloured dot. */
export type MenuBarBotIcon = MenuBarIconImage | { light: MenuBarIconImage; dark: MenuBarIconImage };
/** The bot's item as last drawn. */
export interface MenuBarBot {
  name: string;
  /** What VoiceOver and the tooltip say after the name, such as "Working, 2 new messages". */
  status: string;
  icon: MenuBarBotIcon;
}
export interface BotNewsCursor {
  message: string | undefined;
  decisions: string[];
}
/** A peek came down by itself for a new message and has not been used yet. */
export type MenuBarPanelView = 'hidden' | 'peek' | 'open';
/** The menu bar's items and the bot's panel under one of them. */
export interface MenuBarApi {
  preference: () => Promise<MenuBarPreference>;
  setPreference: (patch: Partial<MenuBarPreference>) => Promise<MenuBarPreference>;
  onPreference: (handler: (preference: MenuBarPreference) => void) => () => void;
  /** The main window's most recent chats, newest first. The menu keeps the last it was given. */
  setChats: (chats: MenuBarChat[]) => Promise<void>;
  /** The menu's New chat was picked; the handler collects it with `takeNewChat`. */
  onNewChat: (handler: () => void) => () => void;
  /** True once for each New chat, including one picked before this window had loaded. */
  takeNewChat: () => Promise<boolean>;
  setBot: (bot: MenuBarBot) => Promise<void>;
  /** The last news heard, null on first load, false while the other window tells it. */
  followBot: (news: BotNewsCursor & { at?: number }) => Promise<BotNewsCursor | null | false>;
  onBotHandover: (handler: () => void) => () => void;
  /** Only the panel's own window can call these. */
  panel: {
    ready: () => Promise<void>;
    view: () => Promise<MenuBarPanelView>;
    onView: (handler: (view: MenuBarPanelView) => void) => () => void;
    /** Follows the grab handle, in points from the top of the panel. */
    drag: (height: number) => void;
    /** The handle was let go: snaps to the nearer size and saves it. */
    settle: () => Promise<void>;
    /** Keeps a peek down while the pointer or the keyboard is in it. */
    hold: (isHeld: boolean) => void;
    /** Gives something opened over the chat the full height for now, whatever size is saved. */
    makeRoom: (isNeeded: boolean) => void;
    close: () => Promise<void>;
    /** Shows a chat in the main window, opening one if none is open. */
    openInApp: (appSessionId: string) => Promise<void>;
  };
}
export interface DroidexApi {
  /** Set by DROIDEX Remote: this window is a browser driving the laptop over the relay. */
  remoteBrowser?: RemoteBrowserControls;
  openBridgeSocket?: (url: string) => BridgeSocket;
  getRemoteState: () => Promise<RemoteState>;
  configureRemote: (patch: Partial<RemoteSettings>) => Promise<RemoteState>;
  setupRemoteAuthenticator: () => Promise<RemoteSetup>;
  confirmRemoteAuthenticator: (code: string) => Promise<RemoteState>;
  /** A pairing link that stands in for the authenticator code once. The same one until it is used or runs out. */
  createRemoteInvite: () => Promise<RemoteInvite>;
  decideRemoteRequest: (id: string, approved: boolean) => Promise<RemoteState>;
  revokeRemoteDevice: (id: string) => Promise<RemoteState>;
  resetRemotePairing: () => Promise<RemoteState>;
  getPublishedProfile: () => Promise<PublishedProfile | null>;
  /** Refused with "public profile changed" unless `currentPayload` is still the published one. */
  publishPublicProfile: (
    currentPayload: string | null,
    payload: string,
  ) => Promise<PublishedProfile>;
  revokePublicProfile: (payload: string) => Promise<void>;
  remoteQr: (text: string) => Promise<string>;
  onRemoteState: (handler: (state: RemoteState) => void) => () => void;
  getProfileUsage: () => Promise<ProfileUsageSnapshot>;
  bridgeInfo: () => Promise<BridgeInfo>;
  sidecarStatus: () => Promise<SidecarSupervisorSnapshot>;
  onSidecarStatus: (handler: (status: SidecarSupervisorSnapshot) => void) => () => void;
  pickDirectory: () => Promise<string | null>;
  /** Their paths, or from a phone the files themselves: the laptop cannot reach those. */
  pickFiles: () => Promise<(string | File)[]>;
  canvasPickImage: (canvasId: string) => Promise<OwnedAsset | null>;
  canvasDropImage: (canvasId: string, file: File) => Promise<OwnedAsset>;
  canvasPasteSvg: (canvasId: string, svg: string) => Promise<OwnedAsset>;
  /** Reads the Figma frame a link names; its pictures become the canvas's images. */
  canvasImportFigma: (canvasId: string, link: string) => Promise<FigmaImport>;
  canvasPickKitImage: () => Promise<OwnedAsset | null>;
  canvasDropKitImage: (file: File) => Promise<OwnedAsset>;
  /** A kit image's bytes, or null when the store does not hold that image intact. */
  canvasReadKitImage: (
    assetId: string,
  ) => Promise<{ mime: OwnedAsset['mediaType']; data: Uint8Array } | null>;
  listDirectories: (path: string) => Promise<DirectoryListing>;
  canonicalPath: (path: string) => Promise<string>;
  saveImage: (dataUrl: string) => Promise<string>;
  saveAttachment: (name: string, dataUrl: string) => Promise<string>;
  discardImage: (path: string) => Promise<void>;
  discardAttachment: (path: string) => Promise<void>;
  /** Original-name metadata owned with a content-addressed pasted object. */
  attachmentMetadata: (path: string) => Promise<{ name?: string; mime: string } | null>;
  /** Pins owned pasted objects as chat history. Never pass user path references. */
  commitAttachments: (paths: string[]) => Promise<void>;
  /** Releases the pin for an unsent queued prompt; sent transcript history stays pinned. */
  releaseAttachments: (paths: string[]) => Promise<void>;
  /** Moves unsent queued prompt pins back to owned draft references for editing. */
  restoreAttachments: (paths: string[]) => Promise<void>;
  /** Deletes only unpinned objects past their grace that no restored draft retained. */
  reconcileDraftAttachments: (retainedPaths: string[]) => Promise<{ deleted: number }>;
  copyImage: (url: string) => Promise<void>;
  saveImageAs: (url: string, name: string) => Promise<SaveImageResult>;
  pathForFile: (file: File) => string;
  notify: (title: string, body: string, options?: NotifyOptions) => Promise<NotifyResult>;
  /** A notification may have been opened; the handler reads it with `readPendingNotificationSession`. */
  onNotificationActivate: (handler: () => void) => () => void;
  readPendingNotificationSession: () => Promise<{ appSessionId: string } | null>;
  ackNotificationActivate: (appSessionId: string) => Promise<void>;
  setApiKey: (key: string) => Promise<void>;
  listFiles: (dir: string) => Promise<string[]>;
  getPerformanceMetrics: () => Promise<DesktopPerformanceMetrics>;
  /** Null where previews cannot run, such as a Remote browser. */
  canvasPreviewUrl: string | null;
  canvasPreviewBind: (guestId: number, binding: PreviewGuestBinding) => Promise<boolean>;
  canvasPreviewTerminate: (guestId: number) => Promise<boolean>;
  canvasPreviewCapture: (
    request: CanvasPreviewCaptureRequest,
  ) => Promise<CanvasPreviewCaptureResult>;
  canvasPreviewCancelCapture: (requestId: string) => Promise<boolean>;
  canvasThumbnailRead: (
    canvasId: string,
    designId: string,
    revisionId: string,
  ) => Promise<Uint8Array | null>;
  canvasImageSave: (requestId: string, suggestedName: string) => Promise<CanvasImageSaveResult>;
  canvasSvgSave: (svg: string, suggestedName: string) => Promise<CanvasImageSaveResult>;
  canvasExportSource: (
    canvasId: string,
    ref: RevisionRef,
    project?: ProjectExportTarget & { requestId: string },
  ) => Promise<CanvasExportResult>;
  canvasExportSourceCancel: (requestId: string) => Promise<void>;
  canvasExportDesignSystem: (ref: DesignSystemVersionRef) => Promise<CanvasExportResult>;
  canvasCreateDesignSystemApp: (ref: DesignSystemRef) => Promise<DesignSystemAppResult>;
  systemIdleTime: () => Promise<number>;
  powerTier: () => Promise<DesktopPowerTierSnapshot>;
  onPowerTier: (handler: (snapshot: DesktopPowerTierSnapshot) => void) => () => void;
  /** Whether the window has the keyboard, be it in the app or in a page it shows. */
  onWindowFocus: (handler: (focused: boolean) => void) => () => void;
  onMemoryPressure: (handler: (payload: { at: number }) => void) => () => void;
  readFile: (path: string) => Promise<string>;
  /** The bytes behind a droidex-img URL, for a Remote browser that cannot load the scheme. */
  readLocalImage: (url: string) => Promise<{ mime: string; data: Uint8Array }>;
  /** The laptop window's stored values for these keys, so a Remote browser starts from its projects and look. */
  readRendererStorage: (keys: string[]) => Promise<Record<string, string | null>>;
  /** Relays a saved shared value to the laptop window and every paired Remote browser but this one. */
  writeSharedStorage: (key: SharedStorageKey, value: string) => Promise<void>;
  onSharedStorage: (handler: (change: SharedStorageChange) => void) => () => void;
  repoStatus: (dir: string) => Promise<RepoStatus | null>;
  listEditors: () => Promise<EditorId[]>;
  editorIcon: (editor: EditorId) => Promise<string | null>;
  /** An installed Mac app's own icon as a data URL. */
  macAppIcon: (app: { bundleId?: string; name: string }) => Promise<string | null>;
  openProject: (dir: string, editor: EditorId, target: EditorTarget) => Promise<void>;
  gitEnvironment: (dir: string) => Promise<GitEnvironment>;
  gitBranches: (dir: string) => Promise<GitBranchList>;
  gitWorktrees: (dir: string, options?: { live?: boolean }) => Promise<GitWorktree[]>;
  gitWorktreeCleanupSafety: (dir: string) => Promise<GitWorktreeCleanupSafety>;
  gitDiffStat: (dir: string, options: { mode: DiffStatMode }) => Promise<GitDiffStat>;
  gitDiffFiles: (
    dir: string,
    options: { mode: DiffScope; appSessionId?: string; since?: string },
  ) => Promise<DiffFileList>;
  gitFileDiff: (dir: string, options: FileDiffOptions) => Promise<FileDiffResult>;
  gitMarkTurnStart: (
    dir: string,
    appSessionId?: string,
  ) => Promise<{ ok: boolean; baseline?: string | null }>;
  gitCreateBranch: (dir: string, options: CreateBranchOptions) => Promise<GitActionResult>;
  gitCheckout: (
    dir: string,
    options: { ref: string; allowDirty?: boolean },
  ) => Promise<GitActionResult>;
  gitCreateWorktree: (dir: string, options: CreateWorktreeOptions) => Promise<GitActionResult>;
  gitRemoveWorktree: (
    dir: string,
    options: { path: string; force?: boolean },
  ) => Promise<GitActionResult>;
  gitCommit: (dir: string, options: CommitOptions) => Promise<GitActionResult>;
  gitPush: (dir: string, options: PushOptions) => Promise<GitActionResult>;
  gitFetch: (dir: string) => Promise<GitActionResult>;
  githubAvailable: () => Promise<GithubAvailability>;
  githubInstall: () => Promise<GithubSetupResult>;
  githubAuthenticate: () => Promise<GithubSetupResult>;
  githubCancelSetup: () => Promise<{ ok: true }>;
  onGithubAuthCode: (handler: (payload: unknown) => void) => () => void;
  githubDetectPr: (dir: string, options: { branch?: string }) => Promise<DetectPrResult>;
  githubListPrs: (
    dir: string,
    options?: { state?: string; limit?: number },
  ) => Promise<PullRequestListResult>;
  githubViewPr: (dir: string, options: { prNumber: number }) => Promise<PullRequestViewResult>;
  githubPrDiff: (dir: string, options: { prNumber: number }) => Promise<PullRequestDiffResult>;
  githubPrChecks: (dir: string, options: { prNumber: number }) => Promise<PrChecksResult>;
  githubPrComments: (dir: string, options: { prNumber: number }) => Promise<PrCommentsResult>;
  githubCreatePr: (dir: string, options: CreatePrOptions) => Promise<CreatePrResult>;
  githubPostComment: (
    dir: string,
    options: { prNumber: number; body: string },
  ) => Promise<PostCommentResult>;
  githubMergePr: (
    dir: string,
    options: { prNumber: number; method: PrMergeMethod },
  ) => Promise<PrMergeResult>;
  getOnboarding: () => Promise<OnboardingState>;
  setOnboarding: (patch: Partial<OnboardingState>) => Promise<OnboardingState>;
  appVersion: () => Promise<string>;
  getAppUpdate: () => Promise<AppUpdate>;
  onAppUpdate: (handler: (update: AppUpdate) => void) => () => void;
  checkAppUpdate: (shouldDownload: boolean) => Promise<AppUpdateCheckResult>;
  downloadAppUpdate: () => Promise<void>;
  restartToUpdate: () => Promise<void>;
  submitFeedbackReport: (report: FeedbackReportRequest) => Promise<FeedbackReportReceipt>;
  getUsageAnalytics: () => Promise<{ enabled: boolean }>;
  setUsageAnalytics: (enabled: boolean) => Promise<{ enabled: boolean }>;
  getAnonymousIdentity: () => Promise<AnonymousIdentity>;
  /** Gives this PC a new user ID and PC ID. Does nothing while none is stored. */
  renewAnonymousIdentity: () => Promise<AnonymousIdentity>;
  getHardwareAcceleration: () => Promise<{ enabled: boolean }>;
  setHardwareAcceleration: (enabled: boolean) => Promise<{ enabled: boolean }>;
  relaunchApp: () => Promise<void>;
  setAppIcon: (mode: AppIconMode) => Promise<AppIconMode>;
  setWindowAppearance: (appearance: {
    translucent: boolean;
    backgroundColor: string;
  }) => Promise<{ translucent: boolean; backgroundColor: string }>;
  openExternal: (url: string) => Promise<void>;
  /** What a public HTTPS page says about itself, or null; never rejects. */
  linkPreview: (url: string) => Promise<LinkPreview | null>;
  terminalCreate: (options: {
    appSessionId: string;
    cwd: string;
    cols: number;
    rows: number;
  }) => Promise<TerminalSessionInfo>;
  terminalResize: (id: string, cols: number, rows: number) => Promise<void>;
  terminalKill: (id: string) => Promise<void>;
  terminalHasChildren: (id: string) => Promise<boolean>;
  terminalList: (appSessionId: string) => Promise<TerminalSessionInfo[]>;
  terminalSubscribe: (id: string) => TerminalDataChannel;
  /** iOS simulators. Absent in a paired browser. */
  simulator?: SimulatorApi;
  /** macOS permissions. Absent in a paired browser and used only on a Mac. */
  macPermissions?: {
    /** What macOS allows right now, whatever the switches in System Settings show. */
    status: () => Promise<Record<MacPermission, boolean>>;
    request: (name: MacPermission) => Promise<void>;
  };
  /** The macOS menu bar. Absent in a paired browser and used only on a Mac. */
  menuBar?: MenuBarApi;
  /** The user's linked PCs. Absent in a paired browser: only this PC's own window decides on them. */
  yourPcs?: {
    [Type in YourPcsRequest['type']]: (
      ...args: Type extends 'state' | 'showCode' | 'hideCode' | 'add' | 'dropFound' | 'leave'
        ? []
        : [Omit<Extract<YourPcsRequest, { type: Type }>, 'type'>]
    ) => Promise<YourPcsReply<YourPcsAnswers[Type]>>;
  } & { onChanged: (handler: (state: YourPcs) => void) => () => void };
  /**
   * Agent secrets. Values go to main only; nothing here ever returns one.
   * Absent in a paired browser: secrets are handled only in the laptop's own window.
   */
  secrets?: {
    /** Without `value`, saves the one the user had already pasted in the chat. */
    submit: (args: { requestId: string; value?: string; label?: string }) => Promise<SecretResult>;
    useSaved: (args: { requestId: string; secretId: string }) => Promise<SecretResult>;
    decline: (args: { requestId: string }) => Promise<SecretResult>;
    /** Lets a command run with saved secrets, or programs use one with a site. */
    approve: (args: { requestId: string }) => Promise<SecretResult>;
    signIn: (args: {
      requestId: string;
      username: string;
      password: string;
      save: boolean;
    }) => Promise<SecretResult>;
    useSavedLogin: (args: { requestId: string; always: boolean }) => Promise<SecretResult>;
    /** The browser is signed in without a login; `reload` when that takes loading the page again. */
    signedIn: (args: { requestId: string; reload: boolean }) => Promise<SecretResult>;
    add: (args: {
      name: string;
      label: string;
      service: SecretService;
      value: string;
    }) => Promise<SecretResult>;
    /** Opens the paste card for the Figma token the canvas imports with. */
    askFigma: () => Promise<Omit<SecretRequest, 'appSessionId'>>;
    list: () => Promise<SecretSummary[]>;
    replace: (args: { id: string; value: string }) => Promise<SecretResult>;
    rename: (args: { id: string; label: string }) => Promise<SecretResult>;
    /** Stops programs from using a secret with a site they were allowed to. */
    disconnect: (args: { id: string; origin: string }) => Promise<SecretResult>;
    check: (args: { id: string }) => Promise<SecretResult>;
    remove: (args: { id: string }) => Promise<SecretResult>;
    onChanged: (listener: () => void) => () => void;
    available: () => Promise<SecretResult>;
    clients: {
      list: () => Promise<OutsideAgentsListing>;
      connect: (args: { harness: OutsideAgentHarness }) => Promise<SecretResult>;
      disconnect: (args: { harness: OutsideAgentHarness }) => Promise<SecretResult>;
      setChatAccess: (args: {
        harness: OutsideAgentHarness;
        chatAccess: OutsideChatAccess;
      }) => Promise<SecretResult>;
      movePort: () => Promise<SecretResult>;
    };
  };
  /**
   * What DROIDEX's own browser is signed in with. No password or cookie is ever
   * returned. Absent in a paired browser, like `secrets`.
   */
  signIns?: {
    /** Browsers on this Mac whose sign-ins can be imported; none on other systems. */
    browsers: () => Promise<SignInResult<SignInBrowser[]>>;
    sites: (args: SignInSource) => Promise<SignInResult<SignInSite[]>>;
    /**
     * Resolves with the sites that were imported and the profile they went into,
     * one there is or one made for them. macOS asks the user first.
     */
    importSites: (
      args: SignInSource & { sites: string[] } & ({ into: string } | { newProfile: string }),
    ) => Promise<SignInResult<{ sites: string[]; into: string }>>;
    signedIn: (args: { profile: string }) => Promise<SignInResult<string[]>>;
    /** Signs a profile out of a site by removing its cookies. */
    forget: (args: { profile: string; site: string }) => Promise<SignInResult>;
    profiles: () => Promise<SignInResult<BrowserProfiles>>;
    /** Tells main of the pages saved here, so one from before profiles stays on the first. */
    keepPages: (args: { pages: string[] }) => Promise<SignInResult>;
    createProfile: (args: { name: string }) => Promise<SignInResult<BrowserProfile>>;
    renameProfile: (args: { id: string; name: string }) => Promise<SignInResult>;
    /** Resolves with the pages that were on it, which have to be mounted again. */
    removeProfile: (args: { id: string }) => Promise<SignInResult<string[]>>;
    /** Puts a page on a profile, and pages opened later. A page there is has to be mounted again. */
    useProfile: (args: { browserSessionId?: string; id: string }) => Promise<SignInResult>;
    logins: () => Promise<SignInResult<{ logins: SavedLogin[]; offers: boolean }>>;
    /** Saves a login before any agent needs it; `site` is the address the user typed. */
    addLogin: (args: { site: string; username: string; password: string }) => Promise<SignInResult>;
    removeLogin: (args: { origin: string }) => Promise<SignInResult>;
    setAlways: (args: { origin: string; always: boolean }) => Promise<SignInResult>;
    /** Whether to offer saving a login the user types into a page. */
    setOffers: (args: { enabled: boolean }) => Promise<SignInResult>;
  };
  terminalUnsubscribe: (id: string) => Promise<void>;
  filesAuthorizeRoot: (root: string) => Promise<string>;
  filesList: (accessToken: string, relative: string) => Promise<FilesListing>;
  filesPreview: (accessToken: string, relative: string) => Promise<FilePreviewPayload>;
  filesWriteDocument: (
    accessToken: string,
    relative: string,
    expected: string,
    text: string,
  ) => Promise<void>;
  filesOpen: (accessToken: string, relative: string) => Promise<void>;
  filesReveal: (accessToken: string, relative: string) => Promise<void>;
  attachmentPreview: (path: string, maxBytes?: number) => Promise<FilePreviewPayload>;
  /** How a text file begins, for its card; null when it is not text. */
  attachmentExcerpt: (path: string) => Promise<string | null>;
  attachmentReveal: (path: string) => Promise<void>;
  nativeBrowserReserve: (
    browserSessionId: string,
    savedUrl?: string,
    savedMode?: BrowserViewportMode,
  ) => Promise<{ src: string; generation: number }>;
  nativeBrowserRelease: (browserSessionId: string) => Promise<void>;
  nativeBrowserWorkingSessions: () => Promise<string[]>;
  nativeBrowserShown: (browserSessionId: string, shown: boolean) => Promise<void>;
  nativeBrowserWatch: (browserSessionId: string, watching: boolean) => Promise<void>;
  nativeBrowserGoBack: (browserSessionId: string) => Promise<boolean>;
  nativeBrowserGoForward: (browserSessionId: string) => Promise<boolean>;
  nativeBrowserSetDesignState: (
    browserSessionId: string,
    state: NativeBrowserDesignState,
  ) => Promise<void>;
  nativeBrowserSetShortcuts: (chords: NativeBrowserChord[]) => Promise<void>;
  onNativeBrowserShortcut: (handler: (press: NativeBrowserKeyPress) => void) => () => void;
  onNativeBrowserDesignEvent: (handler: (event: NativeBrowserDesignEvent) => void) => () => void;
  onNativeBrowserLoaded: (handler: (event: NativeBrowserLoaded) => void) => () => void;
  onNativeBrowserLoadFailed: (handler: (event: NativeBrowserLoadFailed) => void) => () => void;
  /** A page asked for a passkey, which Electron has no prompt for. */
  onNativeBrowserPasskeyRefused: (
    handler: (event: { browserSessionId: string; url: string }) => void,
  ) => () => void;
  onNativeBrowserWorking: (handler: (event: NativeBrowserWorking) => void) => () => void;
  onNativeBrowserAgentPoint: (handler: (event: NativeBrowserAgentPoint) => void) => () => void;
  onNativeBrowserAgentTouch: (handler: (event: NativeBrowserAgentTouch) => void) => () => void;
  onNativeBrowserAgentPress: (handler: (event: NativeBrowserAgentPress) => void) => () => void;
  onNativeBrowserFrame: (handler: (event: NativeBrowserFrame) => void) => () => void;
  onNativeBrowserClosed: (handler: (event: { browserSessionId: string }) => void) => () => void;
}
declare global {
  interface Window {
    droidex?: DroidexApi;
  }
}
interface DesktopPerformanceMetrics {
  timestamp: number;
  webContentsTotal: number;
  ptys: number;
  nativeBrowsers?: { sessions: number; live: number };
  terminals?: { live: number; retained: number; total: number };
  powerTier?: 'interactive' | 'hidden' | 'low-power';
  memory: { rssBytes: number; heapUsedBytes: number; heapTotalBytes: number };
  // Cumulative since app start, not per sample: difference polls for a rate.
  cpu: { userMs: number; systemMs: number };
}
export interface DesktopPowerTierSnapshot {
  tier: 'interactive' | 'hidden' | 'low-power';
  windowVisible: boolean;
  onBattery: boolean;
}
/** What a preview guest may read: one canvas's images and kit fonts, or kit fonts only. */
export type PreviewGuestBinding = { kind: 'canvas'; canvasId: string } | { kind: 'kit' };
