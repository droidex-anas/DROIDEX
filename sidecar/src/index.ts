import { join } from 'node:path';
import { CanvasBuilds } from './canvas/CanvasBuilds.js';
import { listCanvasAssets } from './canvas/canvasAssets.js';
import { createCanvasCommandHandler } from './canvas/canvasBridge.js';
import { CanvasScopes } from './canvas/canvasScopes.js';
import { CanvasTurns } from './canvas/canvasTurnContext.js';
import { CanvasWorkspace } from './canvas/CanvasWorkspace.js';
import { importKitImage } from './canvas/kitAssets.js';
import { KitPreviews } from './canvas/kitPreviews.js';
import { prepareSessionFirstTurn } from './canvas/canvasSessionCreate.js';
import { ProjectService } from './projects/ProjectService.js';
import { ProjectStore } from './projects/store.js';
import { ProjectSessions } from './projects/sessions.js';
import { createProjectCommandHandler } from './projects/bridge.js';
import { registerProjectService } from './projects/service.js';
import {
  configureAutomationManager,
  type AutomationManager,
} from './automations/AutomationManager.js';
import { registerTerminalAdmission } from './terminalAdmission.js';
import { SessionManager } from './SessionManager.js';
import { startBridgeServer } from './bridgeServer.js';
import { createDesktopBrowserChannel } from './browser/desktopBrowserChannel.js';
import { createDesktopImageChannel } from './canvas/desktopImageChannel.js';
import { canvasDir, droidexUserDataDir } from './droidexPaths.js';
import { canvasShutdownReply, shutdownCanvas, shutdownSidecar } from './shutdown.js';
import type { ClientCommand } from '@droidex/protocol';
import { hotPathMetrics } from './telemetry/hotPathMetrics.js';
import { UsageWorkerClient } from './usage/UsageWorkerClient.js';

const REQUESTED_PORT = bridgePort(process.env.BRIDGE_PORT ?? '0');
const TOKEN = requiredSecret('BRIDGE_TOKEN');
const CANVAS_ASSET_SECRET = requiredSecret('CANVAS_ASSET_SECRET');
const CANVAS_EXPORT_TOKEN = process.env.CANVAS_EXPORT_TOKEN;
const EXIT_ON_STDIN_CLOSE = process.env.BRIDGE_EXIT_ON_STDIN_CLOSE !== '0';

let automationManager: AutomationManager | null = null;
let projects: ProjectService | undefined;
const usage = new UsageWorkerClient({
  workerUrl: new URL(
    import.meta.url.endsWith('.ts') ? './usage/usageWorkerLoader.mjs' : './usageWorker.mjs',
    import.meta.url,
  ),
  workerData: { databasePath: join(droidexUserDataDir(), 'usage.sqlite') },
  onError: (error) => {
    console.error('Usage ledger failed:', error);
  },
});
const USAGE_SESSION_BATCH_SIZE = 1_000;
const pendingUsageSessionIds = new Set<string>();
let usageSessionWriteTail: Promise<void> = Promise.resolve();

function queueUsageSessions(ids: readonly string[]): Promise<void> {
  for (const id of ids) pendingUsageSessionIds.add(id);
  const operation = usageSessionWriteTail
    .catch(() => undefined)
    .then(async () => {
      while (pendingUsageSessionIds.size > 0) {
        const batch: string[] = [];
        for (const id of pendingUsageSessionIds) {
          batch.push(id);
          if (batch.length === USAGE_SESSION_BATCH_SIZE) break;
        }
        await usage.recordDroidexSessions(batch);
        for (const id of batch) pendingUsageSessionIds.delete(id);
      }
    });
  usageSessionWriteTail = operation;
  void operation.catch((error: unknown) => {
    console.error('DROIDEX session ledger failed:', error);
  });
  return operation;
}

const projectImages = createDesktopImageChannel();
const server = startBridgeServer({
  requestedPort: REQUESTED_PORT,
  token: TOKEN,
  canvasImages: {
    secret: CANVAS_ASSET_SECRET,
    importImage: async (request) => {
      const { requestId } = request;
      const isWanted = () => requestId === undefined || projectImages.isWaiting(requestId);
      return (await canvasReady).importCanvasImage(request, isWanted);
    },
    importKitImage,
  },
  canvasExportToken: CANVAS_EXPORT_TOKEN,
  admitProjectExport: (appSessionId) => manager.admitProjectExport(appSessionId),
  onCommand: async (command, pageId) => {
    if (command.type === 'session.interrupt' || command.type === 'session.close') {
      // Invalidate automatic work immediately; never delay the user's Stop for disk IO.
      void projects?.userStopped(command.appSessionId).catch(reportProjectError);
    }
    if (await handleProjectCommand(command)) return;
    if (await handleCanvasCommand(command, pageId)) return;
    if (automationManager && (await automationManager.handleBridgeCommand(command))) return;
    await manager.handle(command);
  },
  getSnapshot: () => manager.runtimeSnapshot(),
  workingSessionCount: () => manager.workingSessionCount(),
  getProfileUsage: async () => {
    await queueUsageSessions([]);
    return await usage.snapshot();
  },
  onChildHistoryWatch: (owner, command) => {
    manager.setChildHistoryWatch(owner, command);
  },
  onChildHistoryDisconnect: (owner) => {
    manager.clearChildHistoryWatch(owner);
  },
});

