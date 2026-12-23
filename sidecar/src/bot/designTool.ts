import { randomUUID } from 'node:crypto';
import type { ProviderKind, ReasoningEffort } from '@droidex/protocol';
import type { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import { canonicalPath } from '../filesystemPaths.js';
import type { SessionManager } from '../SessionManager.js';
import { chatSettings } from '../sidebar/chatSettings.js';
import { startedPrompt } from '../sidebar/spawnedChats.js';
import { botName } from './botStore.js';
import type { HomeToolContext } from './botTools.js';
import { enterFolder, requireHarness } from './projectTools.js';

// A Design session Bot starts for the user. It is the user's own from then on,
// in their sidebar with its canvas beside it, and Bot follows it like any chat.

export interface DesignInput {
  title: string;
  brief: string;
  harness: ProviderKind;
  model?: string;
  effort?: ReasoningEffort;
  canvas?: string;
  folder?: string;
}

/** Opens it for `starter`, on the canvas it names or a new one under its title. */
export type StartDesign = (
  design: DesignInput,
  starter: string,
  requireCurrent: () => void,
) => Promise<{ sessionId: string }>;

export function designStarter(
  manager: Pick<SessionManager, 'chatLaunches' | 'chatOrganization' | 'chatProviderCatalog'>,
  canvases: () => Promise<Pick<CanvasWorkspace, 'listCanvases'>>,
): StartDesign {
  const isOpen = (folder: string) =>
    manager.chatOrganization.workspaces().some((path) => canonicalPath(path) === folder);
  return async ({ brief, canvas, ...design }, starter, requireCurrent) => {
    const { folder } = design;
    if (folder !== undefined && !isOpen(folder))
      throw new Error(
        `${folder} is not open in the user’s sidebar, so they would not see the session there. Leave folder out, or ask them to open it.`,
      );
    const canvasId = canvas === undefined ? null : canvasNamed(await canvases(), canvas);
    // Reading and drawing never ask. Any other step asks the user, in their session.
    const settings = await chatSettings(
      { autonomy: 'low', folder: '' },
      { ...design, prompt: brief },
      () => manager.chatProviderCatalog(),
    );
    requireCurrent();
    const session = await manager.chatLaunches.create(
      {
        ...settings,
        prompt: startedPrompt(starter, brief),
        canvas: { canvasId, name: design.title, mutationId: randomUUID() },
      },
      () => {
        requireCurrent();
        return Promise.resolve();
      },
    );
    if (session === undefined) throw new Error('The session was closed before it started.');
    if (!session)
      throw new Error(
        'DROIDEX could not open another session now. Try again once one of the open ones finishes.',
      );
    return { sessionId: session.appSessionId };
  };
}

function canvasNamed(workspace: Pick<CanvasWorkspace, 'listCanvases'>, wanted: string): string {
  const canvases = workspace.listCanvases();
  const named = canvases.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
  if (named.length === 1) return named[0].canvasId;
  const names = canvases.map(({ name }) => name).join(', ');
  throw new Error(
    `${named.length > 1 ? 'Several canvases have' : 'No canvas has'} that name. The user has: ${names || 'none'}.`,
  );
}

export async function startDesign(
  context: HomeToolContext,
  design: DesignInput,
  requireTurn: () => void,
) {
  requireTurn();
  const { host, news, service } = context;
  if (!host || !news) throw new Error('Design sessions cannot be started here.');
  requireHarness(context, design.harness);
  const folder =
    design.folder === undefined
      ? undefined
      : await enterFolder(context, design.folder, requireTurn);
  const { sessionId } = await host.startDesign(
    { ...design, folder },
    service.peek(botName),
    requireTurn,
  );
  await news.follow(sessionId, `You started this Design session: ${design.title}`);
  return {
    sessionId,
    next: 'It is in the user’s sidebar with its canvas. You hear when it stops or asks, so do not poll it. Steer it with session_send.',
  };
}
