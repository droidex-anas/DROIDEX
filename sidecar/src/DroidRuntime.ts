import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import {
  AutonomyLevel,
  DaemonAuthenticationMode,
  DaemonClient,
  DaemonSessionController,
  DEFAULT_REQUEST_TIMEOUT,
  DroidInteractionMode,
  IPC_DAEMON_URL,
  JsonRpcRequestError,
  LOCAL_MACHINE_ID,
  MachineType,
  MultiSessionStateManager,
  QueuePlacement,
  ReasoningEffort as SdkReasoningEffort,
  ResolveQueuedUserMessageAction,
  SessionPlatform,
  ToolConfirmationOutcome,
  type AskUserResult,
  type Base64ImageSource,
  type ClientAskUserHandler,
  type ClientPermissionHandler,
  type DaemonAuthenticationCredential,
  type DroidStreamEvent,
  type InitializeSessionRequestParams,
  type McpServerConfig,
  type MessageOptions,
  type PendingAskUserRequest,
  type PendingPermission,
  type RequestPermissionHandlerResult,
  type RequestPermissionRequestParams,
} from '@factory/droid-sdk/node';
import { childEnv } from './childEnv.js';
import type {
  DroidProfile,
  Autonomy,
  ReasoningEffort,
  SessionInteractionMode,
} from '@droidex/protocol';
import { droidHome } from './droidProfiles.js';
import { droidOffSettings } from './providers/droid/droidOff.js';
import { mergeGuidance } from './toolGuide.js';
import { spawnDroidDaemon, type SpawnedDroidDaemon } from './DroidTransport.js';
import { buildDroidInvocation, resolveDroidPath } from './Environment.js';
import { DROIDEX_SESSION_TAG, sessionFilePath, sessionOrganizationId } from './history.js';
import {
  ExpiredDroidLoginError,
  readDroidLogin,
  type DroidLogin,
} from './providers/droid/droidLogin.js';
import { readSessionStart } from './sessionFileHead.js';
import { DroidTurn } from './DroidTurn.js';
import { escapeVisualize } from './droidVisuals.js';
import {
  extractBackgroundProcessesSnapshot,
  fresherBackgroundProcesses,
  RuntimeDroidSession,
  sessionTermination,
  type SessionTermination,
  type BackgroundProcessesSnapshot,
  type FactorySession,
  type ResendSignedIn,
  type RuntimeSessionInit,
} from './DroidRuntimeSession.js';
import type { SteerOutcome } from './providers/session.js';

const EXIT_AFTER_DISCONNECT_MS = 20;
const ignoreError = (): void => undefined;

export interface RuntimeHandlers {
  permissionHandler?: ClientPermissionHandler;
  askUserHandler?: ClientAskUserHandler;
  mcpServers?: McpServerConfig[];
  cwd?: string;
  /** Process-native context, never part of a user message. */
  systemPromptAppend?: string;
  extraEnv?: Readonly<Record<string, string>>;
  droidProfile?: DroidProfile;
  /**
   * A Bot session's folder. The session opens only if Droid will open it in
   * this folder and its daemon does not trust it (droidBotContainment.ts).
   */
  fencedFolder?: string;
}

export interface CreateRuntimeSessionOptions extends RuntimeHandlers {
  cwd: string;
  interactionMode: SessionInteractionMode;
  /** Appended to Droid's own system prompt and kept with the session, so loads and compactions restore it. */
  systemPrompt?: string;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  compactionModel?: string;
  compactionTokenLimit?: number;
  compactionThresholdCheckEnabled?: boolean;
  specModeModelId?: string;
  specModeReasoningEffort?: ReasoningEffort;
  autonomyLevel?: Autonomy;
  /** Makes this a session for one question, with no tools and only these instructions. */
  question?: { instructions: string; settingsPath: string };
}

export type { FactorySession, SessionInitResult } from './DroidRuntimeSession.js';

export interface RuntimeStatus {
  mode: 'cli_auth';
  droidPath: string;
  apiKeyConfigured: boolean;
}

// How long a login that Droid could not renew is left before Droid starts for it again.
const LOGIN_RENEWAL_RETRY_MS = 5 * 60_000;

/** What a login can run, as its daemon lists it. */
export interface LoginModels {
  models: readonly Record<string, unknown>[];
  /** The model a new chat starts on. */
  defaultModelId?: string;
  /** The Droid Core model work moves to once Standard runs out. */
  defaultCoreModelId?: string;
}

export interface FactoryRuntime {
  connect(apiKey?: string): void;
  status(): RuntimeStatus;
  // The key set in DROIDEX's Settings, never one read from the CLI's login.
  factoryApiKey(session?: FactorySession): string | undefined;
  createSession(options: CreateRuntimeSessionOptions): Promise<FactorySession>;
  loadSession(providerSessionId: string, handlers?: RuntimeHandlers): Promise<FactorySession>;
  readContextBreakdown(session: FactorySession): Promise<unknown>;
  readLogin(droidProfile?: DroidProfile): Promise<DroidLogin>;
  /** The models the main login can run now, as its daemon lists them. */
  readModels(): Promise<LoginModels['models']>;
  readLoginModels(droidProfile: DroidProfile): Promise<LoginModels>;
  processIdOf(session: FactorySession): number | undefined;
  isProcessAlive(session: FactorySession): boolean;
  // Hears the daemon end outside close(), after which every request fails.
  // cleanExit is true for expected daemon inactivity cleanup while idle.
  onProcessExit(
    session: FactorySession,
    listener: (error: Error, cleanExit: boolean) => void,
  ): void;
  steer(
    session: FactorySession,
    text: string,
    steerId: string,
    images?: Base64ImageSource[],
  ): Promise<SteerOutcome>;
  withdrawSteer(session: FactorySession, steerId: string): Promise<boolean>;
  streamTurn(
    session: FactorySession,
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined>;
  observeNotification(session: FactorySession, notification: Record<string, unknown>): void;
  interruptTurn(session: FactorySession): Promise<void>;
  stopTurn(session: FactorySession): void;
  shutdown?(): Promise<void>;
}

interface RegisteredSession {
  readonly interactive: boolean;
  session?: RuntimeDroidSession;
  permissionHandler?: ClientPermissionHandler;
  askUserHandler?: ClientAskUserHandler;
  exit?: { readonly error: Error; readonly cleanExit: boolean };
  readonly exitListeners: Set<(error: Error, cleanExit: boolean) => void>;
}

function registeredSession(handlers: RuntimeHandlers): RegisteredSession {
  return {
    interactive: Boolean(handlers.permissionHandler ?? handlers.askUserHandler),
    permissionHandler: handlers.permissionHandler,
    askUserHandler: handlers.askUserHandler,
    exitListeners: new Set(),
  };
}

// Multiple handles for one provider session ID can overlap (for example a
// background history rename alongside a live chat resume). Tracking handles
// in one slot keeps interactive ownership authoritative and ensures
// daemon.close_session only runs once the last handle closes.
interface SessionSlot {
  readonly handles: Set<RegisteredSession>;
  opened: boolean;
  backgroundProcesses?: BackgroundProcessesSnapshot | undefined;
}

// Ordinary chats share a daemon for their credentials. Project workers with
// reserved ports need a separate environment so no chat inherits their ports.
interface DaemonHostOptions {
  key: string;
  home: string;
  apiKey: string | undefined;
  scopedEnvironment: boolean;
  daemon: SpawnedDroidDaemon;
  controller: DaemonSessionController;
  authenticate: () => Promise<void>;
  sessionStateManager: MultiSessionStateManager;
  onUnexpectedExit: (host: DaemonHost, error: Error, closing: Promise<void>) => void;
  onSessionExited: (host: DaemonHost) => void;
}

class DaemonHost {
  readonly key: string;
  readonly home: string;
  readonly apiKey: string | undefined;
  readonly scopedEnvironment: boolean;
  readonly daemon: SpawnedDroidDaemon;
  readonly controller: DaemonSessionController;
  readonly sessionStateManager: MultiSessionStateManager;
  private readonly authenticate: () => Promise<void>;
  signingIn: Promise<void> | undefined;
  private readonly onUnexpectedExit: (
    host: DaemonHost,
    error: Error,
    closing: Promise<void>,
  ) => void;
  private readonly onSessionExited: (host: DaemonHost) => void;
  readonly sessions = new Map<string, SessionSlot>();
  private readonly closingSessions = new Map<string, Promise<void>>();
  private readonly unclosedSessions = new Set<string>();
  private pendingAdmissions = 0;
  private closePromise: Promise<void> | undefined;
  retired = false;
  closed = false;
  crashError: Error | undefined;
  private readonly openPermissionIds = new Set<string>();
  private readonly openAskUserIds = new Set<string>();
  private readonly stopExitWatch: () => void;