// Canvas leases live beside the workspace that checks them: the pane registers
// one per mutation request, and each turn's lease is registered here.
const canvasScopes = new CanvasScopes();
let canvasWorkspace: CanvasWorkspace | undefined;
const kitPreviews = new KitPreviews();
const canvasTurns = new CanvasTurns(
  canvasScopes,
  (appSessionId) => canvasWorkspace?.attachedCanvasId(appSessionId) ?? null,
);

const manager = new SessionManager(
  (event) => {
    if (event.type === 'session.created') void queueUsageSessions([event.session.appSessionId]);
    projectSessions.observe(event);
    if (projects) void projects.observe(event).catch(reportProjectError);
    if (automationManager) {
      void automationManager.observeSessionEvent(event).catch((error: unknown) => {
        console.error('Automation lifecycle observer failed', error);
      });
    }
    server.broadcast(event);
  },
  {
    canvasTurns,
    canvasWorkspace: () => canvasReady,
    canvasCapture: (canvasId, ref, signal, image) =>
      canvasBridge.capture(canvasId, ref, signal, image),
    kitPreviews,
    importProjectImage: projectImages.importImage,
    onUserPrompt: (appSessionId) => {
      void projects?.userContinued(appSessionId).catch(reportProjectError);
    },
    requestBrowser: createDesktopBrowserChannel(),
    beforeFirstTurn: (session, clientRef, canvas, admission): Promise<void> =>
      prepareSessionFirstTurn(
        session,
        { clientRef, canvas },
        projectSessions,
        canvasReady,
        (event) => {
          server.broadcast(event);
        },
        admission,
      ),
    onSessionAvailable: (appSessionId) => {
      projects?.sessionAvailable(appSessionId);
      void automationManager?.observeSessionAvailability(appSessionId).catch((error: unknown) => {
        console.error('Automation availability observer failed', error);
      });
    },
    onScheduledCapacityChanged: () => {
      projects?.capacityChanged();
      void automationManager?.observeSchedulingCapacity().catch((error: unknown) => {
        console.error('Automation scheduling capacity observer failed', error);
      });
    },
    onRemovalSupervision: (phase, cwd, root) => {
      if (!process.connected) return;
      process.send?.({ type: 'worktreeRemoval.supervision', phase, target: cwd, root });
    },
  },
);

