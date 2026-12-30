import type { BotChildKind, BotDepth } from '@droidex/protocol';
import type { BotToolHandler } from './botMcpServer.js';
import type { BotHomeHost } from './BotRuntime.js';
import { branchOf } from './childBase.js';
import { lastDelivery } from './childDeliveries.js';
import type { BotChildLauncher, ChildStartInput } from './childLaunch.js';
import { messageChild, type ChildMessageInput } from './childMessages.js';
import { readChild } from './childStatus.js';
import type { ChildToolContext } from './childTools.js';
import { activeChild } from './botStore.js';
import type { BotDecisions } from './decisions.js';

// The agent that has a job runs helpers for it: agents on any harness, account
// and model, each with a brief and a worktree of its own. They are children like
// any other, so the user's accounts, quota and stops hold for them too. The tools
// are named as Home's, since the news about a helper names them.

interface HelperToolContext extends ChildToolContext {
  children: BotChildLauncher;
  host: BotHomeHost;
  decisions?: BotDecisions;
}

type HelperStartInput = Pick<
  ChildStartInput,
  'title' | 'brief' | 'doneWhen' | 'kind' | 'depth' | 'route' | 'from'
>;

export function helperToolHandlers(context: HelperToolContext): Record<string, BotToolHandler> {
  const { child: owner, children, decisions, host, service } = context;
  const { appSessionId: ownerChat, commitmentId } = owner;

  /** Checks the owner again at each step of a call, since a stop can end it meanwhile. */
  const currentOwner = (requireRuntime?: () => void) => {
    const requireCurrent = () => {
      requireRuntime?.();
      context.requireCurrent();
    };
    requireCurrent();
    if (owner.owner !== undefined)
      throw new Error(
        'You help another agent, so you have no helpers of your own. Say with ask what you would want one for.',
      );
    return requireCurrent;
  };

  const helperOf = (chat: unknown): string => {
    const helpers = service.peek(({ intents }) =>
      intents.flatMap(({ child }) => (child?.owner === ownerChat ? [child] : [])),
    );
    const helper = helpers.find(({ appSessionId }) => appSessionId === chat);
    if (helper) return helper.appSessionId;
    const yours = helpers.map(({ appSessionId, title }) => `${appSessionId} (${title})`);
    throw new Error(`Choose a helper you started: ${yours.join(', ') || 'there is none yet'}.`);
  };

  return {
    chat_start: (input, requireRuntime) => {
      const requireCurrent = currentOwner(requireRuntime);
      const { title, brief, doneWhen, kind, depth, route, from } =
        input as unknown as HelperStartInput;
      const branch = branchOf(owner);
      if (kind === 'implement' && branch === undefined)
        throw new Error(
          'Your folder is not in Git, so a helper would change the same files as you. Make the changes yourself, or start one that only reads.',
        );
      const start = from ?? branch;
      // It goes by itself as far as you do.
      const { autonomy } = service.peek((bot) => {
        const now = activeChild(bot, ownerChat) ?? owner;
        return now.pending ?? now;
      });
      return children.start(
        {
          commitmentId,
          owner: ownerChat,
          workspace: owner.workspaceGrant,
          title,
          brief,
          doneWhen,
          kind,
          depth,
          route,
          ...(start !== undefined && { from: start }),
          ...(kind === 'implement' && { autonomy }),
        },
        () => {
          requireCurrent();
          context.requireDispatch();
        },
      );
    },
    chat_read: async (input, requireRuntime) => {
      currentOwner(requireRuntime);
      const { waitsForYou, ...read } = await readChild(service, host, helperOf(input.chat));
      // A step it asks to take is Bot's to allow.
      return { ...read, ...(waitsForYou && { waitsForBot: waitsForYou.map(({ asks }) => asks) }) };
    },
    chat_message: async (input, requireRuntime) => {
      const requireCurrent = currentOwner(requireRuntime);
      const message = input as unknown as ChildMessageInput;
      helperOf(message.chat);
      // A call repeated in answer to the same words from Bot is one message.
      const turnId = `${ownerChat}:${lastDelivery(service, ownerChat)?.actionId ?? ''}`;
      return messageChild(
        { service, host, decisions, requireCurrent, byOwner: true },
        turnId,
        message,
      );
    },
    chat_stop: (input, requireRuntime) => {
      const requireCurrent = currentOwner(requireRuntime);
      return children.stop(helperOf(input.chat), requireCurrent, 'owner');
    },
    route: (input, requireRuntime) => {
      const requireCurrent = currentOwner(requireRuntime);
      const { kind, depth } = input as { kind: BotChildKind; depth: BotDepth };
      return children.route({ commitmentId, kind, depth }, requireCurrent);
    },
  };
}
