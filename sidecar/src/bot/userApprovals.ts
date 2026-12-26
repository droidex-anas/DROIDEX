import { isAutomationMutationTool, splitNamespacedTool } from '../automations/permissionPolicy.js';
import { gatePrompts } from '../projects/gateApproval.js';
import { mergesElsewhere } from '../projects/mergeBases.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { ghRunner, type GhRunner } from '../pullRequests/prSnapshot.js';
import { botStepRunsUnreviewed } from './botMcpServer.js';
import type { BotService, ChatHandover } from './BotService.js';
import { HOME_AUTONOMY } from './botRoles.js';
import { activeChild, botName, isPaused, type BotDecision, type BotRecord } from './botStore.js';
import type { HomeToolContext } from './botTools.js';
import { allowedMerges, botMerges, mayRun } from './childSteps.js';
import { afterPutOff, decisionsOf, isForHome, type BotInteractionPort } from './decisions.js';

export interface SessionApprovalInput {
  sessionId: string;
  requestId?: string;
  answer?: 'allow' | 'deny';
}

const NOT_THEIRS =
  "That is no open chat of the user's own and no child of yours. A Project's approvals wait on the user's card.";

/**
 * What the user's own chats ask to do, answered by Bot for them: one request on
 * their word, or every ordinary step of a chat they handed to Bot. A step that
 * the gates hold, a plan and the use of an app stay on the card in the chat.
 * Bot also answers here what its own children ask of it, and may put off a child's
 * step that waits for the user, so that the child goes on without it.
 */
export class UserApprovals {
  /** The chats where Bot allows steps now. */
  private allowing: ReadonlySet<string>;

  constructor(
    private readonly service: BotService,
    private readonly interactions: BotInteractionPort,
    private readonly gh: GhRunner = ghRunner(),
  ) {
    this.allowing = service.peek(allowingChats);
  }

  /**
   * Called after every store commit. A handover can end with its commitment, and
   * a pause holds it, so wherever the change came from, the chat says whether Bot
   * allows its steps, and what waits there goes on once it does.
   */
  committed(): void {
    const before = this.allowing;
    this.allowing = this.service.peek(allowingChats);
    for (const chat of before)
      if (!this.allowing.has(chat)) this.note(chat, 'no longer allows steps here.');
    for (const chat of this.allowing) {
      if (before.has(chat)) continue;
      this.note(chat, 'now allows ordinary steps here.');
      this.allowWaiting(chat).catch((error: unknown) => {
        console.error(`Bot could not allow what waits in ${chat}`, error);
      });
    }
  }

  /** Whether a step in a chat that the user handed to Bot runs without them. */
  allowStep(chat: string, approval: ProviderApprovalRequest): boolean {
    return this.allowedMerges(chat, approval)?.length === 0;
  }

  /** What a step merges, when only that can keep it from running in a chat that the user handed to Bot. */
  private allowedMerges(chat: string, approval: ProviderApprovalRequest) {
    const isAllowing = this.service.peek(allowingChats).has(chat);
    const own = isAllowing ? this.interactions.userChat(chat) : undefined;
    // While it plans, whatever it asks to do is the user's to weigh.
    if (!own || own.isPlanning || approval.request.app) return undefined;
    if (botStepRunsUnreviewed(approval.request.kind, approval.request.raw)) return [];
    return isJudged(approval)
      ? allowedMerges(approval, { cwd: own.cwd }, HOME_AUTONOMY)
      : undefined;
  }

  /** Everything the chat waits for approval of, whole, so that Bot judges the step and not its title. */
  waiting(chat: string) {
    const isOnlyUsers = this.judge(chat);
    return Promise.all(
      this.interactions.pendingApprovals(chat).map(async (approval) => {
        const { requestId, title, detail, plan, diff } = approval.request;
        return {
          requestId,
          title,
          detail,
          ...(plan && { plan }),
          ...(diff && { diff }),
          onlyUser: await isOnlyUsers(approval),
        };
      }),
    );
  }

  /**
   * Settles one request, in a chat of the user's on their word. Undefined when it no longer waits,
   * and with the user's card when that was put off.
   */
  async answer(
    chat: string,
    requestId: string,
    answer: 'allow' | 'deny',
    requireCurrent: () => void,
  ): Promise<{ putOff?: BotDecision } | undefined> {
    const isOnlyUsers = this.judge(chat);
    const approval = this.interactions
      .pendingApprovals(chat)
      .find(({ request }) => request.requestId === requestId);
    if (!approval) return undefined;
    let putOff: BotDecision | undefined;
    if (await isOnlyUsers(approval)) {
      const card = this.childsCard(chat, requestId);
      putOff = answer === 'deny' ? card : undefined;
      if (!putOff)
        throw new Error(
          card
            ? 'Only the user can allow this one, on its card. Do not wait for them: deny it, which puts it off. The card stays with them for a yes later, and the child goes on.'
            : 'Only the user can allow this one, on its card. Tell them what it does, and go on with what does not need it.',
        );
      requireCurrent();
      // The user may answer it at the same moment, and then their answer stands.
      if (!(await this.service.putOff(putOff.id, 'home'))) return undefined;
    } else requireCurrent();
    const outcome = answer === 'allow' ? 'proceed_once' : 'refuse';
    if (!(await this.interactions.respondToApproval(chat, requestId, outcome))) return undefined;
    const forWhom = this.interactions.userChat(chat) ? ' for you' : '';
    this.note(chat, `${answer === 'allow' ? 'allowed' : 'declined'} this step${forWhom}.`);
    return { ...(putOff && { putOff }) };
  }

