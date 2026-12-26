import { bridge } from './bridge';
import { getRuntimeHealth, subscribeRuntimeHealth } from './runtimeHealth';
import { isAppUpdateInstalling } from './appUpdate';
import type {
  SuggestionsCommand,
  CanvasTurnContext,
  BrowserState,
  ClientCommand,
  DesignReference,
  DroidProxyProviderKey,
  HarnessCliProvider,
  InstallChannel,
  LibraryAttachmentRef,
  ConnectorInput,
  McpServerInput,
  McpSwitchTarget,
  NeedsYouAnswer,
  PermissionOutcome,
  QuestionAnswer,
  ProviderKind,
  ProviderMention,
  ResponseFormat,
  ChatOrganizationChange,
  ComputerUseApp,
  ComputerUseLevel,
  AgentCursorLook,
  ChatOrganizationMap,
  TranscriptTurnRange,
} from '@droidex/protocol';

type CommandInput<T extends ClientCommand['type']> = Omit<
  Extract<ClientCommand, { type: T }>,
  'type'
>;

let refCounter = 0;

function requireAgentWorkAvailable(): void {
  if (isAppUpdateInstalling()) {
    throw new Error('DROIDEX is installing an update; new agent work is paused until restart.');
  }
}

export const newClientRef = () => `c-${Date.now().toString(36)}-${String(refCounter++)}`;

export const connect = (apiKey?: string) => {
  bridge.send(apiKey === undefined ? { type: 'connect' } : { type: 'connect', apiKey });
};

export const createSession = (input: CommandInput<'session.create'>) => {
  requireAgentWorkAvailable();
  bridge.send({ type: 'session.create', ...input });
};

export const forkSession = (input: CommandInput<'session.fork'>) => {
  requireAgentWorkAvailable();
  bridge.send({ type: 'session.fork', ...input });
};

export const updateSessionSettings = (input: CommandInput<'session.updateSettings'>) => {
  bridge.send({ type: 'session.updateSettings', ...input });
};

export const detectEnv = () => {
  bridge.send({ type: 'env.detect' });
};
export const installCli = (channel: InstallChannel) => {
  bridge.send({ type: 'cli.install', channel });
};
export const updateCli = (channel?: InstallChannel) => {
  bridge.send({ type: 'cli.update', channel });
};
export const checkHarnessClis = () => {
  bridge.send({ type: 'harness.cli.check' });
};
export const installHarnessCli = (provider: HarnessCliProvider, channel: InstallChannel) => {
  bridge.send({ type: 'harness.cli.install', provider, channel });
};
export const updateHarnessCli = (provider: HarnessCliProvider) => {
  bridge.send({ type: 'harness.cli.update', provider });
};
export const requestDroidProxyStatus = () => {
  bridge.send({ type: 'droidproxy.status' });
};
export const launchDroidProxy = () => {
  bridge.send({ type: 'droidproxy.launch' });
};
export const startDroidProxyLogin = (provider: DroidProxyProviderKey) => {
  bridge.send({ type: 'droidproxy.login', provider });
};
export const cancelDroidProxyLogin = () => {
  bridge.send({ type: 'droidproxy.login.cancel' });
};
export const setDroidProxyAccountEnabled = (
  provider: DroidProxyProviderKey,
  id: string,
  enabled: boolean,
) => {
  bridge.send({ type: 'droidproxy.account.setEnabled', provider, id, enabled });
};
export const installDroidProxy = () => {
  bridge.send({ type: 'droidproxy.install' });
};
export const cancelDroidProxyInstall = () => {
  bridge.send({ type: 'droidproxy.install.cancel' });
};
export const applyDroidProxyFactoryModels = () => {
  bridge.send({ type: 'droidproxy.factoryModels.apply' });
};

