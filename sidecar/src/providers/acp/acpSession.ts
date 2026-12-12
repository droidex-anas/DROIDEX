import { homedir } from 'node:os';
import type {
  InitializeResponse,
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
import { PROVIDER_LABELS } from '@droidex/protocol';
import type {
  ProviderModelSettings,
  ProviderOpenInput,
  ProviderResumeInput,
  ProviderSession,
} from '../session.js';
import { MessageQueue } from '../claude/claudeMessages.js';
import { AcpClient, acpAuthRequiredError, authenticateAcp } from './acpClient.js';
import { AcpEvents } from './acpEvents.js';
import { startAcpMcp } from './acpMcp.js';
import { AcpCatalog } from './acpCatalog.js';
import { acpElicitation, acpPermission } from './acpPermissions.js';
import { consumeAcpForkSeed, readAcpForkSeed } from './acpForkSeed.js';
import {
  acpConfigOption,
  mergeConfigOptions,
  responseConfigOptions,
  selectValues,
  type AcpConfigRole,
} from './acpModels.js';
import { acpPromptContent, type AcpPromptContext } from './acpPrompt.js';
import { sessionGuidance } from '../../sessionGuidance.js';
import { CANVAS_MCP_SERVER_NAME } from '../../canvas/canvasMcpNames.js';
import type { AcpHarness } from './acpAgents.js';

type SessionInput = ProviderOpenInput | ProviderResumeInput;

export class AcpSession implements ProviderSession {
  readonly provider: AcpHarness['kind'];
  private readonly client: AcpClient;
  private sessionId?: string;
  private pendingSeed?: string;
  private pendingGuidance?: string;
  private mapper?: AcpEvents;
  private readonly backgroundListeners = new Set<(event: NormalizedEvent) => void>();
  private capabilities?: InitializeResponse['agentCapabilities'];
  private queue?: MessageQueue<NormalizedEvent>;
  private permissionAbort = new AbortController();
  private closing = false;
  private closePromise?: Promise<void>;
  private mcpRelease?: Promise<void>;
  private mcpStart?: ReturnType<typeof startAcpMcp>;
  private ownedServerAliases: ReadonlyMap<string, string> = new Map();
  private startedCanvasTools?: ProviderSession['canvasTools'];
  private currentAutonomy: Autonomy;
  private interactionMode: SessionInteractionMode;
  private selectedReasoningEffort?: string;
  private acknowledgeSeedInFlight?: () => void;
  private changes: Promise<void> = Promise.resolve();
  readonly closed: Promise<Error | undefined>;
  discardedResumeSettings?: ProviderSession['discardedResumeSettings'];
  configOptions: SessionConfigOption[] = [];
  accountLabel?: string;
  agentVersion?: string;
  private legacyRoles = new Set<'model' | 'mode'>();
  private readonly label: string;
  private readonly catalog: AcpCatalog;

  constructor(
    private readonly agent: AcpHarness,
    executable: string,
    private readonly input: SessionInput,
    processEnv?: NodeJS.ProcessEnv,
  ) {
    this.provider = agent.kind;
    this.label = PROVIDER_LABELS[agent.kind];
    this.catalog = new AcpCatalog(agent);
    this.currentAutonomy = input.autonomy ?? 'low';
    this.interactionMode = input.interactionMode ?? 'auto';
    this.client = new AcpClient(
      agent,
      executable,
      input.cwd ?? homedir(),
      {
        update: (notification) => {
          this.update(notification);
        },
        permission: (request) => {
          if (this.isClosed || request.sessionId !== this.sessionId)
            return Promise.resolve({ outcome: { outcome: 'cancelled' } });
          return acpPermission(
            input.appSessionId ?? this.providerSessionId,
            request,
            input.interactions,
            this.permissionAbort.signal,
            {
              providerKind: agent.kind,
              autonomy: this.currentAutonomy,
              interactionMode: this.interactionMode,
              ownedServerAliases: this.ownedServerAliases,
            },
          );
        },
        elicitation: (request) => {
          if (this.isClosed) return Promise.resolve({ action: 'cancel' });
          return acpElicitation(request, input.interactions);
        },
      },
      processEnv,
    );
    this.closed = this.client.closed.then(async (error) => {
      this.permissionAbort.abort();
      input.interactions.cancelPending();
      this.backgroundListeners.clear();
      this.queue?.close(error);
      try {
        await this.releaseMcp();
      } catch (cleanupError) {
        return (
          error ?? (cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError)))
        );
      }
      return error;
    });
  }

  get providerSessionId(): string {
    if (!this.sessionId) throw new Error(`${this.label} session has not opened.`);
    return this.sessionId;
  }

  get autonomy(): Autonomy {
    return this.currentAutonomy;
  }

  get canvasTools(): ProviderSession['canvasTools'] {
    return this.startedCanvasTools;
  }

  get process() {
    return this.client.process;
  }

  isHarnessProcess(command: string): boolean | 'self' {
    return this.agent.controlsHarnessProcess?.(command) ?? false;
  }

  get isClosed(): boolean {
    return this.closing || this.client.isClosed;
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
      const initialized = await this.client.initialize(abort);
      this.requireOpen();
      this.capabilities = initialized.agentCapabilities;
      this.agentVersion = initialized.agentInfo?.version;
      const authenticated = await authenticateAcp(this.client, this.agent, initialized, abort);
      this.accountLabel = authenticated
        ? this.agent.authAccountLabel?.(authenticated.methodId, authenticated.response)
        : undefined;
      this.requireOpen();
      this.mcpStart = startAcpMcp(
        this.input.mcpServers ?? [],
        this.input.inAppMcpServers ?? [],
        this.capabilities?.mcpCapabilities,
        this.input.ownedMcpServerNames ?? [],
        this.label,
      );
      const startedMcp = await this.mcpStart;
      this.ownedServerAliases = startedMcp.ownedServerAliases;
      const mcpServers = startedMcp.servers;
      const declaresCanvas = [...this.ownedServerAliases.values()].includes(CANVAS_MCP_SERVER_NAME);
      if (this.input.sessionPurpose === 'design' && !declaresCanvas)
        throw new Error(
          `${this.label} cannot open a Design chat because DROIDEX Canvas MCP tools are unavailable.`,
        );
      if (!resumeId) this.startedCanvasTools = declaresCanvas ? 'v2' : 'none';
      // A Design chat's guidance reaches ACP harnesses as the canvas server's MCP
      // instructions. Coding chats still need the design system's file and token
      // rules without it, but not instructions to call a tool they do not have.
      if (this.input.sessionPurpose !== 'design')
        this.pendingGuidance = sessionGuidance(
          this.input.sessionPurpose,
          this.input.leadsProject,
          this.input.appDesignSystem,
          { canvasTools: declaresCanvas },
        );
      this.requireOpen();
      const cwd = this.input.cwd ?? homedir();
      if (resumeId) {
        if (!this.capabilities?.sessionCapabilities?.resume && !this.capabilities?.loadSession)
          throw new Error(`${this.label} cannot resume saved conversations.`);
        this.sessionId = resumeId;
        const method = this.capabilities.sessionCapabilities?.resume
          ? 'session/resume'
          : 'session/load';
        const resumed = await this.client.connection.agent.request(method, {
          sessionId: resumeId,
          cwd,
          mcpServers,
        });
        this.requireOpen();
        this.readResponseConfig(resumed);
      } else {
        const created = await this.client.connection.agent.request('session/new', {
          cwd,
          mcpServers,
        });
        this.requireOpen();
        this.sessionId = created.sessionId;
        this.readResponseConfig(created);
      }
      this.mapper = new AcpEvents(
        this.input.appSessionId ?? this.providerSessionId,
        this.providerSessionId,
        this.label,
      );
      const pendingSeed = await readAcpForkSeed(this.agent.kind, this.providerSessionId);
      this.requireOpen();
      this.pendingSeed = pendingSeed;
      await this.setInteractionMode(this.interactionMode);
      this.requireOpen();
      if (resumeId) await this.restoreModel(this.input);
      else
        await this.setModel({
          modelId: this.input.modelId,
          reasoningEffort: this.input.reasoningEffort,
        });
      this.requireOpen();
    } catch (error) {
      const failure =
        acpAuthRequiredError(error, this.agent) ?? (await this.client.diagnostic(error));
      await this.close();
      throw failure;
    } finally {
      abort.removeEventListener('abort', stop);
    }
  }

  async *stream(
    prompt: string,
    mentions?: ProviderMention[],
  ): AsyncGenerator<NormalizedEvent, void, undefined> {
    this.requireOpen();
    if (this.queue) throw new Error(`This ${this.label} session is already running a turn.`);
    const queue = new MessageQueue<NormalizedEvent>();
    this.queue = queue;
    this.permissionAbort = new AbortController();
    const signal = this.permissionAbort.signal;
    const run = async () => {
      try {
        await this.changes;
        this.requireOpen();
        if (signal.aborted) {
          for (const event of this.mapper?.interrupt() ?? []) queue.push(event);
          queue.push({ done: true });
          queue.close();
          return;
        }
        // Some ACP agents cannot carry embedded context in first-turn slash commands as
        // anything except corrupted command arguments. Run first-turn slash
        // commands natively and keep the seed for the first non-command prompt.
        const slashCommand = prompt.trimStart().startsWith('/');
        const seed = slashCommand ? undefined : this.pendingSeed;
        const guidance = slashCommand ? undefined : this.pendingGuidance;
        const context: AcpPromptContext = {};
        if (seed !== undefined) context.fork = { sessionId: this.providerSessionId, seed };
        if (guidance !== undefined) context.guidance = guidance;
        const content = acpPromptContent(
          prompt,
          mentions,
          context,
          this.capabilities?.promptCapabilities,
        );
        this.mapper?.startTurn();
        const promptResponse = this.client.connection.agent.request('session/prompt', {
          sessionId: this.providerSessionId,
          prompt: content,
        });
        const acknowledgeSeed =
          seed !== undefined
            ? () => {
                if (this.pendingSeed === undefined) return;
                consumeAcpForkSeed(this.agent.kind, this.providerSessionId);
                this.pendingSeed = undefined;
              }
            : undefined;
        this.acknowledgeSeedInFlight = acknowledgeSeed;
        let response;
        try {
          response = await promptResponse;
        } finally {
          if (this.acknowledgeSeedInFlight === acknowledgeSeed)
            this.acknowledgeSeedInFlight = undefined;
        }
        acknowledgeSeed?.();
        if (guidance !== undefined) this.pendingGuidance = undefined;
        for (const event of this.mapper?.usage(response.usage) ?? []) queue.push(event);
        if (response.stopReason === 'refusal')
          throw new Error(`${this.label} refused this request.`);
        if (response.stopReason === 'cancelled')
          for (const event of this.mapper?.interrupt() ?? []) queue.push(event);
        queue.push({ done: true });
        queue.close();
      } catch (error) {
        queue.close(await this.client.diagnostic(error));
      }
    };
    const turn = { settled: false };
    const running = run().finally(() => {
      turn.settled = true;
    });
    try {
      yield* queue;
    } finally {
      if (!turn.settled && !this.isClosed) {
        await this.interrupt();
        await running;
      }
      this.permissionAbort.abort();
      if (this.queue === queue) this.queue = undefined;
    }
  }

  // ACP has no way to fold a prompt into a running turn, so every steer requeues.
  steer(): Promise<false> {
    return Promise.resolve(false);
  }

  onBackgroundEvent(listener: (event: NormalizedEvent) => void): () => void {
    if (!this.isClosed) this.backgroundListeners.add(listener);
    return () => {
      this.backgroundListeners.delete(listener);
    };
  }

  requestExtension(method: string, signal?: AbortSignal): Promise<unknown> {
    return this.client.connection.agent.request(
      method,
      {},
      signal ? { cancellationSignal: signal, stopWaitingOnCancel: true } : undefined,
    );
  }

  catalogItems(): Promise<SkillInfo[]> {
    return this.catalog.catalogItems();
  }

  onCatalogUpdated(listener: (items: SkillInfo[]) => void): () => void {
    return this.catalog.onCatalogUpdated(listener);
  }

  setAutonomy(autonomy: Autonomy): Promise<void> {
    this.currentAutonomy = autonomy;
    return Promise.resolve();
  }

  setInteractionMode(mode: SessionInteractionMode): Promise<void> {
    return this.change(async () => {
      let option = acpConfigOption(this.configOptions, 'mode');
      if (!this.agent.modeValues) {
        this.interactionMode = mode;
        return;
      }
      const candidates = mode === 'spec' ? this.agent.modeValues.spec : this.agent.modeValues.auto;
      if (!option) {
        // Grok accepts legacy session/set_mode but does not advertise the mode
        // list in session setup. A descriptor declaring mode values is also the
        // declaration that this legacy control exists.
        const declared = candidates[0];
        if (!declared) throw new Error(`${this.label} has no ${mode} interaction mode.`);
        await this.configureLegacy('mode', declared);
        this.interactionMode = mode;
        return;
      }
      const values = selectValues(option);
      const selected = candidates.find((value) => values.includes(value));
      if (!selected) throw new Error(`${this.label} has no ${mode} interaction mode.`);
      if (option.currentValue !== selected) {
        await this.configureRole('mode', selected);
        option = acpConfigOption(this.configOptions, 'mode');
      }
      if (option?.currentValue !== selected)
        throw new Error(`${this.label} could not activate ${selected} mode.`);
      this.interactionMode = mode;
    });
  }

  // Stored launch settings describe the harness as it was when the chat last
  // ran. Restore each one the harness still offers; a removed model or effort
  // must not brick the chat.
  private async restoreModel(settings: ProviderModelSettings): Promise<void> {
    const discarded: NonNullable<ProviderSession['discardedResumeSettings']> = {};
    if (settings.modelId) {
      const model = acpConfigOption(this.configOptions, 'model');
      if (selectValues(model).includes(settings.modelId))
        await this.setModel({ modelId: settings.modelId });
      else discarded.modelId = settings.modelId;
    }
    if (settings.reasoningEffort) {
      const effort = acpConfigOption(this.configOptions, 'effort');
      if (selectValues(effort).includes(settings.reasoningEffort))
        await this.setModel({ reasoningEffort: settings.reasoningEffort });
      else discarded.reasoningEffort = settings.reasoningEffort;
    }
    if (discarded.modelId !== undefined || discarded.reasoningEffort !== undefined)
      this.discardedResumeSettings = discarded;
  }

  setModel(settings: ProviderModelSettings): Promise<void> {
    if (!settings.modelId && settings.reasoningEffort === undefined) return Promise.resolve();
    return this.change(async () => {
      const currentModel = acpConfigOption(this.configOptions, 'model')?.currentValue;
      const currentEffort = acpConfigOption(this.configOptions, 'effort')?.currentValue;
      const previousModel = typeof currentModel === 'string' ? currentModel : undefined;
      const previousEffort = typeof currentEffort === 'string' ? currentEffort : undefined;
      let modelChanged = false;
      try {
        // Acp adds the effort selector only after a reasoning model is selected.
        if (settings.modelId) {
          await this.configureRole('model', settings.modelId);
          modelChanged = true;
        }
        if (settings.reasoningEffort) {
          await this.configureRole('effort', settings.reasoningEffort);
          this.selectedReasoningEffort = settings.reasoningEffort;
          return;
        }
        if (settings.reasoningEffort === null) {
          this.selectedReasoningEffort = undefined;
          return;
        }
        const effort = this.selectedReasoningEffort;
        if (!settings.modelId || !effort) return;
        const option = acpConfigOption(this.configOptions, 'effort');
        if (selectValues(option).includes(effort)) await this.configureRole('effort', effort);
      } catch (error) {
        if (modelChanged && previousModel && previousModel !== settings.modelId) {
          try {
            await this.configureRole('model', previousModel);
            const effort = acpConfigOption(this.configOptions, 'effort');
            if (previousEffort && selectValues(effort).includes(previousEffort))
              await this.configureRole('effort', previousEffort);
          } catch {
            await this.close().catch(() => undefined);
          }
        }
        throw error;
      }
    });
  }

  async interrupt(): Promise<void> {
    this.permissionAbort.abort();
    this.input.interactions.cancelPending();
    if (!this.isClosed && this.queue)
      await this.client.connection.agent.notify('session/cancel', {
        sessionId: this.providerSessionId,
      });
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.permissionAbort.abort();
    this.input.interactions.cancelPending();
    this.backgroundListeners.clear();
    this.closePromise = (async () => {
      try {
        if (
          this.sessionId &&
          !this.client.isClosed &&
          this.capabilities?.sessionCapabilities?.close
        )
          await this.client.connection.agent.request(
            'session/close',
            { sessionId: this.sessionId },
            {
              cancellationSignal: AbortSignal.timeout(1000),
              stopWaitingOnCancel: true,
            },
          );
      } finally {
        await this.client.stop();
        await this.releaseMcp();
      }
    })();
    return this.closePromise;
  }

  private update(notification: SessionNotification): void {
    if (this.isClosed || notification.sessionId !== this.sessionId) return;
    const update = notification.update;
    if (update.sessionUpdate === 'config_option_update')
      this.applyConfigUpdate(update.configOptions);
    if (update.sessionUpdate === 'available_commands_update') {
      this.catalog.update(update.availableCommands);
      return;
    }
    if (!this.mapper) return;
    if (this.queue && !this.queue.isEnded) {
      if (
        this.acknowledgeSeedInFlight &&
        (update.sessionUpdate === 'agent_message_chunk' ||
          update.sessionUpdate === 'agent_thought_chunk' ||
          update.sessionUpdate === 'tool_call' ||
          update.sessionUpdate === 'tool_call_update' ||
          update.sessionUpdate === 'usage_update' ||
          update.sessionUpdate === 'compaction_update')
      )
        this.acknowledgeSeedInFlight();
      for (const event of this.mapper.map(notification)) this.queue.push(event);
      return;
    }
    // Some ACP agents can name a chat after the turn that prompted it has settled.
    if (update.sessionUpdate === 'session_info_update')
      for (const event of this.mapper.map(notification)) this.emitBackground(event);
  }

  private emitBackground(event: NormalizedEvent): void {
    if (this.isClosed || !this.input.interactions.isActive()) return;
    for (const listener of this.backgroundListeners) listener(event);
  }

  private readResponseConfig(response: Parameters<typeof responseConfigOptions>[0]): void {
    // Resume notifications can arrive before a response that carries no config
    // state of its own. An absent response shape is not an empty selector list.
    if (response.configOptions == null && response.models == null && response.modes == null) return;
    const config = responseConfigOptions(response, Boolean(this.agent.modeValues));
    this.configOptions = config.options;
    this.legacyRoles = new Set([
      ...(config.legacyModel ? (['model'] as const) : []),
      ...(config.legacyMode ? (['mode'] as const) : []),
    ]);
  }

  private async configureRole(role: AcpConfigRole, value: string): Promise<void> {
    const option = acpConfigOption(this.configOptions, role);
    if (!option) throw new Error(`${this.label} has no ${role} selector.`);
    if ((role === 'model' || role === 'mode') && this.legacyRoles.has(role)) {
      await this.configureLegacy(role, value);
      return;
    }
    await this.configure(option.id, value);
  }

  private async configureLegacy(role: 'model' | 'mode', value: string): Promise<void> {
    this.requireOpen();
    await this.client.connection.agent.request(
      role === 'model' ? 'session/set_model' : 'session/set_mode',
      role === 'model'
        ? { sessionId: this.providerSessionId, modelId: value }
        : { sessionId: this.providerSessionId, modeId: value },
    );
    this.requireOpen();
    const option = acpConfigOption(this.configOptions, role);
    this.configOptions = this.configOptions.map((entry) =>
      entry === option && entry.type === 'select' ? { ...entry, currentValue: value } : entry,
    );
  }

  private async configure(configId: string, value: string): Promise<void> {
    this.requireOpen();
    const response = await this.client.connection.agent.request('session/set_config_option', {
      sessionId: this.providerSessionId,
      configId,
      value,
    });
    this.requireOpen();
    this.applyConfigUpdate(response.configOptions);
  }

  private applyConfigUpdate(next: readonly SessionConfigOption[]): void {
    this.configOptions = mergeConfigOptions(this.configOptions, next, this.legacyRoles);
    if (acpConfigOption(next, 'model')) this.legacyRoles.delete('model');
    if (acpConfigOption(next, 'mode')) this.legacyRoles.delete('mode');
  }

  private change(write: () => Promise<void>): Promise<void> {
    const next = this.changes.then(write);
    this.changes = next.catch(() => undefined);
    return next;
  }

  private requireOpen(): void {
    if (this.isClosed) throw new Error(`${this.label} session is closed.`);
  }

  private async releaseMcp(): Promise<void> {
    this.mcpRelease ??= (async () => {
      try {
        await this.mcpStart;
      } finally {
        await Promise.all((this.input.inAppMcpServers ?? []).map((server) => server.close()));
      }
    })();
    await this.mcpRelease;
  }
}
