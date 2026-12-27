import { randomUUID } from 'node:crypto';
import type { Autonomy, BotLogin, ProviderKind, ReasoningEffort } from '@droidex/protocol';
import type { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import { canonicalPath } from '../filesystemPaths.js';
import type { SessionManager } from '../SessionManager.js';
import { botMessage } from '../sidebar/botMessage.js';
import { chatSettings } from '../sidebar/chatSettings.js';
import { botName } from './botStore.js';
import type { HomeToolContext } from './botTools.js';
import { userWords } from './homeConversation.js';
import { enterFolder, requireLogin } from './projectTools.js';

// A chat or Design session Bot starts for the user. It is the user's own from
// then on, in their sidebar, and Bot follows it like any chat.

export interface SessionInput {
  title: string;
  prompt: string;
  /** Words from the user's message to Bot that this chat is for. */
  userSaid?: string;
  login: BotLogin;
  model?: string;
  effort?: ReasoningEffort;
  autonomy?: Autonomy;
  folder?: string;
}

interface UserChat extends SessionInput {
  autonomy: Autonomy;
  /** Makes it a Design session, on the canvas of this name or a new one under its title. */
  canvas?: { name?: string };
}

export interface DesignInput {
  title: string;
  brief: string;
  harness: ProviderKind;
  model?: string;
  effort?: ReasoningEffort;
  canvas?: string;
  folder?: string;
}

/** Opens it, with `prompt` sent as it is. */
export type StartUserChat = (
  chat: Omit<UserChat, 'userSaid'>,
  requireCurrent: () => void,
) => Promise<{ sessionId: string }>;

export function userChatStarter(
  manager: Pick<
    SessionManager,
    'chatLaunches' | 'chatOrganization' | 'chatProviderCatalog' | 'readAltCatalog'
  >,
  canvases: () => Promise<Pick<CanvasWorkspace, 'listCanvases'>>,
): StartUserChat {
  const isOpen = (folder: string) =>
    manager.chatOrganization.workspaces().some((path) => canonicalPath(path) === folder);
  return async (chat, requireCurrent) => {
    const { title, prompt, login, model, effort, autonomy, folder, canvas } = chat;
    if (folder !== undefined && !isOpen(folder))
      throw new Error(
        `${folder} is not open in the user’s sidebar, so they would not see the session there. Leave folder out, or ask them to open it.`,
      );
    const canvasId = canvas?.name === undefined ? null : canvasNamed(await canvases(), canvas.name);
    const { provider: harness, droidProfile: profile } = login;
    const settings = await chatSettings(
      { autonomy, folder: '' },
      { title, prompt, harness, profile, model, effort, folder },
      {
        catalog: () => manager.chatProviderCatalog(),
        altCatalog: (droidProfile) => manager.readAltCatalog(droidProfile),
      },
    );
    requireCurrent();
    const session = await manager.chatLaunches.create(
      {
        ...settings,
        prompt,
        ...(canvas && { canvas: { canvasId, name: title, mutationId: randomUUID() } }),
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

async function startUserChat(
  context: HomeToolContext,
  { userSaid, ...chat }: UserChat,
  kind: string,
  requireTurn: () => void,
): Promise<string> {
  requireTurn();
  const { host, news, service } = context;
  const homeChat = service.peek((bot) => bot.home.activeAppSessionId);
  if (!host || !news || !homeChat) throw new Error(`A ${kind} cannot be started here.`);
  requireLogin(context, chat.login);
  // Checked before the folder, since entering one lets Bot work there from then on.
  const prompt = service.peek((bot) =>
    botMessage(
      { name: botName(bot), chat: homeChat },
      chat.prompt,
      userSaid === undefined ? undefined : userWords(bot, userSaid),
    ),
  );
  const folder =
    chat.folder === undefined ? undefined : await enterFolder(context, chat.folder, requireTurn);
  const { sessionId } = await host.startUserChat({ ...chat, folder, prompt }, requireTurn);
  await news.follow(sessionId, `You started this ${kind}: ${chat.title}`);
  return sessionId;
}

const FOLLOWED =
  'You hear when it stops or asks, so do not poll it. Go on with it through session_send.';

/** One that goes ahead by itself up to `medium`. Only the user has a chat of theirs do all it wants. */
export async function startSession(
  context: HomeToolContext,
  { autonomy = 'medium', ...session }: SessionInput,
  requireTurn: () => void,
) {
  const sessionId = await startUserChat(
    context,
    { ...session, autonomy },
    'chat of theirs',
    requireTurn,
  );
  return { sessionId, next: `It is in the user’s sidebar. ${FOLLOWED}` };
}

export async function startDesign(
  context: HomeToolContext,
  { brief, harness, canvas, ...design }: DesignInput,
  requireTurn: () => void,
) {
  const sessionId = await startUserChat(
    context,
    {
      ...design,
      prompt: brief,
      login: { provider: harness },
      // Reading and drawing never ask. Any other step asks the user, in their session.
      autonomy: 'low',
      canvas: { name: canvas },
    },
    'Design session',
    requireTurn,
  );
  return { sessionId, next: `It is in the user’s sidebar with its canvas. ${FOLLOWED}` };
}