export const listModels = (options: { passive?: boolean } = {}) => {
  bridge.send({ type: 'catalog.models', ...(options.passive ? { passive: true } : {}) });
};
export const refreshProviders = () => {
  bridge.send({ type: 'provider.refresh' });
};
export const listSkills = (providerSessionId?: string) => {
  bridge.send({ type: 'catalog.skills', providerSessionId });
};
export const listMcpServers = (requestId: string, cwd?: string) => {
  bridge.send({ type: 'mcp.list', requestId, ...(cwd ? { cwd } : {}) });
};
export const addMcpServer = (requestId: string, server: McpServerInput, cwd?: string) => {
  bridge.send({ type: 'mcp.add', requestId, server, ...(cwd ? { cwd } : {}) });
};
export const removeMcpServer = (requestId: string, serverName: string, cwd?: string) => {
  bridge.send({ type: 'mcp.remove', requestId, serverName, ...(cwd ? { cwd } : {}) });
};
/** Every harness's servers, answered as each harness replies. */
export const listEveryMcpServer = (requestId: string, refresh: boolean, cwd?: string) => {
  bridge.send({
    type: 'mcp.list',
    requestId,
    overview: true,
    refresh,
    ...(cwd ? { cwd } : {}),
  });
};
export const switchMcpServers = (
  requestId: string,
  change: { targets: McpSwitchTarget[]; enabled: boolean; restartOpenChats?: boolean },
  cwd?: string,
) => {
  bridge.send({ type: 'mcp.toggle', requestId, ...change, ...(cwd ? { cwd } : {}) });
};
export const listChatConnectors = (
  requestId: string,
  connectorsFor: ProviderKind,
  appSessionId: string | null,
) => {
  bridge.send({
    type: 'mcp.list',
    requestId,
    connectorsFor,
    ...(appSessionId ? { appSessionId } : {}),
  });
};
/** Every skill the harnesses can load, where `listSkills` is a composer's own harness. */
export const listEverySkill = (requestId: string, cwd?: string) => {
  bridge.send({ type: 'mcp.list', requestId, skills: true, ...(cwd ? { cwd } : {}) });
};
export const switchSkill = (
  requestId: string,
  change: { skillName: string; harnesses: ProviderKind[]; enabled: boolean },
  cwd?: string,
) => {
  bridge.send({ type: 'mcp.toggle', requestId, ...change, ...(cwd ? { cwd } : {}) });
};
/** Copies the skill in this folder to the one every harness can share. */
export const shareSkill = (
  requestId: string,
  copy: { skillPath: string; copyId: string },
  cwd?: string,
) => {
  bridge.send({ type: 'mcp.add', requestId, ...copy, ...(cwd ? { cwd } : {}) });
};
export const authenticateMcpServer = (requestId: string, serverName: string, cwd?: string) => {
  bridge.send({ type: 'mcp.authenticate', requestId, serverName, ...(cwd ? { cwd } : {}) });
};
export const connectService = (requestId: string, connector: ConnectorInput) => {
  bridge.send({ type: 'mcp.add', requestId, connector });
};
export const disconnectService = (requestId: string, serverName: string) => {
  bridge.send({ type: 'mcp.remove', requestId, serverName, owner: 'connector' });
};
export const signInToConnector = (requestId: string, serverName: string) => {
  bridge.send({ type: 'mcp.authenticate', requestId, serverName, owner: 'connector' });
};
export const cancelConnectorSignIn = (requestId: string, serverName: string) => {
  bridge.send({
    type: 'mcp.authenticate',
    requestId,
    serverName,
    owner: 'connector',
    cancel: true,
  });
};
export const listFactoryDefaults = () => {
  bridge.send({ type: 'settings.defaults' });
};

// A steer id hands the prompt to the running turn; without one, a send while
// the turn runs waits for it to end. `canvasContext` is what the Canvas pane had
// selected as this prompt was composed: it travels beside the text, and the turn
// that runs the prompt pins its lease to it.
export const sendToSession = (
  appSessionId: string,
  text: string,
  options: {
    typed?: true;
    responseFormat?: ResponseFormat;
    mentions?: ProviderMention[];
    steerId?: string;
    canvasContext?: CanvasTurnContext;
    libraryAttachments?: LibraryAttachmentRef[];
  } = {},
) => {
  const { typed, responseFormat, mentions, steerId, canvasContext, libraryAttachments } = options;
  requireAgentWorkAvailable();
  bridge.send({
    type: 'session.send',
    appSessionId,
    text,
    ...(typed ? { typed } : {}),
    ...(mentions?.length ? { mentions } : {}),
    ...(responseFormat ? { responseFormat } : {}),
    ...(steerId ? { steerId } : {}),
    ...(canvasContext ? { canvasContext } : {}),
    ...(libraryAttachments?.length ? { libraryAttachments } : {}),
  });
};

export const repairApp = (appSessionId: string, error: string, source: string) => {
  requireAgentWorkAvailable();
  bridge.send({ type: 'session.repairApp', appSessionId, error, source });
};

// Stops the running turn so a steer the model has not taken in yet goes first.
export const sendSteerNow = (appSessionId: string, steerId: string) => {
  requireAgentWorkAvailable();
  bridge.send({ type: 'session.sendNow', appSessionId, steerId });
};