  constructor(options: DaemonHostOptions) {
    this.key = options.key;
    this.scopedEnvironment = options.scopedEnvironment;
    this.home = options.home;
    this.apiKey = options.apiKey;
    this.daemon = options.daemon;
    this.controller = options.controller;
    this.authenticate = options.authenticate;
    this.sessionStateManager = options.sessionStateManager;
    this.onUnexpectedExit = options.onUnexpectedExit;
    this.onSessionExited = options.onSessionExited;
    this.controller.on('sessionNotification', this.handleNotification);
    this.controller.on('permissionRequested', this.handlePermission);
    this.controller.on('askUserRequested', this.handleAskUser);
    this.controller.on('disconnected', this.handleDisconnected);
    this.stopExitWatch = this.daemon.onExit((error) => {
      this.handleCrash(error);
    });
  }

  // Droid can drop a connection's sign-in while the connection stays open. It
  // refuses the prompt without taking it, so the same prompt is safe to resend.
  readonly resendSignedIn: ResendSignedIn = async (error, send, isCurrent) => {
    if (!isSignedOutError(error)) throw error;
    await this.signInAgain();
    if (!isCurrent()) throw error;
    try {
      await send();
    } catch (retryError) {
      throw isSignedOutError(retryError) ? this.failSignIn(retryError) : retryError;
    }
  };

  private signInAgain(): Promise<void> {
    this.signingIn ??= this.authenticate()
      .then(
        () => this.reloadSessions(),
        (error: unknown) => {
          throw this.failSignIn(error);
        },
      )
      .finally(() => {
        this.signingIn = undefined;
      });
    return this.signingIn;
  }

