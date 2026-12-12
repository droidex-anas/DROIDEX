import {
  AutonomyLevel,
  DroidClient,
  DroidInteractionMode,
  ReasoningEffort as SdkReasoningEffort,
  SessionNotFoundError,
  type ClientAskUserHandler,
  type ClientPermissionHandler,
  type DecompSessionType,
  type DroidStreamEvent,
  type InitializeSessionRequestParams,
  type LoadSessionRequestParams,
  type McpServerConfig,
  type MessageOptions,
} from '@factory/droid-sdk/node';
import { childEnv } from './childEnv.js';
import type {
  DroidProfile,
  Autonomy,
  ReasoningEffort,
  SessionInteractionMode,
} from '@droidex/protocol';
import { droidHome } from './droidProfiles.js';
import { createDroidTransport, type ConnectableDroidTransport } from './DroidTransport.js';
import { buildDroidInvocation, resolveDroidPath } from './Environment.js';
import { PROJECT_THREAD_TAG, sessionOrganizationId } from './history.js';
import { DroidTurn } from './DroidTurn.js';
import {
  RuntimeDroidSession,
  successResult,
  type FactorySession,
  type RuntimeSessionInit,
} from './DroidRuntimeSession.js';
import type { SteerOutcome } from './providers/session.js';

const ignoreError = (): void => undefined;

export interface RuntimeHandlers {
  permissionHandler?: ClientPermissionHandler;
  askUserHandler?: ClientAskUserHandler;
  mcpServers?: McpServerConfig[];
  cwd?: string;
  /** Process-native context, never part of a user message. */
  systemPromptAppend?: string;
  extraEnv?: Record<string, string>;
  droidProfile?: DroidProfile;
}

export interface CreateRuntimeSessionOptions extends RuntimeHandlers {
  cwd: string;
  interactionMode: SessionInteractionMode;
  /** Appended to Droid's own system prompt and kept with the session, so loads and compactions restore it. */
  systemPrompt?: string;
  /** A project's thread, tagged so no other DROIDEX profile lists it as a chat. */
  projectThread?: boolean;
  modelId?: string;
  reasoningEffort?: ReasoningEffort;
  compactionModel?: string;
  compactionTokenLimit?: number;
  compactionThresholdCheckEnabled?: boolean;
  specModeModelId?: string;
  specModeReasoningEffort?: ReasoningEffort;
  autonomyLevel?: Autonomy;
  decompSessionType?: DecompSessionType;
  missionId?: string;
  workerModelId?: string;
  workerReasoningEffort?: ReasoningEffort;
  validatorModelId?: string;
  validatorReasoningEffort?: ReasoningEffort;
}

export type { FactorySession, SessionInitResult } from './DroidRuntimeSession.js';

export interface RuntimeStatus {
  mode: 'cli_auth';
  droidPath: string;
  apiKeyConfigured: boolean;
}

export interface FactoryRuntime {
  connect(apiKey?: string): void;
  status(): RuntimeStatus;
  // The key set in DROIDEX's Settings, never one read from the CLI's login.
  factoryApiKey(session?: FactorySession): string | undefined;
  createSession(options: CreateRuntimeSessionOptions): Promise<FactorySession>;
  loadSession(providerSessionId: string, handlers?: RuntimeHandlers): Promise<FactorySession>;
  readContextBreakdown(session: FactorySession): Promise<unknown>;
  processIdOf(session: FactorySession): number | undefined;
  isProcessAlive(session: FactorySession): boolean;
  // Hears the process end outside close(), after which every request fails.
  onProcessExit(session: FactorySession, listener: (error: Error) => void): void;
  steer(session: FactorySession, text: string, steerId: string): Promise<SteerOutcome>;
  streamTurn(
    session: FactorySession,
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined>;
  observeNotification(session: FactorySession, notification: Record<string, unknown>): void;
  interruptTurn(session: FactorySession): Promise<void>;
  stopTurn(session: FactorySession): void;
}

export class DroidRuntime implements FactoryRuntime {
  private explicitApiKey: string;
  private readonly processes = new WeakMap<
    object,
    { pid: number; transport: ConnectableDroidTransport; client: DroidClient }
  >();
  private readonly turns = new WeakMap<object, DroidTurn>();
  private readonly altSessions = new WeakSet<object>();
  // Aborted when the running turn's process dies: the SDK would otherwise wait
  // for notices that can no longer come.
  private readonly turnExits = new WeakMap<object, AbortController>();

