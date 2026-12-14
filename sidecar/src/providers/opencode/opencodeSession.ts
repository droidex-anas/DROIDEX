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
import type {
  ProviderModelSettings,
  ProviderOpenInput,
  ProviderResumeInput,
  CanSend,
  ProviderSession,
} from '../session.js';
import { MessageQueue } from '../claude/claudeMessages.js';
import { OpenCodeClient, openCodeAuthRequiredError } from './opencodeClient.js';
import { OpenCodeEvents } from './opencodeEvents.js';
import { startOpenCodeMcp } from './opencodeMcp.js';
import { OpenCodeCatalog } from './opencodeCatalog.js';
import { openCodeElicitation, openCodePermission } from './opencodePermissions.js';
import { isOpenCodeHarnessProcess } from './opencodeHarnessProcesses.js';
import { consumeOpenCodeForkSeed, readOpenCodeForkSeed } from './opencodeForkSeed.js';
import { selectValues } from './opencodeModels.js';
import { openCodePromptContent, type OpenCodePromptContext } from './opencodePrompt.js';
import { sessionGuidance } from '../../sessionGuidance.js';
import { OPENCODE_KIND } from './opencodeKind.js';

type SessionInput = ProviderOpenInput | ProviderResumeInput;

export class OpenCodeSession implements ProviderSession {
  readonly provider = OPENCODE_KIND;
  private readonly client: OpenCodeClient;
  private sessionId?: string;
  private pendingSeed?: string;
  private pendingGuidance?: string;
  private readonly projectGuidance?: string;
  private mapper?: OpenCodeEvents;
  private readonly backgroundListeners = new Set<(event: NormalizedEvent) => void>();
  private capabilities?: InitializeResponse['agentCapabilities'];
  private queue?: MessageQueue<NormalizedEvent>;
  private runningTurn = false;
  private permissionAbort = new AbortController();
  private closing = false;
  private closePromise?: Promise<void>;
  private mcpRelease?: Promise<void>;
  private mcpStart?: ReturnType<typeof startOpenCodeMcp>;
  private ownedServerAliases: ReadonlyMap<string, string> = new Map();
  private currentAutonomy: Autonomy;
  private interactionMode: SessionInteractionMode;
  private selectedReasoningEffort?: string;
  private acknowledgeSeedInFlight?: () => void;
  private changes: Promise<void> = Promise.resolve();
  readonly closed: Promise<Error | undefined>;
  configOptions: SessionConfigOption[] = [];
  private readonly catalog = new OpenCodeCatalog();

