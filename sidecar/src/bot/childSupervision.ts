import { randomUUID } from 'node:crypto';
import {
  activeChild,
  COALESCE_MS,
  isOpenCommitment,
  type BotCommitment,
  type BotPrWatch,
  type BotRecord,
} from './botStore.js';
import { awaitedDelivery, isAnswered, openQuestion } from './childDeliveries.js';
import { queueForHome } from './commitments.js';
import { awaitsUser, decisionsOf } from './decisions.js';
import { showEvent } from './timeline.js';

// Nothing Bot started may stop without Home hearing of it: neither a child that
// ends its turn and says nothing, nor a commitment that nobody works on any more.

const LAST_WORDS_CHARS = 600;
/** How long an open commitment may wait before Home looks at it: on Home alone, on a child or a chat at work, and on a pull request. */
const STANDSTILL_MS = 15 * 60_000;
const SILENCE_MS = 60 * 60_000;
const QUIET_PR_MS = 3 * 60 * 60_000;

type Standstill = NonNullable<BotCommitment['standstill']>;

/**
 * How a child stopped: its turn ended, with an error if it failed, DROIDEX quit
 * under it, or a pause or the user's delegation held it.
 */
export type ChildEnding = { reply: string; error?: string } | 'restart' | 'held';

/** Whether `chat` waits for Home's answer or the user's decision. */
export function isWaiting(bot: Readonly<BotRecord>, chat: string): boolean {
  return openQuestion(bot.intents, chat) !== undefined || decisionsOf(bot, chat).length > 0;
}

/**
 * Tells Home that `chat` stopped without answering a brief, message or fix,
 * once for each. One that asked something is waiting, not stopped, unless its
 * question ended with its turn.
 */
export function childStopped(
  draft: BotRecord,
  chat: string,
  deliveryActionId: string,
  ending: ChildEnding,
  now: number,
): void {
  const child = activeChild(draft, chat);
  const item = draft.commitments.find(({ commitmentId }) => commitmentId === child?.commitmentId);
  if (!item || !isOpenCommitment(item) || isAnswered(draft.intents, chat, deliveryActionId)) return;
  if (typeof ending === 'object' && isWaiting(draft, chat)) return;
  const actionId = stoppedKey(deliveryActionId);
  if (isRecorded(draft, actionId)) return;
  draft.intents.push({ actionId, fingerprint: actionId, state: 'delivered' });
  const { heard, shown, preview } = describe(chat, ending);
  const next =
    ending === 'held' ? 'Once it may go on, read it with chat_read,' : 'Read it with chat_read,';
  const text = `${heard} ${next} then continue it with chat_message or stop it with chat_stop.`;
  tell(draft, item, { key: `stopped:${chat}`, text, shown, preview, chat }, now);
}

function describe(chat: string, ending: ChildEnding) {
  if (ending === 'restart')
    return {
      heard: `Child ${chat} had not reported since its last brief, message or fix when DROIDEX stopped, so its turn may have ended early.`,
      shown: 'DROIDEX stopped while it worked.',
      preview: 'An agent was interrupted when DROIDEX stopped.',
    };
  if (ending === 'held')
    return {
      heard: `The turn of child ${chat} was cut short, because the user paused this or changed what you may use.`,
      shown: 'Its turn was cut short.',
      preview: 'An agent was cut short.',
    };
  const { reply, error } = ending;
  if (error)
    return {
      heard: `The turn of child ${chat} failed before it reported: ${error}`,
      shown: `Its turn failed: ${error}`,
      preview: 'An agent’s turn failed.',
    };
  const words = reply.trim().slice(-LAST_WORDS_CHARS);
  return {
    heard: `Child ${chat} ended its turn without saying it is done, blocked or has a question.${words && ` Its last words: "${words}"`}`,
    shown: 'It ended its turn without saying it is done.',
    preview: 'An agent stopped before it was done.',
  };
}

/**
 * Notes since when each open commitment waits on Home alone, or on a child or a
 * pull request that says nothing. Any news of it starts the wait again. What Home starts in a
 * running turn counts when the turn ends.
 */
export function noteStandstills(draft: BotRecord, now: number): void {
  if (draft.home.busy) return;
  for (const item of draft.commitments) {
    const wait = waitsOn(draft, item);
    const { standstill } = item;
    if (!wait) delete item.standstill;
    else if (
      standstill?.delivery !== wait.delivery ||
      standstill?.checks !== wait.checks ||
      standstill?.chats !== wait.chats ||
      item.changedAt > (standstill?.since ?? 0)
    )
      item.standstill = { ...wait, since: now };
  }
}

/** When Home is to look at the next commitment that has waited long enough. */
export function standstillDeadlines({ commitments, home }: Readonly<BotRecord>): number[] {
  // The end of its turn is a commit too, which looks again.
  if (home.busy) return [];
  return commitments.flatMap(({ standstill }) =>
    standstill && !standstill.told ? [deadline(standstill)] : [],
  );
}

