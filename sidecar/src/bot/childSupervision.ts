import { randomUUID } from 'node:crypto';
import {
  activeChild,
  COALESCE_MS,
  isOpenCommitment,
  ownerOf,
  takesChildren,
  type BotChildLaunch,
  type BotCommitment,
  type BotRecord,
  helpersOf,
} from './botStore.js';
import { awaitedDelivery, hasOneOnItsWay, isAnswered, openQuestion } from './childDeliveries.js';
import { childrenOf, queueForHome } from './commitments.js';
import { askedBy, awaitsUser, decisionsOf } from './decisions.js';
import { hasNewsFor, waitsForRest } from './homeNews.js';
import { teammateAtWork } from './workerAsks.js';
import { showEvent } from './timeline.js';

// Nothing Bot started may stop without Home, or the agent it helps, hearing of it: neither a child that
// ends its turn and says nothing, nor a commitment that nobody works on any more.

const LAST_WORDS_CHARS = 600;
/**
 * How long an open commitment may wait before Home looks at it: on Home or the user, on a child or a
 * chat at work, and on a pull request. Each further look at the same wait comes after twice as long.
 */
const STANDSTILL_MS = 15 * 60_000;
const SILENCE_MS = 60 * 60_000;
const QUIET_PR_MS = 3 * 60 * 60_000;
/** How often Home looks at the same wait. It was told each time, so another look would change nothing. */
const MOST_LOOKS = 5;

type Standstill = NonNullable<BotCommitment['standstill']>;

/**
 * How a child stopped: its turn ended, with an error if it failed, DROIDEX quit
 * under it, a pause or the user's delegation held it, or it is at rest and
 * nothing said why, as after a Stop in its own chat.
 */
export type ChildEnding = { reply: string; error?: string } | 'restart' | 'held' | 'at-rest';

/** Whether `chat` waits for Home's answer or the user's decision. It went on without a step that was put off. */
export function isWaiting(bot: Readonly<BotRecord>, chat: string): boolean {
  return (
    openQuestion(bot.intents, chat) !== undefined ||
    decisionsOf(bot, chat).some(({ putOff }) => !putOff)
  );
}

/** Whether only Home can let `chat` go on. A helper's questions are for the agent it helps. */
export function waitsForHome(bot: Readonly<BotRecord>, chat: string): boolean {
  return (
    (openQuestion(bot.intents, chat) !== undefined && !ownerOf(bot, chat)) ||
    decisionsOf(bot, chat).some(({ forHome }) => forHome)
  );
}

/** A helper of `chat` that is yet to report, or to get a message, and has asked it nothing. */
export function helperAtWork(bot: Readonly<BotRecord>, chat: string): BotChildLaunch | undefined {
  return helpersOf(bot, chat).find(({ child: { appSessionId: helper }, state }) => {
    if (hasOneOnItsWay(bot.intents, helper)) return true;
    const awaited = awaitedDelivery(bot.intents, helper);
    const isAtWork = awaited !== undefined && !hasStopped(bot, awaited.actionId);
    return state === 'delivered' && isAtWork && openQuestion(bot.intents, helper) === undefined;
  })?.child;
}

/** Whether a helper or teammate wakes `chat`: one at work, or news on its way to it. */
export function hearsFromHelper(bot: Readonly<BotRecord>, chat: string): boolean {
  return (
    helperAtWork(bot, chat) !== undefined ||
    teammateAtWork(bot, chat) !== undefined ||
    hasNewsFor(bot, chat)
  );
}

