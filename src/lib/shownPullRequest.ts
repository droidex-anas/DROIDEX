import { canonicalPrUrl } from '@droidex/protocol';
import type { PrChecksRollup } from '../types/vcs';
import { checksRollup, linkedPr, type ChatMetadata } from './chatMetadata';
import { followedPrs, prWatchOn, type PrWatches } from './prWatches';

export interface ShownPullRequest {
  url: string;
  number: number;
  /** Undefined until GitHub was asked. */
  state: string | undefined;
  isDraft: boolean;
  title?: string;
  checks?: PrChecksRollup | null;
  observedAt?: number;
}

/**
 * What DROIDEX knows of a pull request: the chat's own link to it, which every
 * read keeps current, else its watch, else only its address.
 */
export function shownPullRequest(
  url: string,
  metadata: ChatMetadata | undefined,
  watches: PrWatches,
): ShownPullRequest {
  const key = canonicalPrUrl(url);
  const link = metadata?.pullRequests?.find((pr) => canonicalPrUrl(pr.url) === key);
  if (link) return link;
  const watch = prWatchOn(watches, url);
  return {
    url,
    number: Number(/\/pull\/(\d+)/.exec(url)?.[1]),
    state: watch?.prState,
    isDraft: watch?.isDraft ?? false,
    title: watch?.title,
    checks: checksRollup(watch?.checks),
    observedAt: watch?.lastCheckedAt,
  };
}

/** The pull requests a chat shows a card for: its own, and every other one it follows. */
export function chatPrUrls(
  metadata: ChatMetadata | undefined,
  watches: PrWatches,
  appSessionId: string,
): string[] {
  const own = linkedPr(metadata)?.url;
  const followed = followedPrs(watches, appSessionId).map(({ prUrl }) => prUrl);
  if (!own) return followed;
  return [own, ...followed.filter((url) => url !== canonicalPrUrl(own))];
}
