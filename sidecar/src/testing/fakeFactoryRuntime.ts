import {
  type AutonomyLevel,
  ContextStatsAccuracy,
  FactoryDroidMessageRole,
  InitializeSessionResultSchema,
  MissionSnapshotSchema,
  ReasoningEffort as SdkReasoningEffort,
  type DroidResultMessage,
  type DroidStreamEvent,
  type MessageOptions,
  type MissionFeature,
  type UpdateSessionSettingsRequestParams,
} from '@factory/droid-sdk/node';

type NotificationCallback = (notification: Record<string, unknown>) => void;
interface NotificationFilter {
  type?: string;
}
interface NotificationListener {
  callback: NotificationCallback;
  filter?: NotificationFilter;
}

function dispatchNotification(
  note: Record<string, unknown>,
  listeners: ReadonlySet<NotificationListener>,
): void {
  for (const listener of listeners) {
    if (listener.filter?.type && listener.filter.type !== note.type) continue;
    listener.callback(note);
  }
}

import type { Autonomy, ReasoningEffort } from '@droidex/protocol';
import { mapAutonomy } from '../DroidRuntime.js';
import type {
  CreateRuntimeSessionOptions,
  FactoryRuntime,
  FactorySession,
  LoginModels,
  RuntimeHandlers,
  RuntimeStatus,
} from '../DroidRuntime.js';
import { DroidProviderSession } from '../providers/droid/DroidProviderSession.js';
import { storedDroidLogin } from './storedDroidLogin.js';

export interface RecordedCall {
  target: 'runtime' | 'provider' | 'history' | 'browser' | 'cleanup' | 'protocol';
  method: string;
  args: unknown[];
}

export interface StreamGate {
  resolve(): void;
}

export interface CloseGate extends StreamGate {
  readonly entered: Promise<void>;
}

export interface RejectableGate extends StreamGate {
  reject(error: unknown): void;
}

interface DeferredStream extends StreamGate {
  readonly promise: Promise<void>;
}

interface DeferredRejectable extends RejectableGate {
  readonly promise: Promise<void>;
}

export interface FakeFactorySessionInit {
  settings?: {
    modelId?: string;
    reasoningEffort?: ReasoningEffort;
    interactionMode?: 'auto' | 'spec' | 'agi';
    autonomyLevel?: Autonomy | AutonomyLevel;
  };
  mission?: {
    state?: string;
    features?: MissionFeature[];
  };
}

export function fakeFactorySessionWithAuto(
  sessionId: string,
  calls: RecordedCall[],
): FakeFactorySession {
  const session = new FakeFactorySession(sessionId, {}, calls);
  session.initResult = InitializeSessionResultSchema.parse({
    ...session.initResult,
    availableModels: [
      {
        id: 'auto',
        displayName: 'Auto',
        shortDisplayName: 'Auto',
        modelProvider: 'factory',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
      },
    ],
  });
  return session;
}

export class FakeFactorySession implements FactorySession {
  readonly prompts: string[] = [];
  readonly settings: Record<string, unknown>[] = [];
  contextStatsCalls = 0;
  nextCompactResult?: Awaited<ReturnType<FactorySession['compactSession']>>;
  nextCompactError?: Error;
  nextStreamError?: Error;
  nextEnterSpecModeError?: Error;
  nextUpdateSettingsError?: Error;
  nextCloseError?: Error;
  nextContextStats?: Awaited<ReturnType<FactorySession['getContextStats']>>;
  nextContextStatsError?: Error;
  nextMcpServers: Awaited<ReturnType<FactorySession['listMcpServers']>> = {
    servers: [],
    summary: { total: 0, connected: 0, connecting: 0, failed: 0, disabled: 0 },
  };
  nextMcpTools: Awaited<ReturnType<FactorySession['listMcpTools']>> = { tools: [] };
  nextTools: Awaited<ReturnType<FactorySession['listTools']>> = [];
  readonly notifications = new Set<NotificationListener>();
  initResult: FactorySession['initResult'];

