import { type BotInboxItem, type BotPrWatch, type BotRecord } from './botStore.js';
import { isDone } from './childDeliveries.js';
import { prStatusKey } from './prWatchRecord.js';

// An agent that is done and its pull request that is ready are one piece of news.
// Either can come first, so the first waits here for the other, and Home wakes once.

export function doneKey(chat: string): string {
  return `done:${chat}`;
}

/** What Home may hear now. */
export function newsForHome(bot: Readonly<BotRecord>): BotInboxItem[] {
  return bot.inbox.filter((item) => !waitsForRest(bot, item));
}

function waitsForRest(bot: Readonly<BotRecord>, { key, commitmentId }: BotInboxItem): boolean {
  if (key === undefined) return false;
  // Home looks at what has not moved for hours, so it hears the rest too.
  const item = bot.commitments.find((other) => other.commitmentId === commitmentId);
  if (item?.standstill?.told) return false;
  return bot.watches.some((watch) => {
    if (watch.kind !== 'pr' || watch.state !== 'active') return false;
    const isDoneNews = key === doneKey(watch.chat);
    if (!isDoneNews && key !== prStatusKey(watch.pr)) return false;
    // A fix or a message since then asked for more, and its next report takes this one's place.
    return !isDone(bot.intents, watch.chat) || (isDoneNews && isMoving(watch));
  });
}

/** Whether checks, reviews or a fix can still change where it stands, and Home hears of no trouble with it. */
function isMoving({ lastHead, moves, told }: BotPrWatch): boolean {
  const hasTrouble = told.some((kind) => kind !== 'green' && kind !== 'ready');
  return (lastHead === undefined || moves === true) && !hasTrouble;
}
