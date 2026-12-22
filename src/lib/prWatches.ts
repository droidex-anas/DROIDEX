import { canonicalPrUrl, type PrWatch } from '@droidex/protocol';

/** Every watched pull request, by its canonical URL. */
export type PrWatches = Readonly<Partial<Record<string, PrWatch>>>;

export function prWatchOn(watches: PrWatches, url: string): PrWatch | undefined {
  return watches[canonicalPrUrl(url)];
}

/** The pull requests a chat follows. */
export function followedPrs(watches: PrWatches, appSessionId: string): PrWatch[] {
  return Object.values(watches).filter(
    (watch): watch is PrWatch => watch?.chats.includes(appSessionId) ?? false,
  );
}

/** The pull requests that wake a chat: those Auto-fix is on for in it. */
export function autoFixedPrs(watches: PrWatches, appSessionId: string): PrWatch[] {
  return followedPrs(watches, appSessionId).filter(
    ({ autoFix }) => autoFix?.appSessionId === appSessionId,
  );
}

// The sidebar asks for every chat at once, so the watches are read through only once.
const newsByChat = new WeakMap<PrWatches, Map<string, number>>();

/** When a pull request the chat follows last had news. */
export function prNewsAt(watches: PrWatches, appSessionId: string): number | undefined {
  let news = newsByChat.get(watches);
  if (!news) {
    news = new Map();
    for (const watch of Object.values(watches)) {
      if (watch?.newsAt === undefined) continue;
      for (const id of watch.chats) news.set(id, Math.max(news.get(id) ?? 0, watch.newsAt));
    }
    newsByChat.set(watches, news);
  }
  return news.get(appSessionId);
}
