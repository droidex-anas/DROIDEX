import './utilityParent.js';
import { openedPullRequests } from './pullRequests/openedPullRequests.js';
import { PrWatchService } from './pullRequests/PrWatchService.js';
import { PrWatchStore } from './pullRequests/prWatchStore.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { CanvasStorageLoader, type CanvasStorage } from './canvas/canvasStorage.js';
import type { CanvasWorkspace } from './canvas/CanvasWorkspace.js';
import type { createCanvasCommandHandler } from './canvas/canvasBridge.js';
import { CanvasScopes } from './canvas/canvasScopes.js';
import { CanvasTurns } from './canvas/canvasTurnContext.js';
import type { KitPreviews } from './canvas/kitPreviews.js';
import { prepareSessionFirstTurn } from './canvas/canvasSessionCreate.js';
import { createProjectCommandHandler } from './projects/bridge.js';
import type { ProjectRuntime } from './projects/ProjectRuntime.js';
import type { ProjectService } from './projects/ProjectService.js';
import { configureAutomationLookup } from './automations/automationSessionLookup.js';
import type { AutomationManager } from './automations/AutomationManager.js';
import { LinkHost } from './link/linkHost.js';
import { linkFile } from './link/linkFile.js';
import { createDesktopLinkedUser } from './link/linkedUser.js';
import { linkRelayUrl, thisPcName } from './link/thisPc.js';
import { answerWindow, pushToWindow } from './link/windowLine.js';
import { createRunHost } from './runs/runHost.js';
import { createDesktopLinkKeyStore } from './linkKeyStore.js';
import { registerTerminalAdmission } from './terminalAdmission.js';
import { SessionManager } from './SessionManager.js';
import { startBridgeServer } from './bridgeServer.js';
import { createDesktopBrowserChannel } from './browser/desktopBrowserChannel.js';
import { createDesktopSimulatorChannel } from './simulator/desktopSimulatorChannel.js';
import { startOutsideEndpoint } from './secrets/outsideEndpoint.js';
import { createSecretsChannel } from './secrets/secretsChannel.js';
import { createDesktopImageChannel } from './canvas/desktopImageChannel.js';
import { canvasDir, droidexHistoryDir, droidexUserDataDir } from './droidexPaths.js';
import type { BotCommandHandler, OpenBot } from './bot/bridge.js';
import { readRemovalIntents } from './worktreeRemovalIntents.js';
import { canvasShutdownReply, shutdownCanvas, shutdownSidecar } from './shutdown.js';
import type { BotCommand, BotReply, ClientCommand } from '@droidex/protocol';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';
import { turnsLogged } from './usage/turnLog.js';
import { UsageWorkerClient } from './usage/UsageWorkerClient.js';
import { droidSettingsRoots } from './usage/DroidSettingsIngest.js';
import { altSessionRoots } from './droidProfiles.js';
import { assertAutomationSelectionSupported } from './modelCatalog.js';
import { UsageSessionQueue } from './usage/usageSessionQueue.js';
import { requestFactoryApiKey } from './factoryApiKeyHandoff.js';
import { errMsg } from './errors.js';
import { NewPullRequests } from './teammates/NewPullRequests.js';
import { LibraryService } from './library/LibraryService.js';
import { windowEvent } from './ownedSession.js';
import { captureRecentHistory } from './library/libraryHistory.js';
import { buildAgentImportPrompt, createLibraryCommandHandler } from './library/libraryBridge.js';
import {
  TIDY_CLIENT_REF_PREFIX,
  TIDY_SESSION_TITLE,
  type TidyModel,
} from './library/memoryTidy.js';

// Electron utilityProcess and forked desktop hosts keep an IPC parent channel;
// a headless worker spawns this engine over stdio only, for chats alone.
const hasDesktop = typeof process.send === 'function';
const initialFactoryApiKey = await requestFactoryApiKey();
const REQUESTED_PORT = bridgePort(process.env.BRIDGE_PORT ?? '0');
const TOKEN = requiredSecret('BRIDGE_TOKEN');
const CANVAS_ASSET_SECRET = requiredSecret('CANVAS_ASSET_SECRET');
const CANVAS_EXPORT_TOKEN = process.env.CANVAS_EXPORT_TOKEN;
const USAGE_WORKER_START_DELAY_MS = 15_000;
const EXIT_ON_STDIN_CLOSE = process.env.BRIDGE_EXIT_ON_STDIN_CLOSE !== '0';

