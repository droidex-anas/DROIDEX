import { randomUUID } from 'node:crypto';
import type {
  HistorySearchReply,
  PersistenceRecovery,
  ServerEvent,
  SessionSummary,
  TranscriptEvent,
} from '@droidex/protocol';
import { BrowserSessionManager } from './browser/BrowserSessionManager.js';
import { DesignReferences } from './design/designReferences.js';
import { DroidMcpConfiguration } from './DroidMcpConfiguration.js';
import { DroidRuntime } from './DroidRuntime.js';
import { loadFactoryMcpServers } from './FactoryMcpConfig.js';
import { startFactorySettingsWatcher } from './FactorySettingsWatch.js';
import type { HistoryIndex, PersistedChildSession } from './history.js';
import { HistoryPersistence } from './HistoryPersistence.js';
import { serverEventForHistoryStatus } from './historyStatusEvents.js';
import type { SessionFileChange } from './sessionFileCache.js';
import { startSessionFileWatcher } from './sessionFileWatcher.js';
import type { SessionManagerOptions } from './SessionManager.js';

type SessionHistoryBase = Pick<
  HistoryIndex,
  | 'summaryPatchesAndHidden'
  | 'listHistoricalSessions'
  | 'appSessionIds'
  | 'sessionLaunchSettings'
  | 'childSessions'
  | 'childSession'
> & {
  close(): void | Promise<void>;
  onDurable?: (() => void) | undefined;
  syncSummaries(summaries: SessionSummary[]): boolean | undefined;
  upsertChildSession(child: PersistedChildSession): boolean | undefined;
  recordEvent(event: TranscriptEvent): void;
  flush?: () => Promise<void>;
  sessionNativeBindings?: () => ReturnType<HistoryIndex['sessionNativeBindings']>;
  persistenceRecovery?(): PersistenceRecovery;
};

export type SessionHistory = SessionHistoryBase & {
  searchSessions(
    query: string,
    isStale?: () => boolean,
    minTs?: number,
    hidden?: readonly string[],
  ): Promise<HistorySearchReply>;
  setIndexingIdle(isIdle: boolean): Promise<void>;
  reconcileSessionFiles(): Promise<number>;
  reconcileSessionFilePaths(changes: SessionFileChange[]): Promise<number>;
  consumePrunedOutsideDroidCount?(): number;
  ownsChildProviderSession?(providerSessionId: string): boolean;
} & Partial<Pick<HistoryPersistence, 'revision' | 'openTasks' | 'forgetTasks' | 'typedMessages'>>;

const nextChildSessionId = () => `child-${randomUUID()}`;

/** What a SessionManager runs on: the real parts, or the ones a test hands in. */
export function resolveDependencies(
  options: SessionManagerOptions,
  emit: (event: ServerEvent) => void,
  runtimeFactory: NonNullable<
    ConstructorParameters<typeof BrowserSessionManager>[0]
  >['runtimeFactory'],
) {
  const deps = options.dependencies;
  if (deps) {
    return {
      runtime: deps.runtime,
      history: deps.history,
      browsers: deps.browsers,
      designReferences: new DesignReferences(),
      browserSessionManager: undefined,
      createMcpResource: {
        agentTools: deps.createLocalMcpResource,
        automations: deps.createAutomationMcpResource,
        sessions: deps.createSessionsMcpResource,
      },
      mcpConfiguration: deps.mcpConfiguration,
      loadConfiguredMcpServers: deps.loadConfiguredMcpServers,
      factoryDefaultsOverride: deps.getFactoryDefaults,
      nextChildSessionId: deps.nextChildSessionId ?? nextChildSessionId,
      startWatcher: deps.startSessionFileWatcher ?? (() => null),
      startFactoryWatcher: deps.startFactorySettingsWatcher ?? (() => null),
    };
  }
  const browsers = new BrowserSessionManager({ emit, runtimeFactory });
  return {
    runtime: new DroidRuntime(options.initialFactoryApiKey),
    history: new HistoryPersistence({
      onStatusChanged: (status) => {
        emit(serverEventForHistoryStatus(status));
      },
    }),
    browsers,
    designReferences: browsers.references,
    browserSessionManager: browsers,
    createMcpResource: {},
    mcpConfiguration: new DroidMcpConfiguration(),
    loadConfiguredMcpServers: loadFactoryMcpServers,
    factoryDefaultsOverride: undefined,
    nextChildSessionId,
    startWatcher: startSessionFileWatcher,
    startFactoryWatcher: startFactorySettingsWatcher,
  };
}