/**
 * Tells Home, or the agent it helps, that `chat` stopped without answering a brief, message or fix,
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
  const endedByItself = typeof ending === 'object' || ending === 'at-rest';
  // A message on its way starts its next turn, and Home hears of one that does not arrive.
  if (
    endedByItself &&
    (isWaiting(draft, chat) || hasOneOnItsWay(draft.intents, chat, deliveryActionId))
  )
    return;
  const hasFailed = typeof ending === 'object' && ending.error !== undefined;
  if (!hasFailed && ending !== 'held' && hearsFromHelper(draft, chat)) return;
  if (hasStopped(draft, deliveryActionId)) return;
  const actionId = stoppedKey(deliveryActionId);
  draft.intents.push({ actionId, fingerprint: actionId, state: 'delivered' });
  const { heard, shown, preview } = describe(chat, ending);
  const next = ending === 'held' ? 'Once it may go on, read it' : 'Read it';
  const text = `${heard} ${next} with chat_read. If its work is complete, tell it with chat_message to report done: until it does, this does not close. Otherwise have it go on, or stop it with chat_stop.`;
  tell(draft, item, { key: `stopped:${chat}`, text, shown, preview, chat }, now);
}

/** Tells Home, or the agent it helps, that nothing came from `chat` for a while, though its turn runs on. */
export function childQuiet(draft: BotRecord, chat: string, minutes: number, now: number): void {
  const child = activeChild(draft, chat);
  const item = draft.commitments.find(({ commitmentId }) => commitmentId === child?.commitmentId);
  if (!child || !item || !isOpenCommitment(item)) return;
  const shown = `Nothing came from it for ${String(minutes)} min, and it is still working.`;
  const text = `Child ${chat} (${child.title}) is at work, but showed no step and no word for ${String(minutes)} min. Read its last step with chat_read. What a running command prints does not show here, so leave a build or a test run that takes this long. If it hangs, break it off with chat_message and when now, and say how to go on without what hung, such as leaving a wide test run to CI.`;
  tell(draft, item, { key: `quiet:${chat}`, text, shown, preview: shown, chat }, now);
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
  if (ending === 'at-rest')
    return {
      heard: `Child ${chat} is not working, and it has not reported. Its turn was stopped in its own chat, which only the user does, or it broke off.`,
      shown: 'It stopped before it was done.',
      preview: 'An agent stopped before it was done.',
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
 * Notes since when each open commitment waits on Home alone, on the user, or on a child
 * or a pull request that says nothing. Any news of it starts the wait again. What Home starts in a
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
      standstill?.decisions !== wait.decisions ||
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
  return commitments
    .flatMap(({ standstill }) => (standstill ? [deadline(standstill)] : []))
    .filter(Number.isFinite);
}

/**
 * Tells Home of each open commitment that has waited long enough. `isWorking`
 * says whether a chat runs a turn now, so that one at rest is not taken for one at work.
 */
export function tellStandstills(
  draft: BotRecord,
  now: number,
  isWorking: (chat: string) => boolean,
): void {
  if (draft.home.busy) return;
  for (const item of draft.commitments) {
    const { standstill } = item;
    if (!standstill || deadline(standstill) > now) continue;
    item.standstill = { ...standstill, since: now, told: (standstill.told ?? 0) + 1 };
    const { delivery } = standstill;
    const child = delivery === undefined ? undefined : deliveredTo(draft, delivery);
    const isAtRest = child !== undefined && !isWorking(child.appSessionId);
    const teammate = isAtRest ? teammateAtWork(draft, child.appSessionId) : undefined;
    if (delivery !== undefined && isAtRest && !teammate) {
      childStopped(draft, child.appSessionId, delivery, 'at-rest', now);
      continue;
    }
    // Home chose when to look at one that works, by what it handed over.
    if (child && hasTime(draft, item)) continue;
    const asking = childrenOf(draft, item.commitmentId).find(({ child }) =>
      waitsForHome(draft, child.appSessionId),
    )?.child;
    const { text, shown } = asking
      ? describeQuestion(asking)
      : describeWait(draft, item, standstill, child, teammate);
    const chat = asking ? undefined : child?.appSessionId;
    tell(draft, item, { key: standstillKey(item), text, shown, preview: shown, chat }, now);
  }
}

/** The child a brief, message or fix went to. */
function deliveredTo(bot: BotRecord, deliveryActionId: string): BotChildLaunch | undefined {
  return bot.intents.find(({ child }) => {
    const last = child && awaitedDelivery(bot.intents, child.appSessionId);
    return last?.actionId === deliveryActionId;
  })?.child;
}

/** What a commitment waits on the user for. */
function userAsks(bot: BotRecord, commitmentId: string) {
  return bot.decisions.filter(
    (decision) =>
      decision.commitmentId === commitmentId && awaitsUser(decision, bot.policyRevision),
  );
}

/** The user may be asleep, and only the step they are asked about has to wait for them. */
function describeUnanswered(
  bot: BotRecord,
  { commitmentId }: BotCommitment,
  standstill: Standstill,
): { text: string; shown: string } {
  const minutes = String(Math.round(waitMs(standstill) / 60_000));
  const asks = userAsks(bot, commitmentId).map(
    (decision) => `${decision.id}: ${askedBy(decision)}`,
  );
  return {
    text: `The user has not answered for ${minutes} min and may be away:\n${asks.join('\n')}\nGo on without them. Start every part that does not need this answer, also one that builds on work not merged yet, from its branch. A child that stands still on such a step goes on once you put it off, with session_approval and deny. The cards stay with the user. If nothing is left but their answer, there is nothing to do.`,
    shown: 'No answer yet, so Bot looks for what can go on without it.',
  };
}

/** What is not the user's to answer is Home's. */
function describeQuestion({ appSessionId, title }: BotChildLaunch) {
  return {
    text: `Child ${appSessionId} (${title}) still waits for your answer. Read what it asks with chat_read, then answer a question with chat_message and a step with session_approval.`,
    shown: 'An agent waits for an answer from Bot.',
  };
}

function describeWait(
  bot: BotRecord,
  item: BotCommitment,
  standstill: Standstill,
  child: BotChildLaunch | undefined,
  teammate: string | undefined,
): { text: string; shown: string } {
  const { decisions, checks, chats } = standstill;
  if (decisions) return describeUnanswered(bot, item, standstill);
  const hours = `${String(Math.round(waitMs(standstill) / SILENCE_MS))} h`;
  if (child && teammate)
    return {
      text: `Child ${child.appSessionId} (${child.title}) has waited for an answer from teammate ${teammate} for at least ${hours}. Leave it if ${teammate} is still on it. Otherwise stop it with chat_stop, since it cannot report done before that answer, and start another that goes on without it (a writer: from its branch, with continue).`,
      shown: `No answer from ${teammate} for ${hours}.`,
    };
  if (child)
    return {
      text: `Child ${child.appSessionId} (${child.title}) is still working and has said nothing for at least ${hours}. Read it with chat_read: leave it if it is moving, and message or stop it if it is stuck or off its task.`,
      shown: `No word for ${hours}, and it is still working.`,
    };
  if (checks)
    return {
      text: `Nothing has changed on the pull request of this for ${hours}. Read it with pr_status: leave it if its checks still run, and have its writer look into it if they are stuck.`,
      shown: `Its pull request has not moved for ${hours}.`,
    };
  if (chats)
    return {
      text: `You follow ${chats} for this and have heard nothing for ${hours}. Look at it with session_read or project_read: leave it if it is moving, and otherwise take the next step here.`,
      shown: `No word for ${hours} from the chat it follows.`,
    };
  return {
    text: 'Nothing is under way for this, and it is still open. Take its next step, set a time to come back to it with watch_set, ask the user with ask_user, or finish it with item_finish.',
    shown: 'Nothing is under way.',
  };
}

function deadline(standstill: Standstill): number {
  if ((standstill.told ?? 0) >= MOST_LOOKS) return Infinity;
  return standstill.since + waitMs(standstill);
}

function waitMs({ delivery, checks, chats, told = 0 }: Standstill): number {
  const first = delivery || chats ? SILENCE_MS : checks ? QUIET_PR_MS : STANDSTILL_MS;
  return first * 2 ** told;
}

/**
 * The delivery, the user's decisions, the pull request or their chats a commitment waits to hear on, or none
 * when nobody but Home can move it. Undefined while something will wake Home for it.
 */
function waitsOn(
  bot: Readonly<BotRecord>,
  item: BotCommitment,
): Pick<Standstill, 'delivery' | 'decisions' | 'checks' | 'chats'> | undefined {
  const { commitmentId, status } = item;
  if (bot.paused || !takesChildren(status)) return undefined;
  const isOwn = (other: { commitmentId?: string }) => other.commitmentId === commitmentId;
  const watches = bot.watches.filter((watch) => isOwn(watch) && watch.state === 'active');
  if (
    // A fix held for quota goes on by itself, and Home knows of it.
    watches.some(isHeld) ||
    // News that waits for the rest of it wakes nobody, also while a look at a standstill lets it out.
    bot.inbox.some(
      (update) => isOwn(update) && update.key !== standstillKey(item) && !waitsForRest(bot, update),
    )
  )
    return undefined;
  const delivery = bot.intents
    .flatMap(({ child, state }) =>
      child &&
      isOwn(child) &&
      state === 'delivered' &&
      !isWaiting(bot, child.appSessionId) &&
      // One that waits for its helper goes on when that one does.
      !helperAtWork(bot, child.appSessionId)
        ? (awaitedDelivery(bot.intents, child.appSessionId) ?? [])
        : [],
    )
    .findLast(({ actionId }) => !hasStopped(bot, actionId))?.actionId;
  if (delivery !== undefined) return { delivery };
  const decisions = userAsks(bot, commitmentId);
  if (decisions.length > 0) return { decisions: decisions.map(({ id }) => id).join() };
  // Home set the time to come back to it itself. That may be far off, so what stands still above does not wait for it.
  if (watches.some(({ kind }) => kind === 'time')) return undefined;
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

function hasTime({ watches }: Readonly<BotRecord>, { commitmentId }: BotCommitment): boolean {
  return watches.some(
    (watch) =>
      watch.kind === 'time' && watch.state === 'active' && watch.commitmentId === commitmentId,
  );
}

function isHeld(watch: BotRecord['watches'][number]): boolean {
  if (watch.kind !== 'pr') return false;
  const { told } = watch;
  return told.length > 0 && told.every((kind) => kind === 'held');
}

function stoppedKey(deliveryActionId: string): string {
  return `stopped:${deliveryActionId}`;
}

/** Whether Home was told that a child stopped without answering this brief, message or fix. */
export function hasStopped({ intents }: Readonly<BotRecord>, deliveryActionId: string): boolean {
  const key = stoppedKey(deliveryActionId);
  return intents.some(({ actionId }) => actionId === key);
}

function standstillKey({ commitmentId }: Pick<BotCommitment, 'commitmentId'>): string {
  return `standstill:${commitmentId}`;
}

/** `text` is for Home, or for the agent that `chat` helps; `shown` and `preview` are what the user sees in the timeline and on the row. */
function tell(
  draft: BotRecord,
  { commitmentId }: BotCommitment,
  notice: { key: string; text: string; shown: string; preview: string; chat?: string },
  now: number,
): void {
  const { key, text, shown, preview, chat } = notice;
  const item = { id: randomUUID(), at: now, source: 'child' as const, commitmentId, key, text };
  queueForHome(draft, item, now + COALESCE_MS, chat);
  const event = { commitmentId, at: now, kind: 'status' as const, text: shown };
  showEvent(draft, { ...event, ...(chat && { chat }) }, preview);
}
