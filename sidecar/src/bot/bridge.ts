import { isDeepStrictEqual } from 'node:util';
import type { BotCommand, BotReply } from '@droidex/protocol';
import { botDecisionSettledSchema } from '@droidex/protocol/wire';
import { errMsg } from '../errors.js';
import type { BotRuntime } from './BotRuntime.js';
import { BotMutationError, type BotService } from './BotService.js';
import { decisionView } from './decisions.js';

const KEPT_REQUESTS = 128;

export interface OpenBot {
  runtime: BotRuntime;
  service: BotService;
}

interface Request {
  command: BotCommand;
  reply: Promise<BotReply>;
  settled: boolean;
}

export interface BotCommandHandler {
  handle: (command: BotCommand) => Promise<BotReply>;
  /** Resolves once every admitted command has its reply. */
  settled: () => Promise<void>;
}

/**
 * Answers `bot.*` commands, already validated at the bridge. A request id sent
 * twice with the same command gets the first reply again instead of running
 * twice. Only the last requests are remembered; the store keeps one repeated
 * later, or after a restart, from acting twice. Nothing new runs once shutdown
 * starts.
 */
export function createBotCommandHandler(
  ready: () => Promise<OpenBot>,
  isShuttingDown: () => boolean,
): BotCommandHandler {
  const requests = new Map<string, Request>();
  const handle = (command: BotCommand): Promise<BotReply> => {
    const { requestId } = command;
    const known = requests.get(requestId);
    if (known) {
      return isDeepStrictEqual(known.command, command)
        ? known.reply
        : Promise.resolve(refused(requestId, 'That request id was used for another command.'));
    }
    if (isShuttingDown())
      return Promise.resolve(failed(requestId, 'unavailable', 'DROIDEX is shutting down.'));
    for (const [id, { settled }] of requests) {
      if (requests.size < KEPT_REQUESTS) break;
      if (settled) requests.delete(id);
    }
    if (requests.size >= KEPT_REQUESTS)
      return Promise.resolve(refused(requestId, 'Too many Bot requests are still running.'));
    const reply = ready()
      .then((bot) => run(bot, command))
      .catch((error: unknown) => failure(command, error));
    const request: Request = { command, reply, settled: false };
    requests.set(requestId, request);
    void reply.then(() => {
      request.settled = true;
    });
    return reply;
  };
  return {
    handle,
    settled: async () => {
      await Promise.all([...requests.values()].map(({ reply }) => reply));
    },
  };
}

async function run({ runtime, service }: OpenBot, command: BotCommand): Promise<BotReply> {
  const { requestId } = command;
  const committed = async (seq: Promise<number>): Promise<BotReply> => ({
    type: 'bot.result',
    requestId,
    ok: true,
    seq: await seq,
  });
  switch (command.type) {
    case 'bot.open':
      return { type: 'bot.snapshot', requestId, snapshot: await runtime.open() };
    case 'bot.snapshot':
      return {
        type: 'bot.snapshot',
        requestId,
        snapshot: command.current ? service.snapshot() : await runtime.snapshot(),
      };
    case 'bot.home.read':
      return { type: 'bot.home.page', requestId, ...runtime.homeMessages(command.before) };
    case 'bot.home.send':
      return {
        type: 'bot.home.queued',
        requestId,
        messageId: await runtime.send(command.text, requestId, command.task),
      };
    case 'bot.home.withdraw':
      return committed(runtime.withdraw(command.messageId));
    case 'bot.home.stop':
      return committed(runtime.stopHome(requestId));
    case 'bot.home.react':
      return committed(service.reactToBot(command.messageId, command.reaction));
    case 'bot.home.updateSettings':
      return { type: 'bot.home.settings', ...(await runtime.updateHomeSettings(command)) };
    case 'bot.activity.list':
      return { type: 'bot.activity.rows', requestId, ...runtime.activity(command.status) };
    case 'bot.activity.read':
      return {
        type: 'bot.activity.detail',
        requestId,
        ...runtime.commitment(command.commitmentId),
      };
    case 'bot.files.list':
      return { type: 'bot.files.rows', requestId, ...runtime.files() };
    case 'bot.files.open':
      return { type: 'bot.files.opened', requestId, ...runtime.openFile(command.ref) };
    case 'bot.profile.update':
      return committed(runtime.updateProfile(command.expectedRevision, command.changes));
    case 'bot.instructions.update':
      return committed(service.updateInstructions(command.expectedRevision, command.text));
    case 'bot.memory.update':
      return committed(service.updateMemory(command.expectedRevision, command.items));
    case 'bot.reminder.cancel':
      return committed(service.cancelReminder(command.reminderId));
    case 'bot.delegation.update':
      return committed(runtime.updateDelegation(command.expectedRevision, command.delegation));
    case 'bot.rules.update':
      return committed(service.updateRules(command.expectedRevision, command.rules));
    case 'bot.pause':
      return committed(runtime.setPaused(true, requestId));
    case 'bot.resume':
      return committed(runtime.setPaused(false, requestId));
    case 'bot.restart':
      return committed(runtime.restart(requestId));
    case 'bot.commitment.cancel':
      return committed(runtime.cancelCommitment(command.commitmentId, command.revision));
    case 'bot.commitment.pause':
      return committed(runtime.pauseCommitment(command.commitmentId, command.revision));
    case 'bot.commitment.resume':
      return committed(runtime.resumeCommitment(command.commitmentId, command.revision));
    case 'bot.commitment.steer':
      return committed(
        runtime.steerCommitment(command.commitmentId, command.revision, command.text, requestId),
      );
    case 'bot.chat.read':
      return {
        type: 'bot.chat.page',
        requestId,
        chat: command.chat,
        ...(await runtime.readChat(command.chat, command.before)),
      };
    case 'bot.chat.updateSettings':
      return { type: 'bot.chat.settings', ...(await runtime.updateChatSettings(command)) };
    case 'bot.chat.stop':
      return committed(runtime.stopChat(command.chat, command.epoch));
    case 'bot.decision.settle':
      return settleDecision(runtime, service, command);
    case 'bot.proposal.answer':
      return committed(runtime.answerProposal(command.messageId, command.answer));
  }
}

async function settleDecision(
  runtime: BotRuntime,
  service: BotService,
  command: Extract<BotCommand, { type: 'bot.decision.settle' }>,
): Promise<BotReply> {
  const { requestId, decisionId, revision, choice } = command;
  const settling = await runtime.settleDecision(decisionId, revision, choice, requestId);
  const { seq, policyRevision } = service.peek((bot) => bot);
  const decision = decisionView(settling, policyRevision);
  const settled = { type: 'bot.decision.settled' as const, requestId, seq, decision };
  // The choice can be recorded without settling it, as when the policy it was made under is gone.
  return botDecisionSettledSchema.safeParse(settled).success
    ? settled
    : refused(requestId, `That decision is ${decision.state}, so this choice did not settle it.`);
}

function refused(requestId: string, message: string): BotReply {
  return failed(requestId, 'refused', message);
}

function failed(requestId: string, code: 'refused' | 'unavailable', message: string): BotReply {
  return { type: 'bot.result', requestId, ok: false, code, message };
}

function failure({ type, requestId }: BotCommand, error: unknown): BotReply {
  if (error instanceof BotMutationError) {
    const { code, message, current } = error;
    return {
      type: 'bot.result',
      requestId,
      ok: false,
      code,
      message,
      ...(current && { current }),
    };
  }
  console.error(`Bot could not run ${type}`, error);
  return failed(requestId, 'unavailable', errMsg(error) || 'Bot is unavailable.');
}
