import { objectValue } from '../values.js';
import type { BotInboxItem, BotIntent, BotRecord } from './botStore.js';

const WORKER_ASK = 'worker:';
const WORKER_ANSWER = `answer:${WORKER_ASK}`;

/** Identifies one teammate ask from a Bot worker (`chat`). */
export const workerAskId = (chat: string, id: string) => `${WORKER_ASK}${chat}:${id}`;

/** The Bot worker a teammate ask belongs to, or undefined for Bot's own chat. */
export function workerOfAsk(ask: string): string | undefined {
  if (!ask.startsWith(WORKER_ASK)) return undefined;
  const rest = ask.slice(WORKER_ASK.length);
  const sep = rest.lastIndexOf(':');
  return sep > 0 ? rest.slice(0, sep) : undefined;
}

/** Whether an inbox item carries a teammate's answer to a Bot worker. */
export function isWorkerAnswer({ key }: Pick<BotInboxItem, 'key'>): boolean {
  return key?.startsWith(WORKER_ANSWER) ?? false;
}

/** The teammate name recorded on a worker-ask intent. */
export function workerAskTeammate(intent: Pick<BotIntent, 'destination'>): string {
  const name = objectValue(intent.destination)?.teammate;
  return typeof name === 'string' ? name : 'a teammate';
}

/** A teammate that `chat` asked and is still waiting to hear back from. */
export function teammateAtWork(bot: Readonly<BotRecord>, chat: string): string | undefined {
  const intent = bot.intents.find(
    ({ actionId, state }) => state === 'queued' && workerOfAsk(actionId) === chat,
  );
  return intent ? workerAskTeammate(intent) : undefined;
}

/** Ends open teammate asks for a worker that was stopped, so late answers change nothing. */
export function cancelWorkerAsks(draft: BotRecord, chat: string): void {
  for (const intent of draft.intents) {
    if (intent.state === 'queued' && workerOfAsk(intent.actionId) === chat)
      intent.state = 'cancelled';
  }
}