  // Losing the sign-in also ended this connection's session notifications, so a
  // session left unloaded would take prompts and never report its replies.
  private async reloadSessions(): Promise<void> {
    const opened = [...this.sessions].filter(([, slot]) => slot.opened);
    try {
      await Promise.all(
        opened.map(([sessionId]) =>
          this.controller
            .loadSession({
              sessionId,
              sessionSource: { platform: SessionPlatform.Api, delegationSessionId: sessionId },
            })
            .catch((error: unknown) => {
              if (!isSessionNotFoundError(error)) throw error;
            }),
        ),
      );
    } catch (error) {
      this.handleCrash(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  }

  // Ends this daemon so the next prompt starts one with the current login.
  private failSignIn(cause: unknown): Error {
    const error = new Error('Droid is signed out. Sign in to Droid again.', { cause });
    this.handleCrash(error);
    return error;
  }

  register(sessionId: string, entry: RegisteredSession): boolean {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.handles.add(entry);
      return false;
    }
    this.sessions.set(sessionId, { handles: new Set([entry]), opened: false });
    return true;
  }

  markOpened(sessionId: string): void {
    const slot = this.sessions.get(sessionId);
    if (slot) slot.opened = true;
  }

  move(fromSessionId: string, toSessionId: string, entry: RegisteredSession): void {
    if (fromSessionId === toSessionId) return;
    const previousSlot = this.sessions.get(fromSessionId);
    const wasOpened = previousSlot?.opened === true;
    const backgroundProcesses = previousSlot?.backgroundProcesses;
    this.unregister(fromSessionId, entry);
    this.register(toSessionId, entry);
    if (wasOpened) this.markOpened(toSessionId);
    const nextSlot = this.sessions.get(toSessionId);
    if (nextSlot && backgroundProcesses) {
      nextSlot.backgroundProcesses = fresherBackgroundProcesses(
        nextSlot.backgroundProcesses,
        backgroundProcesses,
      );
    }
  }

  hasEntry(sessionId: string, entry: RegisteredSession): boolean {
    return this.sessions.get(sessionId)?.handles.has(entry) === true;
  }

  hasInteractiveHandle(sessionId: string): boolean {
    const slot = this.sessions.get(sessionId);
    if (!slot) return false;
    for (const handle of slot.handles) {
      if (handle.interactive) return true;
    }
    return false;
  }

  beginAdmission(): void {
    this.pendingAdmissions += 1;
  }

  endAdmission(): void {
    this.pendingAdmissions = Math.max(0, this.pendingAdmissions - 1);
  }

  owner(sessionId: string): RegisteredSession | undefined {
    const slot = this.sessions.get(sessionId);
    if (!slot) return undefined;
    let interactiveOwner: RegisteredSession | undefined;
    let fallbackOwner: RegisteredSession | undefined;
    for (const handle of slot.handles) {
      if (handle.interactive) interactiveOwner = handle;
      fallbackOwner = handle;
    }
    return interactiveOwner ?? fallbackOwner;
  }

  unregister(sessionId: string, entry: RegisteredSession): boolean {
    const slot = this.sessions.get(sessionId);
    if (!slot?.handles.delete(entry)) return false;
    if (slot.handles.size > 0) return false;
    this.sessions.delete(sessionId);
    return slot.opened;
  }

  // Serializes load admission against any in-flight or previously failed remote
  // close, registering the new handle synchronously once clear so a last-handle
  // close cannot interleave between waiting and registration.
  async prepareLoad(
    sessionId: string,
    entry: RegisteredSession,
    beforeRegister?: () => void,
  ): Promise<boolean> {
    for (;;) {
      const pending = this.closingSessions.get(sessionId);
      if (pending) {
        await pending;
        continue;
      }
      if (this.unclosedSessions.has(sessionId) && !this.closed) {
        await this.closeRemoteSession(sessionId);
        continue;
      }
      if (this.closed) throw new Error('Droid daemon closed.');
      beforeRegister?.();
      return this.register(sessionId, entry);
    }
  }

  closeRemoteSession(sessionId: string): Promise<void> {
    const existing = this.closingSessions.get(sessionId);
    if (existing) return existing;
    const tracked = this.controller
      .closeSession(sessionId)
      .then(
        () => {
          this.unclosedSessions.delete(sessionId);
        },
        (error: unknown) => {
          if (this.closed || isSessionNotFoundError(error)) {
            this.unclosedSessions.delete(sessionId);
            return;
          }
          this.unclosedSessions.add(sessionId);
          throw error;
        },
      )
      .finally(() => {
        if (this.closingSessions.get(sessionId) === tracked) {
          this.closingSessions.delete(sessionId);
        }
      });
    this.closingSessions.set(sessionId, tracked);
    return tracked;
  }

  get isEmpty(): boolean {
    return (
      this.sessions.size === 0 && this.closingSessions.size === 0 && this.pendingAdmissions === 0
    );
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.stopExitWatch();
    this.controller.off('sessionNotification', this.handleNotification);
    this.controller.off('permissionRequested', this.handlePermission);
    this.controller.off('askUserRequested', this.handleAskUser);
    this.controller.off('disconnected', this.handleDisconnected);
    this.sessions.clear();
    this.unclosedSessions.clear();
    this.controller.destroy();
    this.sessionStateManager.clear();
    this.closePromise = this.daemon.close().catch(ignoreError);
    return this.closePromise;
  }

  private handleCrash(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.crashError = error;
    this.stopExitWatch();
    this.controller.off('sessionNotification', this.handleNotification);
    this.controller.off('permissionRequested', this.handlePermission);
    this.controller.off('askUserRequested', this.handleAskUser);
    this.controller.off('disconnected', this.handleDisconnected);
    const affected: RegisteredSession[] = [];
    for (const slot of this.sessions.values()) {
      for (const entry of slot.handles) affected.push(entry);
    }
    this.sessions.clear();
    this.controller.destroy();
    this.sessionStateManager.clear();
    // A final IPC disconnect can happen while the daemon process is still
    // alive; terminate it immediately so it cannot leak after host removal.
    const closing = this.daemon.close().catch(ignoreError);
    this.onUnexpectedExit(this, error, closing);
    for (const entry of affected) {
      entry.exit = { error, cleanExit: false };
      entry.session?.markExited(error);
      for (const listener of entry.exitListeners) listener(error, false);
    }
  }

  private readonly handleDisconnected = (code: number, reason: string, final: boolean) => {
    if (!final || this.closed) return;
    // A daemon that crashed reports its exit within 2 ms of closing its channel,
    // and only the exit carries the reason. One told to quit lives on for a second
    // without a channel, so waiting longer would send it work it cannot take.
    setTimeout(() => {
      this.handleCrash(
        new Error(`Droid daemon disconnected (${String(code)}): ${reason || 'closed'}`),
      );
    }, EXIT_AFTER_DISCONNECT_MS);
  };

  private readonly handleNotification = ({
    sessionId,
    notification,
    observed,
  }: {
    sessionId: string;
    notification: Record<string, unknown>;
    observed?: boolean;
  }) => {
    if (observed) return;
    const termination = sessionTermination(notification);
    if (termination !== undefined) {
      this.handleSessionExit(sessionId, notification, termination);
      return;
    }
    const backgroundSnapshot = extractBackgroundProcessesSnapshot(notification);
    if (backgroundSnapshot) {
      const slot = this.sessions.get(sessionId);
      if (slot) {
        slot.backgroundProcesses = fresherBackgroundProcesses(
          slot.backgroundProcesses,
          backgroundSnapshot,
        );
      }
    }
    this.owner(sessionId)?.session?.deliverNotification(notification);
  };

  private handleSessionExit(
    sessionId: string,
    notification: Record<string, unknown>,
    termination: SessionTermination,
  ): void {
    const slot = this.sessions.get(sessionId);
    if (!slot) return;
    this.sessions.delete(sessionId);
    this.unclosedSessions.delete(sessionId);
    const error = new Error(termination.message);
    for (const entry of slot.handles) {
      entry.exit = { error, cleanExit: termination.cleanExit };
      entry.session?.deliverNotification(notification);
      entry.session?.markExited(error);
      for (const listener of entry.exitListeners) listener(error, termination.cleanExit);
    }
    this.onSessionExited(this);
  }

  private readonly handlePermission = (permission: PendingPermission) => {
    if (this.openPermissionIds.has(permission.requestId)) return;
    const entry = this.findPermissionOwner(permission);
    if (!entry) return;
    this.openPermissionIds.add(permission.requestId);
    void this.respondToPermission(entry, permission).finally(() => {
      this.openPermissionIds.delete(permission.requestId);
    });
  };

  private readonly handleAskUser = (request: PendingAskUserRequest) => {
    if (request.blocking === false) return;
    if (this.openAskUserIds.has(request.requestId)) return;
    const entry = this.owner(request.sessionId);
    if (!entry) return;
    this.openAskUserIds.add(request.requestId);
    void this.respondToAskUser(entry, request).finally(() => {
      this.openAskUserIds.delete(request.requestId);
    });
  };

  private findPermissionOwner(permission: PendingPermission): RegisteredSession | undefined {
    const direct = this.owner(permission.sessionId);
    if (direct) return direct;
    for (const associatedId of permission.associatedSessionIds) {
      const associated = this.owner(associatedId);
      if (associated) return associated;
    }
    return undefined;
  }

  private async respondToPermission(
    entry: RegisteredSession,
    permission: PendingPermission,
  ): Promise<void> {
    let response: RequestPermissionHandlerResult | undefined;
    if (entry.permissionHandler) {
      try {
        response = await entry.permissionHandler({
          sessionId: permission.sessionId,
          toolUses: permission.toolUses,
          options: publicPermissionOptions(permission.options),
          associatedSessionIds: permission.associatedSessionIds,
          ...(permission.workerSessionId && permission.workerSessionId !== permission.sessionId
            ? { workerSessionId: permission.workerSessionId }
            : {}),
        });
      } catch {
        response = undefined;
      }
    }
    let payload: { selectedOption: ToolConfirmationOutcome } & Record<string, unknown>;
    if (response === undefined) {
      payload = { selectedOption: ToolConfirmationOutcome.Cancel };
    } else if (typeof response === 'string') {
      payload = { selectedOption: response as ToolConfirmationOutcome };
    } else {
      payload = {
        ...response,
        selectedOption: response.selectedOption as ToolConfirmationOutcome,
      };
    }
    try {
      await this.controller.respondToPermission({
        permissionId: permission.requestId,
        sessionId: permission.sessionId,
        ...payload,
      });
    } catch {
      // Prompt may already have been cancelled or resolved by session close/interrupt.
    }
  }

  private async respondToAskUser(
    entry: RegisteredSession,
    request: PendingAskUserRequest,
  ): Promise<void> {
    let result: AskUserResult = { cancelled: true, answers: [] };
    if (entry.askUserHandler) {
      try {
        result = await entry.askUserHandler({
          sessionId: request.sessionId,
          toolCallId: request.toolCallId,
          questions: request.questions,
        });
      } catch {
        // Fall through with cancelled answer so the daemon does not hang.
      }
    }
    try {
      await this.controller.respondToAskUser({
        requestId: request.requestId,
        sessionId: request.sessionId,
        result,
      });
    } catch {
      // Prompt may already have been cancelled or resolved by session close/interrupt.
    }
  }
}

export class DroidRuntime implements FactoryRuntime {
  private explicitApiKey: string;
  private disposed = false;

