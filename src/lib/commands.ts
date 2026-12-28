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
  NeedsYouAnswer,
  PermissionOutcome,
  QuestionAnswer,
  ProviderKind,
  ProviderMention,
  ResponseFormat,
  ServerEvent,
  SessionSummary,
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
export const listTaggableServers = (
  requestId: string,
  taggableFor: ProviderKind,
  appSessionId: string | null,
  cwd: string | undefined,
) => {
  bridge.send({
    type: 'mcp.list',
    requestId,
    taggableFor,
    ...(cwd ? { cwd } : {}),
    ...(appSessionId ? { appSessionId } : {}),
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
    withoutSimulator?: true;
  } = {},
) => {
  const {
    typed,
    responseFormat,
    mentions,
    steerId,
    canvasContext,
    libraryAttachments,
    withoutSimulator,
  } = options;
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
    ...(withoutSimulator ? { withoutSimulator } : {}),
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

/** Sends a command and resolves with the event that answers this very request. */
function ask<Reply extends ServerEvent['type']>(
  command: Extract<ClientCommand, { requestId: string }>,
  reply: Reply,
  failure: { timedOut: string; offline: string },
): Promise<Extract<ServerEvent, { type: Reply }>> {
  type Answer = Extract<ServerEvent, { type: Reply }>;
  const isAnswer = (event: ServerEvent): event is Answer =>
    event.type === reply && 'requestId' in event && event.requestId === command.requestId;
  return new Promise((resolve, reject) => {
    const settle = (act: () => void) => {
      globalThis.clearTimeout(timeout);
      unsubscribe();
      act();
    };
    const timeout = globalThis.setTimeout(() => {
      settle(() => {
        reject(new Error(failure.timedOut));
      });
    }, 10_000);
    const unsubscribe = bridge.subscribe((event) => {
      // A sidecar older than this renderer answers unknown commands with
      // bridge.unsupported_command instead of the awaited reply; fail
      // immediately rather than waiting out the timeout. Only the event
      // echoing this request's id is ours.
      if (
        event.type === 'error' &&
        event.code === 'bridge.unsupported_command' &&
        event.requestId === command.requestId
      ) {
        settle(() => {
          // The code rides along so the caller can skip its own toast: the
          // global bridge subscriber already surfaced the skew error.
          reject(Object.assign(new Error(event.message), { code: event.code }));
        });
      } else if (isAnswer(event)) {
        settle(() => {
          resolve(event);
        });
      }
    });
    if (!bridge.sendIfConnected(command)) {
      settle(() => {
        reject(new Error(failure.offline));
      });
    }
  });
}

// Full chat transcript rendered as Markdown by the sidecar, which reads the
// stored session file from disk — so the export is complete even for a chat
// that was never opened in this app run.
export const exportSessionMarkdown = async (
  appSessionId: string,
  title: string,
): Promise<string> => {
  const answer = await ask(
    { type: 'session.exportMarkdown', appSessionId, requestId: newClientRef(), title },
    'session.markdownExported',
    {
      timedOut: 'Timed out while exporting the chat.',
      offline: 'Reconnect to DROIDEX before exporting a chat.',
    },
  );
  if (!answer.ok) throw new Error(answer.message);
  return answer.markdown;
};

/** The latest of these chats, even one whose folder is not open here; null when none is left. */
export const findSession = async (
  appSessionIds: readonly string[],
): Promise<SessionSummary | null> => {
  const { session } = await ask(
    { type: 'session.find', requestId: newClientRef(), appSessionIds: [...appSessionIds] },
    'session.found',
    {
      timedOut: 'Timed out while looking for the chat.',
      offline: 'Reconnect to DROIDEX to open this chat.',
    },
  );
  return session;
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
  bridge.send({ type: 'design.addReference', appSessionId, reference });
};

export const removeDesignReferences = (appSessionId: string, ids: string[]) => {
  bridge.send({ type: 'design.removeReferences', appSessionId, ids });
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
    withoutSimulator?: true;
  } = {},
) => {
  const { responseFormat, mentions, canvasContext, libraryAttachments, withoutSimulator } = options;
  requireAgentWorkAvailable();
  bridge.send({
    type: 'design.sendPrompt',
    appSessionId,
    instruction,
    references,
    ...(mentions?.length ? { mentions } : {}),
    ...(responseFormat ? { responseFormat } : {}),
    ...(canvasContext ? { canvasContext } : {}),
    ...(libraryAttachments?.length ? { libraryAttachments } : {}),
    ...(withoutSimulator ? { withoutSimulator } : {}),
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

export const listSimulatorFolders = () => bridge.send({ type: 'simulator.folders.list' });

export const removeSimulatorFolder = (folder: string) =>
  bridge.send({ type: 'simulator.folders.remove', folder });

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
