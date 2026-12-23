import { activeChild, type BotDecision, type BotRecord } from './botStore.js';
import { childInScope, mayWork } from './childScope.js';

// A Bot chat's questions about using an app on the Mac (the `app-use`
// decisions). ComputerUse asks them, and only the user answers them.

export type AppUse = Extract<BotDecision['subject'], { kind: 'app-use' }>;

/** The step alone. What it types, on the lines below it, is for the user to read. */
function stepOf({ does }: AppUse): string {
  return does.split('\n')[0];
}

/** Who wants what, for the user and for Home. */
export function appUseAsked(
  { commitments }: Pick<BotRecord, 'commitments'>,
  { commitmentId }: BotDecision,
  subject: AppUse,
): string {
  const item = commitments.find((commitment) => commitment.commitmentId === commitmentId);
  const who = item ? `The agent on ${item.title}` : 'Bot';
  const step = stepOf(subject);
  return `${who} ${subject.lasting ? 'asks to' : 'wants to'} ${step.charAt(0).toLowerCase()}${step.slice(1)}`;
}

type Outcome = 'proceed_once' | 'proceed_always' | 'refuse';

/** The user's choice, as the chat that asked takes it. */
export function outcomeOf({ subject, settlement }: BotDecision): Outcome {
  const choice = settlement?.choice.kind;
  if (choice === 'deny') return 'refuse';
  const isLasting = choice === 'always' || (subject.kind === 'app-use' && subject.lasting);
  return isLasting ? 'proceed_always' : 'proceed_once';
}

/** What Home hears of an answer that came when no call of the agent waited for it. */
export function lateAnswer(
  { commitmentId }: BotDecision,
  subject: AppUse,
  outcome: Outcome,
): string {
  const isOwn = commitmentId === undefined;
  const asker = isOwn ? 'you' : `chat ${subject.chat}`;
  const again = isOwn
    ? 'Make the same call again'
    : 'Have it make the same call again, with chat_message';
  const without = isOwn ? 'Go on without it.' : 'Have it go on without that, with chat_message.';
  const heard = `to what ${asker} asked: ${stepOf(subject)}.`;
  switch (outcome) {
    case 'proceed_once':
      return `The user said yes, once, ${heard} ${again}, within 30 minutes.`;
    case 'proceed_always':
      return `The user said yes, from now on, ${heard} ${again}.`;
    case 'refuse':
      return `The user said no ${heard} ${without}`;
  }
}

/** What a chat that may ask the user now is bound to: a child to its commitment, Home to nothing. */
export function askerIn(
  bot: Readonly<BotRecord>,
  chat: string,
): Pick<BotDecision, 'commitmentId' | 'bindingEpoch'> | undefined {
  if (chat === bot.home.activeAppSessionId) return bot.paused ? undefined : {};
  const child = activeChild(bot, chat);
  return child && childInScope(bot, child) && mayWork(bot, child)
    ? { commitmentId: child.commitmentId, bindingEpoch: child.epoch }
    : undefined;
}
