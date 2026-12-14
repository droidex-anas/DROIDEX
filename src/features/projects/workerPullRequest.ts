import { canonicalPrUrl, githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { linkedPr, type ChatMetadata } from '../../lib/chatMetadata';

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
  const state = shownState(pr, !!linked, watch);
  return {
    pr: { ...pr, state },
    watchable: state.toUpperCase() === 'OPEN' && githubPrUrl.test(pr.url),
  };
}

/* A closed or merged state stands. A watch's read counts while it runs, or
   when the chat has no link of its own: a stopped watch's last read is older
   than the link, which may show the PR reopened. */
function shownState(
  pr: { url: string; state: string },
  linked: boolean,
  watch: PrAutoFixWatch | undefined,
) {
  if (!watch?.prUrl || (linked && !watch.enabled)) return pr.state;
  if (canonicalPrUrl(watch.prUrl) !== canonicalPrUrl(pr.url)) return pr.state;
  return pr.state.toUpperCase() === 'OPEN' && watch.prState ? watch.prState : pr.state;
}

// A PR known only by its URL, which its chat has not read yet.
function unread(url: string | undefined, number?: number, state = 'OPEN') {
  const found = number ?? Number(url && /\/pull\/(\d+)/.exec(url)?.[1]);
  if (!url || !Number.isInteger(found)) return undefined;
  return { url, number: found, state, isDraft: false, checks: null };
}
