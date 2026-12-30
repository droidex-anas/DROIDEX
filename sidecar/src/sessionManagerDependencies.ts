import { randomUUID } from 'node:crypto';
import type { ServerEvent } from '@droidex/protocol';
import { BrowserSessionManager } from './browser/BrowserSessionManager.js';
import { DesignReferences } from './design/designReferences.js';
import { DroidMcpConfiguration } from './DroidMcpConfiguration.js';
import { DroidRuntime } from './DroidRuntime.js';
import { loadFactoryMcpServers } from './FactoryMcpConfig.js';
import { startFactorySettingsWatcher } from './FactorySettingsWatch.js';
import { HistoryPersistence } from './HistoryPersistence.js';
import { serverEventForHistoryStatus } from './historyStatusEvents.js';
import { startSessionFileWatcher } from './sessionFileWatcher.js';
import type { SessionManagerOptions } from './SessionManager.js';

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