// A replaced sidecar generation may have orphaned a committed Git removal.
// Electron remembers those targets and hands them back at spawn so admission
// is fenced before the bridge accepts any work. Reconciliation then retries
// the removal through the fully revalidating path; settlement reporting and
// the scan converge the fencing without further wiring.
const interruptedRemovals: { target: string; root: string }[] = [];
try {
  const parsed: unknown = JSON.parse(process.env.DROIDEX_INTERRUPTED_REMOVALS ?? '[]');
  if (Array.isArray(parsed)) {
    for (const entry of parsed) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).target === 'string' &&
        typeof (entry as Record<string, unknown>).root === 'string'
      )
        interruptedRemovals.push(entry as { target: string; root: string });
    }
  }
} catch {
  // A malformed handoff must not keep the sidecar down; unfenced opens are
  // the risk it exists to prevent, so a parse failure is loud.
  console.error('Interrupted removal handoff was malformed.');
}
for (const removal of interruptedRemovals) manager.blockOrphanedRemovalTarget(removal.target);
for (const removal of interruptedRemovals) {
  void manager
    .reconcileInterruptedRemoval(removal.target, removal.root)
    .catch((error: unknown) => {
      console.error(
        `Interrupted removal reconciliation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    })
    .finally(() => {
      if (!process.connected) return;
      process.send?.({
        type: 'worktreeRemoval.supervision',
        phase: 'settled',
        target: removal.target,
        root: '',
      });
    });
}
registerTerminalAdmission((cwd) => manager.acquireTerminalAdmission(cwd), process);
void queueUsageSessions(manager.appSessionIds());

// Declared after the manager it wraps, and reached only from its callbacks,
// which run long after this module has finished loading.
const projectSessions = new ProjectSessions(manager);
const projectsReady = ProjectService.open(
  projectSessions,
  new ProjectStore(join(droidexUserDataDir(), 'projects.json')),
  (event) => {
    server.broadcast(event);
  },
).then((service) => {
  projects = service;
  if (shuttingDown) service.close();
  return service;
});
registerProjectService(projectsReady);
void projectsReady.catch(reportProjectError);
const handleProjectCommand = createProjectCommandHandler(projectsReady, (event) => {
  server.broadcast(event);
});

function reportProjectError(error: unknown): void {
  server.broadcast({
    type: 'error',
    code: 'project.failed',
    message: error instanceof Error ? error.message : String(error),
  });
}

// Builds are projected into every frame the workspace hands out, so the
// registry exists before the workspace that reads it.
const canvasBuilds = new CanvasBuilds();
// Annotated because the manager's Canvas accessor reads this promise while
// `isChatKnown` below reads the manager, which TypeScript cannot infer through.
const canvasReady: Promise<CanvasWorkspace> = CanvasWorkspace.open(canvasDir(), canvasBuilds, {
  isScopeActive: (scopeId) => canvasScopes.isScopeActive(scopeId),
  bindScopeCanvas: (scopeId, canvasId) => {
    canvasScopes.bindScopeCanvas(scopeId, canvasId);
  },
  isChatKnown: (appSessionId) =>
    manager.sessionSummary(appSessionId)?.appSessionId === appSessionId,
}).then((workspace) => {
  if (shuttingDown) void workspace.close();
  // A turn's lease reads the chat's attachment from here; until Canvas storage
  // opens, every chat reads as unattached.
  canvasWorkspace = workspace;
  return workspace;
});
void canvasReady.catch((error: unknown) => {
  server.broadcast({
    type: 'error',
    code: 'canvas.storage_failed',
    message: `Canvas storage did not open, so no board is available until DROIDEX restarts: ${error instanceof Error ? error.message : String(error)}`,
  });
});
const canvasAdmission = new AbortController();
const canvasBridge = createCanvasCommandHandler(
  canvasReady,
  canvasScopes,
  canvasBuilds,
  kitPreviews,
  {
    secret: CANVAS_ASSET_SECRET,
    list: (canvasId) => listCanvasAssets(canvasDir(), canvasId),
  },
  (event) => {
    server.broadcast(event);
  },
  (listener) => server.onPageGone(listener),
);
async function handleCanvasCommand(
  command: ClientCommand,
  pageId: string | null,
): Promise<boolean> {
  const rejection = canvasShutdownReply(command, canvasAdmission.signal);
  if (rejection) {
    server.broadcast(rejection);
    return true;
  }
  return canvasBridge.handle(command, pageId);
}

automationManager = configureAutomationManager({
  dataDir: droidexUserDataDir(),
  emit: (event) => {
    server.broadcast(event);
  },
  launchSession: (command) => manager.handle(command),
  deliverMessage: (id, prompt, isCurrent) => manager.deliverScheduledMessage(id, prompt, isCurrent),
  closeSession: (appSessionId) => manager.handle({ type: 'session.close', appSessionId }),
  resolveSessionContext: (appSessionId) => manager.automationSessionContext(appSessionId),
  validateSelection: (modelId, reasoningEffort) =>
    manager.validateAutomationSelection(modelId, reasoningEffort),
});

let shuttingDown = false;

server.ready
  .then(() => {
    hotPathMetrics.enable();
    hotPathMetrics.setGaugeProvider(() => manager.resourceCounts());
    // Stdout line consumed by the desktop supervisor to confirm readiness.
    process.stdout.write(`SIDECAR_READY ${String(server.port)}\n`);
    // Yield so the supervisor observes ready before the search isolate starts.
    setImmediate(() => {
      if (shuttingDown) return;
      manager.startSessionFileServing();
      // Projects deliver only once history can resolve the threads they wake.
      void Promise.all([
        // A ledger that failed to open is reported where it opens.
        projectsReady.catch(() => undefined),
        manager.whenSessionHistoryReady(),
      ]).then(
        ([service]) => {
          service?.historyReady();
        },
        (error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error);
          reportProjectError(
            new Error(
              `Session history did not load, so Projects deliver nothing until DROIDEX restarts: ${reason}`,
            ),
          );
        },
      );
    });
  })
  .catch((error: unknown) => {
    console.error(
      `Sidecar bridge failed to listen: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  });

async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  projects?.close();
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
      shutdownSessions: () => manager.shutdown(),
      shutdownAutomations: async () => {
        try {
          await automationManager?.shutdown();
        } finally {
          const service = await projectsReady.catch(() => undefined);
          await service?.flush();
        }
      },
      shutdownCanvas: () =>
        shutdownCanvas(canvasBuilds, kitPreviews, canvasScopes, canvasReady, canvasWorkspace),
      shutdownUsage: async () => {
        try {
          await queueUsageSessions([]);
        } finally {
          await usage.close();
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
