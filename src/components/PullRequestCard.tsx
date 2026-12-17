import type { ReactNode } from 'react';
import { canonicalPrUrl, type PrAutoFixWatch } from '@droidex/protocol';
import { prKind, prKindLabel, type PrKind } from '../lib/github';
import { describeLink } from '../lib/linkPresentation';
import { openExternal } from '../lib/onboarding';
import { PR_STATE_BADGE } from '../features/pull-requests/lib/prStateBadge';
import type { PrChecksRollup, PullRequestDetail } from '../types/vcs';
import { AutoFixPr } from './AutoFixPr';
import { LinkBadge } from './transcript/LinkBadge';
import { Badge } from './ui/Badge';
import { Card } from './ui/Card';
import { HoverCard } from './ui/HoverCard';

interface ShownPullRequest {
  url: string;
  number: number;
  state: string | undefined;
  isDraft: boolean;
  /** The chat's own link may know the title before GitHub answers. */
  title?: string;
  checks?: PrChecksRollup | null;
}

/* A pull request as the link hover card shows one, laid in place: where it
   lives, its title, its state and facts, and under them the Auto-fix switch or
   what another watcher says. The face opens the PR; the switch sits outside
   that button. */
export function PullRequestCard({
  pr,
  detail = null,
  loading = false,
  watch,
  activity,
  autoFixFor,
  children,
  'data-testid': testId,
}: {
  pr: ShownPullRequest;
  /** GitHub's own read of the PR, where the surface asked for one. */
  detail?: PullRequestDetail | null;
  loading?: boolean;
  watch: PrAutoFixWatch | undefined;
  /** What the agent did to the PR, the first of its facts. */
  activity?: string;
  /** The chat whose Auto-fix can watch the PR; without one there is no switch. */
  autoFixFor?: string;
  /** A row under the face, such as who else watches the PR. */
  children?: ReactNode;
  'data-testid'?: string;
}) {
  return (
    <Card data-testid={testId} className="max-w-chat-card">
      <button
        type="button"
        aria-label={`Open pull request #${String(pr.number)}`}
        title={pr.url}
        onClick={() => {
          void openExternal(pr.url);
        }}
        className="block w-full text-left transition-colors duration-150 ease-out hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
      >
        <PullRequestFace
          pr={pr}
          detail={detail}
          loading={loading}
          watch={watch}
          activity={activity}
        />
      </button>
      {autoFixFor && <AutoFixPr surface="card" appSessionId={autoFixFor} pr={pr} />}
      {children}
    </Card>
  );
}

/** What the link hover card says of a PR, with its checks and reviews for its facts. */
function PullRequestFace({
  pr,
  detail,
  loading,
  watch,
  activity,
}: {
  pr: ShownPullRequest;
  detail: PullRequestDetail | null;
  loading: boolean;
  watch: PrAutoFixWatch | undefined;
  activity: string | undefined;
}) {
  const kind = pr.state === undefined ? undefined : prKind({ ...pr, state: pr.state });
  // The link hover card's own mark, so the two cards read as one.
  const link = describeLink(pr.url);
  const title = detail?.title ?? (pr.title === '' ? undefined : pr.title);
  const facts = kind || loading ? cardFacts(kind, pr, detail, watch) : ['Not checked yet'];
  return (
    <HoverCard
      fill
      icon={link && <LinkBadge link={link} className="size-icon-sm shrink-0" />}
      context={`${repoOf(pr.url)} #${String(pr.number)}`}
      title={title}
      description={title === undefined && loading ? 'Reading the pull request…' : undefined}
      badge={kind && <StateBadge kind={kind} />}
      facts={activity ? [activity, ...facts] : facts}
    />
  );
}

function StateBadge({ kind }: { kind: PrKind }) {
  const badge = PR_STATE_BADGE[kind];
  return (
    <Badge tone={badge.tone} icon={badge.icon}>
      {prKindLabel(kind)}
    </Badge>
  );
}

/** "owner/repo" from a GitHub pull request link. */
function repoOf(url: string): string {
  return /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1] ?? 'Pull request';
}

/** How its checks stand, then how many reviews it has. */
function cardFacts(
  kind: PrKind | undefined,
  pr: ShownPullRequest,
  detail: PullRequestDetail | null,
  watch: PrAutoFixWatch | undefined,
): ReactNode[] {
  // A watch on this PR polls its checks, so its rollup and count are the current ones.
  const watched = watch?.prUrl && canonicalPrUrl(watch.prUrl) === canonicalPrUrl(pr.url);
  const checks = checksWords(
    kind,
    // GitHub's answer stands even when it found no checks; without one, the known ones do.
    watched || !detail ? pr.checks : detail.checks,
    watched ? watch.checks?.failed : undefined,
  );
  const reviews = detail ? reviewsWords(detail.reviews.length) : undefined;
  return [checks, reviews].filter((fact) => fact !== undefined);
}

// The checks of a PR still open, in words; failing ones are counted when Auto-fix counted them.
function checksWords(
  kind: PrKind | undefined,
  rollup: PrChecksRollup | null | undefined,
  failed: number | undefined,
): ReactNode {
  if (kind === 'merged' || kind === 'closed' || !rollup) return undefined;
  if (rollup === 'pending') return 'Waiting for checks';
  if (rollup === 'pass') return 'Checks passing';
  const words = failed
    ? `${String(failed)} ${failed === 1 ? 'check' : 'checks'} failing`
    : 'Checks failing';
  return <span className="text-danger">{words}</span>;
}

function reviewsWords(count: number): string | undefined {
  if (count === 0) return undefined;
  return `${String(count)} ${count === 1 ? 'review' : 'reviews'}`;
}
