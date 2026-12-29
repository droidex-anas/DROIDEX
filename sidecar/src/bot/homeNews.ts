import { isPaused, type BotInboxItem, type BotPrWatch, type BotRecord } from './botStore.js';
import { doneKey, isDone, newsOnItsWay } from './childDeliveries.js';
import { prStatusKey } from './prWatchRecord.js';

// An agent that is done and its pull request that is ready are one piece of news.
// Either can come first, so the first waits here for the other, and Home wakes once.
// What a helper says is for the agent it helps, by the same rule.

/** What Home may hear now. */
export function newsForHome(bot: Readonly<BotRecord>): BotInboxItem[] {
  return bot.inbox.filter((item) => item.to === undefined && isComplete(bot, item));
}

/** What each agent may hear of its helpers now. */
export function newsForOwners(bot: Readonly<BotRecord>): Map<string, BotInboxItem[]> {
  const news = new Map<string, BotInboxItem[]>();
  const sent = newsOnItsWay(bot.intents);
  for (const item of bot.inbox) {
    const { to, id, commitmentId } = item;
    if (to === undefined || sent.has(id) || isPaused(bot, commitmentId)) continue;
    if (isComplete(bot, item)) news.set(to, [...(news.get(to) ?? []), item]);
  }
  return news;
}

/** Whether news of a helper is on its way to `chat`, or about to be. */
export function hasNewsFor(bot: Readonly<BotRecord>, chat: string): boolean {
  const sent = newsOnItsWay(bot.intents);
  return bot.inbox.some((item) => item.to === chat && (sent.has(item.id) || isComplete(bot, item)));
}

/** The news Home or an agent is being handed now, which stays until what became of it is known. */
export function newsBeingTold({
  delivery,
  intents,
}: Readonly<Pick<BotRecord, 'delivery' | 'intents'>>): Set<string> {
  return new Set([...(delivery?.itemIds ?? []), ...newsOnItsWay(intents)]);
}

function isComplete(bot: Readonly<BotRecord>, item: BotInboxItem): boolean {
  // Home looks at what has not moved for hours, so it hears the rest too.
  const isLate = bot.commitments.some(
    ({ commitmentId, standstill }) => commitmentId === item.commitmentId && standstill?.told,
  );
  return isLate || !waitsForRest(bot, item);
}

/** Whether this is one half of done and ready, and the other half can still come. */
export function waitsForRest(bot: Readonly<BotRecord>, { key }: BotInboxItem): boolean {
  if (key === undefined) return false;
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
