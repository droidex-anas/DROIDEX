import { randomUUID } from 'node:crypto';
import {
  AgentTurnCompletionReason,
  convertNotificationToStreamMessage,
  DroidErrorType,
  DroidInteractionMode,
  DroidMessageType,
  QueuePlacement,
  REWIND_TIMEOUT,
  StreamStateTracker,
  type DaemonSessionController,
  type DroidSession,
  type DroidStreamEvent,
  type GetContextStatsResult,
  type InitializeResult,
  type ListMcpServersResult,
  type ListSkillsResult,
  type LoadResult,
  type MessageOptions,
  type MissionFeature,
  type TokenUsage,
  type ToolInfo,
  type UpdateSessionSettingsOptions,
  type UpdateSessionSettingsResult,
} from '@factory/droid-sdk/node';
import { completeTurnFromParsed, discardedRequestIds, parseTurnCompleted } from './DroidTurn.js';
import { escapeVisualize } from './droidVisuals.js';
import { extractNotification } from './normalize.js';

interface BackgroundProcessSnapshotItem {
  id: string;
  pid: number;
  command: string;
  startedAtMs: number;
  toolUseId?: string | undefined;
  outputFile?: string | undefined;
}

export interface BackgroundProcessesSnapshot {
  capturedAtMs: number;
  processes: BackgroundProcessSnapshotItem[];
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
  backgroundProcesses?: BackgroundProcessesSnapshot | undefined;
}

type CompactSessionResult = Awaited<ReturnType<DaemonSessionController['compactSession']>>;
type ForkSessionResult = Awaited<ReturnType<DaemonSessionController['forkSession']>>;
type RenameSessionResult = Awaited<ReturnType<DaemonSessionController['renameSession']>>;
type ExecuteRewindResult = Awaited<ReturnType<DaemonSessionController['executeRewind']>>;
type ListMcpToolsResult = Awaited<ReturnType<DaemonSessionController['listMcpTools']>>;
type ListCommandsResult = Awaited<ReturnType<DaemonSessionController['listCommands']>>;
type AddMcpServerResult = Awaited<ReturnType<DaemonSessionController['addMcpServer']>>;
type RemoveMcpServerResult = Awaited<ReturnType<DaemonSessionController['removeMcpServer']>>;
type ToggleMcpServerResult = Awaited<ReturnType<DaemonSessionController['toggleMcpServer']>>;
type AuthenticateMcpServerResult = Awaited<
  ReturnType<DaemonSessionController['authenticateMcpServer']>
>;

export type UpdateSessionSettingsParams = Parameters<
  DaemonSessionController['updateSessionSettings']
>[1];

export type RuntimeSessionInit = SessionInitResult &
  (InitializeResult | LoadResult) & {
    settings: DroidSession['settings'];
    availableModels?: readonly Record<string, unknown>[];
    worktree?: { path?: string } | undefined;
  };

