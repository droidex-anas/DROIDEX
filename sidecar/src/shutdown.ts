import type { CanvasBuilds } from './canvas/CanvasBuilds.js';
import type { CanvasScopes } from './canvas/canvasScopes.js';
import type { CanvasWorkspace } from './canvas/CanvasWorkspace.js';
import type { KitPreviews } from './canvas/kitPreviews.js';
import type { CanvasEvent, ClientCommand } from '@droidex/protocol';

export interface SidecarShutdownStages {
  closeCanvasAdmission: () => void;
  shutdownSessions: () => Promise<void>;
  shutdownAutomations: () => Promise<void>;
  shutdownCanvas: () => Promise<void>;
  shutdownUsage: () => Promise<void>;
  disableMetrics: () => void;
  closeBridge: () => Promise<void>;
}

/** Invalidates pane authority and publication before waiting for owned cleanup. */
export async function shutdownCanvas(
  builds: CanvasBuilds,
  previews: KitPreviews,
  scopes: CanvasScopes,
  ready: Promise<CanvasWorkspace>,
  workspace?: CanvasWorkspace,
): Promise<void> {
  scopes.revokeUsers();
  const closing = workspace?.close();
  await Promise.all([
    builds.close(),
    previews.close(),
    closing ??
      ready.then(
        (opened) => opened.close(),
        () => undefined,
      ),
  ]);
}

/** Attempts every owned cleanup stage and reports the first failure afterward. */
export async function shutdownSidecar(stages: SidecarShutdownStages): Promise<void> {
  // Drains run concurrently, so failure precedence stays deterministic by
  // stage order instead of whichever rejection happens to land first.
  const failures = new Map<string, Error>();
  const attempt = async (
    stage: keyof SidecarShutdownStages,
    cleanup: () => void | Promise<void>,
  ): Promise<void> => {
    try {
      await cleanup();
    } catch (error) {
      failures.set(stage, error instanceof Error ? error : new Error(String(error)));
    }
  };

  const admission = attempt('closeCanvasAdmission', stages.closeCanvasAdmission);
  const sessions = attempt('shutdownSessions', stages.shutdownSessions);
  const canvas = attempt('shutdownCanvas', stages.shutdownCanvas);
  const metrics = attempt('disableMetrics', stages.disableMetrics);
  await admission;
  await sessions;
  // Usage and automations read final session state, so they follow session
  // settlement; canvas, usage, automations, and metrics drain independently.
  await Promise.all([
    attempt('shutdownAutomations', stages.shutdownAutomations),
    canvas,
    attempt('shutdownUsage', stages.shutdownUsage),
    metrics,
  ]);
  await attempt('closeBridge', stages.closeBridge);

  const precedence: (keyof SidecarShutdownStages)[] = [
    'closeCanvasAdmission',
    'shutdownSessions',
    'shutdownAutomations',
    'shutdownCanvas',
    'shutdownUsage',
    'disableMetrics',
    'closeBridge',
  ];
  for (const stage of precedence) {
    const failure = failures.get(stage);
    if (failure) throw failure;
  }
}

/** Canvas dispatch precedes the session manager's own shutdown admission guard. */
export function canvasShutdownReply(
  command: ClientCommand,
  admission: AbortSignal,
): CanvasEvent | null {
  if (
    !admission.aborted ||
    !command.type.startsWith('canvas.') ||
    !('requestId' in command) ||
    command.requestId === undefined
  )
    return null;
  return {
    type: 'canvas.result',
    requestId: command.requestId,
    ok: false,
    error: { code: 'scope_expired', message: 'DROIDEX is shutting down.' },
  };
}