// Waits for the sidecar's definitive answer: a late "taken back" must still
// reach the chat, or the steer would vanish without coming back. Only losing
// the connection, which also loses that answer, ends the wait early.
export const withdrawSteer = (
  appSessionId: string,
  steerId: string,
): Promise<{ withdrawn: boolean; lost?: true; text?: string; mentions?: ProviderMention[] }> => {
  const requestId = newClientRef();
  return new Promise((resolve) => {
    let stopWatchingHealth: () => void = () => undefined;
    const stopListening = bridge.subscribe((event) => {
      if (
        event.type !== 'session.steerWithdrawn' ||
        event.requestId !== requestId ||
        event.appSessionId !== appSessionId ||
        event.steerId !== steerId
      )
        return;
      stopWatchingHealth();
      stopListening();
      resolve({
        withdrawn: event.withdrawn,
        ...(event.text !== undefined ? { text: event.text } : {}),
        ...(event.mentions ? { mentions: event.mentions } : {}),
      });
    });
    // A lost answer must be requested again once the bridge reconnects.
    stopWatchingHealth = subscribeRuntimeHealth(() => {
      if (getRuntimeHealth().transport === 'connected') return;
      stopWatchingHealth();
      stopListening();
      resolve({ withdrawn: false, lost: true });
    });
    if (
      !bridge.sendIfConnected({ type: 'session.withdrawSteer', appSessionId, steerId, requestId })
    ) {
      stopWatchingHealth();
      stopListening();
      resolve({ withdrawn: false, lost: true });
    }
  });
};

export const sendToChild = (
  parentAppSessionId: string,
  childSessionId: string,
  text: string,
  responseFormat?: ResponseFormat,
) => {
  requireAgentWorkAvailable();
  bridge.send({
    type: 'child.send',
    parentAppSessionId,
    childSessionId,
    text,
    ...(responseFormat ? { responseFormat } : {}),
  });
};

export const respondPermission = (
  appSessionId: string,
  requestId: string,
  outcome: PermissionOutcome,
) => bridge.send({ type: 'approval.respond', appSessionId, requestId, outcome });

export const respondQuestion = (
  appSessionId: string,
  requestId: string,
  cancelled: boolean,
  answers: QuestionAnswer[],
) => bridge.send({ type: 'question.respond', appSessionId, requestId, cancelled, answers });

export const interruptSession = (appSessionId: string) => {
  bridge.send({ type: 'session.interrupt', appSessionId });
};

// Stops the session's runtime for good: its turn, processes and provider.
export const closeSession = (appSessionId: string) => {
  bridge.send({ type: 'session.close', appSessionId });
};

export const compactSession = (appSessionId: string, customInstructions?: string) => {
  bridge.send({ type: 'session.compact', appSessionId, customInstructions });
};

// Voice runs on the chat's own thread and model: this relays the WebRTC
// handshake the renderer negotiated, never the audio. The answer arrives as a
// `voice.answer` event for the same chat.
export const startVoice = (input: CommandInput<'voice.start'>) => {
  requireAgentWorkAvailable();
  bridge.send({ type: 'voice.start', ...input });
};

export const stopVoice = (input: CommandInput<'voice.stop'>) => {
  bridge.send({ type: 'voice.stop', ...input });
};

// The spoken voices the chat's provider offers; answered by a `voice.voices`
// event for the same chat.
export const requestVoices = (input: CommandInput<'voice.voices'>) => {
  bridge.send({ type: 'voice.voices', ...input });
};

const interruptChild = (parentAppSessionId: string, childSessionId: string) => {
  bridge.send({
    type: 'child.interrupt',
    parentAppSessionId,
    childSessionId,
  });
};

export const interruptVisibleSession = (
  parentAppSessionId: string,
  childSessionId?: string | null,
) => {
  if (childSessionId) {
    interruptChild(parentAppSessionId, childSessionId);
  } else {
    interruptSession(parentAppSessionId);
  }
};

let childOpenRequestCounter = 0;
export const newChildOpenRequestId = () =>
  `child-open-${Date.now().toString(36)}-${(childOpenRequestCounter++).toString(36)}`;

export const openChild = (
  parentAppSessionId: string,
  childSessionId: string,
  requestId: string,
) => {
  bridge.send({ type: 'child.open', parentAppSessionId, childSessionId, requestId });
};

export const stopAgentProcess = (appSessionId: string, pid: number, managedId?: string) => {
  bridge.send({
    type: 'session.processes.stop',
    appSessionId,
    pid,
    ...(managedId !== undefined ? { managedId } : {}),
  });
};