  private isDisposed(): boolean {
    return this.disposed;
  }
  private readonly daemons = new Map<string, Promise<DaemonHost>>();
  private readonly retiringDaemons = new Set<Promise<DaemonHost>>();
  private readonly retiredHosts = new Set<DaemonHost>();
  private readonly closingHosts = new Set<Promise<void>>();
  private readonly loginRenewals = new Map<string, { at: number; login: Promise<DroidLogin> }>();
  private readonly loginModels = new Map<
    DroidProfile,
    { login: string; models: Promise<LoginModels> }
  >();
  private readonly sessionHosts = new WeakMap<
    object,
    { host: DaemonHost; entry: RegisteredSession }
  >();
  private readonly turns = new WeakMap<object, DroidTurn>();
  private readonly altSessions = new WeakSet<object>();
  // Aborted when the running turn's daemon dies: the stream would otherwise wait
  // for notices that can no longer come.
  private readonly turnExits = new WeakMap<object, AbortController>();

  constructor(initialApiKey?: string) {
    this.explicitApiKey = initialApiKey ?? '';
  }

  steer(
    session: FactorySession,
    text: string,
    steerId: string,
    images: Base64ImageSource[] = [],
  ): Promise<SteerOutcome> {
    const owned = this.sessionHosts.get(session);
    const turn = this.turns.get(session);
    if (!owned || !turn || owned.host.closed) return Promise.resolve(false);
    return turn.steer(
      ({ text: promptText, messageId }) => {
        const send = () =>
          owned.host.controller.addUserMessage(
            session.sessionId,
            {
              text: escapeVisualize(promptText),
              messageId,
              ...(images.length > 0 ? { images } : {}),
              queuePlacement: QueuePlacement.EndOfTurn,
              withdrawable: true,
            },
            messageId,
          );
        return send().catch((error: unknown) =>
          owned.host.resendSignedIn(error, send, () => !turn.isStopped),
        );
      },
      text,
      steerId,
    );
  }

  withdrawSteer(session: FactorySession, steerId: string): Promise<boolean> {
    const owned = this.sessionHosts.get(session);
    const turn = this.turns.get(session);
    if (!owned || !turn || owned.host.closed) return Promise.resolve(false);
    return turn.withdrawSteer(steerId, async (messageId) => {
      const result = await owned.host.controller.resolveQueuedUserMessage(session.sessionId, {
        requestId: messageId,
        action: ResolveQueuedUserMessageAction.Delete,
      });
      return result.removed === true;
    });
  }

  observeNotification(session: FactorySession, notification: Record<string, unknown>): void {
    this.turns.get(session)?.observe(notification);
  }

  stopTurn(session: FactorySession): void {
    this.turns.get(session)?.stop();
  }

  interruptTurn(session: FactorySession): Promise<void> {
    const turn = this.turns.get(session);
    const interrupt = async () => {
      // Stop must follow a prompt that is being resent, or that prompt would run on.
      await this.sessionHosts.get(session)?.host.signingIn?.catch(ignoreError);
      await session.interrupt();
    };
    return turn ? turn.interrupt(interrupt) : interrupt();
  }