  private readonly streamGates: DeferredStream[] = [];
  private readonly allStreamGates = new Set<DeferredStream>();
  private readonly streamEventQueue: DroidStreamEvent[][] = [];
  private readonly promptWaiters: { count: number; resolve(): void }[] = [];
  private readonly settingsWaiters: { count: number; resolve(): void }[] = [];
  private nextCompactGate?: DeferredStream;
  private nextContextStatsGate?: DeferredStream;
  private nextUpdateSettingsGate?: DeferredStream;
  private nextCloseGate?: DeferredStream & { markEntered: () => void };
  private nextInterruptGate?: DeferredRejectable;

  constructor(
    readonly sessionId: string,
    readonly handlers: RuntimeHandlers,
    private readonly calls: RecordedCall[],
    init: FakeFactorySessionInit = {},
  ) {
    this.initResult = buildInitResult(sessionId, init);
  }

  async *stream(
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined> {
    this.prompts.push(prompt);
    this.calls.push({
      target: 'provider',
      method: 'stream',
      args: [this.sessionId, prompt, options],
    });
    this.resolvePromptWaiters();
    await this.streamGates.shift()?.promise;
    const streamError = this.nextStreamError;
    delete this.nextStreamError;
    const events = this.streamEventQueue.shift() ?? promptTakenEvents(options.turnId, prompt);
    for (const event of events) yield event;
    if (streamError) throw streamError;
    if (!events.some((event) => event.type === 'result')) {
      yield successfulResultEvent(this.sessionId);
    }
  }

  queueStreamEvents(events: DroidStreamEvent[]): void {
    this.streamEventQueue.push(events);
  }

  setInitModel(modelId: string): void {
    this.initResult = InitializeSessionResultSchema.parse({
      ...this.initResult,
      sessionId: this.sessionId,
      settings: { ...this.initResult.settings, modelId },
    });
  }

  setInitAutonomy(autonomyLevel: Autonomy): void {
    this.initResult = InitializeSessionResultSchema.parse({
      ...this.initResult,
      sessionId: this.sessionId,
      settings: { ...this.initResult.settings, autonomyLevel },
    });
  }

  deferNextStream(): StreamGate {
    return this.defer(this.streamGates);
  }

  deferNextCompaction(): StreamGate {
    const gate = this.defer();
    this.nextCompactGate = gate;
    return gate;
  }

  deferNextContextStats(): StreamGate {
    const gate = this.defer();
    this.nextContextStatsGate = gate;
    return gate;
  }

  deferNextUpdateSettings(): StreamGate {
    const gate = this.defer();
    this.nextUpdateSettingsGate = gate;
    return gate;
  }

  deferNextClose(): CloseGate {
    const gate = this.defer();
    let markEntered = (): void => undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    this.nextCloseGate = Object.assign(gate, { markEntered });
    return {
      entered,
      resolve: () => {
        gate.resolve();
      },
    };
  }

  deferNextInterrupt(): RejectableGate {
    const gate = this.deferRejectable();
    this.nextInterruptGate = gate;
    return gate;
  }

  waitForPrompts(count: number): Promise<void> {
    if (this.prompts.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.promptWaiters.push({ count, resolve }));
  }

  waitForSettings(count: number): Promise<void> {
    if (this.settings.length >= count) return Promise.resolve();
    return new Promise((resolve) => this.settingsWaiters.push({ count, resolve }));
  }

  async compactSession(
    options: Parameters<FactorySession['compactSession']>[0] = {},
  ): Promise<Awaited<ReturnType<FactorySession['compactSession']>>> {
    this.calls.push({
      target: 'provider',
      method: 'compactSession',
      args: [this.sessionId, options],
    });
    const gate = this.nextCompactGate;
    delete this.nextCompactGate;
    await gate?.promise;
    const error = this.nextCompactError;
    delete this.nextCompactError;
    if (error) throw error;
    return this.nextCompactResult ?? { newSessionId: this.sessionId, removedCount: 0 };
  }

  async interrupt(): Promise<void> {
    this.calls.push({ target: 'provider', method: 'interrupt', args: [this.sessionId] });
    const gate = this.nextInterruptGate;
    delete this.nextInterruptGate;
    await gate?.promise;
  }

  enterSpecMode(
    ...args: Parameters<FactorySession['enterSpecMode']>
  ): Promise<Awaited<ReturnType<FactorySession['enterSpecMode']>>> {
    this.calls.push({
      target: 'provider',
      method: 'enterSpecMode',
      args: [this.sessionId, ...args],
    });
    const error = this.nextEnterSpecModeError;
    delete this.nextEnterSpecModeError;
    return error ? Promise.reject(error) : Promise.resolve({});
  }

  async updateSettings(
    settings: Partial<UpdateSessionSettingsRequestParams>,
  ): Promise<Awaited<ReturnType<FactorySession['updateSettings']>>> {
    this.settings.push({ ...settings });
    this.calls.push({
      target: 'provider',
      method: 'updateSettings',
      args: [this.sessionId, settings],
    });
    this.resolveWaiters(this.settingsWaiters, this.settings.length);
    const error = this.nextUpdateSettingsError;
    delete this.nextUpdateSettingsError;
    const gate = this.nextUpdateSettingsGate;
    delete this.nextUpdateSettingsGate;
    await gate?.promise;
    if (error) throw error;
    return {};
  }

  onNotification(listener: NotificationCallback, filter?: NotificationFilter): () => void {
    const subscription: NotificationListener = {
      callback: listener,
      ...(filter === undefined ? {} : { filter }),
    };
    this.notifications.add(subscription);
    this.calls.push({ target: 'provider', method: 'onNotification', args: [this.sessionId] });
    return () => {
      this.notifications.delete(subscription);
      this.calls.push({ target: 'cleanup', method: 'unsubscribe', args: [this.sessionId] });
    };
  }

  emitNotification(note: Record<string, unknown>): void {
    dispatchNotification(note, this.notifications);
  }

  captureNotification(note: Record<string, unknown>): () => void {
    const listeners = new Set(this.notifications);
    return () => {
      dispatchNotification(note, listeners);
    };
  }

  async getContextStats(): ReturnType<FactorySession['getContextStats']> {
    this.contextStatsCalls += 1;
    const gate = this.nextContextStatsGate;
    delete this.nextContextStatsGate;
    await gate?.promise;
    const error = this.nextContextStatsError;
    delete this.nextContextStatsError;
    if (error) throw error;
    return Promise.resolve(
      this.nextContextStats ?? {
        used: 0,
        remaining: 1_000,
        limit: 1_000,
        accuracy: ContextStatsAccuracy.Estimated,
        updatedAt: new Date(0).toISOString(),
      },
    );
  }

  async close(): Promise<void> {
    this.calls.push({ target: 'cleanup', method: 'session.close', args: [this.sessionId] });
    const gate = this.nextCloseGate;
    delete this.nextCloseGate;
    const error = this.nextCloseError;
    delete this.nextCloseError;
    gate?.markEntered();
    await gate?.promise;
    for (const g of this.allStreamGates) g.resolve();
    this.allStreamGates.clear();
    this.streamGates.length = 0;
    if (error) throw error;
  }

  readonly forkSession: FactorySession['forkSession'] = () =>
    unsupportedSessionMethod('forkSession');

  readonly renameSession: FactorySession['renameSession'] = () =>
    unsupportedSessionMethod('renameSession');

  readonly executeRewind: FactorySession['executeRewind'] = () =>
    unsupportedSessionMethod('executeRewind');

  readonly listSkills: FactorySession['listSkills'] = () => unsupportedSessionMethod('listSkills');

  readonly listCommands: FactorySession['listCommands'] = () =>
    unsupportedSessionMethod('listCommands');

  listMcpServers(): ReturnType<FactorySession['listMcpServers']> {
    this.calls.push({ target: 'provider', method: 'listMcpServers', args: [this.sessionId] });
    return Promise.resolve(this.nextMcpServers);
  }

  listMcpTools(): ReturnType<FactorySession['listMcpTools']> {
    this.calls.push({ target: 'provider', method: 'listMcpTools', args: [this.sessionId] });
    return Promise.resolve(this.nextMcpTools);
  }

  listTools(): ReturnType<FactorySession['listTools']> {
    return Promise.resolve(this.nextTools);
  }

  addMcpServer(
    params: Parameters<FactorySession['addMcpServer']>[0],
  ): ReturnType<FactorySession['addMcpServer']> {
    this.calls.push({ target: 'provider', method: 'addMcpServer', args: [this.sessionId, params] });
    return Promise.resolve({ success: true });
  }

  removeMcpServer(
    params: Parameters<FactorySession['removeMcpServer']>[0],
  ): ReturnType<FactorySession['removeMcpServer']> {
    this.calls.push({
      target: 'provider',
      method: 'removeMcpServer',
      args: [this.sessionId, params],
    });
    return Promise.resolve({ success: true });
  }

  toggleMcpServer(
    params: Parameters<FactorySession['toggleMcpServer']>[0],
  ): ReturnType<FactorySession['toggleMcpServer']> {
    this.calls.push({
      target: 'provider',
      method: 'toggleMcpServer',
      args: [this.sessionId, params],
    });
    return Promise.resolve({ success: true });
  }

  authenticateMcpServer(
    params: Parameters<FactorySession['authenticateMcpServer']>[0],
  ): ReturnType<FactorySession['authenticateMcpServer']> {
    this.calls.push({
      target: 'provider',
      method: 'authenticateMcpServer',
      args: [this.sessionId, params],
    });
    return Promise.resolve({ success: true });
  }

  private defer(gates?: DeferredStream[]): DeferredStream {
    let settle = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const gate: DeferredStream = {
      promise,
      resolve: () => {
        this.allStreamGates.delete(gate);
        settle();
      },
    };
    gates?.push(gate);
    this.allStreamGates.add(gate);
    return gate;
  }

  private deferRejectable(): DeferredRejectable {
    let release = (): void => undefined;
    let fail = (error: unknown): void => {
      void error;
    };
    const promise = new Promise<void>((resolve, reject) => {
      release = resolve;
      fail = reject;
    });
    return { promise, resolve: release, reject: fail };
  }

  private resolvePromptWaiters(): void {
    this.resolveWaiters(this.promptWaiters, this.prompts.length);
  }

  private resolveWaiters(
    waiters: { count: number; resolve(): void }[],
    observedCount: number,
  ): void {
    for (let index = waiters.length - 1; index >= 0; index -= 1) {
      const waiter = waiters.at(index);
      if (!waiter || observedCount < waiter.count) continue;
      waiters.splice(index, 1);
      waiter.resolve();
    }
  }
}

export class FakeFactoryRuntime implements FactoryRuntime {
  readonly createCalls: CreateRuntimeSessionOptions[] = [];
  readonly createQueue: (FakeFactorySession | Error)[] = [];
  readonly loadCalls: { sessionId: string; handlers: RuntimeHandlers }[] = [];
  readonly loadQueue = new Map<string, (FakeFactorySession | Error)[]>();
  readonly sessions = new Map<string, FakeFactorySession>();
  readonly contextBreakdowns = new Map<string, unknown>();
  readonly contextBreakdownErrors = new Map<string, Error>();
  // Provider process ids by session id, so tests can give a fake session the
  // root pid the agent-process monitor tracks.
  readonly processIds = new Map<string, number>();
  private readonly loadGates: DeferredStream[] = [];
  private readonly loadWaiters: { sessionId: string; resolve(): void }[] = [];
  private readonly exitListeners = new Map<
    FactorySession,
    ((error: Error, cleanExit: boolean) => void)[]
  >();
  private apiKey = '';