// Best-effort sync of a chat rename to the harness's own session title. The
// app-level displayTitle (lib/chatMetadata) stays the UI source of truth, so
// a failure here only means other clients keep the generated title.
export const renameSession = (appSessionId: string, title: string) => {
  bridge.send({ type: 'session.rename', appSessionId, title });
};

// Full chat transcript rendered as Markdown by the sidecar, which reads the
// stored session file from disk — so the export is complete even for a chat
// that was never opened in this app run.
export const exportSessionMarkdown = (appSessionId: string, title: string): Promise<string> => {
  const requestId = newClientRef();
  return new Promise((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out while exporting the chat.'));
    }, 10_000);
    const unsubscribe = bridge.subscribe((event) => {
      // A sidecar older than this renderer answers unknown commands with
      // bridge.unsupported_command instead of the awaited reply; fail the
      // export immediately rather than waiting out the timeout. Only the
      // event echoing this request's id is ours — a foreign unsupported
      // command failing concurrently must not reject this export.
      if (
        event.type === 'error' &&
        event.code === 'bridge.unsupported_command' &&
        event.requestId === requestId
      ) {
        globalThis.clearTimeout(timeout);
        unsubscribe();
        // The code rides along so the caller can skip its own toast: the
        // global bridge subscriber already surfaced the skew error.
        reject(Object.assign(new Error(event.message), { code: event.code }));
        return;
      }
      if (event.type !== 'session.markdownExported' || event.requestId !== requestId) return;
      globalThis.clearTimeout(timeout);
      unsubscribe();
      if (event.ok) resolve(event.markdown);
      else reject(new Error(event.message));
    });
    if (
      !bridge.sendIfConnected({ type: 'session.exportMarkdown', appSessionId, requestId, title })
    ) {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      reject(new Error('Reconnect to DROIDEX before exporting a chat.'));
    }
  });
};

export const reanchorSessionsForWorktreeRemoval = (
  fromCwd: string,
  toCwd: string,
): Promise<number> => {
  const requestId = newClientRef();
  return new Promise((resolve, reject) => {
    const timeout = globalThis.setTimeout(() => {
      unsubscribe();
      reject(new Error('Timed out while updating sessions that used this worktree.'));
    }, 10_000);
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'sessions.cwdReanchored' || event.requestId !== requestId) return;
      globalThis.clearTimeout(timeout);
      unsubscribe();
      if (event.ok) resolve(event.count);
      else reject(new Error(event.message ?? 'Could not update sessions that used this worktree.'));
    });
    if (!bridge.sendIfConnected({ type: 'sessions.reanchorCwd', requestId, fromCwd, toCwd })) {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      reject(new Error('Reconnect to DROIDEX before removing a worktree.'));
    }
  });
};

