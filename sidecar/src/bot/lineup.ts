import {
  isActiveChildIntent,
  type BotCommitment,
  type BotLinedUpChild,
  type BotRecord,
} from './botStore.js';
import { pushBranch } from './childBase.js';
import { hasOneOnItsWay, isDone } from './childDeliveries.js';

// The children Home lined up. Each starts by itself once those it comes after
// are done, so a job of several steps is set up in one go.

/** Which of `after` have still to report done, also on what is on its way to them. */
export function stillAhead(
  { intents }: Pick<BotRecord, 'intents'>,
  after: readonly string[],
): string[] {
  return after.filter((chat) => !isDone(intents, chat) || hasOneOnItsWay(intents, chat));
}

/** Whether what comes after `after` also comes after `chat`, directly or through others. */
export function comesAfter(
  { intents, lineup }: Pick<BotRecord, 'intents' | 'lineup'>,
  after: readonly string[],
  chat: string,
): boolean {
  const ahead = new Set(after);
  for (const id of ahead) {
    const entry =
      lineup.find((item) => item.chat === id) ??
      intents.find(({ child }) => child?.appSessionId === id)?.child;
    for (const before of entry?.after ?? []) ahead.add(before);
  }
  return ahead.has(chat);
}

/** Throws unless each of `after` is this commitment's, and is done or can still be. */
export function requireInLine(
  { intents, lineup }: Readonly<BotRecord>,
  commitmentId: string,
  after: readonly string[],
): void {
  for (const chat of after) {
    if (lineup.some((entry) => entry.chat === chat && entry.input.commitmentId === commitmentId))
      continue;
    const intent = intents.find(({ child }) => child?.appSessionId === chat);
    if (intent?.child?.commitmentId !== commitmentId)
      throw new Error(
        `${chat} is no child of this commitment. Take the ids for after from chat_list.`,
      );
    if (!isActiveChildIntent(intent) && !isDone(intents, chat))
      throw new Error(`${chat} was stopped before it was done, so nothing can come after it.`);
  }
}

/** Whether a commitment in this state takes another child. One that waits for the user still has other work. */
export function takesChildren(status: BotCommitment['status'] | undefined): boolean {
  return status === 'ready' || status === 'running' || status === 'needs-user';
}

/** The lined-up children whose turn it is. */
export function dueChildren(bot: Readonly<BotRecord>): BotLinedUpChild[] {
  if (bot.paused) return [];
  return bot.lineup.filter(({ after, input }) => {
    const item = bot.commitments.find(({ commitmentId }) => commitmentId === input.commitmentId);
    return takesChildren(item?.status) && stillAhead(bot, after).length === 0;
  });
}

/**
 * Takes out of the line what can no longer start once `chat` will not report
 * done: `chat` itself, when it is lined up, and all that comes after it.
 */
export function breakLine(draft: BotRecord, chat: string): BotLinedUpChild[] {
  const gone = new Set([chat]);
  // Each comes after children that were there before it, so one pass in order finds them all.
  const out = draft.lineup.filter((entry) => {
    const goes = gone.has(entry.chat) || entry.after.some((ahead) => gone.has(ahead));
    if (goes) gone.add(entry.chat);
    return goes;
  });
  draft.lineup = draft.lineup.filter((entry) => !out.includes(entry));
  return out;
}

/** What each of `after` last reported, for the brief of the one that goes on from there. */
export function workBefore(
  { intents, timeline }: Readonly<BotRecord>,
  after: readonly string[],
): string[] {
  return after.flatMap((chat) => {
    const child = intents.find((intent) => intent.child?.appSessionId === chat)?.child;
    const report = timeline.findLast((event) => event.chat === chat && event.kind === 'report');
    if (!child || !report) return [];
    const branch = child.kind === 'implement' && pushBranch(child);
    return [`- ${child.title}${branch ? `, on ${branch}` : ''}: ${report.text}`];
  });
}
