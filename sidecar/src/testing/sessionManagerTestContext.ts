import { randomUUID } from 'node:crypto';
import type { RequestBrowser } from '../browser/desktopBrowserChannel.js';
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { McpServerConfigSchema, type McpServerConfig } from '@factory/droid-sdk';

import {
  SessionManager,
  type SessionManagerDependencies,
  type StartableLocalMcpResource,
} from '../SessionManager.js';
import { HistoryIndex } from '../history.js';
import { NO_PROVIDER_PROBES } from '../providers/providerProbes.js';
import type * as Protocol from '@droidex/protocol';
import type { SessionFileChange } from '../sessionFileCache.js';
import { FakeBrowserSessionManager } from './browserCharacterizationSupport.js';
import {
  FakeFactoryRuntime,
  type FakeFactorySession,
  type RecordedCall,
  type StreamGate,
} from './fakeFactoryRuntime.js';
import { FakeHistoryIndex, writeProviderConversation } from './historyCharacterizationSupport.js';
import { sessionSummary } from './sessionSummaryFixture.js';

/* eslint-disable @typescript-eslint/dot-notation -- ProcessEnv requires indexed access under strict TypeScript. */

const INITIAL_MODELS: Protocol.ModelInfo[] = [
  {
    id: 'model-default',
    displayName: 'Default',
    isCustom: false,
    maxContextTokens: 1_000,
  },
];

const LOCAL_MCP_CONFIG = McpServerConfigSchema.parse({
  type: 'http',
  name: 'test-browser',
  url: 'http://127.0.0.1/test',
});

const AUTOMATION_MCP_CONFIG = McpServerConfigSchema.parse({
  type: 'http',
  name: 'droidex-automations',
  url: 'http://127.0.0.1/automations',
});

const SESSIONS_MCP_CONFIG = McpServerConfigSchema.parse({
  type: 'http',
  name: 'droidex-sessions',
  url: 'http://127.0.0.1/sessions',
});

const CLI_MCP_CONFIG = McpServerConfigSchema.parse({
  type: 'http',
  name: 'test-cli',
  url: 'https://mcp.example.test/mcp',
});

export interface SessionManagerTestContext {
  readonly manager: SessionManager;
  readonly events: Protocol.ServerEvent[];
  readonly calls: RecordedCall[];
  readonly runtime: FakeFactoryRuntime;
  readonly provider: {
    session(id: string): FakeFactorySession;
    deferNextStream(id: string): StreamGate;
    deferNextCompaction(id: string): StreamGate;
    deferNextContextStats(id: string): StreamGate;
    deferNextUpdateSettings(id: string): StreamGate;
    waitForPrompts(id: string, count: number): Promise<void>;
    emitNotification(id: string, note: Record<string, unknown>): void;
  };
  readonly history: FakeHistoryIndex;
  readonly fixture: {
    seedHistorySummaries(summaries: Protocol.SessionSummary[]): void;
    seedChildSessions(children: Protocol.ChildSessionSummary[]): void;
    publishSessionFiles(changes: SessionFileChange[]): void;
  };
  readonly browsers: FakeBrowserSessionManager;
  readonly home: string;
  readonly mcpServerCloseCalls: number;
  deliverScheduledMessage: SessionManager['lifecycle']['deliverScheduled'];
  workingSessionCount: SessionManager['workingSessionCount'];
  setChildHistoryWatch: SessionManager['setChildHistoryWatch'];
  clearChildHistoryWatch: SessionManager['childHistoryWatch']['clearOwner'];
  handle(command: Protocol.ClientCommand): Promise<void>;
  create(
    command: Omit<Extract<Protocol.ClientCommand, { type: 'session.create' }>, 'type'>,
  ): Promise<void>;
  retireIdleSessionRuntimes(): Promise<void>;
  warmSelectedSessionRuntime(): Promise<void>;
  whenSessionHistoryReady(): Promise<void>;
  scanAgentProcesses(): Promise<void>;
  shutdown(): Promise<void>;
  waitForIdle(): Promise<void>;
  dispose(): Promise<void>;
}

export interface NativeBrowserTestContext {
  readonly events: Protocol.ServerEvent[];
  handle(command: Protocol.ClientCommand): Promise<void>;
  dispose(): Promise<void>;
}