  /** The user's card for a step of a child, which Bot may put off. One about an app is only theirs. */
  private childsCard(chat: string, requestId: string): BotDecision | undefined {
    return this.service.peek(
      (bot) =>
        activeChild(bot, chat) &&
        decisionsOf(bot, chat).find(
          ({ subject }) => subject.kind === 'native-permission' && subject.requestId === requestId,
        ),
    );
  }

  /** The user hands a chat to Bot, or takes it back. */
  async hand(chat: string, handover: ChatHandover, requireCurrent: () => void): Promise<void> {
    // One that is closed by now can still be taken back.
    if (handover.handled && !this.interactions.userChat(chat)) throw new Error(NOT_THEIRS);
    await this.service.handleChat(chat, handover, requireCurrent);
  }

  /** Lets what waits in a chat go on, or this one request of it, as far as it needs no user. */
  async allowWaiting(chat: string, requestId?: string): Promise<void> {
    for (const approval of this.interactions.pendingApprovals(chat))
      if (
        (requestId === undefined || approval.request.requestId === requestId) &&
        (await mayRun(this.gh, () => this.allowedMerges(chat, approval)))
      )
        await this.interactions.respondToApproval(chat, approval.request.requestId, 'proceed_once');
  }

  /** Tells which requests of a chat only the user answers. */
  private judge(chat: string): (approval: ProviderApprovalRequest) => Promise<boolean> {
    const users = this.interactions.userChat(chat);
    if (users)
      return async (approval) => {
        if (approval.request.app || changesAutomation(approval)) return true;
        const merges = botMerges(approval, { cwd: users.cwd, isAgreed: true });
        return !merges || !(await mergesElsewhere(this.gh, merges));
      };
    if (!this.service.peek((bot) => activeChild(bot, chat))) throw new Error(NOT_THEIRS);
    // BotDecisions sorted it when the child asked.
    return ({ request }) =>
      Promise.resolve(!this.service.peek((bot) => isForHome(bot, chat, request.requestId)));
  }

  private note(chat: string, did: string): void {
    this.interactions.note(chat, `${this.service.peek(botName)} ${did}`);
  }
}

/** The chats the user handed to Bot, less those for a commitment that is paused. Paused itself, it allows nothing. */
function allowingChats(bot: Readonly<BotRecord>): ReadonlySet<string> {
  const allowing = bot.chatWatches.filter(
    ({ handled, commitmentId }) => handled && !isPaused(bot, commitmentId),
  );
  return new Set(allowing.map(({ chat }) => chat));
}

/**
 * Whether the gates read what the step does. The user's chats have servers of
 * their own, and of a call to one of those the gates know only the tool's name.
 * A tool of no known kind can pass for an edit because it names a file.
 */
function isJudged(approval: ProviderApprovalRequest): boolean {
  return (
    approval.request.kind !== 'other' &&
    gatePrompts(approval).every(
      ({ toolKind }) => toolKind !== undefined && toolKind !== 'mcp' && toolKind !== 'other',
    )
  );
}

/** Whether any part of the step does. An automation can run at High later, with nobody there to ask. */
function changesAutomation(approval: ProviderApprovalRequest): boolean {
  return gatePrompts(approval).some(({ mcpServer, mcpTool = '' }) => {
    const { serverName, toolName } = splitNamespacedTool(mcpTool, mcpServer);
    return isAutomationMutationTool(mcpServer ?? serverName, toolName);
  });
}

/** Home tool: `session_approval`. */
export async function sessionApproval(
  { userApprovals, news, service, turn }: HomeToolContext,
  { sessionId, requestId, answer }: SessionApprovalInput,
  requireTurn: () => void,
) {
  requireTurn();
  if (!userApprovals) throw new Error('Approvals cannot be answered here.');
  if (!answer) return { sessionId, waiting: await userApprovals.waiting(sessionId) };
  if (!requestId)
    throw new Error('Read what waits first, without an answer, and pass the requestId you mean.');
  const isChild = service.peek((bot) => activeChild(bot, sessionId)) !== undefined;
  const requireCurrent = () => {
    requireTurn();
    if (!isChild) requireUser(turn);
  };
  requireCurrent();
  const answered = await userApprovals.answer(sessionId, requestId, answer, requireCurrent);
  if (answered && !isChild) await news?.follow(sessionId, 'You answered it for the user.');
  return {
    sessionId,
    requestId,
    result: answered ? answer : 'no longer waiting',
    ...(answered?.putOff && { next: afterPutOff(answered.putOff) }),
  };
}

/** Home tool: `session_handover`. */
export async function sessionHandover(
  { userApprovals, service, turn }: HomeToolContext,
  { sessionId, ...handover }: ChatHandover & { sessionId: string },
  requireTurn: () => void,
) {
  requireTurn();
  if (!userApprovals) throw new Error('Chats cannot be handed over here.');
  if (handover.handled) requireUser(turn);
  await userApprovals.hand(sessionId, handover, requireTurn);
  return {
    handled: service.peek(({ chatWatches }) =>
      chatWatches.filter((watch) => watch.handled).map(({ chat }) => chat),
    ),
  };
}

function requireUser(turn: HomeToolContext['turn']): void {
  if (!turn()?.messageIds?.length)
    throw new Error('Only the user decides this, and this turn answers no message of theirs.');
}