let shuttingDown = false;
const canvasScopes = new CanvasScopes();
const library = hasDesktop ? new LibraryService(droidexUserDataDir()) : undefined;
// eslint-disable-next-line prefer-const -- assigned once after the canvas boot closure exists.
let manager: SessionManager;
let automationManager: AutomationManager | null = null;
let openBot: OpenBot | undefined;
const usage = hasDesktop
  ? new UsageWorkerClient({
      workerData: {
        databasePath: join(droidexUserDataDir(), 'usage.sqlite'),
        // Alt profiles run Droid under their own HOME, so their sessions live there.
        droidSettingsRoots: [...droidSettingsRoots(), ...altSessionRoots().map(({ root }) => root)],
      },
      onError: (error) => {
        console.error('Usage ledger failed:', error);
      },
    })
  : undefined;
const usageSessions = usage
  ? new UsageSessionQueue(usage, (error) => {
      console.error('DROIDEX session ledger failed:', error);
    })
  : undefined;

// Projects open at startup, so due wakes run; a failed open is tried again on the next use.
let projectRuntime: Promise<{ projects: ProjectService; runtime: ProjectRuntime }> | undefined;
let openProjects: ProjectService | undefined;
let openProjectRuntime: ProjectRuntime | undefined;
function loadProjectRuntime(): Promise<{ projects: ProjectService; runtime: ProjectRuntime }> {
  projectRuntime ??= (async () => {
    const [{ ProjectService }, { ProjectRuntime }, { ghPullRequests }] = await Promise.all([
      import('./projects/ProjectService.js'),
      import('./projects/ProjectRuntime.js'),
      import('./projects/pullRequests.js'),
    ]);
    const projects = await ProjectService.open(join(droidexUserDataDir(), 'projects'), (views) => {
      server.broadcast({ type: 'projects.snapshot', projects: views });
    });
    const runtime = new ProjectRuntime(
      projects,
      manager,
      ghPullRequests(),
      (projectId, message) => {
        console.error(`Project ${projectId}: ${message}`);
      },
      undefined,
      library,
      prWatch,
    );
    try {
      await runtime.start();
      openProjects = projects;
      openProjectRuntime = runtime;
      projects.onChange((id) => {
        prWatch?.reconcile();
        openBot?.runtime.news.projectChanged(id);
      });
      prWatch?.reconcile();
      return { projects, runtime };
    } catch (error) {
      runtime.close();
      throw error;
    }
  })().catch((error: unknown) => {
    projectRuntime = undefined;
    throw error;
  });
  return projectRuntime;
}
const loadProjects = () => loadProjectRuntime().then(({ projects }) => projects);
/** Runs `use` once Projects are open. A failed open is logged where it began. */
function whenProjectsOpen(use: (runtime: ProjectRuntime) => void): void {
  void projectRuntime?.then(
    ({ runtime }) => {
      use(runtime);
    },
    () => undefined,
  );
}

const canvasStorage = new CanvasStorageLoader({
  directory: canvasDir(),
  scopes: canvasScopes,
  isChatKnown: (appSessionId) =>
    manager.registry.resolveSummary(appSessionId)?.appSessionId === appSessionId,
  isShuttingDown: () => shuttingDown,
});
// A resumed canvas-attached chat must mint its first lease with that canvas.
// Only persisted storage pays this boot cost; a canvas-free profile stays lazy.
if (hasDesktop) {
  await canvasStorage.openPersisted().catch((error: unknown) => {
    console.error('Canvas storage did not open during startup:', error);
  });
}