  constructor(private readonly calls: RecordedCall[]) {}

  connect(apiKey?: string): void {
    if (apiKey !== undefined) this.apiKey = apiKey;
    this.calls.push({ target: 'runtime', method: 'connect', args: [apiKey] });
  }

  status(): RuntimeStatus {
    return { mode: 'cli_auth', droidPath: '/test/droid', apiKeyConfigured: this.apiKey.length > 0 };
  }

  // Never the test key: a Droid turn would otherwise read usage from Factory.
  factoryApiKey(): undefined {
    return undefined;
  }

  steer(session: FactorySession, text: string): Promise<boolean> {
    this.calls.push({ target: 'runtime', method: 'steer', args: [session.sessionId, text] });
    return Promise.resolve(false);
  }

  withdrawSteer(): Promise<boolean> {
    return Promise.resolve(false);
  }

  streamTurn(
    session: FactorySession,
    prompt: string,
    options: MessageOptions & { includePartialMessages: true },
  ): AsyncGenerator<DroidStreamEvent, void, undefined> {
    return session.stream(prompt, options);
  }

  observeNotification(): void {
    // Scripted streams have no raw notification tail.
  }

  stopTurn(): void {
    // Scripted iterators settle through their session interrupt/close.
  }

  interruptTurn(session: FactorySession): Promise<void> {
    return session.interrupt();
  }

