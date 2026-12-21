import type { ClientCommand, SessionSummary } from '@droidex/protocol';

/**
 * A Bot Home segment or a Bot child, read from its summary so a restored one
 * counts too. Any one mark is enough: a summary missing the others is still
 * the Bot's, never an ordinary chat.
 */
export function isBotSummary(
  summary: Pick<SessionSummary, 'sessionPurpose' | 'startedBy' | 'botTools'>,
): boolean {
  return (
    summary.sessionPurpose === 'bot' ||
    summary.startedBy?.by === 'bot' ||
    summary.botTools !== undefined
  );
}

const MANAGED_BY_BOT = 'Bot manages this chat.';

/** The ordinary commands a Bot chat refuses, each with what to use instead. */
const BOT_REFUSALS: Partial<Record<ClientCommand['type'], string>> = {
  'approval.respond': `${MANAGED_BY_BOT} Settle its decision with bot.decision.settle.`,
  'question.respond': `${MANAGED_BY_BOT} Settle its decision with bot.decision.settle.`,
  'session.send': `${MANAGED_BY_BOT} Message Bot with bot.home.send or steer the work with bot.commitment.steer.`,
  'session.updateSettings': `${MANAGED_BY_BOT} Change Bot's settings with bot.home.updateSettings.`,
  'session.interrupt': `${MANAGED_BY_BOT} Stop it with bot.home.stop or bot.chat.stop.`,
  'session.close': `${MANAGED_BY_BOT} Stop it with bot.home.stop or bot.chat.stop.`,
  'session.repairApp': MANAGED_BY_BOT,
  'session.compact': MANAGED_BY_BOT,
  'session.fork': MANAGED_BY_BOT,
  'session.rename': MANAGED_BY_BOT,
  'chats.organize': MANAGED_BY_BOT,
};

/** Why `command` is refused on a Bot chat, or undefined when it may run. */
export function botRefusal(command: ClientCommand): string | undefined {
  return Object.hasOwn(BOT_REFUSALS, command.type) ? BOT_REFUSALS[command.type] : undefined;
}