  constructor(initialApiKey?: string) {
    this.explicitApiKey = initialApiKey ?? '';
  }

  steer(session: FactorySession, text: string, steerId: string): Promise<SteerOutcome> {
    const client = this.processes.get(session)?.client;
    const turn = this.turns.get(session);
    return client && turn ? turn.steer(client, text, steerId) : Promise.resolve(false);
  }

  observeNotification(session: FactorySession, notification: Record<string, unknown>): void {
    this.turns.get(session)?.observe(notification);
  }

  stopTurn(session: FactorySession): void {
    this.turns.get(session)?.stop();
  }

  interruptTurn(session: FactorySession): Promise<void> {
    const turn = this.turns.get(session);
    return turn ? turn.interrupt(() => session.interrupt()) : session.interrupt();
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
        for await (const event of session.stream(prompt, {
          ...options,
          abortSignal: exit.signal,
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
    if (apiKey !== undefined) this.explicitApiKey = apiKey;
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
      const client = this.processes.get(session)?.client;
      if (!client) return undefined;
      return successResult(await client.getContextBreakdown());
    } catch {
      return undefined;
    }
  }

  processIdOf(session: FactorySession): number | undefined {
    return this.processes.get(session)?.pid;
  }

  isProcessAlive(session: FactorySession): boolean {
    const owned = this.processes.get(session);
    return owned !== undefined && owned.transport.processId === owned.pid;
  }

  onProcessExit(session: FactorySession, listener: (error: Error) => void): void {
    this.processes.get(session)?.transport.onError(listener);
  }

  async createSession(options: CreateRuntimeSessionOptions): Promise<FactorySession> {
    const { client, transport } = await this.createClient(options.cwd, options);

    // Built inside the try: a level the SDK cannot represent throws here, and
    // the process that just started must go with it.
    try {
      const params = createInitializeSessionParams(options);
      const init = successResult<RuntimeSessionInit & { sessionId: string }>(
        await client.initializeSession(params),
      );
      const session = new RuntimeDroidSession(
        client,
        init.sessionId,
        init,
        { sessionId: init.sessionId },
        options.cwd,
        () => {
          this.stopTurn(session);
        },
      );
      this.own(session, transport, client, options.droidProfile);
      return session;
    } catch (err) {
      await transport.close().catch(ignoreError);
      throw explainInitFailure(err);
    }
  }

  async loadSession(sessionId: string, handlers: RuntimeHandlers = {}): Promise<FactorySession> {
    const { client, transport } = await this.createClient(handlers.cwd, handlers);
    const params: LoadSessionRequestParams = { sessionId };
    if (handlers.mcpServers?.length) params.mcpServers = handlers.mcpServers;
    try {
      const init = successResult<RuntimeSessionInit>(await client.loadSession(params));
      const session = new RuntimeDroidSession(client, sessionId, init, params, handlers.cwd, () => {
        this.stopTurn(session);
      });
      this.own(session, transport, client, handlers.droidProfile);
      return session;
    } catch (err) {
      await transport.close().catch(ignoreError);
      throw explainInitFailure(explainLoadFailure(sessionId, err));
    }
  }

  private own(
    session: FactorySession,
    transport: ConnectableDroidTransport,
    client: DroidClient,
    droidProfile?: DroidProfile,
  ) {
    if (droidProfile) this.altSessions.add(session);
    const pid = transport.processId;
    if (pid !== undefined) this.processes.set(session, { pid, transport, client });
    transport.onError((error) => {
      this.turnExits.get(session)?.abort(error);
      this.stopTurn(session);
    });
  }

  private async createClient(
    cwd?: string,
    handlers: RuntimeHandlers = {},
  ): Promise<{ client: DroidClient; transport: ConnectableDroidTransport }> {
    // Droid's exec subcommand owns this option; its top-level equivalent is
    // not applied to sessions initialized through stream-jsonrpc.
    const args = handlers.systemPromptAppend
      ? ['--append-system-prompt', handlers.systemPromptAppend]
      : [];
    const { execPath, execArgs } = buildDroidInvocation(args);
    const transport = createDroidTransport({
      droidExecPath: execPath,
      droidExecExtraArgs: execArgs,
      cwd,
      env: this.env(handlers.droidProfile, handlers.extraEnv),
    });
    await transport.connect();
    const client = new DroidClient({ transport });
    if (handlers.permissionHandler) {
      const handler = handlers.permissionHandler;
      client.setPermissionHandler((event) => handler(event.params));
    }
    if (handlers.askUserHandler) {
      const handler = handlers.askUserHandler;
      client.setAskUserHandler((event) => handler(event.params));
    }
    return { client, transport };
  }

  private env(
    droidProfile?: DroidProfile,
    extraEnv?: Record<string, string>,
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

// Droid answers "Session not found" for a session created in another Factory
// organization even though its file is on disk, which reads like lost history.
function explainLoadFailure(sessionId: string, error: unknown): unknown {
  if (!(error instanceof SessionNotFoundError)) return error;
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
    machineId: 'default',
    cwd: options.cwd,
    interactionMode: mapInteractionMode(options.interactionMode),
    sessionLocation: 'droid-control',
    tags: tagsFor(options),
  };

  if (options.systemPrompt)
    params.systemPrompt = { type: 'preset', preset: 'droid', append: options.systemPrompt };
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
  if (options.decompSessionType) params.decompSessionType = options.decompSessionType;
  if (options.missionId) params.decompMissionId = options.missionId;
  if (options.mcpServers?.length) params.mcpServers = options.mcpServers;
  const missionSettings = missionSettingsFor(options);
  if (missionSettings) params.missionSettings = missionSettings;

  return params;
}

export function mapInteractionMode(mode: SessionInteractionMode): DroidInteractionMode {
  if (mode === 'spec') return DroidInteractionMode.Spec;
  if (mode === 'agi') return DroidInteractionMode.Mission;
  return DroidInteractionMode.Auto;
}

export function mapAutonomy(autonomy: Autonomy): AutonomyLevel {
  if (autonomy === 'off' || autonomy === 'low') return AutonomyLevel.Off;
  if (autonomy === 'high') return AutonomyLevel.High;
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
      // Codex's top level; Droid's SDK has nothing to map it to. Silently
      // running at Medium would diverge from the persisted intent, so this
      // is rejected instead of coerced.
      throw new Error("Droid does not support the 'ultra' reasoning effort.");
    case 'medium':
    default:
      return SdkReasoningEffort.Medium;
  }
}

function tagsFor(options: CreateRuntimeSessionOptions): InitializeSessionRequestParams['tags'] {
  let kind = 'chat';
  if (options.interactionMode === 'agi') kind = 'mission_orchestrator';
  else if (options.interactionMode === 'spec') kind = 'spec';
  return [
    { name: 'droid-control', metadata: { source: 'droid-control' } },
    { name: 'kind', metadata: { kind } },
    ...(options.projectThread ? [{ name: PROJECT_THREAD_TAG }] : []),
    ...(options.missionId
      ? [{ name: 'missionId', metadata: { missionId: options.missionId } }]
      : []),
  ];
}

function missionSettingsFor(
  options: CreateRuntimeSessionOptions,
): Record<string, unknown> | undefined {
  if (
    !options.workerModelId &&
    !options.workerReasoningEffort &&
    !options.validatorModelId &&
    !options.validatorReasoningEffort
  )
    return undefined;
  return {
    ...(options.workerModelId ? { workerModel: options.workerModelId } : {}),
    ...(options.workerReasoningEffort
      ? { workerReasoningEffort: factoryReasoningEffort(options.workerReasoningEffort) }
      : {}),
    ...(options.validatorModelId ? { validationWorkerModel: options.validatorModelId } : {}),
    ...(options.validatorReasoningEffort
      ? {
          validationWorkerReasoningEffort: factoryReasoningEffort(options.validatorReasoningEffort),
        }
      : {}),
  };
}

function explainInitFailure(error: unknown): unknown {
  if (!(error instanceof Error) || !/timed?\s*out|timeout/i.test(error.message)) return error;
  return new Error(
    'Droid did not finish opening this session within 60 seconds. Send again to retry.',
    { cause: error },
  );
}