const projectImages = hasDesktop ? createDesktopImageChannel() : undefined;
const server = startBridgeServer({
  requestedPort: REQUESTED_PORT,
  token: TOKEN,
  ...(projectImages
    ? {
        canvasImages: {
          secret: CANVAS_ASSET_SECRET,
          importImage: async (request) => {
            const { requestId } = request;
            const isWanted = () => requestId === undefined || projectImages.isWaiting(requestId);
            return (await loadCanvasWorkspace()).importCanvasImage(request, isWanted);
          },
          importKitImage: async (request) => {
            const { importKitImage } = await import('./canvas/kitAssets.js');
            return importKitImage(request);
          },
        },
      }
    : {}),
  canvasExportToken: CANVAS_EXPORT_TOKEN,
  library,
  admitProjectExport: (appSessionId) => manager.admitProjectExport(appSessionId),
  onCommand: async (command, pageId, reply) => {
    if (!hasDesktop) {
      const desktopOnly = desktopOnlyMessage(command.type);
      if (desktopOnly) throw new Error(desktopOnly);
    }
    if (reply && isBotCommand(command)) {
      reply(await handleBotCommand(command));
      return;
    }
    if (handleLibraryCommand && (await handleLibraryCommand(command, reply))) return;
    if (await handleProjectCommand(command)) return;
    await manager.refuseBotTarget(command);
    if (await handleCanvasCommand(command, pageId)) return;
    if (
      command.type.startsWith('automations.') &&
      (await (await loadAutomationManager()).handleBridgeCommand(command))
    )
      return;
    if (command.type === 'computerUse.picture') {
      reply?.(await manager.computerUsePicture(command));
      return;
    }
    await manager.handle(command);
  },
  getSnapshot: async (reason) => ({
    ...(await manager.runtimeSnapshot(reason)),
    prWatches: prWatch?.snapshot() ?? [],
  }),
  visibleEvent: (event) => windowEvent(event, (id) => manager.isBotSession(id)),
  onWindowConnected: () => {
    manager.windowConnected();
    if (prWatch) server.broadcast({ type: 'pr_watch.snapshot', prWatches: prWatch.snapshot() });
  },
  workingSessionCount: () => manager.workingSessionCount(),
  waitingSessionCount: () => manager.interactions.waitingCount(),
  reportWakesDue: () => manager.reportWakesDue() + (openBot?.runtime.wakesDue() ?? 0),
  reminders: () => openBot?.runtime.remindersAhead(),
  ...(usage && usageSessions
    ? {
        getProfileUsage: async () => {
          await usageSessions.queue([], true);
          return await usage.snapshot();
        },
      }
    : {}),
  onChildHistoryWatch: (owner, command) => {
    manager.setChildHistoryWatch(owner, command);
  },
  onChildHistoryDisconnect: (owner) => {
    manager.childHistoryWatch.clearOwner(owner);
  },
});

// Canvas leases live beside the workspace that checks them: the pane registers
// one per mutation request, and each turn's lease is registered here.
const kitPreviews: Pick<KitPreviews, 'check'> = {
  check: (...args) => loadCanvasSubsystem().then(({ previews }) => previews.check(...args)),
};
const canvasTurns = new CanvasTurns(
  canvasScopes,
  (appSessionId) => canvasStorage.workspace?.attachedCanvasId(appSessionId) ?? null,
);

// A closing chat is unknown for a moment, until history lists it again, so
// undefined says only that it cannot be found now.
function watchFolder(id: string): string | null | undefined {
  // Bot follows the pull requests of its own chats.
  if (manager.isBotSession(id)) return null;
  const summary = manager.sessionSummary(id);
  if (summary?.appSessionId !== id) return undefined;
  if (manager.isChatHidden(id)) return null;
  if (
    openProjects &&
    (summary.projectTools || openProjects.hasSession(id)) &&
    !openProjectRuntime?.autoFixTarget(id)
  )
    return null;
  return manager.projectFolder(id);
}
const prWatch = hasDesktop
  ? new PrWatchService(new PrWatchStore(droidexUserDataDir()), {
      cwd: watchFolder,
      canRunOutsideWatch: (id, clientId) =>
        manager.canRunOutsideWatch(id, clientId, (client) => outsideSecrets?.chatCap(client)),
      isAutoFixTurn: (id) => manager.isAutoFixTurn(id),
      wakesForOpened: (id) => {
        const chat = manager.sessionSummary(id);
        return !!chat && !chat.projectTools && !openProjects?.hasSession(id);
      },
      emit: (event) => {
        server.broadcast(event);
      },
      async deliver(id, prompt, current) {
        const { projects, runtime } = await loadProjectRuntime();
        const summary = manager.sessionSummary(id);
        if (!current() || shuttingDown) return { status: 'cancelled' };
        if (summary?.appSessionId !== id || manager.isBotSession(id))
          return { status: 'unavailable', error: 'Chat unavailable.' };
        if (projects.hasSession(id) || summary.projectTools)
          return runtime.autoFix(id, prompt, current);
        if (!manager.canOpenInBackground(id))
          return {
            status: 'unavailable',
            error: 'Cannot background-open a Droid chat started outside DROIDEX.',
          };
        return manager.lifecycle.deliverScheduled(
          id,
          prompt,
          () => current() && !projects.hasSession(id) && manager.canOpenInBackground(id),
          { autoFix: true },
        );
      },
    })
  : undefined;
const newPullRequests = hasDesktop ? new NewPullRequests(() => manager) : undefined;
const followOpened =
  prWatch && newPullRequests
    ? openedPullRequests((appSessionId, prUrl) => {
        // A Project shows its workers' PRs itself, and Bot follows its writers'.
        if (manager.isBotSession(appSessionId)) return;
        const followed = prWatch.opened(appSessionId, prUrl).catch((error: unknown) => {
          console.error(`Could not follow the PR a chat opened: ${errMsg(error)}`);
          return undefined;
        });
        newPullRequests.opened(appSessionId, followed);
      })
    : undefined;