export function deferred<T = void>() {
  let resolve: (value: T | PromiseLike<T>) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function createSessionManagerTestContext(
  options: {
    library?: NonNullable<ConstructorParameters<typeof SessionManager>[1]>['library'];
    defaults?: Protocol.FactoryDefaultSettings;
    getFactoryDefaults?: () => Promise<Protocol.FactoryDefaultSettings>;
    startSessionFileWatcher?: SessionManagerDependencies['startSessionFileWatcher'];
    startFactorySettingsWatcher?: SessionManagerDependencies['startFactorySettingsWatcher'];
    initialModels?: Protocol.ModelInfo[];
    streamingCoalesceMs?: number;
    childRuntimeIdleMs?: number;
    sessionRuntimeIdleMs?: number;
    agentProcessHost?: SessionManagerDependencies['agentProcessHost'];
    onEvent?: (event: Protocol.ServerEvent) => void;
    onSessionAvailable?: (appSessionId: string) => void;
    canvasTurns?: NonNullable<ConstructorParameters<typeof SessionManager>[1]>['canvasTurns'];
    canvasWorkspace?: NonNullable<
      ConstructorParameters<typeof SessionManager>[1]
    >['canvasWorkspace'];
    beforeFirstTurn?: NonNullable<
      ConstructorParameters<typeof SessionManager>[1]
    >['beforeFirstTurn'];
    configuredMcpServers?: McpServerConfig[];
    loadProjects?: NonNullable<ConstructorParameters<typeof SessionManager>[1]>['loadProjects'];
    projectTools?: NonNullable<ConstructorParameters<typeof SessionManager>[1]>['projectTools'];
    realSessionTools?: boolean;
    createLocalMcpResource?: SessionManagerDependencies['createLocalMcpResource'];
  } = {},
): SessionManagerTestContext {
  const calls: RecordedCall[] = [];
  const events: Protocol.ServerEvent[] = [];
  const recordEvent = (event: Protocol.ServerEvent): void => {
    if (options.realSessionTools && event.type === 'error' && event.clientRef)
      manager.chatLaunches.observe(event);
    events.push(event);
    calls.push({ target: 'protocol', method: 'event', args: [event] });
    options.onEvent?.(event);
  };
  const home = createTestHome(options.defaults);
  const runtime = new FakeFactoryRuntime(calls);
  const history = new FakeHistoryIndex(calls);
  const browsers = new FakeBrowserSessionManager((call) => calls.push(call), recordEvent);
  let childSequence = 0;
  const dependencies: SessionManagerDependencies = {
    runtime,
    history,
    browsers,
    createLocalMcpResource:
      options.createLocalMcpResource ?? (() => new FakeLocalMcpResource(calls)),
    createAutomationMcpResource: () => new FakeAutomationMcpResource(),
    createSessionsMcpResource: options.realSessionTools
      ? undefined
      : () => new FakeInAppMcpResource(SESSIONS_MCP_CONFIG),
    loadConfiguredMcpServers: () => options.configuredMcpServers ?? [CLI_MCP_CONFIG],
    mcpConfiguration: {
      add: (server, cwd) => {
        calls.push({ target: 'runtime', method: 'mcp.addConfigured', args: [server, cwd] });
        return Promise.resolve();
      },
      remove: (serverName, cwd) => {
        calls.push({ target: 'runtime', method: 'mcp.removeConfigured', args: [serverName, cwd] });
        return Promise.resolve();
      },
    },
    nextChildSessionId: () => `child-${String(++childSequence)}`,
    // Pin live runtimes at the hard-open maximum so eviction races stay valid
    // even if a host lowers DROID_CONTROL_MAX_LIVE_CHILD_RUNTIMES.
    maxLiveRuntimes: 4,
    maxQueuedRuntimes: 16,
    // Zero means "anything already settled is retirable now", so retirement
    // tests drive the real sweep without waiting on a clock.
    ...(options.childRuntimeIdleMs === undefined
      ? {}
      : { childRuntimeIdleMs: options.childRuntimeIdleMs }),
    ...(options.sessionRuntimeIdleMs === undefined
      ? {}
      : { sessionRuntimeIdleMs: options.sessionRuntimeIdleMs }),
    // Integration assertions read appended events synchronously; the timer
    // coalescing behavior is covered by SessionTimeline unit tests.
    streamingCoalesceMs: options.streamingCoalesceMs ?? 0,
    ...(options.agentProcessHost ? { agentProcessHost: options.agentProcessHost } : {}),
    ...(options.getFactoryDefaults ? { getFactoryDefaults: options.getFactoryDefaults } : {}),
    ...(options.startSessionFileWatcher
      ? { startSessionFileWatcher: options.startSessionFileWatcher }
      : {}),
    ...(options.startFactorySettingsWatcher
      ? { startFactorySettingsWatcher: options.startFactorySettingsWatcher }
      : {}),
  };

  try {
    pinTestHome(home);
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
  let sessionFileMirror: HistoryIndex;
  try {
    sessionFileMirror = new HistoryIndex();
  } catch (error) {
    unpinTestHome();
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
  let sessionFileRevision = 0;
  let manager: SessionManager;
  try {
    manager = new SessionManager(recordEvent, {
      dependencies,
      library: options.library,
      initialModels: options.initialModels ?? INITIAL_MODELS,
      providerProbes: NO_PROVIDER_PROBES,
      loadProjects: options.loadProjects,
      projectTools: options.projectTools,
      ...(options.canvasTurns ? { canvasTurns: options.canvasTurns } : {}),
      ...(options.canvasWorkspace ? { canvasWorkspace: options.canvasWorkspace } : {}),
      beforeFirstTurn: options.realSessionTools
        ? async (session, clientRef, canvas, admission) => {
            await manager.chatLaunches.beforeFirstTurn(session, clientRef);
            await options.beforeFirstTurn?.(session, clientRef, canvas, admission);
          }
        : options.beforeFirstTurn,
      ...(options.onSessionAvailable ? { onSessionAvailable: options.onSessionAvailable } : {}),
    });
  } catch (error) {
    sessionFileMirror.close();
    unpinTestHome();
    rmSync(home, { recursive: true, force: true });
    throw error;
  }

  let disposed = false;
  const handle = async (command: Protocol.ClientCommand): Promise<void> => {
    await manager.handle(command);
    await Promise.resolve();
    await Promise.resolve();
  };
  const providerSession = (id: string): FakeFactorySession => {
    const session = runtime.sessions.get(id);
    if (!session) throw new Error(`Unknown fake provider session ${id}`);
    return session;
  };

  return {
    manager,
    events,
    calls,
    runtime,
    provider: {
      session: providerSession,
      deferNextStream: (id) => providerSession(id).deferNextStream(),
      deferNextCompaction: (id) => providerSession(id).deferNextCompaction(),
      deferNextContextStats: (id) => providerSession(id).deferNextContextStats(),
      deferNextUpdateSettings: (id) => providerSession(id).deferNextUpdateSettings(),
      waitForPrompts: (id, count) => providerSession(id).waitForPrompts(count),
      emitNotification: (id, note) => {
        providerSession(id).emitNotification(note);
      },
    },
    history,
    fixture: {
      seedHistorySummaries: (summaries) => {
        history.seedSummaries(summaries);
      },
      seedChildSessions: (children) => {
        history.seedChildSessions(
          children.map((child) => ({
            ...child,
            providerSessionId: child.childSessionId,
            updatedAt: Date.now(),
          })),
        );
      },
      publishSessionFiles: (changes) => {
        const upserts = changes.flatMap(({ providerSessionId, path: sessionPath }) => {
          if (!existsSync(sessionPath)) return [];
          const stat = statSync(sessionPath);
          return [
            {
              providerSessionId,
              path: sessionPath,
              birthtimeMs: stat.birthtimeMs,
              mtimeMs: stat.mtimeMs,
              sizeBytes: stat.size,
              settingsMtimeMs: null,
              summary: null,
            },
          ];
        });
        const removedProviderSessionIds = changes
          .filter(({ path: sessionPath }) => !existsSync(sessionPath))
          .map(({ providerSessionId }) => providerSessionId);
        const previousRevision = sessionFileRevision;
        sessionFileRevision += 1;
        const applied = sessionFileMirror.applySessionFileReconciliation({
          previousRevision,
          revision: sessionFileRevision,
          changed: upserts.length + removedProviderSessionIds.length,
          upserts,
          removedProviderSessionIds,
        });
        if (!applied) throw new Error('Test session-file mirror revision diverged.');
      },
    },
    browsers,
    home,
    get mcpServerCloseCalls() {
      return calls.filter((call) => call.target === 'cleanup' && call.method === 'mcp.close')
        .length;
    },
    handle,
    deliverScheduledMessage: manager.lifecycle.deliverScheduled.bind(manager.lifecycle),
    workingSessionCount: () => manager.workingSessionCount(),
    setChildHistoryWatch: manager.setChildHistoryWatch.bind(manager),
    clearChildHistoryWatch: (owner: object) => {
      manager.childHistoryWatch.clearOwner(owner);
    },
    create: (command) => handle({ type: 'session.create', ...command }),
    retireIdleSessionRuntimes: () => manager.runtimeRetirement.sweep(),
    whenSessionHistoryReady: () => manager.whenSessionHistoryReady(),
    warmSelectedSessionRuntime: () => manager.runtimeWarmUp.flush(),
    scanAgentProcesses: () => manager.agentProcesses.scan(),
    shutdown: () => manager.shutdown(),
    waitForIdle: () => new Promise((resolve) => setImmediate(resolve)),
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      try {
        await manager.shutdown();
      } finally {
        sessionFileMirror.close();
        unpinTestHome();
        rmSync(home, { recursive: true, force: true });
      }
    },
  };
}

export type SessionCreateInput = Parameters<SessionManagerTestContext['create']>[0];
export type ErrorEvent = Extract<Protocol.ServerEvent, { type: 'error' }>;

export function writeStartedDroidConversation(home: string, id: string): void {
  writeProviderConversation(home, id, id);
  writeFileSync(
    path.join(home, '.factory', 'sessions', `${id}.settings.json`),
    JSON.stringify({ tags: [{ name: 'droid-control' }] }),
  );
}

export function chatCommand(
  clientRef: string,
  patch: Partial<SessionCreateInput> = {},
): SessionCreateInput {
  return {
    sessionPurpose: 'chat',
    clientRef,
    title: clientRef,
    goal: 'hello',
    interactionMode: 'auto',
    autonomy: 'low',
    ...patch,
  };
}

/** A stored primary chat that is not live, as the history index returns it. */
export function historicalSummary(
  appSessionId: string,
  providerSessionId: string,
): Protocol.SessionSummary {
  return sessionSummary({
    appSessionId,
    providerSessionId,
    title: `Historical ${appSessionId}`,
    goal: '',
    workspaceKind: 'none',
    streaming: false,
    queuedSends: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  });
}

export const errorEvents = (events: Protocol.ServerEvent[]): ErrorEvent[] =>
  events.filter((event): event is ErrorEvent => event.type === 'error');

export const sessionUpdates = (events: Protocol.ServerEvent[], appSessionId?: string) =>
  events.flatMap((event) =>
    event.type === 'session.updated' &&
    (appSessionId === undefined || event.session.appSessionId === appSessionId)
      ? [event.session]
      : [],
  );

export const providerCloses = (h: SessionManagerTestContext, providerSessionId?: string) =>
  h.calls
    .filter(
      (call) =>
        call.target === 'cleanup' &&
        call.method === 'session.close' &&
        (providerSessionId === undefined || call.args[0] === providerSessionId),
    )
    .map((call) => String(call.args[0]));

export async function pauseRetirementClose(
  h: SessionManagerTestContext,
  providerSessionId: string,
): Promise<{ finish: () => Promise<void> }> {
  const gate = h.provider.session(providerSessionId).deferNextClose();
  const retiring = h.retireIdleSessionRuntimes();
  await gate.entered;
  return {
    finish: async () => {
      gate.resolve();
      await retiring;
    },
  };
}

export function notifyDaemonCompaction(
  h: SessionManagerTestContext,
  providerSessionId: string,
  kind: 'started' | 'completed',
  summaryId: string = randomUUID(),
): void {
  h.provider.emitNotification(providerSessionId, {
    jsonrpc: '2.0',
    method: 'droid.session_notification',
    params: {
      notification:
        kind === 'started'
          ? { type: 'droid_working_state_changed', newState: 'compacting_conversation' }
          : {
              type: 'session_compacted',
              summaryId,
              removedCount: 1,
              visibleBoundaryMessageId: null,
            },
    },
  });
}

export function createNativeBrowserTestContext(
  requestBrowser: RequestBrowser,
): NativeBrowserTestContext {
  const events: Protocol.ServerEvent[] = [];
  const recordEvent = (event: Protocol.ServerEvent): void => {
    events.push(event);
  };
  const home = createTestHome();

  // Native request/result correlation is wired by SessionManager while it composes
  // BrowserSessionManager, so this one focused context intentionally uses that
  // production composition. It only exercises local browser messages under an
  // isolated HOME; no provider session or authenticated runtime is started.
  try {
    pinTestHome(home);
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
  let manager: SessionManager;
  try {
    manager = new SessionManager(recordEvent, {
      initialModels: INITIAL_MODELS,
      providerProbes: NO_PROVIDER_PROBES,
      requestBrowser,
    });
  } catch (error) {
    unpinTestHome();
    rmSync(home, { recursive: true, force: true });
    throw error;
  }

  let disposed = false;
  return {
    events,
    handle: async (command) => {
      await manager.handle(command);
      await Promise.resolve();
      await Promise.resolve();
    },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      try {
        await manager.shutdown();
      } finally {
        unpinTestHome();
        rmSync(home, { recursive: true, force: true });
      }
    },
  };
}

class FakeLocalMcpResource implements StartableLocalMcpResource {
  constructor(private readonly calls: RecordedCall[]) {}

  start(): Promise<McpServerConfig> {
    return Promise.resolve(LOCAL_MCP_CONFIG);
  }

  close(): Promise<void> {
    this.calls.push({ target: 'cleanup', method: 'mcp.close', args: [] });
    return Promise.resolve();
  }
}

class FakeAutomationMcpResource implements StartableLocalMcpResource {
  start(): Promise<McpServerConfig> {
    return Promise.resolve(AUTOMATION_MCP_CONFIG);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

/** Stands in for one of DROIDEX's own in-process tool servers. */
class FakeInAppMcpResource implements StartableLocalMcpResource {
  constructor(private readonly config: McpServerConfig) {}

  start(): Promise<McpServerConfig> {
    return Promise.resolve(this.config);
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function createTestHome(defaults?: Protocol.FactoryDefaultSettings): string {
  const home = mkdtempSync(path.join(tmpdir(), 'session-manager-test-'));
  // FakeFactoryRuntime reports cli_auth; give that mode the login marker the
  // real CLI leaves behind.
  mkdirSync(path.join(home, '.factory'), { recursive: true });
  writeFileSync(path.join(home, '.factory', 'auth.v2.key'), '');
  writeDefaults(home, defaults);
  return home;
}

let pinnedTestEnvironment: Record<string, string | undefined> | undefined;

// The manager keeps reading $HOME after commands return (context pollers,
// learned-window retunes, defaults reloads), so the fake home stays pinned for
// the whole context lifetime. App-profile overrides also need isolation: an
// inherited Electron profile would otherwise share adoption and history state.
function pinTestHome(home: string): void {
  if (pinnedTestEnvironment)
    throw new Error('Concurrent SessionManager test homes are not supported.');
  pinnedTestEnvironment = {
    HOME: process.env['HOME'],
    DROIDEX_USER_DATA_DIR: process.env['DROIDEX_USER_DATA_DIR'],
    DROIDEX_HISTORY_DIR: process.env['DROIDEX_HISTORY_DIR'],
  };
  process.env['HOME'] = home;
  delete process.env['DROIDEX_USER_DATA_DIR'];
  delete process.env['DROIDEX_HISTORY_DIR'];
}

function unpinTestHome(): void {
  if (!pinnedTestEnvironment) throw new Error('SessionManager test HOME is not pinned.');
  for (const [name, value] of Object.entries(pinnedTestEnvironment)) {
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
  pinnedTestEnvironment = undefined;
}

function writeDefaults(home: string, defaults?: Protocol.FactoryDefaultSettings): void {
  if (!defaults) return;
  const factoryDir = path.join(home, '.factory');
  mkdirSync(factoryDir, { recursive: true });
  writeFileSync(
    path.join(factoryDir, 'settings.json'),
    JSON.stringify({
      compactionModel: defaults.compactionModel,
      compactionTokenLimit: defaults.compactionTokenLimit,
      compactionTokenLimitPerModel: defaults.compactionTokenLimitPerModel,
      missionOrchestratorModel: defaults.missionOrchestratorModelId,
      missionOrchestratorReasoningEffort: defaults.missionOrchestratorReasoningEffort,
      sessionDefaultSettings: {
        model: defaults.modelId,
        reasoningEffort: defaults.reasoningEffort,
        compactionModel: defaults.compactionModel,
        autonomyLevel: defaults.autonomy,
        interactionMode: defaults.interactionMode,
        specModeModel: defaults.specModelId,
        specModeReasoningEffort: defaults.specReasoningEffort,
      },
      missionModelSettings: {
        workerModel: defaults.workerModelId,
        workerReasoningEffort: defaults.workerReasoningEffort,
        validationWorkerModel: defaults.validatorModelId,
        validationWorkerReasoningEffort: defaults.validatorReasoningEffort,
      },
    }),
  );
}
