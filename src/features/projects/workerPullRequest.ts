import { canonicalPrUrl, githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { linkedPr, type ChatMetadata, type ChatPullRequest } from '../../lib/chatMetadata';

/**
 * The pull request a worker's header shows, and whether Auto-fix PR can watch
 * it: the one the worker reported, else its chat's own open link, else the one
 * a running watch follows.
 */
export function workerPullRequest(
  reportedUrl: string | undefined,
  metadata: ChatMetadata | undefined,
  watch: PrAutoFixWatch | undefined,
) {
  // GitHub's links keep the owner's casing, while a watch stores its URL lowercased.
  const same = (a: string | undefined, b: string) => !!a && canonicalPrUrl(a) === canonicalPrUrl(b);
  const linked = reportedUrl
    ? metadata?.pullRequests?.find((link) => same(link.url, reportedUrl))
    : linkedPr(metadata);
  const pr =
    linked ??
    unread(reportedUrl) ??
    (watch?.enabled ? unread(watch.prUrl, watch.prNumber, watch.prState) : undefined);
  if (!pr) return undefined;
  const state = shownState(pr, linked, watch);
  return {
    pr: { ...pr, state },
    watchable: state.toUpperCase() === 'OPEN' && githubPrUrl.test(pr.url),
  };
}

// Where the chat's link and its watch disagree about the same PR.
function shownState(
  pr: { url: string; state: string },
  linked: ChatPullRequest | undefined,
  watch: PrAutoFixWatch | undefined,
) {
  if (!watch?.prUrl || !watch.prState) return pr.state;
  if (canonicalPrUrl(watch.prUrl) !== canonicalPrUrl(pr.url)) return pr.state;
  // GitHub never reopens a merged PR.
  if (pr.state.toUpperCase() === 'MERGED' || watch.prState === 'MERGED') return 'MERGED';
  if (!linked) return watch.prState;
  // A failed poll moves lastCheckedAt without reading the PR.
  if (watch.status === 'error' || watch.lastError) return linked.state;
  return newerRead(linked, watch, watch.prState);
}

/* The newer of the link's and the watch's reads. Without a stamp on one side:
   a watch that checked wins unless it is stopped and last read open what the
   link reads closed, a stamped link wins over an unchecked watch, and with no
   stamps a closed link stands. */
function newerRead(linked: ChatPullRequest, watch: PrAutoFixWatch, watched: string) {
  const checkedAt = watch.lastCheckedAt;
  const { observedAt } = linked;
  if (observedAt !== undefined)
    return checkedAt !== undefined && checkedAt >= observedAt ? watched : linked.state;
  const linkOpen = linked.state.toUpperCase() === 'OPEN';
  const stoppedOpen = !watch.enabled && watched === 'OPEN';
  if (checkedAt !== undefined && !(stoppedOpen && !linkOpen)) return watched;
  return linkOpen ? watched : linked.state;
}

// A PR known only by its URL, which its chat has not read yet.
function unread(url: string | undefined, number?: number, state = 'OPEN') {
  const found = number ?? Number(url && /\/pull\/(\d+)/.exec(url)?.[1]);
  if (!url || !Number.isInteger(found)) return undefined;
  return { url, number: found, state, isDraft: false, checks: null };
}