/** Tells Home of each open commitment that has waited long enough, once per wait. */
export function tellStandstills(draft: BotRecord, now: number): void {
  if (draft.home.busy) return;
  for (const item of draft.commitments) {
    const { standstill } = item;
    if (!standstill || standstill.told || deadline(standstill) > now) continue;
    item.standstill = { ...standstill, since: now, told: true };
    const { text, shown } = describeWait(standstill);
    tell(draft, item, { key: standstillKey(item), text, shown, preview: shown }, now);
  }
}

function describeWait({ delivery, checks, chats }: Standstill): { text: string; shown: string } {
  if (delivery)
    return {
      text: 'A child has worked on this for an hour without a word. Read it with chat_read: leave it if it is moving, and message or stop it if it is stuck.',
      shown: 'No word for an hour.',
    };
  if (checks)
    return {
      text: 'Nothing has changed on the pull request of this for three hours. Read it with pr_status: leave it if its checks still run, and have its writer look into it if they are stuck.',
      shown: 'Its pull request has not moved for three hours.',
    };
  if (chats)
    return {
      text: `You follow ${chats} for this and have heard nothing for an hour. Look at it with session_read or project_read: leave it if it is moving, and otherwise take the next step here.`,
      shown: 'No word for an hour from the chat it follows.',
    };
  return {
    text: 'Nothing is under way for this, and it is still open. Take its next step, set a time to come back to it with watch_set, ask the user with ask_user, or finish it with item_finish.',
    shown: 'Nothing is under way.',
  };
}

function deadline({ delivery, checks, chats, since }: Standstill): number {
  if (delivery || chats) return since + SILENCE_MS;
  return since + (checks ? QUIET_PR_MS : STANDSTILL_MS);
}

/**
 * The delivery, the pull request or the user's chats a commitment waits to hear on, or none
 * when nobody but Home can move it. Undefined while something will wake Home for it.
 */
function waitsOn(
  bot: Readonly<BotRecord>,
  item: BotCommitment,
): Pick<Standstill, 'delivery' | 'checks' | 'chats'> | undefined {
  const { commitmentId, status } = item;
  if (bot.paused || (status !== 'ready' && status !== 'running')) return undefined;
  const isOwn = (other: { commitmentId?: string }) => other.commitmentId === commitmentId;
  const watches = bot.watches.filter((watch) => isOwn(watch) && watch.state === 'active');
  if (
    // A fix held for quota goes on by itself, and Home knows of it.
    watches.some((watch) => watch.kind === 'time' || isHeld(watch)) ||
    bot.inbox.some((update) => isOwn(update) && update.key !== standstillKey(item)) ||
    bot.decisions.some((decision) => isOwn(decision) && awaitsUser(decision, bot.policyRevision))
  )
    return undefined;
  const delivery = bot.intents
    .flatMap(({ child, state }) =>
      child && isOwn(child) && state === 'delivered' && !isWaiting(bot, child.appSessionId)
        ? (awaitedDelivery(bot.intents, child.appSessionId) ?? [])
        : [],
    )
    .findLast(({ actionId }) => !isRecorded(bot, stoppedKey(actionId)))?.actionId;
  if (delivery !== undefined) return { delivery };
  const quiet = watches.flatMap((watch) =>
    // Home has the word on one it was told of, and one with no checks has no word to come.
    watch.kind === 'pr' && watch.told.length === 0 && watch.lastCheckStatus !== 'empty'
      ? [[watch.pr, watch.lastHead, watch.lastCheckStatus, watch.lastChecksDone].join(' ')]
      : [],
  );
  if (quiet.length > 0) return { checks: quiet.join() };
  const chats = bot.chatWatches.filter(isOwn).map(({ chat }) => chat);
  return chats.length > 0 ? { chats: chats.join(', ') } : {};
}

function isHeld({ told }: BotPrWatch): boolean {
  return told.length > 0 && told.every((kind) => kind === 'held');
}

function stoppedKey(deliveryActionId: string): string {
  return `stopped:${deliveryActionId}`;
}

function standstillKey({ commitmentId }: Pick<BotCommitment, 'commitmentId'>): string {
  return `standstill:${commitmentId}`;
}

function isRecorded({ intents }: Readonly<BotRecord>, actionId: string): boolean {
  return intents.some((intent) => intent.actionId === actionId);
}

/** `text` is Home's; `shown` and `preview` are what the user sees in the timeline and on the row. */
function tell(
  draft: BotRecord,
  { commitmentId }: BotCommitment,
  notice: { key: string; text: string; shown: string; preview: string; chat?: string },
  now: number,
): void {
  const { key, text, shown, preview, chat } = notice;
  const item = { id: randomUUID(), at: now, source: 'child' as const, commitmentId, key, text };
  queueForHome(draft, item, now + COALESCE_MS);
  const event = { commitmentId, at: now, kind: 'status' as const, text: shown };
  showEvent(draft, { ...event, ...(chat && { chat }) }, preview);
}
