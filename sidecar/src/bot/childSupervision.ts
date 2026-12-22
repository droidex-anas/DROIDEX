import { randomUUID } from 'node:crypto';
import {
  activeChild,
  COALESCE_MS,
  isOpenCommitment,
  type BotCommitment,
  type BotRecord,
} from './botStore.js';
import { awaitedDelivery, isAnswered, openQuestion } from './childDeliveries.js';
import { queueForHome } from './commitments.js';
import { awaitsUser, decisionsOf } from './decisions.js';
import { showEvent } from './timeline.js';

// Nothing Bot started may stop without Home hearing of it: neither a child that
// ends its turn and says nothing, nor a commitment that nobody works on any more.

const LAST_WORDS_CHARS = 600;
/** How long an open commitment may wait before Home looks at it: on Home alone, and on a child at work. */
const STANDSTILL_MS = 15 * 60_000;
const SILENCE_MS = 60 * 60_000;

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
      preview: 'A child was interrupted when DROIDEX stopped.',
    };
  if (ending === 'held')
    return {
      heard: `The turn of child ${chat} was cut short, because the user paused this or changed what you may use.`,
      shown: 'Its turn was cut short.',
      preview: 'A child was cut short.',
    };
  const { reply, error } = ending;
  if (error)
    return {
      heard: `The turn of child ${chat} failed before it reported: ${error}`,
      shown: `Its turn failed: ${error}`,
      preview: 'The turn of a child failed.',
    };
  const words = reply.trim().slice(-LAST_WORDS_CHARS);
  return {
    heard: `Child ${chat} ended its turn without a report.${words && ` Its last words: "${words}"`}`,
    shown: 'It ended its turn without a report.',
    preview: 'A child stopped before it reported.',
  };
}

/**
 * Notes since when each open commitment waits on Home alone, or on a child that
 * says nothing. Any news of it starts the wait again. What Home starts in a
 * running turn counts when the turn ends.
 */
export function noteStandstills(draft: BotRecord, now: number): void {
  if (draft.home.busy) return;
  for (const item of draft.commitments) {
    const wait = waitsOn(draft, item);
    const { standstill } = item;
    if (!wait) delete item.standstill;
    else if (standstill?.delivery !== wait.delivery || item.changedAt > (standstill?.since ?? 0))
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
    const text = standstill.delivery
      ? 'A child has worked on this for an hour without a word. Read it with chat_read: leave it if it is moving, and message or stop it if it is stuck.'
      : 'Nothing is under way for this, and it is still open. Take its next step, set a time to come back to it with watch_set, ask the user with ask_user, or finish it with item_finish.';
    const shown = standstill.delivery ? 'No word for an hour.' : 'Nothing is under way.';
    tell(draft, item, { key: standstillKey(item), text, shown, preview: shown }, now);
  }
}

function deadline({ delivery, since }: Standstill): number {
  return since + (delivery ? SILENCE_MS : STANDSTILL_MS);
}

/** The delivery a commitment waits to hear on, or none when nobody but Home can move it. Undefined while something will wake Home for it. */
function waitsOn(
  bot: Readonly<BotRecord>,
  item: BotCommitment,
): Pick<Standstill, 'delivery'> | undefined {
  const { commitmentId, status } = item;
  if (bot.paused || (status !== 'ready' && status !== 'running')) return undefined;
  const isOwn = (other: { commitmentId?: string }) => other.commitmentId === commitmentId;
  if (
    bot.watches.some(
      (watch) =>
        isOwn(watch) &&
        watch.state === 'active' &&
        // Once Home has the word on a PR, only a fix held for quota goes on by itself. A PR with no checks has no word to come.
        (watch.kind === 'time' ||
          (watch.lastCheckStatus !== 'empty' && watch.told.every((kind) => kind === 'held'))),
    ) ||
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
  return delivery === undefined ? {} : { delivery };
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