  async *streamTurn(
    session: FactorySession,
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined> {
    if (this.turns.has(session)) throw new Error('Droid already has a running turn.');
    const turn = new DroidTurn(session.sessionId);
    const exit = new AbortController();
    this.turns.set(session, turn);
    this.turnExits.set(session, exit);
    let result: DroidStreamEvent | undefined;
    try {
      try {
        const abortSignal = options.abortSignal
          ? AbortSignal.any([options.abortSignal, exit.signal])
          : exit.signal;
        for await (const event of session.stream(prompt, {
          ...options,
          abortSignal,
        })) {
          turn.observeMainEvent(event);
          if (event.type === 'result') result = event;
          else yield event;
          // Called once for every SDK event, in order, since it counts idles. At
          // the idle of a loop the SDK would wait on for good, the tail takes over:
          // it holds every notice after that idle and settles the turn.
          if (turn.consumeIdleEndsOpenLoop(event)) break;
        }
      } catch (error) {
        if (!turn.isStopped || exit.signal.aborted) throw error;
      }
      yield* turn.streamTail();
      exit.signal.throwIfAborted();
      // No steer may join after the settlement event becomes visible.
      this.turns.delete(session);
      const final = turn.finalResult(result);
      if (final) yield final;
    } finally {
      turn.stop();
      if (this.turns.get(session) === turn) this.turns.delete(session);
      if (this.turnExits.get(session) === exit) this.turnExits.delete(session);
    }
  }

  connect(apiKey?: string): void {
    if (apiKey === undefined || apiKey === this.explicitApiKey) return;
    const previousScope = this.daemonScope();
    this.explicitApiKey = apiKey;
    for (const [key, existing] of this.daemons) {
      if (!key.startsWith(previousScope)) continue;
      // Keep a starting host visible to shutdown until its retirement settles.
      this.retiringDaemons.add(existing);
      this.daemons.delete(key);
      void existing
        .then((host) => {
          host.retired = true;
          if (this.disposed || host.isEmpty) return this.closeHost(host);
          this.retiredHosts.add(host);
          return undefined;
        })
        .catch(ignoreError)
        .finally(() => {
          this.retiringDaemons.delete(existing);
        });
    }
  }

  status(): RuntimeStatus {
    return {
      mode: 'cli_auth',
      droidPath: resolveDroidPath(),
      apiKeyConfigured: this.explicitApiKey.length > 0,
    };
  }

  factoryApiKey(session?: FactorySession): string | undefined {
    if (session && this.altSessions.has(session)) return undefined;
    return this.explicitApiKey || undefined;
  }

  async readContextBreakdown(session: FactorySession): Promise<unknown> {
    try {
      const owned = this.sessionHosts.get(session);
      if (!owned || owned.host.closed) return undefined;
      return await owned.host.controller.getContextBreakdown(session.sessionId);
    } catch {
      return undefined;
    }
  }

  /** An account's login, which Droid renews first when its token ran out. */
  async readLogin(droidProfile?: DroidProfile): Promise<DroidLogin> {
    const home = droidHome(droidProfile);
    try {
      return await readDroidLogin(home);
    } catch (error) {
      if (!(error instanceof ExpiredDroidLoginError) || this.disposed) throw error;
    }
    const last = this.loginRenewals.get(home);
    if (last && Date.now() - last.at < LOGIN_RENEWAL_RETRY_MS) return last.login;
    const login = this.renewLogin(home, droidProfile);
    this.loginRenewals.set(home, { at: Date.now(), login });
    return login;
  }

  // Droid renews its login as it starts, before it says it is ready.
  private async renewLogin(home: string, droidProfile?: DroidProfile): Promise<DroidLogin> {
    const { execPath, execArgs } = buildDroidInvocation([]);
    try {
      const daemon = await spawnDroidDaemon({
        droidExecPath: execPath,
        droidExecExtraArgs: execArgs,
        env: this.env(droidProfile),
      });
      await daemon.close();
    } catch (error) {
      // The stored login still says whether it ran out.
      console.error('Droid could not start to renew a login', error);
    }
    return readDroidLogin(home);
  }

  // A scratch session would answer too, but would leave a transcript.
  async readModels(): Promise<LoginModels['models']> {
    const host = await this.acquireHostForSession({});
    try {
      return (await host.controller.getDefaultSettings()).availableModels ?? [];
    } finally {
      host.endAdmission();
      void this.closeHostIfEmpty(host);
    }
  }

  /**
   * What an Alt login can run. Kept while its stored login and settings stay the
   * same, because the daemon that answers takes seconds to start.
   */
  async readLoginModels(droidProfile: DroidProfile): Promise<LoginModels> {
    const login = loginState(droidHome(droidProfile), await this.readLogin(droidProfile));
    const kept = this.loginModels.get(droidProfile);
    if (kept?.login === login) return kept.models;
    // One read at a time, so none reuses a daemon that connected on the earlier login.
    const models = Promise.resolve(kept?.models)
      .catch(ignoreError)
      .then(() => this.listLoginModels(droidProfile, login));
    const reading = { login, models };
    this.loginModels.set(droidProfile, reading);
    try {
      return await models;
    } catch (error) {
      if (this.loginModels.get(droidProfile) === reading) this.loginModels.delete(droidProfile);
      throw error;
    }
  }

  // Asked of a daemon of its own: a chat's may have connected on an earlier
  // login, and a scratch session would leave a transcript. Droid never reads the
  // variable: an environment of its own is what keeps this daemon apart from the
  // chats' and closes it once it has answered.
  // Only the daemon knows Factory's default Core model and which models the
  // login's organization turned off.
  private async listLoginModels(droidProfile: DroidProfile, login: string): Promise<LoginModels> {
    const host = await this.getDaemon(droidProfile, { DROIDEX_LOGIN_READ: '1' });
    try {
      const settings = await host.controller.getDefaultSettings();
      if (loginState(host.home, await readDroidLogin(host.home)) !== login)
        throw new Error("This account's Droid login changed while its models were read. Retry.");
      return {
        models: (settings.availableModels ?? []).filter((model) => !model.disabled),
        defaultModelId: settings.newSessionModelId ?? settings.modelId,
        defaultCoreModelId: settings.droidCoreModel ?? settings.droidCoreModelFallback,
      };
    } finally {
      this.retireHostIfEmpty(host);
    }
  }

  // Sessions multiplex on a shared daemon process; returning undefined prevents
  // per-session process monitors from killing other sessions on close.
  processIdOf(): number | undefined {
    return undefined;
  }

  isProcessAlive(session: FactorySession): boolean {
    const owned = this.sessionHosts.get(session);
    return (
      owned !== undefined &&
      !owned.host.closed &&
      owned.host.daemon.isAlive() &&
      owned.host.hasEntry(session.sessionId, owned.entry)
    );
  }

  onProcessExit(
    session: FactorySession,
    listener: (error: Error, cleanExit: boolean) => void,
  ): void {
    const owned = this.sessionHosts.get(session);
    if (!owned) return;
    if (owned.entry.exit) {
      listener(owned.entry.exit.error, owned.entry.exit.cleanExit);
      return;
    }
    if (owned.host.crashError) {
      listener(owned.host.crashError, false);
      return;
    }
    owned.entry.exitListeners.add(listener);
  }

  async shutdown(): Promise<void> {
    this.disposed = true;
    while (
      this.daemons.size > 0 ||
      this.retiringDaemons.size > 0 ||
      this.retiredHosts.size > 0 ||
      this.closingHosts.size > 0
    ) {
      const active = [...this.daemons.values()];
      this.daemons.clear();
      const retiring = [...this.retiringDaemons];
      const retired = [...this.retiredHosts];
      this.retiredHosts.clear();
      const closing = [...this.closingHosts];
      const startingHosts = await Promise.all(
        [...active, ...retiring].map((promise) => promise.catch(() => undefined)),
      );
      await Promise.all([
        ...startingHosts.map((host) => (host ? this.closeHost(host) : undefined)),
        ...retired.map((host) => this.closeHost(host)),
        ...closing,
      ]);
    }
  }

  async createSession(options: CreateRuntimeSessionOptions): Promise<FactorySession> {
    // Validate reasoning effort before touching the daemon so invalid options
    // reject cleanly without starting a process.
    const params = createInitializeSessionParams(options);
    const host = await this.acquireHostForSession(options);
    const sessionId = randomUUID();
    const entry = registeredSession(options);
    const isFirstHandle = host.register(sessionId, entry);
    host.endAdmission();

    try {
      const token = host.apiKey ?? (await this.readLogin(options.droidProfile)).accessToken;
      if (isFirstHandle) host.sessionStateManager.markSessionLoading(sessionId, LOCAL_MACHINE_ID);
      const init = (await host.controller.initializeSession({
        ...params,
        sessionId,
        machineId: LOCAL_MACHINE_ID,
        token,
        sessionSource: {
          platform: SessionPlatform.Api,
          delegationSessionId: sessionId,
        },
      })) as unknown as RuntimeSessionInit & { sessionId: string };

      const actualSessionId = init.sessionId || sessionId;
      if (actualSessionId !== sessionId) host.move(sessionId, actualSessionId, entry);
      host.markOpened(actualSessionId);

      return this.attachSession(host, entry, actualSessionId, init, options.droidProfile);
    } catch (err) {
      this.abandonHandle(host, sessionId, entry);
      throw explainInitFailure(err);
    }
  }

  async loadSession(sessionId: string, handlers: RuntimeHandlers = {}): Promise<FactorySession> {
    const host = await this.acquireHostForSession(handlers, sessionId);
    const entry = registeredSession(handlers);
    let isFirstHandle = false;
    try {
      isFirstHandle = await host.prepareLoad(sessionId, entry, () => {
        if (handlers.systemPromptAppend !== undefined && !host.hasInteractiveHandle(sessionId)) {
          ensurePersistedSystemPromptAppend(host.home, sessionId, handlers.systemPromptAppend);
        }
      });
    } catch (err) {
      host.endAdmission();
      this.retireHostIfEmpty(host);
      throw explainInitFailure(explainLoadFailure(sessionId, err));
    }
    host.endAdmission();

    try {
      if (isFirstHandle) host.sessionStateManager.markSessionLoading(sessionId, LOCAL_MACHINE_ID);
      const init = (await host.controller.loadSession({
        sessionId,
        ...(handlers.mcpServers?.length ? { mcpServers: handlers.mcpServers } : {}),
        ...droidOff(handlers),
        sessionSource: {
          platform: SessionPlatform.Api,
          delegationSessionId: sessionId,
        },
      })) as unknown as RuntimeSessionInit;

      host.markOpened(sessionId);
      return this.attachSession(host, entry, sessionId, init, handlers.droidProfile);
    } catch (err) {
      this.abandonHandle(host, sessionId, entry);
      throw explainInitFailure(explainLoadFailure(sessionId, err));
    }
  }

  private abandonHandle(host: DaemonHost, sessionId: string, entry: RegisteredSession): void {
    if (host.unregister(sessionId, entry) && !host.closed) {
      void host
        .closeRemoteSession(sessionId)
        .catch(ignoreError)
        .finally(() => {
          this.retireHostIfEmpty(host);
        });
    } else {
      this.retireHostIfEmpty(host);
    }
  }

  private attachSession(
    host: DaemonHost,
    entry: RegisteredSession,
    sessionId: string,
    init: RuntimeSessionInit,
    droidProfile?: DroidProfile,
  ): RuntimeDroidSession {
    const slot = host.sessions.get(sessionId);
    const storeSnapshot = host.sessionStateManager
      .getSessionManager(sessionId)
      ?.getStore()
      .getBackgroundProcesses();
    const latestBackgroundProcesses = fresherBackgroundProcesses(
      fresherBackgroundProcesses(init.backgroundProcesses, storeSnapshot ?? undefined),
      slot?.backgroundProcesses,
    );
    if (slot && latestBackgroundProcesses) {
      slot.backgroundProcesses = latestBackgroundProcesses;
    }
    const effectiveInit: RuntimeSessionInit = latestBackgroundProcesses
      ? { ...init, backgroundProcesses: latestBackgroundProcesses }
      : init;
    let mustCloseRemote = false;
    const session = new RuntimeDroidSession(
      host.controller,
      sessionId,
      effectiveInit,
      async () => {
        this.stopTurn(session);
        if (host.unregister(sessionId, entry)) mustCloseRemote = true;
        if (mustCloseRemote && !host.closed) {
          if (!host.sessions.has(sessionId)) {
            await host.closeRemoteSession(sessionId);
          }
          mustCloseRemote = false;
        }
        if (host.scopedEnvironment) await this.closeHostIfEmpty(host);
      },
      () => {
        this.retireHostIfEmpty(host);
      },
      host.resendSignedIn,
    );
    this.own(session, host, entry, droidProfile);
    return session;
  }

  private closeHost(host: DaemonHost): Promise<void> {
    this.retiredHosts.delete(host);
    const closing = host.close().catch(ignoreError);
    this.closingHosts.add(closing);
    void closing.finally(() => {
      this.closingHosts.delete(closing);
    });
    return closing;
  }

  private closeHostIfEmpty(host: DaemonHost): Promise<void> {
    if (host.closed || !host.isEmpty) return Promise.resolve();
    if (!host.retired) this.daemons.delete(host.key);
    return this.closeHost(host);
  }

  // The daemon ordinary chats share stays open for the next one.
  private retireHostIfEmpty(host: DaemonHost): void {
    if (host.retired || host.scopedEnvironment) void this.closeHostIfEmpty(host);
  }

  private async acquireHostForSession(
    { droidProfile, extraEnv, fencedFolder }: RuntimeHandlers,
    loadSessionId?: string,
  ): Promise<DaemonHost> {
    // The Library output path is supplied in Droid's session prompt.
    const daemonEnv = { ...extraEnv };
    delete daemonEnv.DROIDEX_OUTPUTS;
    for (;;) {
      const host = await this.getDaemon(droidProfile, daemonEnv);
      if (this.disposed) throw new Error('Droid runtime has shut down.');
      if (host.closed) continue;
      host.beginAdmission();
      if (fencedFolder) await this.requireFencedFolder(host, fencedFolder, loadSessionId);
      return host;
    }
  }

  // Asked before the session starts, about the folder Droid will really open:
  // a load reopens the folder its own transcript started in, whatever the app
  // recorded. A Bot daemon trusts no folder unless org policy says so.
  private async requireFencedFolder(
    host: DaemonHost,
    expected: string,
    loadSessionId: string | undefined,
  ): Promise<void> {
    try {
      const folder = loadSessionId ? nativeSessionCwd(host.home, loadSessionId) : expected;
      if (!folder || !sameFolder(folder, expected))
        throw new Error(`Droid would not open this Bot chat in ${expected}, so it was not opened.`);
      const trust = await host.controller.checkFolderTrust(folder);
      if (trust.isTrusted)
        throw new Error(
          `Droid trusts ${trust.trustRootPath} and would run its hooks and MCP servers, so this Bot chat was not opened.`,
        );
    } catch (error) {
      host.endAdmission();
      this.retireHostIfEmpty(host);
      throw error;
    }
  }

  private own(
    session: RuntimeDroidSession,
    host: DaemonHost,
    entry: RegisteredSession,
    droidProfile?: DroidProfile,
  ) {
    entry.session = session;
    if (droidProfile) this.altSessions.add(session);
    this.sessionHosts.set(session, { host, entry });
    const existingError = entry.exit?.error ?? host.crashError;
    if (existingError) {
      session.markExited(existingError);
      return;
    }
    entry.exitListeners.add((error) => {
      this.turnExits.get(session)?.abort(error);
      this.stopTurn(session);
    });
  }

  private daemonScope(droidProfile?: DroidProfile): string {
    return droidProfile
      ? `${JSON.stringify(['profile', droidProfile])}:`
      : `${JSON.stringify(['main', this.explicitApiKey])}:`;
  }

  private getDaemon(
    droidProfile?: DroidProfile,
    extraEnv?: RuntimeHandlers['extraEnv'],
  ): Promise<DaemonHost> {
    if (this.disposed) return Promise.reject(new Error('Droid runtime has shut down.'));
    const key =
      this.daemonScope(droidProfile) + JSON.stringify(Object.entries(extraEnv ?? {}).sort());
    const existing = this.daemons.get(key);
    if (existing) return existing;

    const starting = this.startDaemonHost(key, droidProfile, extraEnv).catch((error: unknown) => {
      if (this.daemons.get(key) === starting) this.daemons.delete(key);
      throw error;
    });
    this.daemons.set(key, starting);
    return starting;
  }

  private async startDaemonHost(
    key: string,
    droidProfile?: DroidProfile,
    extraEnv?: RuntimeHandlers['extraEnv'],
  ): Promise<DaemonHost> {
    const home = droidProfile ? droidHome(droidProfile) : homedir();
    const apiKey = droidProfile ? undefined : this.explicitApiKey || undefined;
    if (extraEnv?.FACTORY_REQUIRE_FOLDER_TRUST) await requireDroidRunsBot();
    const { execPath, execArgs } = buildDroidInvocation([]);

    const daemon = await spawnDroidDaemon({
      droidExecPath: execPath,
      droidExecExtraArgs: execArgs,
      env: this.env(droidProfile, extraEnv),
    });
    if (this.disposed) {
      await daemon.close().catch(ignoreError);
      throw new Error('Droid runtime has shut down.');
    }

    // Kept because the SDK calls a login it was not given an unexpected connection error.
    let loginError: unknown;
    const getCredential = async (): Promise<DaemonAuthenticationCredential> => {
      if (apiKey) return { apiKey };
      const login = await readDroidLogin(home).catch((error: unknown) => {
        loginError = error;
        throw error;
      });
      return {
        token: login.accessToken,
        activeOrganizationId: login.organizationId,
      };
    };

    const daemonClient = new DaemonClient({
      machineType: MachineType.Local,
      transport: daemon.transport,
    });
    const sessionStateManager = new MultiSessionStateManager();
    const controller = new DaemonSessionController({
      sessionStateManager,
      daemonClient,
      config: {
        machineId: LOCAL_MACHINE_ID,
        machineType: MachineType.Local,
        url: IPC_DAEMON_URL,
        authenticationMode: DaemonAuthenticationMode.Token,
        getCredential,
        connectionTimeoutMs: 5_000,
        requestTimeout: DEFAULT_REQUEST_TIMEOUT,
        maxPollAttempts: 15,
        maxReconnectAttempts: 0,
        reconnectInterval: 1_000,
        maxReconnectDelay: 10_000,
        reconnectBackoffFactor: 1.5,
      },
    });

    try {
      await controller.attemptInitialConnection();
    } catch (error) {
      controller.destroy();
      sessionStateManager.clear();
      await daemon.close().catch(ignoreError);
      throw loginError ?? error;
    }
    if (this.isDisposed()) {
      controller.destroy();
      sessionStateManager.clear();
      await daemon.close().catch(ignoreError);
      throw new Error('Droid runtime has shut down.');
    }

    return new DaemonHost({
      key,
      home,
      apiKey,
      scopedEnvironment: Object.keys(extraEnv ?? {}).length > 0,
      daemon,
      controller,
      authenticate: async () => {
        // Renews an expired login, which getCredential alone would refuse.
        if (!apiKey) await this.readLogin(droidProfile);
        await daemonClient.authenticate({
          ...(await getCredential()),
          caller: 'web-app',
        });
      },
      sessionStateManager,
      onSessionExited: (host) => {
        this.retireHostIfEmpty(host);
      },
      onUnexpectedExit: (deadHost, _error, closing) => {
        this.retiredHosts.delete(deadHost);
        this.closingHosts.add(closing);
        void closing.finally(() => {
          this.closingHosts.delete(closing);
        });
        const current = this.daemons.get(key);
        if (!current) return;
        void current
          .then((resolved) => {
            if (resolved === deadHost && this.daemons.get(key) === current) {
              this.daemons.delete(key);
            }
          })
          .catch(ignoreError);
      },
    });
  }

  private env(
    droidProfile?: DroidProfile,
    extraEnv?: Readonly<Record<string, string>>,
  ): Record<string, string> {
    const env = { ...childEnv(), ...extraEnv };

    if (droidProfile) {
      env.HOME = droidHome(droidProfile);
      if (process.platform === 'win32') env.USERPROFILE = env.HOME;
      delete env.FACTORY_API_KEY;
    } else if (this.explicitApiKey) env.FACTORY_API_KEY = this.explicitApiKey;
    else delete env.FACTORY_API_KEY;

    return env;
  }
}

// A signed-out Droid may answer that the method does not exist.
function isSignedOutError(error: unknown): boolean {
  if (!(error instanceof JsonRpcRequestError)) return false;
  const { code, message } = error.error;
  return code === -32001 || (code === -32601 && message.includes('daemon.add_user_message'));
}

function isSessionNotFoundError(error: unknown): boolean {
  if (error instanceof JsonRpcRequestError && error.error.code === -32004) return true;
  if (error && typeof error === 'object' && 'code' in error && error.code === 'SESSION_NOT_FOUND')
    return true;
  return error instanceof Error && /session not found/i.test(error.message);
}

// Droid answers "Session not found" for a session created in another Factory
// organization even though its file is on disk, which reads like lost history.
function explainLoadFailure(sessionId: string, error: unknown): unknown {
  if (!isSessionNotFoundError(error)) return error;
  const organizationId = sessionOrganizationId(sessionId);
  if (!organizationId) return error;
  return new Error(
    `Droid could not open this session. It was created in Factory organization ${organizationId}, ` +
      'and Droid only opens sessions from the organization it is signed in to. ' +
      'Sign Droid in to that organization to continue this session.',
    { cause: error },
  );
}

export function createInitializeSessionParams(
  options: CreateRuntimeSessionOptions,
): InitializeSessionRequestParams & Record<string, unknown> {
  const params: InitializeSessionRequestParams & Record<string, unknown> = {
    machineId: LOCAL_MACHINE_ID,
    cwd: options.cwd,
    interactionMode: mapInteractionMode(options.interactionMode),
    sessionLocation: 'droid-control',
    tags: tagsFor(options),
  };

  const systemPromptAppend = [options.systemPrompt, options.systemPromptAppend]
    .filter((value): value is string => Boolean(value))
    .join('\n\n');
  if (systemPromptAppend)
    params.systemPrompt = { type: 'preset', preset: 'droid', append: systemPromptAppend };
  if (options.modelId) params.modelId = options.modelId;
  if (options.reasoningEffort)
    params.reasoningEffort = factoryReasoningEffort(options.reasoningEffort);
  if (options.compactionModel) params.compactionModel = options.compactionModel;
  if (options.compactionTokenLimit !== undefined)
    params.compactionTokenLimit = options.compactionTokenLimit;
  if (options.compactionThresholdCheckEnabled !== undefined)
    params.compactionThresholdCheckEnabled = options.compactionThresholdCheckEnabled;
  if (options.specModeModelId) params.specModeModelId = options.specModeModelId;
  if (options.specModeReasoningEffort)
    params.specModeReasoningEffort = factoryReasoningEffort(options.specModeReasoningEffort);
  if (options.autonomyLevel) params.autonomyLevel = mapAutonomy(options.autonomyLevel);
  if (options.mcpServers?.length) params.mcpServers = options.mcpServers;
  Object.assign(params, droidOff(options));
  if (options.question) {
    params.systemPrompt = options.question.instructions;
    params.runtimeSettingsPath = options.question.settingsPath;
    params.disableBuiltinSkills = true;
    // The list may not be empty, so it names a tool that does not exist.
    params.restrictToolIds = ['none'];
  }

  return params;
}

// Only a chat answers permission requests. The session the settings page lists
// servers through does not, and it must see the ones that are off. A Bot
// session's own Factory home has none of the user's servers.
function droidOff(options: RuntimeHandlers): { runtimeSettingsPath?: string } {
  if (!options.permissionHandler || options.fencedFolder) return {};
  const runtimeSettingsPath = droidOffSettings(options.cwd, options.mcpServers ?? []);
  return runtimeSettingsPath ? { runtimeSettingsPath } : {};
}

export function mapInteractionMode(mode: SessionInteractionMode): DroidInteractionMode {
  if (mode === 'spec') return DroidInteractionMode.Spec;
  return DroidInteractionMode.Auto;
}

export function mapAutonomy(autonomy: Autonomy): AutonomyLevel {
  if (autonomy === 'off' || autonomy === 'low') return AutonomyLevel.Off;
  if (autonomy === 'high' || autonomy === 'bypass') return AutonomyLevel.High;
  return AutonomyLevel.Medium;
}

export function factoryReasoningEffort(reasoning: ReasoningEffort): SdkReasoningEffort {
  switch (reasoning) {
    case 'none':
      return SdkReasoningEffort.None;
    case 'dynamic':
      return SdkReasoningEffort.Dynamic;
    case 'off':
      return SdkReasoningEffort.Off;
    case 'minimal':
      return SdkReasoningEffort.Minimal;
    case 'low':
      return SdkReasoningEffort.Low;
    case 'high':
      return SdkReasoningEffort.High;
    case 'xhigh':
      return SdkReasoningEffort.ExtraHigh;
    case 'max':
      return SdkReasoningEffort.Max;
    case 'ultra':
    case 'persistent':
      // Codex's own; Droid's SDK has nothing to map them to. Silently
      // running at Medium would diverge from the persisted intent, so they
      // are rejected instead of coerced.
      throw new Error(`Droid does not support the '${reasoning}' reasoning effort.`);
    case 'medium':
    default:
      return SdkReasoningEffort.Medium;
  }
}

function tagsFor(options: CreateRuntimeSessionOptions): InitializeSessionRequestParams['tags'] {
  const kind = options.interactionMode === 'spec' ? 'spec' : 'chat';
  return [
    { name: DROIDEX_SESSION_TAG, metadata: { source: DROIDEX_SESSION_TAG } },
    { name: 'kind', metadata: { kind } },
  ];
}

function publicPermissionOptions(
  options: PendingPermission['options'],
): RequestPermissionRequestParams['options'] {
  return options.filter(
    (option): option is RequestPermissionRequestParams['options'][number] =>
      option.value !== ToolConfirmationOutcome.ProceedForSession,
  );
}

function explainInitFailure(error: unknown): unknown {
  if (!(error instanceof Error) || !/timed?\s*out|timeout/i.test(error.message)) return error;
  return new Error(
    'Droid did not finish opening this session within 60 seconds. Send again to retry.',
    { cause: error },
  );
}

// daemon.load_session and daemon.update_session_settings do not accept
// systemPrompt in SDK 0.12; the daemon loads systemPrompt from the session's
// sibling .settings.json file on disk. Merging systemPromptAppend there before
// loading preserves Design guidance on pre-0.12 and compacted sessions without
// replacing any existing system prompt.
function ensurePersistedSystemPromptAppend(home: string, sessionId: string, append: string): void {
  const sessionsRoot = resolve(home, '.factory', 'sessions');
  const jsonlPath = findProfileSessionFile(sessionsRoot, sessionId);
  if (!jsonlPath) return;
  const settingsPath = jsonlPath.replace(/\.jsonl$/, '.settings.json');
  try {
    if (lstatSync(jsonlPath).isSymbolicLink()) return;
    let settings: Record<string, unknown> = {};
    let settingsMode = 0o600;
    if (existsSync(settingsPath)) {
      const stat = lstatSync(settingsPath);
      if (stat.isSymbolicLink()) return;
      settingsMode = stat.mode & 0o777;
      const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      settings = parsed as Record<string, unknown>;
    }
    const nextPrompt = mergeSystemPromptAppend(settings.systemPrompt, append);
    if (nextPrompt === undefined) return;
    const tempPath = `${settingsPath}.droidex-${randomUUID()}.tmp`;
    try {
      writeFileSync(tempPath, JSON.stringify({ ...settings, systemPrompt: nextPrompt }, null, 2), {
        mode: settingsMode,
      });
      chmodSync(tempPath, settingsMode);
      renameSync(tempPath, settingsPath);
    } catch (error) {
      rmSync(tempPath, { force: true });
      throw error;
    }
  } catch {
    // Best-effort backfill: never block session loading on missing or read-only files.
  }
}

// The first Droid checked to skip an untrusted folder's hooks and MCP servers
// and to hold a session to its restricted tools across loads.
const FOLDER_TRUST_DROID = '1.38.0';

// As long as Droid may take to open a session: on a busy Mac `--version` alone took 27 seconds.
const VERSION_TIMEOUT_MS = 60_000;

// A Droid smaller than this is a launcher, which stays the same while the Droid it starts changes.
const MIN_DROID_BYTES = 10_000_000;

/** The check under way, or the last one the Droid at `build` passed. */
let droidCheck: { build: string | undefined; refusal: Promise<string | undefined> } | undefined;

/** Why the installed Droid may not run Bot chats, or undefined when it can hold one to its folder and tools. */
export function droidBotRefusal(): Promise<string | undefined> {
  const build = installedDroidBuild();
  if (droidCheck && droidCheck.build === build) return droidCheck.refusal;
  const check = { build, refusal: checkDroidVersion() };
  droidCheck = check;
  void check.refusal.then((refusal) => {
    if ((refusal || !build) && droidCheck === check) droidCheck = undefined;
  });
  return check.refusal;
}

/** Names the installed Droid until an update replaces it; undefined when the file cannot tell. */
function installedDroidBuild(): string | undefined {
  try {
    const path = realpathSync(resolveDroidPath());
    const { ino, size, ctimeMs } = statSync(path);
    return size < MIN_DROID_BYTES ? undefined : JSON.stringify([path, ino, size, ctimeMs]);
  } catch {
    return undefined;
  }
}

async function checkDroidVersion(): Promise<string | undefined> {
  const { execPath, execArgs } = buildDroidInvocation(['--version']);
  const stdout = await new Promise<string | undefined>((done) => {
    execFile(execPath, execArgs, { timeout: VERSION_TIMEOUT_MS, env: childEnv() }, (error, out) => {
      done(error ? undefined : out);
    });
  });
  const [, core, prerelease] = /(\d+\.\d+\.\d+)(-\S+)?/.exec(stdout ?? '') ?? [];
  if (!core) return 'DROIDEX could not check which version of Droid is installed. Please retry.';
  const order = core.localeCompare(FOLDER_TRUST_DROID, 'en', { numeric: true });
  // A prerelease sorts below its own stable version, so 1.38.0-rc.1 is too old.
  if (order > 0 || (order === 0 && !prerelease)) return undefined;
  return `A Bot chat on Droid needs Droid ${FOLDER_TRUST_DROID} or later. Update Droid and retry.`;
}

async function requireDroidRunsBot(): Promise<void> {
  const refusal = await droidBotRefusal();
  if (refusal) throw new Error(refusal);
}

// What a daemon answers from: the stored login, and the settings that name its default models.
function loginState(home: string, login: DroidLogin): string {
  const settings = resolve(home, '.factory', 'settings.json');
  return JSON.stringify([login, existsSync(settings) ? readFileSync(settings, 'utf8') : '']);
}

function nativeSessionCwd(home: string, sessionId: string): string | undefined {
  const path = findProfileSessionFile(resolve(home, '.factory', 'sessions'), sessionId);
  try {
    return path ? readSessionStart(path, statSync(path).size).cwd : undefined;
  } catch {
    return undefined;
  }
}

function sameFolder(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

function findProfileSessionFile(sessionsRoot: string, sessionId: string): string | undefined {
  if (!sessionId || /[/\\]/.test(sessionId) || sessionId === '.' || sessionId === '..') {
    return undefined;
  }
  const insideRoot = (candidate: string | undefined): string | undefined => {
    if (!candidate?.endsWith('.jsonl')) return undefined;
    const rel = relative(sessionsRoot, resolve(candidate));
    return !rel.startsWith('..') && !isAbsolute(rel) ? candidate : undefined;
  };
  const cached = insideRoot(sessionFilePath(sessionId));
  if (cached) return cached;

  const fileName = `${sessionId}.jsonl`;
  const direct = resolve(sessionsRoot, fileName);
  if (existsSync(direct)) return insideRoot(direct);
  try {
    for (const entry of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = resolve(sessionsRoot, entry.name, fileName);
      if (existsSync(candidate)) return insideRoot(candidate);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function mergeSystemPromptAppend(existing: unknown, append: string): unknown {
  if (existing === undefined)
    return append ? { type: 'preset', preset: 'droid', append } : undefined;
  if (typeof existing === 'string') {
    const merged = mergeGuidance(existing, append);
    return merged === existing ? undefined : merged;
  }
  if (
    existing &&
    typeof existing === 'object' &&
    !Array.isArray(existing) &&
    'type' in existing &&
    existing.type === 'preset' &&
    'preset' in existing &&
    existing.preset === 'droid' &&
    'append' in existing &&
    typeof existing.append === 'string'
  ) {
    const merged = mergeGuidance(existing.append, append);
    return merged === existing.append ? undefined : { ...existing, append: merged };
  }
  return undefined;
}
