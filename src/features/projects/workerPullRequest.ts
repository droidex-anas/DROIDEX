import { canonicalPrUrl, githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { linkedPr, type ChatMetadata } from '../../lib/chatMetadata';

/**
 * The pull request a worker's header shows, and whether Auto-fix PR can watch
 * it: the one the worker reported, else its chat's own open link, else the one
 * a running watch follows. A PR closed or merged by its chat link or its watch
 * stays so; else it counts as open.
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
  const watched = same(watch?.prUrl, pr.url) ? watch?.prState : undefined;
  const state = pr.state.toUpperCase() === 'OPEN' && watched ? watched : pr.state;
  return {
    pr: { ...pr, state },
    watchable: state.toUpperCase() === 'OPEN' && githubPrUrl.test(pr.url),
  };
}

// A PR known only by its URL, which its chat has not read yet.
function unread(url: string | undefined, number?: number, state = 'OPEN') {
  const found = number ?? Number(url && /\/pull\/(\d+)/.exec(url)?.[1]);
  if (!url || !Number.isInteger(found)) return undefined;
  return { url, number: found, state, isDraft: false, checks: null };
}
