import { randomUUID } from 'node:crypto';
import type {
  Autonomy,
  BotLogin,
  DroidProfile,
  ProviderKind,
  ReasoningEffort,
} from '@droidex/protocol';
import type { CanvasWorkspace } from '../canvas/CanvasWorkspace.js';
import { canonicalPath } from '../filesystemPaths.js';
import { repositoryRoot } from '../gitWorktrees.js';
import { createThreadWorkspace } from '../projects/threadWorkspace.js';
import type { SessionManager } from '../SessionManager.js';
import { botMessage } from '../sidebar/botMessage.js';
import { cappedNote, chatSettings, teammateSettings } from '../sidebar/chatSettings.js';
import { discardWorktree } from '../sidebar/spawnedChats.js';
import { botName } from './botStore.js';
import { branchBase } from './childBase.js';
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
  /** Undefined only with a teammate, which has its own. */
  login?: BotLogin;
  model?: string;
  effort?: ReasoningEffort;
  autonomy?: Autonomy;
  /** The name of a saved teammate to do it, at the autonomy the user gave that. */
  teammate?: string;
  folder?: string;
  /** Has it work in a checkout of its own, on this new branch. */
  worktree?: { branch: string; from?: string };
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

interface StartedChat {
  sessionId: string;
  /** Its own checkout. */
  worktree?: { folder: string; branch: string; startsAt: string };
  /** The effort a teammate runs at, and why that is less than Bot asked for. */
  effort?: ReasoningEffort;
  note?: string;
}

/** Opens it, with `prompt` sent as it is. `requireCurrent` also refuses an account Bot may not use. */
export type StartUserChat = (
  chat: Omit<UserChat, 'userSaid'>,
  requireCurrent: (login: BotLogin) => void,
) => Promise<StartedChat>;

export function userChatStarter(
  manager: Pick<
    SessionManager,
    | 'chatLaunches'
    | 'chatOrganization'
    | 'chatProviderCatalog'
    | 'harnessLimits'
    | 'readAltCatalog'
    | 'teammates'
  >,
  canvases: () => Promise<Pick<CanvasWorkspace, 'listCanvases'>>,
): StartUserChat {
  const isOpen = (folder: string) =>
    manager.chatOrganization.workspaces().some((path) => canonicalPath(path) === folder);
  return async (chat, requireCurrent) => {
    const { title, prompt, login, model, effort, autonomy, folder, worktree, canvas } = chat;
    if (folder !== undefined && !isOpen(folder))
      throw new Error(
        `${folder} is not open in the user’s sidebar, so they would not see the session there. Leave folder out, or ask them to open it.`,
      );
    const canvasId = canvas?.name === undefined ? null : canvasNamed(await canvases(), canvas.name);
    const teammate =
      chat.teammate === undefined ? undefined : manager.teammates.named(chat.teammate);
    const starter = { autonomy, folder: '' };
    const wanted = {
      title,
      prompt,
      harness: login?.provider,
      profile: login?.droidProfile,
      model,
      effort,
      folder,
      worktree: worktree?.branch,
    };
    const catalogs = {
      catalog: () => manager.chatProviderCatalog(),
      altCatalog: (droidProfile: DroidProfile) => manager.readAltCatalog(droidProfile),
    };
    const settings = teammate
      ? await teammateSettings(teammate, starter, wanted, catalogs, manager.harnessLimits)
      : await chatSettings(starter, wanted, catalogs);
    const check = () => {
      requireCurrent(settings);
    };
    check();
    const open = async (cwd: string) => {
      const session = await manager.chatLaunches.create(
        {
          ...settings,
          cwd,
          prompt,
          ...(teammate && {
            teammate: { id: teammate.id, name: teammate.name, look: teammate.look },
          }),
          ...(canvas && { canvas: { canvasId, name: title, mutationId: randomUUID() } }),
        },
        () => {
          check();
          return Promise.resolve();
        },
      );
      if (session === undefined) throw new Error('The session was closed before it started.');
      if (!session)
        throw new Error(
          'DROIDEX could not open another session now. Try again once one of the open ones finishes.',
        );
      if (!teammate) return { sessionId: session.appSessionId };
      const note = cappedNote(teammate, effort);
      return {
        sessionId: session.appSessionId,
        ...(settings.reasoningEffort && { effort: settings.reasoningEffort }),
        ...(note !== undefined && { note }),
      };
    };
    const { cwd } = settings;
    if (!worktree) return open(cwd);

    if (!(await repositoryRoot(cwd)))
      throw new Error(`${cwd} is not in a Git repository. Leave worktree out.`);
    const { commit, name: startsAt } = await branchBase(cwd, worktree.from, []);
    check();
    const { branch } = worktree;
    const base = { base: commit, withoutHooks: true } as const;
    const checkout = await createThreadWorkspace({ cwd, title, branch, ...base });
    try {
      const started = await open(checkout.cwd);
      return { ...started, worktree: { folder: checkout.cwd, branch: checkout.branch, startsAt } };
    } catch (error) {
      await discardWorktree(cwd, checkout);
      throw error;
    }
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
): Promise<StartedChat> {
  requireTurn();
  const { host, news, service } = context;
  const homeChat = service.peek((bot) => bot.home.activeAppSessionId);
  if (!host || !news || !homeChat) throw new Error(`A ${kind} cannot be started here.`);
  if (chat.login) requireLogin(context, chat.login);
  else if (chat.teammate === undefined) throw new Error('login is required without a teammate.');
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
  const started = await host.startUserChat({ ...chat, folder, prompt }, (login) => {
    requireTurn();
    requireLogin(context, login);
  });
  await news.follow(started.sessionId, `You started this ${kind}: ${chat.title}`);
  return started;
}

const FOLLOWED =
  'You hear when it stops or asks, so do not poll it. Go on with it through session_send.';

/** One that goes ahead by itself up to `medium`. Only the user has a chat of theirs do all it wants. */
export async function startSession(
  context: HomeToolContext,
  { autonomy = 'medium', ...session }: SessionInput,
  requireTurn: () => void,
) {
  const started = await startUserChat(
    context,
    { ...session, autonomy },
    'chat of theirs',
    requireTurn,
  );
  const place = session.teammate === undefined ? 'in the user’s sidebar' : 'on the Teammates page';
  return { ...started, next: `It is ${place}. ${FOLLOWED}` };
}

export async function startDesign(
  context: HomeToolContext,
  { brief, harness, canvas, ...design }: DesignInput,
  requireTurn: () => void,
) {
  const { sessionId } = await startUserChat(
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
