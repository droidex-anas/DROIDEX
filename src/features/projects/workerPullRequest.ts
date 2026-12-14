import { canonicalPrUrl, githubPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { linkedPr, type ChatMetadata } from '../../lib/chatMetadata';

/**
 * The pull request a worker's header shows, and whether Auto-fix PR can watch
 * it: the one the worker reported, else its chat's own open link. A PR the
 * chat has not read yet counts as open until a watch says it closed or merged.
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
  const number = Number(reportedUrl && /\/pull\/(\d+)/.exec(reportedUrl)?.[1]);
  const pr =
    linked ??
    (reportedUrl && Number.isInteger(number)
      ? { url: reportedUrl, number, state: 'OPEN', isDraft: false, checks: null }
      : undefined);
  if (!pr) return undefined;
  const state = (same(watch?.prUrl, pr.url) ? watch?.prState : undefined) ?? pr.state;
  return {
    pr: { ...pr, state },
    watchable: state.toUpperCase() === 'OPEN' && githubPrUrl.test(pr.url),
  };
}