  constructor(
    executable: string,
    private readonly input: SessionInput,
    version?: string,
  ) {
    // Design guidance reaches OpenCode through the Canvas server's MCP instructions,
    // and a Project role's guide tops every wake message instead.
    this.projectGuidance = sessionGuidance(undefined, undefined, input.projectRole);
    const libraryAppend = input.systemPromptAppend?.trim();
    this.pendingGuidance = this.projectGuidance
      ? undefined
      : input.sessionPurpose === 'design'
        ? libraryAppend
        : sessionGuidance(
            input.sessionPurpose,
            input.appDesignSystem,
            undefined,
            input.systemPromptAppend,
          );
    this.currentAutonomy = input.autonomy ?? 'low';
    this.interactionMode = input.interactionMode ?? 'auto';
    this.client = new OpenCodeClient(
      executable,
      input.cwd ?? homedir(),
      {
        update: (notification) => {
          this.update(notification);
        },
        permission: (request) => {
          if (this.isClosed || request.sessionId !== this.sessionId)
            return Promise.resolve({ outcome: { outcome: 'cancelled' } });
          return openCodePermission(
            input.appSessionId ?? this.providerSessionId,
            request,
            input.interactions,
            this.permissionAbort.signal,
            {
              autonomy: this.currentAutonomy,
              interactionMode: this.interactionMode,
              ownedServerAliases: this.ownedServerAliases,
            },
          );
        },
        elicitation: (request, signal) => {
          if (this.isClosed) return Promise.resolve({ action: 'cancel' });
          return openCodeElicitation(request, input.interactions, signal);
        },
      },
      version,
      input.projectRole === 'lead'
        ? 'projectLead'
        : input.projectRole === 'rescue'
          ? 'projectRescue'
          : 'session',
      input.extraEnv,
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
    if (!this.sessionId) throw new Error('OpenCode session has not opened.');
    return this.sessionId;
  }

  get autonomy(): Autonomy {
    return this.currentAutonomy;
  }

  get process() {
    return this.client.process;
  }

  isHarnessProcess(command: string): 'self' | false {
    return isOpenCodeHarnessProcess(command);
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
      const initialized = await this.client.initialize(abort);
      this.requireOpen();
      this.capabilities = initialized.agentCapabilities;
      this.mcpStart = startOpenCodeMcp(
        this.input.mcpServers ?? [],
        this.input.inAppMcpServers ?? [],
        this.capabilities?.mcpCapabilities,
        this.input.ownedMcpServerNames ?? [],
      );
      const startedMcp = await this.mcpStart;
      this.ownedServerAliases = startedMcp.ownedServerAliases;
      const mcpServers = startedMcp.servers;
      this.requireOpen();
      const cwd = this.input.cwd ?? homedir();
      if (resumeId) {
        if (!this.capabilities?.sessionCapabilities?.resume && !this.capabilities?.loadSession)
          throw new Error('OpenCode cannot resume saved conversations.');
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
        if (resumed.configOptions) this.configOptions = resumed.configOptions;
      } else {
        const created = await this.client.connection.agent.request('session/new', {
          cwd,
          mcpServers,
        });
        this.requireOpen();
        this.sessionId = created.sessionId;
        if (created.configOptions) this.configOptions = created.configOptions;
      }
      this.mapper = new OpenCodeEvents(
        this.input.appSessionId ?? this.providerSessionId,
        this.providerSessionId,
      );
      const pendingSeed = await readOpenCodeForkSeed(this.providerSessionId);
      this.requireOpen();
      this.pendingSeed = pendingSeed;
      await this.setInteractionMode(this.interactionMode);
      this.requireOpen();
      await this.setModel({
        modelId: this.input.modelId,
        reasoningEffort: this.input.reasoningEffort,
      });
      this.requireOpen();
    } catch (error) {
      const failure = openCodeAuthRequiredError(error) ?? (await this.client.diagnostic(error));
      await this.close();
      throw failure;
    } finally {
      abort.removeEventListener('abort', stop);
    }
  }

