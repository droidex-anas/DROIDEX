import { homedir } from 'node:os';
import type {
  InitializeResponse,
  RequestPermissionRequest,
  RequestPermissionResponse,
  SessionConfigOption,
  SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import type { NormalizedEvent } from '../../normalize.js';
import type {
  Autonomy,
  ProviderMention,
  SessionInteractionMode,
  SkillInfo,
} from '@droidex/protocol';
import type {
  CanSend,
  ProviderModelSettings,
  ProviderOpenInput,
  ProviderResumeInput,
  ProviderSession,
} from '../session.js';
import { MessageQueue } from '../messageQueue.js';
import { AcpCatalog, type AcpCatalogOptions } from './acpCatalog.js';
import type { AcpClient } from './acpClient.js';
import { AcpEvents, type AcpEventsConfig } from './acpEvents.js';
import { consumeAcpForkSeed, readAcpForkSeed, type AcpProviderKind } from './acpForkSeed.js';
import { startAcpMcp, type StartedAcpMcp } from './acpMcp.js';
import { selectValues } from './acpModels.js';
import { acpPromptContent, type AcpPromptContext } from './acpPrompt.js';

export type AcpSessionInput = ProviderOpenInput | ProviderResumeInput;

export interface AcpClientHandlers {
  update: (notification: SessionNotification) => void;
  permission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
  isClosed: () => boolean;
  isActiveSession: (sessionId: string) => boolean;
}

export interface AcpSessionConfig {
  provider: AcpProviderKind;
  label: string;
  closedMessage: string;
  effortConfigId: 'thought_level' | 'effort';
  eventsConfig: AcpEventsConfig;
  catalogOptions: AcpCatalogOptions;
  mcpCheckCapabilities?: boolean;
  mcpAliasOwned?: boolean;
  mcpDropUnsupportedOwned?: boolean;
  deferSeedUntilAck?: boolean;
  guidance?: string;
  projectGuidance?: string;
  prependGuidance?: boolean;
}

interface AcpMcpStartedContext {
  resumeId?: string;
  mcpServers: StartedAcpMcp['servers'];
  ownedServerAliases: ReadonlyMap<string, string>;
}

interface AcpSessionHooks {
  afterMcpStarted?: (context: AcpMcpStartedContext) => void;
  afterInitialize?: (initialized: InitializeResponse, abort: AbortSignal) => Promise<void>;
  newSessionMeta?: () => Record<string, unknown> | undefined;
  afterSessionOpened?: () => void;
  onTurnStart?: () => void;
  /** Resolves false when the turn was refused, so it is not checked twice. */
  beforePrompt?: (
    autoFix: boolean,
    signal: AbortSignal,
    canSend?: CanSend,
  ) => Promise<boolean | undefined>;
  afterPrompt?: (completed: boolean) => Promise<void>;
  takeInitialBackgroundEvents?: () => NormalizedEvent[];
  onInterruptStart?: () => Promise<void>;
  onClosingSync?: () => void;
  onClientClosedSync?: () => void;
  cleanupAsyncResources?: () => Promise<void>;
  onReplayNotification?: (notification: SessionNotification) => void;
  transformNotification?: (notification: SessionNotification) => SessionNotification | undefined;
}

const ACK_UPDATES = new Set<SessionNotification['update']['sessionUpdate']>([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'usage_update',
  'compaction_update',
]);

export abstract class AcpSession implements ProviderSession {
  readonly provider: AcpProviderKind;
  protected readonly client: AcpClient;
  protected sessionId?: string;
  protected pendingSeed?: string;
  protected pendingGuidance?: string;
  protected mapper?: AcpEvents;
  private readonly backgroundListeners = new Set<(event: NormalizedEvent) => void>();
  protected capabilities?: InitializeResponse['agentCapabilities'];
  protected queue?: MessageQueue<NormalizedEvent>;
  private runningTurn = false;
  protected permissionAbort = new AbortController();
  private closing = false;
  private closePromise?: Promise<void>;
  private mcpRelease?: Promise<void>;
  private mcpStart?: Promise<StartedAcpMcp>;
  protected ownedServerAliases: ReadonlyMap<string, string> = new Map();
  protected interactionMode: SessionInteractionMode;
  private selectedReasoningEffort?: string;
  private acknowledgeSeedInFlight?: () => void;
  private changes: Promise<void> = Promise.resolve();
  readonly closed: Promise<Error | undefined>;
  configOptions: SessionConfigOption[] = [];
  private readonly catalog: AcpCatalog;
  protected hooks?: AcpSessionHooks;

  constructor(
    protected readonly config: AcpSessionConfig,
    protected readonly input: AcpSessionInput,
    buildClient: (handlers: AcpClientHandlers) => AcpClient,
  ) {
    this.provider = config.provider;
    this.interactionMode = input.interactionMode ?? 'auto';
    this.pendingGuidance = config.guidance;
    this.catalog = new AcpCatalog(config.catalogOptions);
    this.client = buildClient({
      update: (notification) => {
        this.handleNotification(notification);
      },
      permission: (request) => this.handlePermission(request),
      isClosed: () => this.isClosed,
      isActiveSession: (sessionId) =>
        !this.isClosed && sessionId === this.sessionId && input.interactions.isActive(),
    });
    this.closed = this.client.closed.then(async (error) => {
      this.permissionAbort.abort();
      this.hooks?.onClientClosedSync?.();
      this.backgroundListeners.clear();
      input.interactions.cancelPending();
      this.queue?.close(error);
      try {
        try {
          await this.hooks?.cleanupAsyncResources?.();
        } finally {
          await this.releaseMcp();
        }
      } catch (cleanupError) {
        return (
          error ?? (cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError)))
        );
      }
      return error;
    });
  }

  get providerSessionId(): string {
    if (!this.sessionId) throw new Error(`${this.config.label} session has not opened.`);
    return this.sessionId;
  }

  abstract get autonomy(): Autonomy;

  get process() {
    return this.client.process;
  }

  get isClosed(): boolean {
    return this.closing || this.client.isClosed || this.client.connection.signal.aborted;
  }

  async open(resumeId?: string, signal?: AbortSignal): Promise<void> {
    const timeout = AbortSignal.timeout(30_000);
    const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const stop = () => {
      void this.close().catch(() => undefined);
    };
    abort.addEventListener('abort', stop, { once: true });
    try {
      abort.throwIfAborted();
      const initialized = await this.initializeClient(abort);
      this.requireOpen();
      this.capabilities = initialized.agentCapabilities;
      await this.hooks?.afterInitialize?.(initialized, abort);
      this.requireOpen();
      const mcpServers = await this.startMcp();
      this.hooks?.afterMcpStarted?.({
        ...(resumeId ? { resumeId } : {}),
        mcpServers,
        ownedServerAliases: this.ownedServerAliases,
      });
      this.requireOpen();
      const cwd = this.input.cwd ?? homedir();
      if (resumeId) await this.openResumedSession(resumeId, cwd, mcpServers);
      else await this.openNewSession(cwd, mcpServers);
      this.mapper = new AcpEvents(
        this.config.eventsConfig,
        this.input.appSessionId ?? this.providerSessionId,
        this.providerSessionId,
      );
      const pendingSeed = await readAcpForkSeed(this.provider, this.providerSessionId);
      this.requireOpen();
      this.pendingSeed = pendingSeed;
      this.hooks?.afterSessionOpened?.();
      await this.setInteractionMode(this.interactionMode);
      this.requireOpen();
      await this.applyInitialModelSettings(resumeId);
      this.requireOpen();
    } catch (error) {
      const failure = await this.diagnoseOpenError(error);
      await this.close();
      throw failure;
    } finally {
      abort.removeEventListener('abort', stop);
    }
  }

  async *stream(
    prompt: string,
    mentions?: ProviderMention[],
    autoFix = false,
    canSend?: CanSend,
  ): AsyncGenerator<NormalizedEvent, void, undefined> {
    if (this.isClosed) {
      if (canSend && !canSend()) return;
      this.requireOpen();
    }
    if (this.runningTurn)
      throw new Error(`This ${this.config.label} session is already running a turn.`);
    this.runningTurn = true;
    const queue = new MessageQueue<NormalizedEvent>();
    this.permissionAbort = new AbortController();
    const signal = this.permissionAbort.signal;
    const turn = { settled: false };
    const running = this.runTurn(prompt, mentions, queue, signal, autoFix, canSend).finally(() => {
      turn.settled = true;
    });
    let completed = false;
    try {
      yield* queue;
      completed = this.queue === queue;
    } finally {
      try {
        if (this.queue === queue && !turn.settled && !this.isClosed) await this.interrupt();
      } finally {
        this.permissionAbort.abort();
        await running;
        this.queue = undefined;
        try {
          await this.hooks?.afterPrompt?.(completed);
        } finally {
          this.runningTurn = false;
        }
      }
    }
  }

  // ACP has no way to fold a prompt into a running turn, so every steer requeues.
  steer(): Promise<false> {
    return Promise.resolve(false);
  }

  onBackgroundEvent(listener: (event: NormalizedEvent) => void): () => void {
    if (!this.isClosed) {
      this.backgroundListeners.add(listener);
      for (const event of this.hooks?.takeInitialBackgroundEvents?.() ?? [])
        this.emitBackground(event);
    }
    return () => {
      this.backgroundListeners.delete(listener);
    };
  }

  catalogItems(): Promise<SkillInfo[]> {
    return this.catalog.catalogItems();
  }

  onCatalogUpdated(listener: (items: SkillInfo[]) => void): () => void {
    return this.catalog.onCatalogUpdated(listener);
  }

  abstract setAutonomy(autonomy: Autonomy): Promise<void>;
  abstract setInteractionMode(mode: SessionInteractionMode): Promise<void>;

  setModel(settings: ProviderModelSettings): Promise<void> {
    if (!settings.modelId && settings.reasoningEffort === undefined) return Promise.resolve();
    return this.change(() => this.applyModelSettings(settings));
  }

  async interrupt(): Promise<void> {
    this.permissionAbort.abort();
    this.input.interactions.cancelPending();
    const extra = this.hooks?.onInterruptStart?.();
    try {
      if (!this.isClosed && this.runningTurn)
        await this.client.connection.agent.notify('session/cancel', {
          sessionId: this.providerSessionId,
        });
    } finally {
      await extra;
    }
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.hooks?.onClosingSync?.();
    this.permissionAbort.abort();
    this.backgroundListeners.clear();
    this.input.interactions.cancelPending();
    this.closePromise = (async () => {
      try {
        await this.hooks?.cleanupAsyncResources?.();
        if (
          this.sessionId &&
          !this.client.isClosed &&
          !this.client.connection.signal.aborted &&
          this.capabilities?.sessionCapabilities?.close
        )
          await this.client.connection.agent.request(
            'session/close',
            { sessionId: this.sessionId },
            { cancellationSignal: AbortSignal.timeout(1000), stopWaitingOnCancel: true },
          );
      } finally {
        await this.client.stop();
        await this.releaseMcp();
      }
    })();
    return this.closePromise;
  }

  protected abstract handlePermission(
    request: RequestPermissionRequest,
  ): Promise<RequestPermissionResponse>;

  protected async configure(configId: string, value: string): Promise<void> {
    this.requireOpen();
    const result = await this.client.connection.agent.request('session/set_config_option', {
      sessionId: this.providerSessionId,
      configId,
      value,
    });
    this.requireOpen();
    this.applyConfigUpdate(result.configOptions);
  }

  protected applyConfigUpdate(next: readonly SessionConfigOption[]): void {
    this.configOptions = [...next];
  }

  protected async applyInitialModelSettings(resumeId?: string): Promise<void> {
    // Implementations that restore a resumed session need to know which open path ran.
    void resumeId;
    await this.setModel({
      modelId: this.input.modelId,
      reasoningEffort: this.input.reasoningEffort,
    });
  }

  protected change<T>(apply: () => Promise<T>): Promise<T> {
    const changed = this.changes.then(apply);
    this.changes = changed.then(
      () => undefined,
      () => undefined,
    );
    return changed;
  }

  protected handleNotification(notification: SessionNotification): void {
    if (this.isClosed || (this.sessionId && notification.sessionId !== this.sessionId)) return;
    const { update } = notification;
    if (update.sessionUpdate === 'config_option_update')
      this.applyConfigUpdate(update.configOptions);
    if (update.sessionUpdate === 'available_commands_update') {
      this.catalog.update(update.availableCommands);
      if (!this.mapper) return;
    }
    if (!this.mapper) {
      this.hooks?.onReplayNotification?.(notification);
      return;
    }
    const resolved = this.hooks?.transformNotification
      ? this.hooks.transformNotification(notification)
      : notification;
    if (!resolved) return;
    this.dispatchNotification(resolved);
  }

  protected emitBackground(event: NormalizedEvent): void {
    if (this.isClosed || !this.input.interactions.isActive()) return;
    for (const listener of this.backgroundListeners) listener(event);
  }

  protected requireOpen(): void {
    if (this.isClosed) throw new Error(this.config.closedMessage);
  }

  protected initializeClient(abort: AbortSignal): Promise<InitializeResponse> {
    return this.client.initialize(abort);
  }

  protected abstract openResumedSession(
    resumeId: string,
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<void>;

  protected async openNewSession(cwd: string, mcpServers: StartedAcpMcp['servers']): Promise<void> {
    const meta = this.hooks?.newSessionMeta?.();
    const created = await this.client.connection.agent.request('session/new', {
      cwd,
      mcpServers,
      ...(meta ? { _meta: meta } : {}),
    });
    this.requireOpen();
    this.sessionId = created.sessionId;
    if (created.configOptions) this.configOptions = created.configOptions;
  }

  protected diagnoseOpenError(error: unknown): Promise<Error> {
    return this.client.diagnostic(error);
  }

  private dispatchNotification(notification: SessionNotification): void {
    if (!this.mapper) return;
    if (this.queue && !this.queue.isEnded) {
      if (this.acknowledgeSeedInFlight && ACK_UPDATES.has(notification.update.sessionUpdate))
        this.acknowledgeSeedInFlight();
      for (const event of this.mapper.map(notification)) this.queue.push(event);
      return;
    }
    // Agents can name a chat after the turn that prompted it has settled.
    if (notification.update.sessionUpdate === 'session_info_update')
      for (const event of this.mapper.map(notification)) this.emitBackground(event);
  }

  private async startMcp(): Promise<StartedAcpMcp['servers']> {
    this.mcpStart = startAcpMcp({
      label: this.config.label,
      configs: this.input.mcpServers ?? [],
      servers: this.input.inAppMcpServers ?? [],
      checkCapabilities: this.config.mcpCheckCapabilities,
      capabilities: this.capabilities?.mcpCapabilities,
      ownedServerNames: this.input.ownedMcpServerNames ?? [],
      aliasOwned: this.config.mcpAliasOwned,
      dropUnsupportedOwned: this.config.mcpDropUnsupportedOwned,
    });
    const started = await this.mcpStart;
    this.ownedServerAliases = started.ownedServerAliases;
    return started.servers;
  }

  private async runTurn(
    prompt: string,
    mentions: ProviderMention[] | undefined,
    queue: MessageQueue<NormalizedEvent>,
    signal: AbortSignal,
    autoFix: boolean,
    canSend?: CanSend,
  ): Promise<void> {
    try {
      await this.changes;
      const refused = (await this.hooks?.beforePrompt?.(autoFix, signal, canSend)) === false;
      if (refused || (canSend && !canSend(signal))) {
        queue.close();
        return;
      }
      this.requireOpen();
      if (signal.aborted) {
        for (const event of this.mapper?.interrupt() ?? []) queue.push(event);
        queue.push({ done: true });
        queue.close();
        return;
      }
      this.hooks?.onTurnStart?.();
      this.queue = queue;
      const response = await this.dispatchPrompt(prompt, mentions);
      if (!this.config.eventsConfig.cumulativeUsageMeta) {
        for (const event of this.mapper?.usage(response.usage) ?? []) queue.push(event);
      }
      if (response.stopReason === 'refusal')
        throw new Error(`${this.config.label} refused this request.`);
      if (response.stopReason === 'cancelled')
        for (const event of this.mapper?.interrupt() ?? []) queue.push(event);
      queue.push({ done: true });
      queue.close();
    } catch (error) {
      if (!this.queue && canSend && !canSend(signal)) queue.close();
      else queue.close(await this.client.diagnostic(error));
    }
  }

  private async dispatchPrompt(prompt: string, mentions: ProviderMention[] | undefined) {
    const defer = Boolean(this.config.deferSeedUntilAck);
    const slashCommand = defer && prompt.trimStart().startsWith('/');
    const seed = slashCommand ? undefined : this.pendingSeed;
    const guidance = slashCommand ? undefined : this.pendingGuidance;
    const projectGuidance = slashCommand ? undefined : this.config.projectGuidance;
    const effectivePrompt =
      guidance !== undefined && this.config.prependGuidance ? `${guidance}\n\n${prompt}` : prompt;
    const context: AcpPromptContext = {};
    if (seed !== undefined) context.fork = { sessionId: this.providerSessionId, seed };
    if (!this.config.prependGuidance) context.guidance = projectGuidance ?? guidance;
    const content = acpPromptContent(
      effectivePrompt,
      mentions,
      context,
      this.capabilities?.promptCapabilities,
    );
    if (projectGuidance && this.config.prependGuidance)
      content.unshift({
        type: 'text',
        text: projectGuidance,
        annotations: { audience: ['assistant'] },
      });
    const consumeSeed = () => {
      if (this.pendingSeed === undefined) return;
      consumeAcpForkSeed(this.provider, this.providerSessionId);
      this.pendingSeed = undefined;
    };
    if (!defer) {
      if (guidance !== undefined) this.pendingGuidance = undefined;
      if (seed !== undefined) consumeSeed();
    }
    this.mapper?.startTurn();
    const promptResponse = this.client.connection.agent.request('session/prompt', {
      sessionId: this.providerSessionId,
      prompt: content,
    });
    const ack = defer && seed !== undefined ? consumeSeed : undefined;
    this.acknowledgeSeedInFlight = ack;
    try {
      const response = await promptResponse;
      ack?.();
      if (defer && guidance !== undefined) this.pendingGuidance = undefined;
      return response;
    } finally {
      if (this.acknowledgeSeedInFlight === ack) this.acknowledgeSeedInFlight = undefined;
    }
  }

  private async applyModelSettings(settings: ProviderModelSettings): Promise<void> {
    const effortId = this.config.effortConfigId;
    const currentModel = this.configOptions.find((option) => option.id === 'model')?.currentValue;
    const currentEffort = this.configOptions.find((option) => option.id === effortId)?.currentValue;
    const previousModel = typeof currentModel === 'string' ? currentModel : undefined;
    const previousEffort = typeof currentEffort === 'string' ? currentEffort : undefined;
    let modelChanged = false;
    try {
      if (settings.modelId) {
        await this.configure('model', settings.modelId);
        modelChanged = true;
      }
      if (settings.reasoningEffort) {
        await this.configure(effortId, settings.reasoningEffort);
        this.selectedReasoningEffort = settings.reasoningEffort;
        return;
      }
      if (settings.reasoningEffort === null) {
        this.selectedReasoningEffort = undefined;
        return;
      }
      const effort = this.selectedReasoningEffort;
      if (!settings.modelId || !effort) return;
      const option = this.configOptions.find((value) => value.id === effortId);
      if (selectValues(option).includes(effort)) await this.configure(effortId, effort);
    } catch (error) {
      if (modelChanged && previousModel && previousModel !== settings.modelId) {
        await this.rollbackModel(previousModel, previousEffort);
      }
      throw error;
    }
  }

  private async rollbackModel(previousModel: string, previousEffort?: string): Promise<void> {
    try {
      await this.configure('model', previousModel);
      const effortId = this.config.effortConfigId;
      const option = this.configOptions.find((value) => value.id === effortId);
      if (previousEffort && selectValues(option).includes(previousEffort))
        await this.configure(effortId, previousEffort);
    } catch {
      await this.close().catch(() => undefined);
    }
  }

  private releaseMcp(): Promise<void> {
    this.mcpRelease ??= (async () => {
      try {
        await this.mcpStart;
      } finally {
        await Promise.all((this.input.inAppMcpServers ?? []).map((server) => server.close()));
      }
    })();
    return this.mcpRelease;
  }
}
