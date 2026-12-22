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