  readContextBreakdown(session: FactorySession): Promise<unknown> {
    const error = this.contextBreakdownErrors.get(session.sessionId);
    if (error) return Promise.reject(error);
    return Promise.resolve(this.contextBreakdowns.get(session.sessionId));
  }

  readonly readLogin = storedDroidLogin;

  readLoginModels(): Promise<LoginModels> {
    return Promise.resolve({ models: [] });
  }

  processIdOf(session: FactorySession): number | undefined {
    return this.processIds.get(session.sessionId);
  }

  isProcessAlive(session: FactorySession): boolean {
    return this.processIdOf(session) !== undefined;
  }

  onProcessExit(
    session: FactorySession,
    listener: (error: Error, cleanExit: boolean) => void,
  ): void {
    const list = this.exitListeners.get(session) ?? [];
    list.push(listener);
    this.exitListeners.set(session, list);
  }

  emitProcessExit(
    session: FactorySession,
    error = new Error('process exited'),
    cleanExit = false,
  ): void {
    const list = this.exitListeners.get(session) ?? [];
    this.exitListeners.delete(session);
    for (const listener of list) listener(error, cleanExit);
  }

  createSession(options: CreateRuntimeSessionOptions): Promise<FakeFactorySession> {
    this.createCalls.push(options);
    this.calls.push({ target: 'runtime', method: 'createSession', args: [options] });
    const next =
      this.createQueue.shift() ??
      new FakeFactorySession(`provider-${String(this.createCalls.length)}`, options, this.calls, {
        settings: {
          ...(options.modelId === undefined ? {} : { modelId: options.modelId }),
          ...(options.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: options.reasoningEffort }),
          interactionMode: options.interactionMode,
          // Mirror the real runtime: an explicit create-time autonomy level
          // shows up in the session's init result.
          ...(options.autonomyLevel === undefined
            ? {}
            : { autonomyLevel: mapAutonomy(options.autonomyLevel) }),
        },
      });
    if (next instanceof Error) return Promise.reject(next);
    this.sessions.set(next.sessionId, next);
    return Promise.resolve(next);
  }

