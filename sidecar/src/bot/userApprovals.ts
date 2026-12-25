import { isAutomationMutationTool, splitNamespacedTool } from '../automations/permissionPolicy.js';
import { gatePrompts } from '../projects/gateApproval.js';
import type { ProviderApprovalRequest } from '../providers/interactions.js';
import { botStepRunsUnreviewed } from './botMcpServer.js';
import type { BotService, ChatHandover } from './BotService.js';
import { HOME_AUTONOMY } from './botRoles.js';
import { botName, isPaused, type BotRecord } from './botStore.js';
import type { HomeToolContext } from './botTools.js';
import { allowBotStep, botGate } from './childSteps.js';
import type { BotInteractionPort } from './decisions.js';

export interface SessionApprovalInput {
  sessionId: string;
  requestId?: string;
  answer?: 'allow' | 'deny';
}

const NOT_THEIRS =
  "That is no open chat of the user's own. Your children's and a Project's approvals wait on the user's card.";

/**
 * What the user's own chats ask to do, answered by Bot for them: one request on
 * their word, or every ordinary step of a chat they handed to Bot. A step that
 * the gates hold, a plan and the use of an app stay on the card in the chat.
 */
export class UserApprovals {
  /** The chats where Bot allows steps now. */
  private allowing: ReadonlySet<string>;

  constructor(
    private readonly service: BotService,
    private readonly interactions: BotInteractionPort,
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
    const isAllowing = this.service.peek(allowingChats).has(chat);
    const own = isAllowing ? this.interactions.userChat(chat) : undefined;
    // While it plans, whatever it asks to do is the user's to weigh.
    if (!own || own.isPlanning || approval.request.app) return false;
    if (botStepRunsUnreviewed(approval.request.kind, approval.request.raw)) return true;
    return isJudged(approval) && allowBotStep(approval, { cwd: own.cwd }, HOME_AUTONOMY);
  }

  /** Everything the chat waits for approval of, whole, so that Bot judges the step and not its title. */
  waiting(chat: string) {
    const cwd = this.folderOf(chat);
    return this.interactions.pendingApprovals(chat).map((approval) => {
      const { requestId, title, detail, plan, diff } = approval.request;
      return {
        requestId,
        title,
        detail,
        ...(plan && { plan }),
        ...(diff && { diff }),
        onlyUser: isOnlyUsers(approval, cwd),
      };
    });
  }

  /** Settles one request on the user's word; false when it no longer waits. */
  async answer(chat: string, requestId: string, answer: 'allow' | 'deny'): Promise<boolean> {
    const cwd = this.folderOf(chat);
    const approval = this.interactions
      .pendingApprovals(chat)
      .find(({ request }) => request.requestId === requestId);
    if (!approval) return false;
    if (isOnlyUsers(approval, cwd))
      throw new Error(
        'Only the user answers this one, on the card in that chat. Tell them what it does and that it waits.',
      );
    const outcome = answer === 'allow' ? 'proceed_once' : 'refuse';
    if (!(await this.interactions.respondToApproval(chat, requestId, outcome))) return false;
    this.note(
      chat,
      answer === 'allow' ? 'allowed this step for you.' : 'declined this step for you.',
    );
    return true;
  }

  /** The user hands a chat to Bot, or takes it back. */
  async hand(chat: string, handover: ChatHandover, requireCurrent: () => void): Promise<void> {
    // One that is closed by now can still be taken back.
    if (handover.handled) this.folderOf(chat);
    await this.service.handleChat(chat, handover, requireCurrent);
  }

  private async allowWaiting(chat: string): Promise<void> {
    for (const approval of this.interactions.pendingApprovals(chat))
      if (this.allowStep(chat, approval))
        await this.interactions.respondToApproval(chat, approval.request.requestId, 'proceed_once');
  }

  private folderOf(chat: string): string {
    const own = this.interactions.userChat(chat);
    if (!own) throw new Error(NOT_THEIRS);
    return own.cwd;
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

function isOnlyUsers(approval: ProviderApprovalRequest, cwd: string): boolean {
  return (
    !!approval.request.app ||
    changesAutomation(approval) ||
    botGate(approval, { cwd, isAgreed: true }) !== 'none'
  );
}

/** Home tool: `session_approval`. */
export async function sessionApproval(
  { userApprovals, news, turn }: HomeToolContext,
  { sessionId, requestId, answer }: SessionApprovalInput,
  requireTurn: () => void,
) {
  requireTurn();
  if (!userApprovals) throw new Error('Approvals cannot be answered here.');
  if (!answer) return { sessionId, waiting: userApprovals.waiting(sessionId) };
  if (!requestId)
    throw new Error('Read what waits first, without an answer, and pass the requestId you mean.');
  requireUser(turn);
  const answered = await userApprovals.answer(sessionId, requestId, answer);
  if (answered) await news?.follow(sessionId, 'You answered it for the user.');
  return { sessionId, requestId, result: answered ? answer : 'no longer waiting' };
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