const secretsChannel = hasDesktop ? createSecretsChannel() : undefined;
const agentDesktop = hasDesktop ? process.env.DROIDEX_AGENT_DESKTOP : undefined;
const cursors = import.meta.url.endsWith('.ts')
  ? '../../src/components/computer-use/cursors'
  : './cursors';
const linkFolder = join(droidexUserDataDir(), 'link');
const runHost = hasDesktop
  ? createRunHost({
      copiesDir: join(linkFolder, 'copies'),
      runsDir: join(linkFolder, 'runs'),
    })
  : undefined;
const link =
  hasDesktop && runHost
    ? new LinkHost({
        name: thisPcName(),
        relayUrl: linkRelayUrl(),
        keys: createDesktopLinkKeyStore(),
        user: createDesktopLinkedUser(),
        file: linkFile(join(linkFolder, 'list.json')),
        onChange: pushToWindow,
        runs: runHost,
      })
    : undefined;
manager = new SessionManager(
  (event) => {
    if (event.type === 'session.created') void usageSessions?.queue([event.session.appSessionId]);
    manager.chatLaunches.observe(event);
    openBot?.runtime.observe(event);
    if (event.type === 'event.appended') followOpened?.(event.event);
    if (event.type === 'session.closed') newPullRequests?.closed(event.appSessionId);
    if (event.type === 'session.updated' && !event.session.streaming) {
      prWatch?.available(event.session.appSessionId);
      void newPullRequests?.turnEnded(event.session);
    }
    whenProjectsOpen((runtime) => {
      runtime.observe(event);
    });
    if (automationManager) {
      void automationManager.observeSessionEvent(event).catch((error: unknown) => {
        console.error('Automation lifecycle observer failed', error);
      });
    }
    server.broadcast(event);
  },
  {
    desktop: hasDesktop,
    initialFactoryApiKey: initialFactoryApiKey ?? undefined,
    windowOpen: () => server.windowOpen(),
    ...(hasDesktop
      ? {
          loadProjects,
          prWatch,
          linkedPcs: link,
          canvasTurns,
          canvasWorkspace: () => loadCanvasWorkspace(),
          canvasCapture: (canvasId, ref, signal, image) =>
            loadCanvasSubsystem().then(({ bridge }) =>
              bridge.capture(canvasId, ref, signal, image),
            ),
          kitPreviews,
          importProjectImage: projectImages?.importImage,
          requestBrowser: createDesktopBrowserChannel(),
          requestSimulator: createDesktopSimulatorChannel(),
          tellSimulators: (news) => {
            if (process.connected) process.send?.(news);
          },
          secretsChannel,
          agentDesktop: agentDesktop
            ? {
                program: agentDesktop,
                cursors: fileURLToPath(new URL(cursors, import.meta.url)),
              }
            : undefined,
          beforeFirstTurn: (session, clientRef, canvas, admission): Promise<void> =>
            prepareSessionFirstTurn(
              session,
              { clientRef, canvas },
              manager.chatLaunches,
              loadCanvasWorkspace,
              (event) => {
                server.broadcast(event);
              },
              admission,
            ),
          library,
          projectForSession: (id) => openProjects?.projectForSession(id),
          onSessionAvailable: (appSessionId) => {
            prWatch?.available(appSessionId);
            void automationManager
              ?.observeSessionAvailability(appSessionId)
              .catch((error: unknown) => {
                console.error('Automation availability observer failed', error);
              });
          },
          projectTools: {
            serve: async (session) =>
              (await loadProjectRuntime().catch(() => undefined))?.runtime.serve(session),
            // A Project chat waits when Projects cannot open to say whether it may run.
            mayContinue: async (appSessionId, projectTools) =>
              (await loadProjectRuntime().catch(() => undefined))?.runtime.mayContinue(
                appSessionId,
                projectTools,
              ) ?? false,
            refusedTurn: (appSessionId, projectTools) =>
              openProjectRuntime?.refusedTurn(appSessionId, projectTools),
            heardUser: (appSessionId, text) => {
              whenProjectsOpen((runtime) => {
                runtime.heardUser(appSessionId, text);
              });
            },
          },
          onScheduledCapacityChanged: () => {
            prWatch?.available();
            whenProjectsOpen((runtime) => {
              runtime.capacityChanged();
            });
            void automationManager?.observeSchedulingCapacity().catch((error: unknown) => {
              console.error('Automation scheduling capacity observer failed', error);
            });
          },
        }
      : {}),
  },
);

