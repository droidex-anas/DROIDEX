import { createHash } from 'node:crypto';
import { objectValue } from '../values.js';
import type { BotService } from './BotService.js';
import type { BotIntent } from './botStore.js';

// What Bot handed each child, and what of it a report has answered, read from
// the recorded briefs, messages and fixes.

/** Names Home's message to a child. */
export const MESSAGE_ACTION = 'chat_message';

/** Names a fix for the chat's own pull request, which DROIDEX hands over by itself. */
export const FIX_ACTION = 'pr_fix';

/** Messages and fixes whose hand-over has started and whose receipt is not saved yet, by actionId. */
const handingOver = new WeakMap<BotService, Set<string>>();

export function handoversOf(service: BotService): Set<string> {
  let started = handingOver.get(service);
  if (!started) handingOver.set(service, (started = new Set()));
  return started;
}

/** The question id a child's `ask` call returned; childTools hands it out. */
export function askQuestionId(actionId: string): string {
  return `q_${createHash('sha256').update(actionId).digest('hex').slice(0, 32)}`;
}

/**
 * The brief or message Bot last handed `chat`, which its next report answers.
 * A message whose hand-over has started counts: its receipt is saved only
 * after the child's turn may have started reporting. One merely reserved does
 * not, so the turn it interrupts cannot report against it.
 */
export function lastDelivery(service: BotService, chat: string): BotIntent | undefined {
  const started = handingOver.get(service);
  return service.peek(({ intents }) =>
    intents.findLast(
      (intent) =>
        isDeliveryTo(intent, chat) ||
        (intent.state === 'queued' && started?.has(intent.actionId) && isMessageTo(intent, chat)),
    ),
  );
}

function isMessageTo({ actionId, destination }: BotIntent, chat: string): boolean {
  const isMessage =
    actionId.startsWith(`${MESSAGE_ACTION}:`) || actionId.startsWith(`${FIX_ACTION}:`);
  return isMessage && objectValue(destination)?.chat === chat;
}

function isDeliveryTo(intent: BotIntent, chat: string): boolean {
  return (
    intent.child?.appSessionId === chat ||
    (isMessageTo(intent, chat) && (intent.state === 'delivered' || intent.state === 'unknown'))
  );
}

/**
 * The brief or arrived message Bot last handed `chat`, when no report answers
 * it. Read from the store, so a crash cannot hide it: the child's turn may have
 * ended without a report. A report answers the delivery it recorded, so one the
 * interrupted turn sent on its way out does not answer its replacement.
 */
export function awaitedDelivery(
  intents: readonly BotIntent[],
  chat: string,
): BotIntent | undefined {
  const last = intents.findLast((intent) => isDeliveryTo(intent, chat));
  return last && !isAnswered(intents, chat, last.actionId) ? last : undefined;
}

/** Whether a report of `chat` answers this delivery. */
export function isAnswered(
  intents: readonly BotIntent[],
  chat: string,
  deliveryActionId: string,
): boolean {
  return intents.some(
    ({ actionId, destination }) =>
      actionId.startsWith(`child:${chat}:`) &&
      actionId.includes(':report:') &&
      objectValue(destination)?.answers === deliveryActionId,
  );
}

/** The id of the question from `chat` that Bot has not answered: the last thing between them. */
export function openQuestion(intents: readonly BotIntent[], chat: string): string | undefined {
  const native = `question:${chat}:`;
  const isAsk = (actionId: string) =>
    actionId.startsWith(`child:${chat}:`) && actionId.includes(':ask:');
  const last = intents.findLast(
    (intent) =>
      isDeliveryTo(intent, chat) || intent.actionId.startsWith(native) || isAsk(intent.actionId),
  )?.actionId;
  if (last?.startsWith(native)) return last.slice(native.length);
  return last !== undefined && isAsk(last) ? askQuestionId(last) : undefined;
}
