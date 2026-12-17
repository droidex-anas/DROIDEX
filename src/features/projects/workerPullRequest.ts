import { canonicalPrUrl, githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { linkedPr, type ChatMetadata, type ChatPullRequest } from '../../lib/chatMetadata';
import type { PrChecksRollup } from '../../types/vcs';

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
    (watch?.enabled ? unread(watch.prUrl, watch.prNumber) : undefined);
  if (!pr) return undefined;
  const state = shownState(pr, linked, watch);
  // A watch polls the PR's checks, so its rollup is the current one.
  const watched = watch?.prUrl && same(watch.prUrl, pr.url) ? rollup(watch.checks) : undefined;
  return {
    pr: { ...pr, state, checks: watched ?? pr.checks },
    watchable: (state === undefined || state.toUpperCase() === 'OPEN') && githubPrUrl.test(pr.url),
  };
}

// Where the chat's link and its watch disagree about the same PR.
function shownState(
  pr: { url: string; state: string | undefined },
  linked: ChatPullRequest | undefined,
  watch: PrAutoFixWatch | undefined,
) {
  if (!watch?.prUrl || !watch.prState) return pr.state;
  if (canonicalPrUrl(watch.prUrl) !== canonicalPrUrl(pr.url)) return pr.state;
  // GitHub never reopens a merged PR.
  if (pr.state?.toUpperCase() === 'MERGED' || watch.prState === 'MERGED') return 'MERGED';
  if (!linked) return watch.prState;
  // A failed poll moves lastCheckedAt without reading the PR, and stopping a
  // failed watch clears its error but keeps that time.
  if (watch.status === 'error' || watch.lastError) return linked.state;
  if (!watch.enabled && watch.prState === 'OPEN' && linked.state.toUpperCase() !== 'OPEN')
    return linked.state;
  return newerRead(linked, watch.lastCheckedAt, watch.prState);
}

/* The newer of the link's and the watch's reads. Without a stamp on one side:
   a watch that checked wins, a stamped link wins over an unchecked watch, and
   with no stamps a closed link stands. */
function newerRead(linked: ChatPullRequest, checkedAt: number | undefined, watched: string) {
  const { observedAt } = linked;
  if (observedAt !== undefined)
    return checkedAt !== undefined && checkedAt >= observedAt ? watched : linked.state;
  if (checkedAt !== undefined) return watched;
  return linked.state.toUpperCase() === 'OPEN' ? watched : linked.state;
}

function rollup(checks: PrAutoFixWatch['checks']): PrChecksRollup | undefined {
  if (!checks) return undefined;
  if (checks.failed > 0) return 'fail';
  if (checks.pending > 0) return 'pending';
  return checks.passed > 0 ? 'pass' : undefined;
}

// A PR known only by its URL, which its chat has not read yet.
function unread(url: string | undefined, number?: number) {
  const found = number ?? Number(url && /\/pull\/(\d+)/.exec(url)?.[1]);
  if (!url || !Number.isInteger(found)) return undefined;
  return { url, number: found, state: undefined, isDraft: false, checks: null };
}