  deferNextCreateStream(sessionId: string): StreamGate {
    const session = new FakeFactorySession(sessionId, {}, this.calls);
    this.createQueue.push(session);
    return session.deferNextStream();
  }

  deferNextLoad(): StreamGate {
    let settle = (): void => undefined;
    const promise = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const gate: DeferredStream = { promise, resolve: settle };
    this.loadGates.push(gate);
    return gate;
  }

  waitForLoad(sessionId: string): Promise<void> {
    if (this.loadCalls.some((call) => call.sessionId === sessionId)) return Promise.resolve();
    return new Promise((resolve) => this.loadWaiters.push({ sessionId, resolve }));
  }

  async loadSession(
    sessionId: string,
    handlers: RuntimeHandlers = {},
  ): Promise<FakeFactorySession> {
    this.loadCalls.push({ sessionId, handlers });
    this.calls.push({ target: 'runtime', method: 'loadSession', args: [sessionId, handlers] });
    for (let index = this.loadWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.loadWaiters.at(index);
      if (waiter?.sessionId !== sessionId) continue;
      this.loadWaiters.splice(index, 1);
      waiter.resolve();
    }
    const gate = this.loadGates.shift();
    if (gate) await gate.promise;
    const next =
      this.loadQueue.get(sessionId)?.shift() ??
      new FakeFactorySession(sessionId, handlers, this.calls);
    if (next instanceof Error) throw next;
    this.sessions.set(next.sessionId, next);
    return next;
  }
}