// DROIDEX owns reopening a replacement session, so mutation methods call the
// shared DaemonSessionController directly rather than DroidSession's handle.
export interface FactorySession {
  readonly sessionId: string;
  readonly initResult: RuntimeSessionInit;
  stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined>;
  interrupt(): Promise<void>;
  killBackgroundProcess?(processId: string): Promise<{ killed: boolean }>;
  close(): Promise<void>;
  updateSettings(params: UpdateSessionSettingsParams): Promise<UpdateSessionSettingsResult>;
  enterSpecMode(
    params?: Pick<UpdateSessionSettingsOptions, 'specModeModelId' | 'specModeReasoningEffort'>,
  ): Promise<UpdateSessionSettingsResult>;
  compactSession(params?: {
    customInstructions?: string;
    mode?: 'handoff';
  }): Promise<CompactSessionResult | undefined>;
  onNotification(
    callback: (notification: Record<string, unknown>) => void,
    filter?: { type?: string },
  ): () => void;
  getContextStats(): Promise<GetContextStatsResult>;
  forkSession(
    params?: Parameters<DaemonSessionController['forkSession']>[1],
  ): Promise<ForkSessionResult>;
  renameSession(params: { title: string }): Promise<RenameSessionResult>;
  executeRewind(
    params: Parameters<DaemonSessionController['executeRewind']>[1],
  ): Promise<ExecuteRewindResult>;
  listSkills(
    params?: Parameters<DaemonSessionController['listSkills']>[1],
  ): Promise<ListSkillsResult>;
  listCommands(): Promise<ListCommandsResult>;
  listMcpServers(): Promise<ListMcpServersResult>;
  listMcpTools(): Promise<ListMcpToolsResult>;
  listTools(): Promise<ToolInfo[]>;
  addMcpServer(
    params: Omit<Parameters<DaemonSessionController['addMcpServer']>[0], 'sessionId'>,
  ): Promise<AddMcpServerResult>;
  removeMcpServer(
    params: Omit<Parameters<DaemonSessionController['removeMcpServer']>[0], 'sessionId'>,
  ): Promise<RemoveMcpServerResult>;
  toggleMcpServer(
    params: Omit<Parameters<DaemonSessionController['toggleMcpServer']>[0], 'sessionId'>,
  ): Promise<ToggleMcpServerResult>;
  authenticateMcpServer(
    params: Omit<Parameters<DaemonSessionController['authenticateMcpServer']>[0], 'sessionId'>,
  ): Promise<unknown>;
}

export interface SessionTermination {
  readonly message: string;
  readonly cleanExit: boolean;
}

export function sessionTermination(raw: Record<string, unknown>): SessionTermination | undefined {
  switch (raw.type) {
    case 'session_process_exited':
      return {
        message:
          typeof raw.message === 'string' && raw.message.trim()
            ? raw.message.trim()
            : 'Droid session process exited',
        cleanExit: false,
      };
    case 'session_inactivity':
      return {
        message:
          typeof raw.message === 'string' && raw.message.trim()
            ? raw.message.trim()
            : 'Droid session timed out due to inactivity',
        cleanExit: true,
      };
    case 'session_closed':
      return {
        message:
          typeof raw.message === 'string' && raw.message.trim()
            ? raw.message.trim()
            : 'Droid session closed',
        cleanExit: false,
      };
    default:
      return undefined;
  }
}

export function extractBackgroundProcessesSnapshot(
  raw: Record<string, unknown>,
): BackgroundProcessesSnapshot | undefined {
  const note = extractNotification(raw);
  if (
    !note ||
    typeof note !== 'object' ||
    !('type' in note) ||
    note.type !== 'background_processes_changed'
  ) {
    return undefined;
  }
  const candidate = note as { capturedAtMs?: unknown; processes?: unknown };
  if (typeof candidate.capturedAtMs !== 'number' || !Array.isArray(candidate.processes)) {
    return undefined;
  }
  return {
    capturedAtMs: candidate.capturedAtMs,
    processes: candidate.processes as BackgroundProcessSnapshotItem[],
  };
}

export function fresherBackgroundProcesses(
  current: BackgroundProcessesSnapshot | undefined,
  candidate: BackgroundProcessesSnapshot | undefined,
): BackgroundProcessesSnapshot | undefined {
  if (!candidate) return current;
  if (!current) return candidate;
  return candidate.capturedAtMs >= current.capturedAtMs ? candidate : current;
}

interface NotificationSubscription {
  callback: (notification: Record<string, unknown>) => void;
  type?: string;
}

export type ResendSignedIn = (
  error: unknown,
  send: () => Promise<unknown>,
  isCurrent: () => boolean,
) => Promise<void>;

export class RuntimeDroidSession implements FactorySession {
  private readonly subscriptions = new Set<NotificationSubscription>();
  private readonly activeStreams = new Set<(error?: Error) => void>();
  private latestInitResult: RuntimeSessionInit;
  private exitError: Error | undefined;
  private detached = false;
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(
    private readonly controller: DaemonSessionController,
    readonly sessionId: string,
    initResult: RuntimeSessionInit,
    private readonly onClose?: () => Promise<void>,
    private readonly onAfterClose?: () => void,
    private readonly resendSignedIn?: ResendSignedIn,
  ) {
    this.latestInitResult = initResult;
  }

