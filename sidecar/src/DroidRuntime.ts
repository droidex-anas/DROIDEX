import {
  AutonomyLevel,
  ContextBreakdownResultSchema,
  DroidClient,
  DroidInteractionMode,
  DroidSession,
  ReasoningEffort as SdkReasoningEffort,
  SessionNotFoundError,
  type AskUserHandler,
  type DecompSessionType,
  type DroidStreamEvent,
  type InitializeSessionRequestParams,
  type LoadSessionRequestParams,
  type McpServerConfig,
  type MessageOptions,
  type MissionFeature,
  type PermissionHandler,
} from '@factory/droid-sdk';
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
import { sessionOrganizationId } from './history.js';
import { DroidTurn } from './DroidTurn.js';

import type { SteerOutcome } from './providers/session.js';

const EXEC_ARGS = ['exec', '--input-format', 'stream-jsonrpc', '--output-format', 'stream-jsonrpc'];
const ignoreError = (): void => undefined;

export interface RuntimeHandlers {
  permissionHandler?: PermissionHandler;
  askUserHandler?: AskUserHandler;
  mcpServers?: McpServerConfig[];
  cwd?: string;
  /** Process-native context, never part of a user message. */
  systemPromptAppend?: string;
  droidProfile?: DroidProfile;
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
  decompSessionType?: DecompSessionType;
  missionId?: string;
  workerModelId?: string;
  workerReasoningEffort?: ReasoningEffort;
  validatorModelId?: string;
  validatorReasoningEffort?: ReasoningEffort;
}

// The part of a Droid session's init result DROIDEX reads back.
export interface SessionInitResult {
  cwd?: string | undefined;
  session?:
    | {
        decompSessionType?: unknown;
        decompMissionId?: unknown;
        cwd?: unknown;
        title?: unknown;
        sessionTitle?: unknown;
        [key: string]: unknown;
      }
    | undefined;
  settings?:
    | {
        modelId?: string | undefined;
        reasoningEffort?: string | undefined;
        compactionModel?: string | undefined;
        compactionTokenLimit?: number | undefined;
        compactionTokenLimitPerModel?: Record<string, number> | undefined;
        interactionMode?: string | undefined;
        autonomyLevel?: string | undefined;
      }
    | undefined;
  mission?: { state?: string | undefined; features?: MissionFeature[] | undefined } | undefined;
}

export interface RuntimeStatus {
  mode: 'cli_auth';
  droidPath: string;
  apiKeyConfigured: boolean;
}

type FactorySessionMethods = Pick<
  DroidSession,
  | 'sessionId'
  | 'initResult'
  | 'interrupt'
  | 'updateSettings'
  | 'enterSpecMode'
  | 'compactSession'
  | 'close'
  | 'onNotification'
  | 'getContextStats'
  | 'forkSession'
  | 'renameSession'
  | 'executeRewind'
  | 'listSkills'
  | 'listMcpServers'
  | 'listMcpTools'
  | 'addMcpServer'
  | 'removeMcpServer'
  | 'toggleMcpServer'
  | 'authenticateMcpServer'
>;

export type FactorySession = FactorySessionMethods & {
  stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined>;
};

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
  private explicitApiKey = '';
  private readonly processes = new WeakMap<
    object,
    { pid: number; transport: ConnectableDroidTransport; client: DroidClient }
  >();
  private readonly turns = new WeakMap<object, DroidTurn>();
  private readonly altSessions = new WeakSet<object>();
  // Aborted when the running turn's process dies: the SDK would otherwise wait
  // for notices that can no longer come.
  private readonly turnExits = new WeakMap<object, AbortController>();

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
      for await (const event of session.stream(prompt, { ...options, abortSignal: exit.signal })) {
        turn.observeMainEvent(event);
        if (event.type === 'result') result = event;
        else yield event;
        // Called once for every SDK event, in order, since it counts idles. At
        // the idle of a loop the SDK would wait on for good, the tail takes over:
        // it holds every notice after that idle and settles the turn.
        if (turn.consumeIdleEndsOpenLoop(event)) break;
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
    if (apiKey) this.explicitApiKey = apiKey;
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
      const exposed = session as unknown as { getContextBreakdown?: () => Promise<unknown> };
      if (typeof exposed.getContextBreakdown === 'function')
        return await exposed.getContextBreakdown();

      const client = (
        session as unknown as {
          _client?: {
            _sessionRpcWithoutParams?: (method: string, schema: unknown) => Promise<unknown>;
          };
        }
      )._client;
      if (!client?._sessionRpcWithoutParams) return undefined;
      return await client._sessionRpcWithoutParams(
        'droid.get_context_breakdown',
        ContextBreakdownResultSchema,
      );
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

  async createSession(options: CreateRuntimeSessionOptions): Promise<DroidSession> {
    const { client, transport } = await this.createClient(options.cwd, options);

    // Built inside the try: a level the SDK cannot represent throws here, and
    // the process that just started must go with it.
    try {
      const params = createInitializeSessionParams(options);
      const init = await client.initializeSession(params);
      const session = new DroidSession(client, init.sessionId, init);
      this.own(session, transport, client, options.droidProfile);
      return session;
    } catch (err) {
      await transport.close().catch(ignoreError);
      throw explainInitFailure(err);
    }
  }

  async loadSession(sessionId: string, handlers: RuntimeHandlers = {}): Promise<DroidSession> {
    const { client, transport } = await this.createClient(handlers.cwd, handlers);
    const params: LoadSessionRequestParams = { sessionId };
    if (handlers.mcpServers?.length) params.mcpServers = handlers.mcpServers;
    try {
      const init = await client.loadSession(params);
      const session = new DroidSession(client, sessionId, init);
      this.own(session, transport, client, handlers.droidProfile);
      return session;
    } catch (err) {
      await transport.close().catch(ignoreError);
      throw explainInitFailure(explainLoadFailure(sessionId, err));
    }
  }

  private own(
    session: DroidSession,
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
    session.addCleanup(() => {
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
      ? [EXEC_ARGS[0], '--append-system-prompt', handlers.systemPromptAppend, ...EXEC_ARGS.slice(1)]
      : EXEC_ARGS;
    const { execPath, execArgs } = buildDroidInvocation(args);
    const transport = createDroidTransport({
      execPath,
      execArgs,
      cwd,
      env: this.env(handlers.droidProfile),
    });
    await transport.connect();
    const client = new DroidClient({ transport });
    if (handlers.permissionHandler) client.setPermissionHandler(handlers.permissionHandler);
    if (handlers.askUserHandler) client.setAskUserHandler(handlers.askUserHandler);
    return { client, transport };
  }

  private env(droidProfile?: DroidProfile): Record<string, string> {
    const env = childEnv();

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
  if (mode === 'agi') return DroidInteractionMode.AGI;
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