function buildInitResult(
  sessionId: string,
  init: FakeFactorySessionInit,
): FactorySession['initResult'] {
  const settings = init.settings ?? {};
  return InitializeSessionResultSchema.parse({
    sessionId,
    session: { messages: [] },
    settings: {
      modelId: settings.modelId ?? 'model-default',
      reasoningEffort: settings.reasoningEffort ?? SdkReasoningEffort.Medium,
      ...(settings.interactionMode === undefined
        ? {}
        : { interactionMode: settings.interactionMode }),
      ...(settings.autonomyLevel === undefined ? {} : { autonomyLevel: settings.autonomyLevel }),
    },
    ...(init.mission === undefined
      ? {}
      : {
          mission: MissionSnapshotSchema.parse({
            state: init.mission.state ?? 'running',
            features: init.mission.features ?? [],
            progressLog: [],
            workerSessionIds: [],
          }),
        }),
  });
}

export function successfulResultEvent(sessionId: string): DroidResultMessage {
  return {
    type: 'result',
    sessionId,
    durationMs: 0,
    tokenUsage: null,
    messages: [],
    text: '',
    turnCount: 1,
    success: true,
    interrupted: false,
    subtype: 'success',
    error: null,
  };
}

function promptTakenEvents(turnId: string | undefined, text: string): DroidStreamEvent[] {
  if (!turnId) return [];
  const now = Date.now();
  const content = [{ type: 'text' as const, text }];
  return [
    {
      type: 'user',
      message: {
        id: turnId,
        role: FactoryDroidMessageRole.User,
        content,
        createdAt: now,
        updatedAt: now,
      },
    },
  ];
}

export function assistantTextDelta(text: string, messageId = 'message-1'): DroidStreamEvent {
  return {
    type: 'assistant_text_delta',
    messageId,
    blockIndex: 0,
    text,
  };
}

function unsupportedSessionMethod(method: string): Promise<never> {
  return Promise.reject(new Error(`FakeFactorySession does not implement ${method}.`));
}

// A live session holds a ProviderSession; tests that build one by hand wrap
// their fake Droid session the way the Droid provider does. No process is
// reported, so nothing here is tracked by the process monitor.
export function fakeProviderSession(
  appSessionId: string,
  session: FactorySession,
): DroidProviderSession {
  return new DroidProviderSession(appSessionId, session, {
    processIdOf: () => undefined,
    isProcessAlive: () => false,
    onProcessExit: () => undefined,
    factoryApiKey: () => undefined,
    steer: () => Promise.resolve(false),
    withdrawSteer: () => Promise.resolve(false),
    streamTurn: (droid, prompt, options) => droid.stream(prompt, options),
    observeNotification: () => undefined,
    interruptTurn: (droid) => droid.interrupt(),
    stopTurn: () => undefined,
  });
}