// A replaced generation may have orphaned a committed Git removal. Its
// durable intents survive it, so admission is fenced synchronously before the
// bridge accepts any work; reconciliation then retries each removal through
// the fully revalidating path. Intents are retired only with their target,
// because nothing else proves the orphaned Git process finished.
const interruptedRemovals = new Map<string, string>();
for (const intent of readRemovalIntents(droidexUserDataDir())) {
  manager.lifecycle.blockOrphanedRemovalTarget(intent.target);
  interruptedRemovals.set(intent.target, intent.root);
}
// Reconciliation repeats until nothing recoverable remains: a retry can fail
// while the orphaned Git is still removing the tree, and only later rounds
// observe it finished. The interval is unref'd so it never holds the process.
let reconciliationTimer: ReturnType<typeof setInterval> | undefined;
const stopReconciliationTimer = (): void => {
  if (!reconciliationTimer) return;
  clearInterval(reconciliationTimer);
  reconciliationTimer = undefined;
};
const reconcileInterruptedRemovals = async (): Promise<void> => {
  for (const [target, root] of interruptedRemovals) {
    try {
      if (await manager.reconcileInterruptedRemoval(target, root))
        interruptedRemovals.delete(target);
    } catch (error: unknown) {
      console.error(
        `Interrupted removal reconciliation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  if (interruptedRemovals.size === 0) stopReconciliationTimer();
};
if (interruptedRemovals.size > 0) {
  reconciliationTimer = setInterval(() => void reconcileInterruptedRemovals(), 60_000);
  reconciliationTimer.unref();
  void reconcileInterruptedRemovals();
}
let usageStartTimer: ReturnType<typeof setTimeout> | undefined;
if (hasDesktop && link && usage && usageSessions) {
  answerWindow(link);
  registerTerminalAdmission((cwd) => manager.lifecycle.acquireTerminalAdmission(cwd), process);
  void loadProjectRuntime()
    .then(({ runtime }) => runtime.reportStoppedWorkers())
    .catch((error: unknown) => {
      console.error('Projects did not open during startup:', error);
    });
  void usageSessions.queue(manager.history.appSessionIds());
  // Indexing runs in the background from shortly after launch so the ledger
  // keeps up live, without slowing startup or waiting for Profile to open.
  usageStartTimer = setTimeout(() => {
    usage.start();
    void usageSessions.queue([], true);
  }, USAGE_WORKER_START_DELAY_MS);
  usageStartTimer.unref();
}

const handleProjectCommand = createProjectCommandHandler(loadProjectRuntime, (event) => {
  server.broadcast(event);
});
async function startTidySession(prompt: string, model: TidyModel): Promise<void> {
  await manager.startChat({
    type: 'session.create',
    clientRef: `${TIDY_CLIENT_REF_PREFIX}${Date.now().toString(36)}`,
    title: TIDY_SESSION_TITLE,
    goal: prompt,
    cwd: '',
    sessionPurpose: 'chat',
    interactionMode: 'auto',
    autonomy: 'off',
    ...(model.provider ? { provider: model.provider } : {}),
    ...(model.modelId ? { modelId: model.modelId } : {}),
  });
}
let libraryRefresh: NodeJS.Timeout | undefined;
library?.onChange((info) => {
  // A backfill can discover hundreds of files. Each notification requests a full snapshot.
  libraryRefresh ??= setTimeout(() => {
    libraryRefresh = undefined;
    if (!shuttingDown) server.broadcast({ type: 'library.changed' });
  }, 150);
  if (info?.skipAutoTidy || !library.tidy.due()) return;
  library.tidy.run(startTidySession).catch((error: unknown) => {
    server.broadcast({ type: 'library.error', message: errMsg(error) });
  });
});
let syncingLibrary: Promise<{ artifactsAdded: number; memoriesAdded: number }> | undefined;
function syncLibrary() {
  syncingLibrary ??= backfillLibrary().finally(() => {
    syncingLibrary = undefined;
  });
  return syncingLibrary;
}

function librarySyncStopped(): boolean {
  return shuttingDown || !library || library.closed;
}

async function backfillLibrary() {
  if (!library) return { artifactsAdded: 0, memoriesAdded: 0 };
  const [, projects] = await Promise.all([
    manager.whenSessionHistoryReady(),
    loadProjects().catch((error: unknown) => {
      console.warn('Library backfill could not load projects:', errMsg(error));
      return undefined;
    }),
  ]);
  if (librarySyncStopped()) return { artifactsAdded: 0, memoriesAdded: 0 };
  const titles = new Map(projects ? projects.list().map(({ id, name }) => [id, name]) : []);
  const outcome = await library.runBackfill(titles);
  if (librarySyncStopped()) return outcome;
  const historyCount = await captureRecentHistory(
    library,
    manager,
    (id) => projects?.projectForSession(id),
    librarySyncStopped,
  );
  return { ...outcome, artifactsAdded: outcome.artifactsAdded + historyCount };
}

const handleLibraryCommand = library
  ? createLibraryCommandHandler({
      library,
      syncLibrary,
      emit: (event) => {
        server.broadcast(event);
      },
      startTidySession,
      startImportAgentSession: async ({ sourcePaths, provider, modelId, cwd }) => {
        const clientRef = `library-import:${Date.now().toString(36)}`;
        const prompt = buildAgentImportPrompt(sourcePaths);
        await manager.startChat({
          type: 'session.create',
          clientRef,
          title: 'Import memory to Library',
          goal: prompt,
          cwd: cwd ?? '',
          sessionPurpose: 'chat',
          interactionMode: 'auto',
          autonomy: 'off',
          ...(provider ? { provider } : {}),
          ...(modelId ? { modelId } : {}),
        });
        return undefined;
      },
    })
  : undefined;

type CanvasBridge = ReturnType<typeof createCanvasCommandHandler>;

interface CanvasSubsystem extends CanvasStorage {
  previews: KitPreviews;
  bridge: CanvasBridge;
}

let canvasSubsystem: Promise<CanvasSubsystem> | null = null;

function loadCanvasSubsystem(): Promise<CanvasSubsystem> {
  if (!canvasSubsystem) {
    const opening = (async () => {
      const [previewsModule, bridgeModule, assetsModule, storage] = await Promise.all([
        import('./canvas/kitPreviews.js'),
        import('./canvas/canvasBridge.js'),
        import('./canvas/canvasAssets.js'),
        canvasStorage.load(),
      ]);
      const previews = new previewsModule.KitPreviews();
      const bridge = bridgeModule.createCanvasCommandHandler(
        storage.workspaceReady,
        canvasScopes,
        storage.builds,
        previews,
        {
          secret: CANVAS_ASSET_SECRET,
          list: (canvasId) => assetsModule.listCanvasAssets(canvasDir(), canvasId),
        },
        (event) => {
          if (event.type === 'canvas.change') {
            for (const frame of event.change.frames) {
              if (frame.hidden || !frame.revisionId) continue;
              try {
                library?.captureFrame({
                  canvasId: event.change.canvasId,
                  frameId: frame.designId,
                  frameName: frame.name,
                  revision: frame.revisionId,
                });
              } catch {
                // Canvas design linking never blocks canvas broadcasts.
              }
            }
          }
          server.broadcast(event);
        },
        (listener) => server.onPageGone(listener),
      );
      return { ...storage, previews, bridge };
    })();
    canvasSubsystem = opening;
    void opening.catch((error: unknown) => {
      if (canvasSubsystem === opening) canvasSubsystem = null;
      server.broadcast({
        type: 'error',
        code: 'canvas.storage_failed',
        message: `Canvas storage did not open; DROIDEX will retry on the next canvas request: ${error instanceof Error ? error.message : String(error)}`,
      });
      console.error('Canvas subsystem failed to load:', error);
    });
  }
  return canvasSubsystem;
}

function loadCanvasWorkspace(): Promise<CanvasWorkspace> {
  return loadCanvasSubsystem().then(({ workspaceReady }) => workspaceReady);
}

const canvasAdmission = new AbortController();

async function handleCanvasCommand(
  command: ClientCommand,
  pageId: string | null,
): Promise<boolean> {
  if (!command.type.startsWith('canvas.')) return false;
  const rejection = canvasShutdownReply(command, canvasAdmission.signal);
  if (rejection) {
    server.broadcast(rejection);
    return true;
  }
  const { bridge } = await loadCanvasSubsystem();
  return bridge.handle(command, pageId);
}

let automationReady: Promise<AutomationManager> | null = null;

function loadAutomationManager(): Promise<AutomationManager> {
  if (!automationReady) {
    const opening = import('./automations/AutomationManager.js').then(
      ({ configureAutomationManager }) => {
        const automations = configureAutomationManager({
          dataDir: droidexUserDataDir(),
          emit: (event) => {
            server.broadcast(event);
          },
          teammates: manager.teammates,
          launchSession: (command, teammateId) =>
            teammateId
              ? manager.teammateChats.startRoutine(command, teammateId)
              : manager.startChat(command),
          deliverMessage: (id, prompt, isCurrent) =>
            manager.lifecycle.deliverScheduled(id, prompt, isCurrent),
          closeSession: (appSessionId) => manager.handle({ type: 'session.close', appSessionId }),
          resolveSessionContext: (appSessionId) => manager.automationSessionContext(appSessionId),
          validateSelection: async (modelId, reasoningEffort) => {
            assertAutomationSelectionSupported(modelId, reasoningEffort, await manager.getModels());
          },
        });
        automationManager = automations;
        if (shuttingDown) void automations.shutdown();
        return automations;
      },
    );
    automationReady = opening;
    void opening.catch((error: unknown) => {
      if (automationReady === opening) automationReady = null;
      console.error('Automations failed to load:', error);
    });
  }
  return automationReady;
}

async function loadedAutomations(): Promise<AutomationManager | null> {
  const running = automationManager ?? (automationReady ? await automationReady : null);
  await running?.waitUntilReady();
  return running;
}

configureAutomationLookup({
  isRunSession: async (appSessionId) =>
    (await loadedAutomations())?.isRunSession(appSessionId) ?? false,
  all: async () => (await (await loadedAutomations())?.snapshot())?.automations ?? [],
  removeTeammate: async (teammateId) => {
    await (await loadedAutomations())?.removeForTeammate(teammateId);
  },
});
if (hasDesktop && existsSync(join(droidexUserDataDir(), 'automations.json'))) {
  void loadAutomationManager().catch(() => undefined);
}

server.ready
  .then(() => {
    hotPathMetrics.enable();
    hotPathMetrics.setGaugeProvider(() => manager.resourceCounts());
    // Stdout line consumed by the desktop supervisor to confirm readiness.
    process.stdout.write(`SIDECAR_READY ${String(server.port)}\n`);
    // Yield so the supervisor observes ready before the search isolate starts.
    setImmediate(() => {
      if (shuttingDown) return;
      manager.sessionFiles.start();
      void manager.resumeReports().catch((error: unknown) => {
        console.error('Chat reports could not resume:', errMsg(error));
      });
      if (!hasDesktop) return;
      void link?.start();
      if (prWatch) {
        void manager
          .whenSessionsKnown()
          .then(() => {
            if (!shuttingDown) {
              prWatch.reconcile();
              prWatch.start();
            }
          })
          .catch((error: unknown) => {
            console.error('PR watches could not load chats:', errMsg(error));
          });
      }
      if (library) {
        void syncLibrary().catch((error: unknown) => {
          if (!shuttingDown) server.broadcast({ type: 'library.error', message: errMsg(error) });
        });
      }
    });
  })
  .catch((error: unknown) => {
    console.error(
      `Sidecar bridge failed to listen: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });

// Agents outside DROIDEX reach the secret and session tools here, once main says one is connected.
const outsideSecrets = secretsChannel
  ? startOutsideEndpoint(
      secretsChannel,
      (event) => {
        server.broadcast(event);
      },
      (caller) => manager.outsideSessionTools(caller),
    )
  : undefined;

// At boot Bot settles what the last run left in flight and keeps queued work
// moving with Home closed; a failed start is tried again on the next `bot.*`
// command.
let botReady: Promise<OpenBot> | undefined;
function loadBot(): Promise<OpenBot> {
  botReady ??= startBot().catch((error: unknown) => {
    botReady = undefined;
    throw error;
  });
  return botReady;
}
if (hasDesktop) {
  void loadBot().catch((error: unknown) => {
    console.error('Bot did not start:', error);
  });
}

async function startBot(): Promise<OpenBot> {
  openBot ??= await createBot();
  if (shuttingDown) throw new Error('DROIDEX is shutting down.');
  await openBot.runtime.start();
  return openBot;
}

async function createBot(): Promise<OpenBot> {
  const [{ BotService }, { BotRuntime, sessionManagerHomeHost, sessionManagerInteractions }] =
    await Promise.all([
      import('./bot/BotService.js'),
      import('./bot/BotRuntime.js'),
      // Bot has tools for them. A failure is logged where they load.
      loadAutomationManager().catch(() => undefined),
      loadProjects().catch(() => undefined),
    ]);
  const service = await BotService.open(
    droidexHistoryDir(),
    (batch) => {
      server.broadcast(batch);
      openBot?.runtime.committed();
    },
    manager.harnessLimits,
  );
  const runtime = new BotRuntime(
    service,
    sessionManagerHomeHost(
      manager,
      () =>
        openProjects && openProjectRuntime
          ? { projects: openProjects, runtime: openProjectRuntime }
          : undefined,
      loadCanvasWorkspace,
    ),
    library,
    sessionManagerInteractions(manager),
    prWatch,
  );
  manager.serveBot = (appSessionId, role) => runtime.serve(appSessionId, role);
  manager.botTurnEnded = (appSessionId, reply, error) => {
    runtime.chatTurnEnded(appSessionId, reply, error);
  };
  manager.chatsSeen = (chats) => {
    runtime.news.seen(chats);
  };
  manager.projectInteractions.allowBotStep = (chat, approval) => runtime.allowStep(chat, approval);
  manager.projectInteractions.consumeBotGrant = (chat, approval) =>
    runtime.consumeGrant(chat, approval);
  return { runtime, service };
}

function isBotCommand(command: ClientCommand): command is BotCommand {
  return command.type.startsWith('bot.');
}

let botCommands: Promise<BotCommandHandler> | undefined;
async function handleBotCommand(command: BotCommand): Promise<BotReply> {
  botCommands ??= import('./bot/bridge.js').then((bridge) =>
    bridge.createBotCommandHandler(loadBot, () => shuttingDown),
  );
  return (await botCommands).handle(command);
}

/** Lets admitted Bot commands finish, but one waiting on a slow harness cannot hold the quit. */
async function settleBotCommands(): Promise<void> {
  await Promise.race([botCommands?.then((commands) => commands.settled()), delay(2_000)]);
}

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  // The usage worker's delayed start must never fire into a settling shutdown;
  // its own stage only runs after sessions drain, which is far too late.
  clearTimeout(usageStartTimer);
  link?.stop();
  openBot?.runtime.stop();
  const savedWatches = prWatch?.close();
  stopReconciliationTimer();
  void outsideSecrets?.close();
  whenProjectsOpen((runtime) => {
    runtime.close();
  });
  // Committed git removal settles within its six-second SIGKILL deadline, and
  // shutdown awaits it before anything else. Force-exit must outlast that or
  // the orphaned removal loses both its kill timer and its admission fence.
  const forceExit = setTimeout(() => process.exit(1), 8_000);
  forceExit.unref();
  try {
    // Sessions and Canvas invalidate before either cleanup is awaited.
    // Automation persistence still follows the sessions' final run state.
    await shutdownSidecar({
      closeCanvasAdmission: () => {
        canvasAdmission.abort();
      },
      shutdownSessions: async () => {
        await Promise.all([
          manager.shutdown(),
          savedWatches,
          settleBotCommands(),
          runHost?.close(),
        ]);
        // Closing Home's session settles what was being handed to it.
        await Promise.race([openBot?.runtime.settled(), delay(2_000)]);
        await openBot?.service.idle();
      },
      shutdownAutomations: async () => {
        const running = automationReady;
        if (running) await (await running).shutdown();
      },
      shutdownCanvas: async () => {
        const subsystem = canvasSubsystem ? await canvasSubsystem.catch(() => null) : null;
        if (!subsystem) {
          await canvasStorage.closeOpen();
          return;
        }
        await shutdownCanvas(
          subsystem.builds,
          subsystem.previews,
          canvasScopes,
          subsystem.workspaceReady,
          canvasStorage.workspace,
        );
      },
      shutdownUsage: async () => {
        try {
          await usageSessions?.flushIfStarted();
          await turnsLogged();
        } finally {
          try {
            library?.close();
          } catch {
            // Ignore shutdown DB close errors.
          }
          await usage?.close();
        }
      },
      disableMetrics: () => {
        hotPathMetrics.disable();
      },
      closeBridge: () => server.close(),
    });
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
  clearTimeout(forceExit);
  process.exit();
}

function desktopOnlyMessage(commandType: ClientCommand['type']): string | undefined {
  if (commandType.startsWith('bot.')) return 'Bot is only available in the DROIDEX desktop app.';
  if (commandType.startsWith('library.'))
    return 'Library is only available in the DROIDEX desktop app.';
  if (commandType.startsWith('project.') || commandType.startsWith('projects.'))
    return 'Projects are only available in the DROIDEX desktop app.';
  if (commandType.startsWith('canvas.'))
    return 'Canvas is only available in the DROIDEX desktop app.';
  if (commandType.startsWith('automations.'))
    return 'Automations are only available in the DROIDEX desktop app.';
  if (commandType === 'computerUse.picture')
    return 'Computer use is only available in the DROIDEX desktop app.';
  return undefined;
}

function requiredSecret(name: 'BRIDGE_TOKEN' | 'CANVAS_ASSET_SECRET'): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function bridgePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`BRIDGE_PORT must be an integer from 0 to 65535; received ${value}.`);
  }
  return port;
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
if (EXIT_ON_STDIN_CLOSE) {
  process.stdin.resume();
  process.stdin.once('end', () => void shutdown());
  process.stdin.once('close', () => void shutdown());
}
