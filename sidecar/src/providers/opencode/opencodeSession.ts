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
  ProviderSession,
  SteerOutcome,
} from '../session.js';
import { MessageQueue } from '../claude/claudeMessages.js';
import { OpenCodeClient } from './opencodeClient.js';
import { OpenCodeEvents } from './opencodeEvents.js';
import { startOpenCodeMcp } from './opencodeMcp.js';
import { OpenCodeCatalog } from './opencodeCatalog.js';
import { openCodeElicitation, openCodePermission } from './opencodePermissions.js';
import { selectValues } from './opencodeModels.js';
import { openCodePromptContent } from './opencodePrompt.js';
import { OPENCODE_KIND } from './opencodeKind.js';

type SessionInput = ProviderOpenInput | ProviderResumeInput;

type SteeringResponse = 'injected' | { outcome?: 'injected' | 'promptRequired'; reason?: string };

export class OpenCodeSession implements ProviderSession {
  readonly provider = OPENCODE_KIND;
  private readonly client: OpenCodeClient;
  private sessionId?: string;
  private mapper?: OpenCodeEvents;
  private capabilities?: InitializeResponse['agentCapabilities'];
  private queue?: MessageQueue<NormalizedEvent>;
  private permissionAbort = new AbortController();
  private closing = false;
  private closePromise?: Promise<void>;
  private mcpRelease?: Promise<void>;
  private mcpStart?: ReturnType<typeof startOpenCodeMcp>;
  private currentAutonomy: Autonomy;
  private interactionMode: SessionInteractionMode;
  private selectedReasoningEffort?: string;
  private changes: Promise<void> = Promise.resolve();
  readonly closed: Promise<Error | undefined>;
  configOptions: SessionConfigOption[] = [];
  private readonly catalog = new OpenCodeCatalog();

  constructor(
    executable: string,
    private readonly input: SessionInput,
  ) {
    this.currentAutonomy = input.autonomy ?? 'low';
    this.interactionMode = input.interactionMode ?? 'auto';
    this.client = new OpenCodeClient(executable, input.cwd ?? homedir(), {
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
        );
      },
      elicitation: (request) => {
        if (this.isClosed) return Promise.resolve({ action: 'cancel' });
        return openCodeElicitation(request, input.interactions);
      },
    });
    this.closed = this.client.closed.then(async (error) => {
      this.permissionAbort.abort();
      input.interactions.cancelPending();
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
      const initialized = await this.client.initialize();
      this.requireOpen();
      this.capabilities = initialized.agentCapabilities;
      await this.client.authenticate(initialized.authMethods, abort);
      this.requireOpen();
      this.mcpStart = startOpenCodeMcp(
        this.input.mcpServers ?? [],
        this.input.inAppMcpServers ?? [],
      );
      const mcpServers = await this.mcpStart;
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
      await this.setInteractionMode(this.interactionMode);
      this.requireOpen();
      await this.setModel({
        modelId: this.input.modelId,
        reasoningEffort: this.input.reasoningEffort,
      });
      this.requireOpen();
    } catch (error) {
      const failure = await this.client.diagnostic(error);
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
    if (this.queue) throw new Error('This OpenCode session is already running a turn.');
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
        this.mapper?.startTurn();
        const response = await this.client.connection.agent.request('session/prompt', {
          sessionId: this.providerSessionId,
          prompt: openCodePromptContent(prompt, mentions),
        });
        for (const event of this.mapper?.usage(response.usage) ?? []) queue.push(event);
        if (response.stopReason === 'refusal') throw new Error('OpenCode refused this request.');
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

  async steer(text: string, mentions: ProviderMention[] | undefined): Promise<SteerOutcome> {
    if (this.isClosed || !steeringSupported(this.capabilities)) return false;
    try {
      const response = await this.client.connection.agent.request<SteeringResponse>(
        '_session/steering',
        {
          sessionId: this.providerSessionId,
          prompt: openCodePromptContent(text, mentions),
        },
      );
      if (response === 'injected') return true;
      return response.outcome === 'injected';
    } catch {
      return false;
    }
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
      const modes = selectValues(this.configOptions.find((option) => option.id === 'mode'));
      const selected = mode === 'spec' ? 'plan' : 'build';
      if (modes.includes(selected)) await this.configure('mode', selected);
      this.interactionMode = mode;
    });
  }

  setModel(settings: ProviderModelSettings): Promise<void> {
    if (settings.modelId === undefined && settings.reasoningEffort === undefined)
      return Promise.resolve();
    return this.change(async () => {
      if (settings.modelId) await this.configure('model', settings.modelId);
      else if (settings.modelId === null) {
        const fallback = this.configOptions.find((option) => option.id === 'model')?.currentValue;
        if (typeof fallback === 'string') await this.configure('model', fallback);
      }
      if (settings.reasoningEffort) {
        await this.configure('effort', settings.reasoningEffort);
        this.selectedReasoningEffort = settings.reasoningEffort;
        return;
      }
      if (settings.reasoningEffort === null) {
        await this.configure('effort', 'default');
        this.selectedReasoningEffort = undefined;
        return;
      }
      const effort = this.selectedReasoningEffort;
      if (!settings.modelId || !effort) return;
      const option = this.configOptions.find((value) => value.id === 'effort');
      if (selectValues(option).includes(effort)) await this.configure('effort', effort);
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
    if (notification.sessionId !== this.sessionId) return;
    const update = notification.update;
    if (update.sessionUpdate === 'config_option_update') this.configOptions = update.configOptions;
    if (update.sessionUpdate === 'available_commands_update') {
      this.catalog.update(update.availableCommands);
      return;
    }
    for (const event of this.mapper?.map(notification) ?? []) this.queue?.push(event);
  }

  private async configure(configId: string, value: string): Promise<void> {
    this.requireOpen();
    if (!selectValues(this.configOptions.find((option) => option.id === configId)).includes(value))
      return;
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
        await Promise.allSettled(
          (this.input.inAppMcpServers ?? []).map((server) => server.close()),
        );
      }
    })();
    await this.mcpRelease;
  }
}

function steeringSupported(
  capabilities: InitializeResponse['agentCapabilities'] | undefined,
): boolean {
  const steering = capabilities?._meta?.steering;
  return (
    typeof steering === 'object' &&
    steering !== null &&
    (steering as { supported?: unknown }).supported === true
  );
}