  get initResult(): RuntimeSessionInit {
    return this.latestInitResult;
  }

  markExited(error: Error): void {
    if (this.exitError) return;
    this.exitError = error;
    this.detached = true;
    for (const endStream of [...this.activeStreams]) endStream(error);
    this.activeStreams.clear();
    this.subscriptions.clear();
  }

  deliverNotification(notification: Record<string, unknown>): void {
    const snapshot = extractBackgroundProcessesSnapshot(notification);
    if (snapshot) {
      const next = fresherBackgroundProcesses(this.latestInitResult.backgroundProcesses, snapshot);
      if (next && next !== this.latestInitResult.backgroundProcesses) {
        this.latestInitResult = { ...this.latestInitResult, backgroundProcesses: next };
      }
    }
    const type = typeof notification.type === 'string' ? notification.type : undefined;
    for (const sub of [...this.subscriptions]) {
      if (sub.type && sub.type !== type) continue;
      sub.callback(notification);
    }
  }

  async *stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined> {
    if (this.exitError) throw this.exitError;
    if (this.detached || this.closed) throw new Error('Droid session is closed.');
    const signal = options.abortSignal;
    if (signal?.aborted) throw abortReason(signal);

    const turnId = options.turnId ?? randomUUID();
    const tracker = new StreamStateTracker({
      sessionId: this.sessionId,
      startedAt: Date.now(),
      hasOutputFormat: Boolean(options.outputFormat),
    });

    const queue: DroidStreamEvent[] = [];
    const state: {
      done: boolean;
      hasError: boolean;
      error: unknown;
      wake?: () => void;
    } = { done: false, hasError: false, error: undefined };

    const signalWake = () => {
      const resolve = state.wake;
      state.wake = undefined;
      resolve?.();
    };

    const fail = (error: unknown) => {
      if (state.done) return;
      state.error = error;
      state.hasError = true;
      state.done = true;
      signalWake();
    };

    const endStream = (error?: Error) => {
      if (error) {
        fail(error);
        return;
      }
      if (state.done) return;
      state.done = true;
      signalWake();
    };
    this.activeStreams.add(endStream);

    let otherTurnCompletion:
      | { reason: AgentTurnCompletionReason; tokenUsage?: TokenUsage }
      | undefined;
    const finishWithResult = (result: DroidStreamEvent) => {
      queue.push(result);
      state.done = true;
      signalWake();
    };
    const withdrawPrompt = (refusal?: string) => {
      const freshTracker = new StreamStateTracker({
        sessionId: this.sessionId,
        startedAt: Date.now(),
      });
      if (refusal !== undefined) {
        const errorEvent: DroidStreamEvent = {
          type: DroidMessageType.Error,
          message: refusal,
          errorType: DroidErrorType.ERROR,
          timestamp: new Date().toISOString(),
          turnId,
        };
        freshTracker.processMessage(errorEvent);
        queue.push(errorEvent);
      }
      finishWithResult(
        freshTracker.completeTurn({
          reason:
            refusal === undefined
              ? AgentTurnCompletionReason.Cancelled
              : AgentTurnCompletionReason.PromptRejected,
          turnCount: 0,
        }),
      );
    };

    const unsubscribe = this.onNotification((raw) => {
      if (state.done) return;
      const termination = sessionTermination(raw);
      if (termination !== undefined) {
        fail(new Error(termination.message));
        return;
      }
      const completed = parseTurnCompleted(raw);
      if (completed) {
        if (completed.turnId === undefined || completed.turnId === turnId) {
          finishWithResult(completeTurnFromParsed(tracker, completed));
        } else if (!completed.unstarted) {
          otherTurnCompletion = {
            reason: completed.reason,
            ...(completed.tokenUsage === undefined ? {} : { tokenUsage: completed.tokenUsage }),
          };
        }
        return;
      }
      if (raw.type === 'queued_message_handed_back' && raw.requestId === turnId) {
        withdrawPrompt(typeof raw.message === 'string' && raw.message ? raw.message : undefined);
        return;
      }
      if (raw.type === 'queued_messages_discarded') {
        const ids = discardedRequestIds(raw);
        if (ids?.includes(turnId)) {
          withdrawPrompt();
          return;
        }
      }
      if (
        raw.type === 'user_message_settled' &&
        (raw.turnId === turnId || raw.requestId === turnId)
      ) {
        const takenIn = raw.cause === undefined || raw.cause === 'taken_in';
        if (takenIn && !options.outputFormat && otherTurnCompletion) {
          finishWithResult(tracker.completeTurn(otherTurnCompletion));
        } else {
          withdrawPrompt();
        }
        return;
      }
      if (enqueueConvertedEvents(tracker, raw, queue)) state.done = true;
      if (queue.length > 0 || state.done) signalWake();
    });

    const onAbort = () => {
      fail(abortReason(signal));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    type AddUserMessageInput = Parameters<DaemonSessionController['addUserMessage']>[1];
    const messageParams: AddUserMessageInput = {
      text: escapeVisualize(prompt),
      messageId: turnId,
      queuePlacement: QueuePlacement.EndOfTurn,
      ...(options.images?.length ? { images: options.images } : {}),
      ...(options.files?.length
        ? { files: options.files as NonNullable<AddUserMessageInput['files']> }
        : {}),
      ...(options.outputFormat ? { outputFormat: options.outputFormat } : {}),
    };

    const send = () => this.controller.addUserMessage(this.sessionId, messageParams, turnId);
    void send()
      .catch((error: unknown) => {
        if (!this.resendSignedIn) throw error;
        return this.resendSignedIn(error, send, () => !state.done);
      })
      .catch(fail);

    try {
      for (;;) {
        while (queue.length > 0) {
          const next = queue.shift();
          if (next) yield next;
        }
        if (state.hasError) throw state.error;
        if (state.done) return;
        await new Promise<void>((resolve) => {
          state.wake = resolve;
        });
      }
    } finally {
      state.done = true;
      this.activeStreams.delete(endStream);
      unsubscribe();
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async interrupt(): Promise<void> {
    await this.controller.interruptSession(this.sessionId);
  }

  killBackgroundProcess(processId: string): Promise<{ killed: boolean }> {
    if (this.exitError || this.closed) {
      return Promise.resolve({ killed: false });
    }
    return this.controller.killBackgroundProcess(this.sessionId, processId);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.closing) return this.closing;
    if (!this.detached) {
      this.detached = true;
      for (const endStream of [...this.activeStreams]) endStream();
      this.activeStreams.clear();
      this.subscriptions.clear();
    }
    const closing = (async () => {
      if (this.onClose) await this.onClose();
      else await this.controller.closeSession(this.sessionId);
      this.closed = true;
    })();
    const tracked = closing.finally(() => {
      if (this.closing === tracked) this.closing = undefined;
      this.onAfterClose?.();
    });
    this.closing = tracked;
    return tracked;
  }

  updateSettings(params: UpdateSessionSettingsParams): Promise<UpdateSessionSettingsResult> {
    return this.controller.updateSessionSettings(this.sessionId, params);
  }

  enterSpecMode(
    params: Pick<UpdateSessionSettingsOptions, 'specModeModelId' | 'specModeReasoningEffort'> = {},
  ): Promise<UpdateSessionSettingsResult> {
    return this.updateSettings({
      interactionMode: DroidInteractionMode.Spec,
      ...(params.specModeModelId !== undefined ? { specModeModelId: params.specModeModelId } : {}),
      ...(params.specModeReasoningEffort !== undefined
        ? { specModeReasoningEffort: params.specModeReasoningEffort }
        : {}),
    });
  }

  onNotification(
    callback: (notification: Record<string, unknown>) => void,
    filter?: { type?: string },
  ): () => void {
    const subscription: NotificationSubscription = {
      callback,
      ...(filter?.type ? { type: filter.type } : {}),
    };
    this.subscriptions.add(subscription);
    return () => {
      this.subscriptions.delete(subscription);
    };
  }

  getContextStats(): Promise<GetContextStatsResult> {
    return this.controller.getContextStats(this.sessionId);
  }

  compactSession(params?: {
    customInstructions?: string;
    mode?: 'handoff';
  }): Promise<CompactSessionResult | undefined> {
    return this.controller.compactSession(this.sessionId, params?.customInstructions, params?.mode);
  }

  forkSession(
    params?: Parameters<DaemonSessionController['forkSession']>[1],
  ): Promise<ForkSessionResult> {
    return this.controller.forkSession(this.sessionId, params);
  }

  renameSession(params: { title: string }): Promise<RenameSessionResult> {
    return this.controller.renameSession(this.sessionId, params.title);
  }

  executeRewind(
    params: Parameters<DaemonSessionController['executeRewind']>[1],
  ): Promise<ExecuteRewindResult> {
    return this.controller.executeRewind(this.sessionId, params, { timeout: REWIND_TIMEOUT });
  }

  listSkills(
    params?: Parameters<DaemonSessionController['listSkills']>[1],
  ): Promise<ListSkillsResult> {
    return this.controller.listSkills(this.sessionId, params);
  }

  listCommands(): Promise<ListCommandsResult> {
    return this.controller.listCommands(this.sessionId);
  }

  listMcpServers(): Promise<ListMcpServersResult> {
    return this.controller.listMcpServers(this.sessionId);
  }

  listMcpTools(): Promise<ListMcpToolsResult> {
    return this.controller.listMcpTools(this.sessionId);
  }

  // Mirrors the SDK session's own listing, which names each tool by the id
  // its settings accept.
  async listTools(): Promise<ToolInfo[]> {
    const { tools } = await this.controller.listTools(this.sessionId);
    return tools.map(({ llmId, currentlyAllowed, ...tool }) => ({
      ...tool,
      id: llmId,
      allowed: currentlyAllowed,
    }));
  }

  addMcpServer(
    params: Omit<Parameters<DaemonSessionController['addMcpServer']>[0], 'sessionId'>,
  ): Promise<AddMcpServerResult> {
    return this.controller.addMcpServer({ ...params, sessionId: this.sessionId });
  }

  removeMcpServer(
    params: Omit<Parameters<DaemonSessionController['removeMcpServer']>[0], 'sessionId'>,
  ): Promise<RemoveMcpServerResult> {
    return this.controller.removeMcpServer({ ...params, sessionId: this.sessionId });
  }

  toggleMcpServer(
    params: Omit<Parameters<DaemonSessionController['toggleMcpServer']>[0], 'sessionId'>,
  ): Promise<ToggleMcpServerResult> {
    return this.controller.toggleMcpServer({ ...params, sessionId: this.sessionId });
  }

  authenticateMcpServer(
    params: Omit<Parameters<DaemonSessionController['authenticateMcpServer']>[0], 'sessionId'>,
  ): Promise<AuthenticateMcpServerResult> {
    return this.controller.authenticateMcpServer({ ...params, sessionId: this.sessionId });
  }
}

function enqueueConvertedEvents(
  tracker: StreamStateTracker,
  raw: Record<string, unknown>,
  queue: DroidStreamEvent[],
): boolean {
  const converted = convertNotificationToStreamMessage(raw);
  if (!converted) return false;
  let sawResult = false;
  for (const event of Array.isArray(converted) ? converted : [converted]) {
    const { message, additional } = tracker.processMessage(event);
    const candidates = message ? [message, ...additional] : additional;
    for (const candidate of candidates) {
      if (!isPublicStreamEvent(candidate)) continue;
      queue.push(candidate);
      if (candidate.type === 'result') sawResult = true;
    }
  }
  return sawResult;
}

function isPublicStreamEvent(message: { type: string }): message is DroidStreamEvent {
  return (
    message.type !== 'create_message' &&
    message.type !== 'structured_output' &&
    message.type !== 'tool_use'
  );
}

function abortReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === 'string' && reason ? reason : 'Stream aborted');
}
