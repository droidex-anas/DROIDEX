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

export const MANAGED_BY_BOT = 'Bot manages this chat.';

/** Where to go instead, for the ordinary commands a person is likeliest to try on a Bot chat. */
const BOT_REFUSALS: Partial<Record<ClientCommand['type'], string>> = {
  'approval.respond': `${MANAGED_BY_BOT} Settle its decision with bot.decision.settle.`,
  'question.respond': `${MANAGED_BY_BOT} Settle its decision with bot.decision.settle.`,
  'session.send': `${MANAGED_BY_BOT} Message Bot with bot.home.send or steer the work with bot.commitment.steer.`,
  'session.updateSettings': `${MANAGED_BY_BOT} Change Bot's settings with bot.home.updateSettings.`,
  'session.interrupt': `${MANAGED_BY_BOT} Stop it with bot.home.stop or bot.chat.stop.`,
  'session.close': `${MANAGED_BY_BOT} Stop it with bot.home.stop or bot.chat.stop.`,
};

/** Why an ordinary command is refused on a Bot chat. Every one is: the Bot reaches its chats itself. */
export function botRefusal(command: ClientCommand): string {
  return BOT_REFUSALS[command.type] ?? MANAGED_BY_BOT;
}

/** The chat an ordinary command acts on: its own, or for a native child, its parent's. */
export function commandTarget(command: ClientCommand): string | undefined {
  if ('appSessionId' in command && typeof command.appSessionId === 'string')
    return command.appSessionId;
  if ('parentAppSessionId' in command && typeof command.parentAppSessionId === 'string')
    return command.parentAppSessionId;
  return undefined;
}