export const removeUnusedTemporaryWorktree = (
  fromCwd: string,
  repositoryRoot: string,
  signal?: AbortSignal,
): Promise<'removed' | 'removedWithoutReanchor' | 'skipped' | 'failed'> => {
  if (signal?.aborted) return Promise.resolve('skipped');
  const requestId = newClientRef();
  return new Promise((resolve) => {
    const cancel = () => {
      bridge.sendIfConnected({ type: 'sessions.worktreeRemoval.cancel', requestId });
    };
    const cleanup = () => {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      signal?.removeEventListener('abort', cancel);
    };
    const timeout = globalThis.setTimeout(() => {
      cleanup();
      cancel();
      resolve('failed');
    }, 20_000);
    const unsubscribe = bridge.subscribe((event) => {
      if (event.type !== 'sessions.worktreeRemoved' || event.requestId !== requestId) return;
      cleanup();
      resolve(event.result.status);
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (
      !bridge.sendIfConnected({
        type: 'sessions.worktreeRemoval.remove',
        requestId,
        fromCwd,
        repositoryRoot,
        budgetMs: 10_000,
      })
    ) {
      cleanup();
      resolve('failed');
    }
  });
};

export const listSessions = (options?: CommandInput<'sessions.list'>) => {
  bridge.send({ type: 'sessions.list', ...options });
};

export const loadSessionHistory = (appSessionId: string, cursor?: string, limit?: number) => {
  bridge.send({ type: 'session.loadHistory', appSessionId, cursor, limit });
};

export const loadSessionTurnSlice = (appSessionId: string, turnRange: TranscriptTurnRange) => {
  bridge.send({ type: 'session.loadHistory', appSessionId, turnRange });
};

export const loadChildHistory = (
  parentAppSessionId: string,
  childSessionId: string,
  cursor?: string,
  limit?: number,
) => {
  bridge.send({
    type: 'child.loadHistory',
    parentAppSessionId,
    childSessionId,
    cursor,
    limit,
  });
};

export const watchChildHistory = (
  requestId: string,
  target: CommandInput<'child.watchHistory'>['target'],
) => bridge.sendIfConnected({ type: 'child.watchHistory', requestId, target });

// Transcript content search; the matching sessions.searchResults event
// carries the same requestId so callers can drop stale responses.
export const searchSessions = (requestId: string, query: string, minTs?: number) => {
  bridge.send({
    type: 'sessions.search',
    requestId,
    query,
    ...(minTs !== undefined ? { minTs } : {}),
  });
};

export const setHistoryIndexingIdle = (isIdle: boolean) => {
  return bridge.sendIfConnected({ type: 'history.indexingIdle', isIdle });
};

export const setBackgroundWork = (
  tier: 'interactive' | 'hidden' | 'low-power',
  focusedAppSessionId: string | null,
  visibleAppSessionIds: string[],
) => {
  return bridge.sendIfConnected({
    type: 'app.backgroundWork',
    tier,
    focusedAppSessionId,
    visibleAppSessionIds,
  });
};

export const updateAgentSettings = (input: CommandInput<'settings.agent.update'>) => {
  bridge.send({ type: 'settings.agent.update', ...input });
};

export const updateChildSettings = (input: CommandInput<'child.updateSettings'>) => {
  bridge.send({ type: 'child.updateSettings', ...input });
};

export const updateCompactionSettings = (input: CommandInput<'settings.compaction.update'>) => {
  bridge.send({ type: 'settings.compaction.update', ...input });
};

export const openBrowser = (input: CommandInput<'browser.open'>) => {
  bridge.send({ type: 'browser.open', ...input });
};

/** The browsers the app kept, keyed by chat, for the sidecar to take up so their panes keep working. */
export const restoreBrowsersCommand = (
  browsers: Record<string, BrowserState>,
): ClientCommand | null => {
  const kept = Object.entries(browsers).map(([appSessionId, browser]) => ({
    appSessionId,
    browserSessionId: browser.browserSessionId,
    url: browser.url,
    viewport: browser.viewport,
    viewportMode: browser.viewportMode,
    userControl: browser.userControl,
  }));
  return kept.length > 0 ? { type: 'browser.restore', browsers: kept } : null;
};

export const reloadBrowser = (appSessionId: string) => {
  bridge.send({ type: 'browser.reload', appSessionId });
};

/** Takes a chat's page to yourself, or gives it back. Only ever from the user's own press. */
export const setBrowserControl = (appSessionId: string, userControl: boolean) => {
  bridge.send({ type: 'browser.setUserControl', appSessionId, userControl });
};

export const resizeBrowserViewport = (input: CommandInput<'browser.resizeViewport'>) => {
  bridge.send({ type: 'browser.resizeViewport', ...input });
};

export const addDesignReference = (appSessionId: string, reference: DesignReference) => {
  bridge.send({ type: 'browser.design.addReference', appSessionId, reference });
};

export const removeDesignReferences = (appSessionId: string, ids: string[]) => {
  bridge.send({ type: 'browser.design.removeReferences', appSessionId, ids });
};

/** Sends a prompt with its marks, as sendToSession sends any other. */
export const sendDesignPrompt = (
  appSessionId: string,
  instruction: string,
  references: DesignReference[],
  options: {
    responseFormat?: ResponseFormat;
    mentions?: ProviderMention[];
    canvasContext?: CanvasTurnContext;
    libraryAttachments?: LibraryAttachmentRef[];
  } = {},
) => {
  const { responseFormat, mentions, canvasContext, libraryAttachments } = options;
  requireAgentWorkAvailable();
  bridge.send({
    type: 'browser.design.sendPrompt',
    appSessionId,
    instruction,
    references,
    ...(mentions?.length ? { mentions } : {}),
    ...(responseFormat ? { responseFormat } : {}),
    ...(canvasContext ? { canvasContext } : {}),
    ...(libraryAttachments?.length ? { libraryAttachments } : {}),
  });
};

// The sidecar owns how chats are organized; every window, and the session
// tools, see the change when it broadcasts the result.
export const organizeChat = (appSessionId: string, change: ChatOrganizationChange) => {
  bridge.send({ type: 'chats.organize', appSessionId, change });
};

/** Asks for the apps agents may use; the answer comes as `computerUse.apps`. */
export const listComputerUseApps = () => bridge.send({ type: 'computerUse.list' });

/** Asks for every app on this Mac; the answer comes as `computerUse.installed`. */
export const listInstalledApps = () => bridge.send({ type: 'computerUse.listInstalled' });

export const setComputerUseLevel = (app: ComputerUseApp) =>
  bridge.send({ type: 'computerUse.setLevel', app });

/** Sets the level of every app without one of its own. */
export const setOtherAppsLevel = (level: ComputerUseLevel) =>
  bridge.send({ type: 'computerUse.setOthers', level });

export const setAgentCursor = (cursor: AgentCursorLook) =>
  bridge.send({ type: 'computerUse.setCursor', cursor });

/** Asks for an app a chat's agent is in, as it looks now; the answer comes as `computerUse.picture`. */
export const requestComputerUsePicture = (appSessionId: string, app: string) =>
  bridge.send({ type: 'computerUse.picture', appSessionId, app });

export const dismissComputerUseProposal = (bundleId: string) =>
  bridge.send({ type: 'computerUse.dismiss', bundleId });

/**
 * Settles one Needs You item with the user's answer. Resolves once the list
 * the sidecar sends no longer holds it. Rejects with the sidecar's refusal of
 * this request, or when the connection drops first and would lose that
 * refusal, so the item stays to retry.
 */
export const settleNeedsYou = (itemId: number, answer: NeedsYouAnswer): Promise<void> => {
  const requestId = newClientRef();
  return new Promise((resolve, reject) => {
    const finish = (failure?: string) => {
      stopWatchingHealth();
      stopListening();
      if (failure === undefined) resolve();
      else reject(new Error(failure));
    };
    const stopListening = bridge.subscribe((event) => {
      if (event.type === 'needsYou.items' && !event.items.some((item) => item.id === itemId))
        finish();
      else if (event.type === 'error' && event.requestId === requestId) finish(event.message);
    });
    const stopWatchingHealth = subscribeRuntimeHealth(() => {
      if (getRuntimeHealth().transport !== 'connected')
        finish('The connection dropped before the answer was confirmed. Try again.');
    });
    if (!bridge.sendIfConnected({ type: 'needsYou.settle', requestId, itemId, ...answer }))
      finish('Reconnect to DROIDEX to answer.');
  });
};

export const configureSuggestions = (
  change: Extract<SuggestionsCommand, { type: 'suggestions.configure' }>['change'],
) => {
  bridge.send({ type: 'suggestions.configure', change });
};

export const leaveOutRepository = (cwd: string, leftOut: boolean) => {
  bridge.send({ type: 'suggestions.leaveOut', cwd, leftOut });
};

// Both speak of this moment only, so neither waits for a lost connection.
export const reportDrafting = (appSessionId: string, drafting: boolean) => {
  bridge.sendIfConnected({ type: 'suggestions.drafting', appSessionId, drafting });
};

export const dismissPrediction = (appSessionId: string) => {
  bridge.sendIfConnected({ type: 'suggestions.dismissPrediction', appSessionId });
};

/** What the new chat screen shows now, so this too is not kept for later. */
export const showSuggestedTasks = (cwd: string) => {
  bridge.sendIfConnected({ type: 'suggestions.showTasks', cwd });
};

/** The same for Bot's panel, from every repository. */
export const showBotTasks = () => {
  bridge.sendIfConnected({ type: 'suggestions.showBotTasks' });
};

export const hideSuggestedTask = (cwd: string, key: string) => {
  bridge.send({ type: 'suggestions.hideTask', cwd, key });
};

export const restoreSuggestedTask = (workspace: string, key: string) => {
  bridge.send({ type: 'suggestions.restoreTask', workspace, key });
};

export const listHiddenTasks = () => {
  bridge.sendIfConnected({ type: 'suggestions.listHidden' });
};

export const listHabits = () => {
  bridge.sendIfConnected({ type: 'suggestions.listHabits' });
};

export const removeHabit = (habit: string) => {
  bridge.send({ type: 'suggestions.removeHabit', habit });
};

export const clearHabits = () => {
  bridge.send({ type: 'suggestions.clearHabits' });
};

export const clearSuggestedTasks = () => {
  bridge.send({ type: 'suggestions.clear' });
};

export const importChatOrganization = (chats: ChatOrganizationMap) => {
  bridge.send({ type: 'chats.import', chats });
};
