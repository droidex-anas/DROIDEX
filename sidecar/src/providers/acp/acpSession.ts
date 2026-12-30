import type {
  InitializeResponse,
  NewSessionResponse,
  PromptResponse,
  RequestPermissionRequest,
  ResumeSessionResponse,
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
import type { TurnAttachment } from '../turnAttachments.js';
import type {
  CanSend,
  ProviderModelSettings,
  ProviderOpenInput,
  ProviderResumeInput,
  ProviderSession,
} from '../session.js';
import {
  designSystemAppGuidance,
  PROJECT_GUIDES,
  VISUALS_GUIDANCE,
} from '../../sessionGuidance.js';
import { isSlashCommand } from '../catalog.js';
import { MessageQueue } from '../messageQueue.js';
import { AcpCatalog, type AcpCatalogOptions } from './acpCatalog.js';
import type { AcpClient } from './acpClient.js';
import { AcpEvents, type AcpEventsConfig } from './acpEvents.js';
import { consumeAcpForkSeed, readAcpForkSeed, type AcpProviderKind } from './acpForkSeed.js';
import { startAcpMcp, type StartedAcpMcp } from './acpMcp.js';
import { toolGuide } from '../../toolGuide.js';
import { forgetTold, recordTold, untold } from './acpToldGuidance.js';
import { selectValues } from './acpModels.js';
import { acpPromptContent, type AcpPromptContext } from './acpPrompt.js';

export type AcpSessionInput = ProviderOpenInput | ProviderResumeInput;

export interface AcpClientHandlers {
  update: (notification: SessionNotification) => void;
  permission: (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>;
  isClosed: () => boolean;
  /** The prompt being answered, aborted once it is stopped. Nothing is asked outside one. */
  turnSignal: () => AbortSignal | undefined;
  isActiveSession: (sessionId: string) => boolean;
}

export interface AcpSessionConfig {
  provider: AcpProviderKind;
  label: string;
  closedMessage: string;
  /** The option that sets the effort, unless the session overrides `optionId`. */
  effortConfigId: string;
  eventsConfig: AcpEventsConfig;
  catalogOptions: AcpCatalogOptions;
  mcpCheckCapabilities?: boolean;
  mcpUrlOnly?: boolean;
  mcpAliasOwned?: boolean;
  deferSeedUntilAck?: boolean;
  /** For a harness that names a chat after how its first prompt starts. */
  guidanceAfterPrompt?: boolean;
}

interface AcpSessionHooks {
  afterInitialize?: (initialized: InitializeResponse, abort: AbortSignal) => Promise<void>;
  /**
   * Puts the guidance in the harness's own system prompt, before the session opens. It is
   * `kept` with the conversation, or `resent` each time that opens. Resolves undefined
   * when the harness takes none now, and the conversation is told instead.
   */
  placeGuidance?: (guidance: string, resuming: boolean) => Promise<'kept' | 'resent' | undefined>;
  /** `_meta` for the request that opens or resumes the session. */
  sessionMeta?: () => Readonly<Record<string, unknown>> | undefined;
  afterSessionOpened?: () => void;
  onTurnStart?: () => void;
  /** The agent answered or failed; the turn still takes updates. */
  onTurnEnd?: () => void;
  /** Resolves false when the turn was refused, so it is not checked twice. */
  beforePrompt?: (
    autoFix: boolean,
    signal: AbortSignal,
    canSend?: CanSend,
  ) => Promise<boolean | undefined>;
  afterPrompt?: (completed: boolean) => Promise<void>;
  /** What to send, in the same turn, to an agent that stopped before it was done. */
  carryOn?: (signal: AbortSignal) => string | undefined;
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
  // What the chat is told once, and again when its conversation has lost it.
  private guidance: string;
  private pendingGuidance?: string;
  private inSystemPrompt = false;
  /** The chat holds guidance that the record of what it was told lacks. */
  private isUnrecorded = false;
  protected mapper?: AcpEvents;
  private readonly backgroundListeners = new Set<(event: NormalizedEvent) => void>();
  protected capabilities?: InitializeResponse['agentCapabilities'];
  protected queue?: MessageQueue<NormalizedEvent>;
  private runningTurn = false;
  protected permissionAbort = new AbortController();
  protected promptSignal?: AbortSignal;
  private closing = false;
  private closePromise?: Promise<void>;
  private mcpRelease?: Promise<void>;
  private mcpStart?: Promise<StartedAcpMcp>;
  protected ownedServerAliases: ReadonlyMap<string, string> = new Map();
  private missingMcpServers: readonly string[] = [];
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
    // A Design chat reads its guidance as the Canvas server's instructions.
    const designSystem = input.sessionPurpose === 'design' ? undefined : input.appDesignSystem;
    this.guidance = [
      designSystem && designSystemAppGuidance(designSystem),
      input.systemPromptAppend?.trim(),
    ]
      .filter(Boolean)
      .join('\n\n');
    this.catalog = new AcpCatalog(config.catalogOptions);
    this.client = buildClient({
      update: (notification) => {
        this.handleNotification(notification);
      },
      permission: (request) => this.handlePermission(request),
      isClosed: () => this.isClosed,
      turnSignal: () => this.promptSignal,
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

  private get wholeGuidance(): string {
    const { projectRole, sessionPurpose } = this.input;
    const visuals = projectRole || sessionPurpose === 'design' ? undefined : VISUALS_GUIDANCE;
    return [visuals, this.guidance].filter(Boolean).join('\n\n');
  }

  /** What a conversation can be told. The memory header only ever goes in a system prompt. */
  private get spokenGuidance(): string {
    return this.wholeGuidance.replace(this.input.memoryHeader ?? '', () => '');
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
      this.requireOpen();
      const { cwd } = this.input;
      const placed = await this.placeGuidance(resumeId !== undefined);
      this.inSystemPrompt = placed !== undefined;
      this.requireOpen();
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
      // A conversation keeps what it was told, so a chat that opens again needs only what changed.
      const isNew = !resumeId || pendingSeed !== undefined;
      const { provider, providerSessionId: id, spokenGuidance } = this;
      if (placed === 'kept') this.isUnrecorded = true;
      // Opened again without it, the conversation would hold none of this.
      else if (placed === 'resent') await forgetTold(provider, id);
      else
        this.pendingGuidance =
          (isNew ? spokenGuidance : await untold(provider, id, spokenGuidance, VISUALS_GUIDANCE)) ||
          undefined;
      this.requireOpen();
      this.hooks?.afterSessionOpened?.();
      await this.setInteractionMode(this.interactionMode);
      this.requireOpen();
      await this.setModel({
        modelId: this.input.modelId,
        reasoningEffort: this.input.reasoningEffort,
      });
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
    attachments?: readonly TurnAttachment[],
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
    const running = this.runTurn(
      prompt,
      mentions,
      queue,
      signal,
      autoFix,
      canSend,
      attachments,
    ).finally(() => {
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
      // Reported when empty too, so a chat that opens again drops an earlier failure.
      this.emitBackground({ failedMcpServers: [...this.missingMcpServers] });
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

  /** Removes the harness's own record of this chat, where it can. */
  async delete(): Promise<void> {
    if (this.sessionId && this.capabilities?.sessionCapabilities?.delete)
      await this.client.connection.agent.request(
        'session/delete',
        { sessionId: this.sessionId },
        { cancellationSignal: AbortSignal.timeout(1000), stopWaitingOnCancel: true },
      );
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
          await this.requestClose(this.sessionId);
      } finally {
        await this.client.stop();
        await this.releaseMcp();
      }
    })();
    return this.closePromise;
  }

  // The process is stopped next, so a harness too busy to answer closes all the same.
  private async requestClose(sessionId: string): Promise<void> {
    const timeout = AbortSignal.timeout(1000);
    try {
      await this.client.connection.agent.request(
        'session/close',
        { sessionId },
        { cancellationSignal: timeout, stopWaitingOnCancel: true },
      );
    } catch (error) {
      if (!timeout.aborted) throw error;
    }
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
    this.configOptions = result.configOptions;
  }

  protected optionId(option: 'model' | 'effort'): string {
    return option === 'model' ? 'model' : this.config.effortConfigId;
  }

  protected skipsUnlistedEffort(): boolean {
    return false;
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
    // Before the mapper is set the harness is only replaying the past.
    if (
      this.mapper &&
      !this.inSystemPrompt &&
      update.sessionUpdate === 'compaction_update' &&
      update.status === 'completed'
    ) {
      this.pendingGuidance = this.spokenGuidance || undefined;
      // Should the chat close before its next turn, it is told when it opens again.
      void forgetTold(this.provider, this.providerSessionId);
    }
    if (update.sessionUpdate === 'config_option_update') this.configOptions = update.configOptions;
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

  protected async openResumedSession(
    resumeId: string,
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<ResumeSessionResponse> {
    const resumes = this.capabilities?.sessionCapabilities?.resume;
    if (!resumes && !this.capabilities?.loadSession)
      throw new Error(`${this.config.label} cannot resume saved conversations.`);
    this.sessionId = resumeId;
    const meta = this.hooks?.sessionMeta?.();
    const resumed = await this.client.connection.agent.request(
      resumes ? 'session/resume' : 'session/load',
      { sessionId: resumeId, cwd, mcpServers, ...(meta ? { _meta: { ...meta } } : {}) },
    );
    this.requireOpen();
    if (resumed.configOptions) this.configOptions = resumed.configOptions;
    return resumed;
  }

  protected async openNewSession(
    cwd: string,
    mcpServers: StartedAcpMcp['servers'],
  ): Promise<NewSessionResponse> {
    const meta = this.hooks?.sessionMeta?.();
    const created = await this.client.connection.agent.request('session/new', {
      cwd,
      mcpServers,
      ...(meta ? { _meta: { ...meta } } : {}),
    });
    this.requireOpen();
    this.sessionId = created.sessionId;
    if (created.configOptions) this.configOptions = created.configOptions;
    return created;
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

  private async placeGuidance(resuming: boolean) {
    const guidance = this.wholeGuidance;
    return guidance ? this.hooks?.placeGuidance?.(guidance, resuming) : undefined;
  }

  private async startMcp(): Promise<StartedAcpMcp['servers']> {
    this.mcpStart = startAcpMcp({
      label: this.config.label,
      configs: this.input.mcpServers ?? [],
      servers: this.input.inAppMcpServers ?? [],
      checkCapabilities: this.config.mcpCheckCapabilities,
      urlOnly: this.config.mcpUrlOnly,
      capabilities: this.capabilities?.mcpCapabilities,
      ownedServerNames: this.input.ownedMcpServerNames ?? [],
      aliasOwned: this.config.mcpAliasOwned,
    });
    const started = await this.mcpStart;
    this.ownedServerAliases = started.ownedServerAliases;
    this.missingMcpServers = started.missing;
    // The guide was written before the harness refused a server, so it is written again.
    const { ownedMcpServerNames, inAppMcpServers: inAppServers, ...role } = this.input;
    const given = toolGuide({ ownedMcpServerNames, inAppServers, ...role });
    if (given)
      this.guidance = this.guidance.replace(
        given,
        () => toolGuide({ ownedMcpServerNames: started.owned, ...role }) ?? '',
      );
    return started.servers;
  }

  private async runTurn(
    prompt: string,
    mentions: ProviderMention[] | undefined,
    queue: MessageQueue<NormalizedEvent>,
    signal: AbortSignal,
    autoFix: boolean,
    canSend?: CanSend,
    attachments?: readonly TurnAttachment[],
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
      const report = ({ usage }: PromptResponse) => {
        if (this.config.eventsConfig.cumulativeUsageMeta) return;
        for (const event of this.mapper?.usage(usage) ?? []) queue.push(event);
      };
      let response: PromptResponse;
      try {
        response = await this.dispatchPrompt(prompt, mentions, attachments, queue);
        for (let next; (next = this.hooks?.carryOn?.(signal)); ) {
          report(response);
          response = await this.dispatchPrompt(next, undefined, undefined, queue);
        }
      } finally {
        this.hooks?.onTurnEnd?.();
      }
      report(response);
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

  private async dispatchPrompt(
    prompt: string,
    mentions: ProviderMention[] | undefined,
    attachments?: readonly TurnAttachment[],
    queue?: MessageQueue<NormalizedEvent>,
  ) {
    const defer = Boolean(this.config.deferSeedUntilAck);
    const isCommand = isSlashCommand(prompt);
    const slashCommand = defer && isCommand;
    const seed = slashCommand ? undefined : this.pendingSeed;
    const guidance = isCommand ? undefined : this.pendingGuidance;
    const { projectRole } = this.input;
    const roleGuide = projectRole && !slashCommand ? PROJECT_GUIDES[projectRole] : undefined;
    const context: AcpPromptContext = {};
    if (seed !== undefined) context.fork = { sessionId: this.providerSessionId, seed };
    const isLast = Boolean(this.config.guidanceAfterPrompt);
    // A role holds for every turn, so its guide goes with each one.
    context.guidance =
      [roleGuide, isLast ? undefined : guidance].filter(Boolean).join('\n\n') || undefined;
    const attachmentNotices: string[] = [];
    const content = acpPromptContent(
      prompt,
      mentions,
      context,
      this.capabilities?.promptCapabilities,
      attachments,
      attachmentNotices,
      this.config.label,
    );
    if (queue && this.mapper) {
      for (const notice of attachmentNotices) queue.push(this.mapper.status(notice));
    }
    if (guidance !== undefined && isLast) {
      content.push({ type: 'text', text: guidance, annotations: { audience: ['assistant'] } });
    }
    const consumeSeed = () => {
      if (this.pendingSeed === undefined) return;
      consumeAcpForkSeed(this.provider, this.providerSessionId);
      this.pendingSeed = undefined;
    };
    if (!defer && seed !== undefined) consumeSeed();
    this.mapper?.startTurn();
    this.promptSignal = this.permissionAbort.signal;
    const promptResponse = this.client.connection.agent
      .request('session/prompt', { sessionId: this.providerSessionId, prompt: content })
      .finally(() => {
        this.promptSignal = undefined;
      });
    const ack = defer && seed !== undefined ? consumeSeed : undefined;
    this.acknowledgeSeedInFlight = ack;
    // Cleared first, since a compaction during the turn sets it again.
    if (guidance !== undefined) {
      this.pendingGuidance = undefined;
      this.isUnrecorded = true;
    }
    try {
      const response = await promptResponse;
      ack?.();
      if (this.isUnrecorded && this.pendingGuidance === undefined) {
        this.isUnrecorded = false;
        await recordTold(this.provider, this.providerSessionId, this.spokenGuidance);
      }
      return response;
    } catch (error) {
      this.pendingGuidance ??= guidance;
      throw error;
    } finally {
      if (this.acknowledgeSeedInFlight === ack) this.acknowledgeSeedInFlight = undefined;
    }
  }

  private async applyModelSettings(settings: ProviderModelSettings): Promise<void> {
    const modelId = this.optionId('model');
    const previousEffortId = this.optionId('effort');
    const currentModel = this.configOptions.find((option) => option.id === modelId)?.currentValue;
    const currentEffort = this.configOptions.find(
      (option) => option.id === previousEffortId,
    )?.currentValue;
    const previousModel = typeof currentModel === 'string' ? currentModel : undefined;
    const previousEffort = typeof currentEffort === 'string' ? currentEffort : undefined;
    let modelChanged = false;
    try {
      if (settings.modelId) {
        await this.configure(modelId, settings.modelId);
        modelChanged = true;
      }
      // Another model can offer its effort under another option.
      const effortId = this.optionId('effort');
      const offered = selectValues(this.configOptions.find((value) => value.id === effortId));
      if (settings.reasoningEffort) {
        if (this.skipsUnlistedEffort() && !offered.includes(settings.reasoningEffort)) return;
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
      if (offered.includes(effort)) await this.configure(effortId, effort);
    } catch (error) {
      if (modelChanged && previousModel && previousModel !== settings.modelId) {
        await this.rollbackModel(previousModel, previousEffort);
      }
      throw error;
    }
  }

  private async rollbackModel(previousModel: string, previousEffort?: string): Promise<void> {
    try {
      await this.configure(this.optionId('model'), previousModel);
      const effortId = this.optionId('effort');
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