  async *stream(
    prompt: string,
    mentions?: ProviderMention[],
    _autoFix?: boolean,
    canSend?: CanSend,
  ): AsyncGenerator<NormalizedEvent, void, undefined> {
    if (this.isClosed) {
      if (canSend && !canSend()) return;
      this.requireOpen();
    }
    if (this.runningTurn) throw new Error('This OpenCode session is already running a turn.');
    this.runningTurn = true;
    const queue = new MessageQueue<NormalizedEvent>();
    this.permissionAbort = new AbortController();
    const signal = this.permissionAbort.signal;
    const run = async () => {
      try {
        await this.changes;
        if (canSend && !canSend(signal)) {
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
        // OpenCode 1.18.30 command execution cannot carry embedded context as
        // anything except corrupted command arguments. Run first-turn slash
        // commands natively and keep the seed for the first non-command prompt.
        const slashCommand = prompt.trimStart().startsWith('/');
        const seed = slashCommand ? undefined : this.pendingSeed;
        const guidance = slashCommand ? undefined : (this.projectGuidance ?? this.pendingGuidance);
        const context: OpenCodePromptContext = {};
        if (seed !== undefined) context.fork = { sessionId: this.providerSessionId, seed };
        if (guidance !== undefined) context.guidance = guidance;
        const content = openCodePromptContent(
          prompt,
          mentions,
          context,
          this.capabilities?.promptCapabilities,
        );
        this.queue = queue;
        this.mapper?.startTurn();
        const promptResponse = this.client.connection.agent.request('session/prompt', {
          sessionId: this.providerSessionId,
          prompt: content,
        });
        const acknowledgeSeed =
          seed !== undefined
            ? () => {
                if (this.pendingSeed === undefined) return;
                consumeOpenCodeForkSeed(this.providerSessionId);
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
        if (response.stopReason === 'refusal') throw new Error('OpenCode refused this request.');
        if (response.stopReason === 'cancelled')
          for (const event of this.mapper?.interrupt() ?? []) queue.push(event);
        queue.push({ done: true });
        queue.close();
      } catch (error) {
        if (!this.queue && canSend && !canSend(signal)) queue.close();
        else queue.close(await this.client.diagnostic(error));
      }
    };
    const turn = { settled: false };
    const running = run().finally(() => {
      turn.settled = true;
    });
    try {
      yield* queue;
    } finally {
      if (this.queue && !turn.settled && !this.isClosed) {
        await this.interrupt();
        await running;
      }
      this.permissionAbort.abort();
      this.queue = undefined;
      this.runningTurn = false;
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
      const selected = mode === 'spec' ? 'plan' : 'build';
      let option = this.configOptions.find((value) => value.id === 'mode');
      if (!option) {
        this.interactionMode = mode;
        return;
      }
      if (!selectValues(option).includes(selected))
        throw new Error(`OpenCode ${selected} mode is unavailable for this session.`);
      if (option.currentValue !== selected) {
        await this.configure('mode', selected);
        option = this.configOptions.find((value) => value.id === 'mode');
      }
      if (option?.currentValue !== selected)
        throw new Error(`OpenCode could not activate ${selected} mode.`);
      this.interactionMode = mode;
    });
  }

  setModel(settings: ProviderModelSettings): Promise<void> {
    if (!settings.modelId && settings.reasoningEffort === undefined) return Promise.resolve();
    return this.change(async () => {
      const currentModel = this.configOptions.find((option) => option.id === 'model')?.currentValue;
      const currentEffort = this.configOptions.find(
        (option) => option.id === 'effort',
      )?.currentValue;
      const previousModel = typeof currentModel === 'string' ? currentModel : undefined;
      const previousEffort = typeof currentEffort === 'string' ? currentEffort : undefined;
      let modelChanged = false;
      try {
        // OpenCode adds the effort selector only after a reasoning model is selected.
        if (settings.modelId) {
          await this.configure('model', settings.modelId);
          modelChanged = true;
        }
        if (settings.reasoningEffort) {
          await this.configure('effort', settings.reasoningEffort);
          this.selectedReasoningEffort = settings.reasoningEffort;
          return;
        }
        if (settings.reasoningEffort === null) {
          this.selectedReasoningEffort = undefined;
          return;
        }
        const effort = this.selectedReasoningEffort;
        if (!settings.modelId || !effort) return;
        const option = this.configOptions.find((value) => value.id === 'effort');
        if (selectValues(option).includes(effort)) await this.configure('effort', effort);
      } catch (error) {
        if (modelChanged && previousModel && previousModel !== settings.modelId) {
          try {
            await this.configure('model', previousModel);
            const effort = this.configOptions.find((option) => option.id === 'effort');
            if (previousEffort && selectValues(effort).includes(previousEffort))
              await this.configure('effort', previousEffort);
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
    if (!this.isClosed && this.runningTurn)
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
          !this.client.connection.signal.aborted &&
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
    if (update.sessionUpdate === 'config_option_update') this.configOptions = update.configOptions;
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
    // OpenCode can name a chat after the turn that prompted it has settled.
    if (update.sessionUpdate === 'session_info_update')
      for (const event of this.mapper.map(notification)) this.emitBackground(event);
  }

  private emitBackground(event: NormalizedEvent): void {
    if (this.isClosed || !this.input.interactions.isActive()) return;
    for (const listener of this.backgroundListeners) listener(event);
  }

  private async configure(configId: string, value: string): Promise<void> {
    this.requireOpen();
    const response = await this.client.connection.agent.request('session/set_config_option', {
      sessionId: this.providerSessionId,
      configId,
      value,
    });
    this.requireOpen();
    this.configOptions = response.configOptions;
  }

  private change(write: () => Promise<void>): Promise<void> {
    const next = this.changes.then(write);
    this.changes = next.catch(() => undefined);
    return next;
  }

  private requireOpen(): void {
    if (this.isClosed) throw new Error('OpenCode session is closed.');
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
