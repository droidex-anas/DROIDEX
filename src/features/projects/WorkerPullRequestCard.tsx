import { useEffect, useState, type ReactNode } from 'react';
import { canonicalPrUrl, type PrAutoFixWatch, type ProjectWorkerView } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { prKind, prKindLabel, viewPullRequest, type PrKind } from '../../lib/github';
import { describeLink } from '../../lib/linkPresentation';
import { openExternal } from '../../lib/onboarding';
import { LinkBadge } from '../../components/transcript/LinkBadge';
import { AutoFixPr } from '../../components/AutoFixPr';
import { Badge } from '../../components/ui/Badge';
import { Card } from '../../components/ui/Card';
import { HoverCard } from '../../components/ui/HoverCard';
import { PR_STATE_BADGE } from '../pull-requests/lib/prStateBadge';
import type { PrChecksRollup, PullRequestDetail } from '../../types/vcs';
import { PanelSection } from './PanelSection';
import { workerPullRequest } from './workerPullRequest';

/* The worker's pull request as the link hover card shows one, laid in the
   panel: where it lives, its title, its state, checks and reviews, and under
   them the Auto-fix switch. The card opens the PR; nothing is drawn without one. */
export function WorkerPullRequestCard({
  worker,
  cwd,
  watchable,
}: {
  worker: ProjectWorkerView;
  /** The worker's checkout, which GitHub is asked through. */
  cwd: string | undefined;
  /** Auto-fix can watch this worker's PR. */
  watchable: boolean;
}) {
  const { appSessionId } = worker;
  const metadata = useStoreSelector((state) =>
    appSessionId && appSessionId in state.chatMetadata
      ? state.chatMetadata[appSessionId]
      : undefined,
  );
  const watch = useStoreSelector((state) =>
    appSessionId && appSessionId in state.prAutoFixWatches
      ? state.prAutoFixWatches[appSessionId]
      : undefined,
  );
  const shown = workerPullRequest(worker.pullRequestUrl, metadata, watch);
  const read = usePullRequestRead(cwd, shown?.pr.number);
  if (!shown) return null;
  const { pr } = shown;
  const detail = read.pr;
  const kind = prKind(detail ?? pr);
  const badge = PR_STATE_BADGE[kind];
  // The link hover card's own mark, so the two cards read as one.
  const link = describeLink(pr.url);
  const title = detail?.title ?? knownTitle(pr);

  return (
    <PanelSection title="Pull request">
      <Card data-testid="project-worker-pr">
        <button
          type="button"
          aria-label={`Open pull request #${String(pr.number)}`}
          title={pr.url}
          onClick={() => {
            void openExternal(pr.url);
          }}
          className="block w-full text-left transition-colors duration-150 ease-out hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
        >
          <HoverCard
            fill
            icon={link && <LinkBadge link={link} className="size-icon-sm shrink-0" />}
            context={`${repoOf(pr.url)} #${String(pr.number)}`}
            title={title}
            description={
              title === undefined && read.loading ? 'Reading the pull request…' : undefined
            }
            badge={
              <Badge tone={badge.tone} icon={badge.icon}>
                {prKindLabel(kind)}
              </Badge>
            }
            facts={cardFacts(kind, pr, detail, watch)}
          />
        </button>
        {/* GitHub's answer may be newer than the chat's: a merged PR has nothing left to fix. */}
        {watchable && shown.watchable && appSessionId && (
          <AutoFixPr
            surface="card"
            keepPr
            appSessionId={appSessionId}
            pr={{ ...pr, state: detail?.state ?? pr.state }}
          />
        )}
      </Card>
    </PanelSection>
  );
}

// The chat's own link may know the title before GitHub answers.
function knownTitle(pr: object): string | undefined {
  return 'title' in pr && typeof pr.title === 'string' && pr.title ? pr.title : undefined;
}

/** "owner/repo" from a GitHub pull request link. */
function repoOf(url: string): string {
  return /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(url)?.[1] ?? 'Pull request';
}

/** How its checks stand, then how many reviews it has. */
function cardFacts(
  kind: PrKind,
  pr: { url: string; checks?: PrChecksRollup | null },
  detail: PullRequestDetail | null,
  watch: PrAutoFixWatch | undefined,
): ReactNode[] {
  // A watch on this PR polls its checks, so its rollup and count are the current ones.
  const watched = watch?.prUrl && canonicalPrUrl(watch.prUrl) === canonicalPrUrl(pr.url);
  const checks = checksWords(
    kind,
    watched ? pr.checks : (detail?.checks ?? pr.checks),
    watched ? watch.checks?.failed : undefined,
  );
  const reviews = detail ? reviewsWords(detail.reviews.length) : undefined;
  return [checks, reviews].filter((fact) => fact !== undefined);
}

// The checks of a PR still open, in words; failing ones are counted when Auto-fix counted them.
function checksWords(
  kind: PrKind,
  rollup: PrChecksRollup | null | undefined,
  failed: number | undefined,
): ReactNode {
  if (kind === 'merged' || kind === 'closed' || !rollup) return undefined;
  if (rollup === 'pending') return 'Checks running';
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

/** The PR as GitHub has it now, read once when the worker is opened. */
function usePullRequestRead(cwd: string | undefined, number: number | undefined) {
  const key = cwd && number ? `${cwd}#${String(number)}` : undefined;
  const [read, setRead] = useState<{ key: string; pr: PullRequestDetail | null }>();
  useEffect(() => {
    if (!cwd || !number) return;
    let current = true;
    void viewPullRequest(cwd, number).then((result) => {
      if (current) setRead({ key: `${cwd}#${String(number)}`, pr: result.ok ? result.pr : null });
    });
    return () => {
      current = false;
    };
  }, [cwd, number]);
  const settled = read !== undefined && read.key === key;
  return { loading: key !== undefined && !settled, pr: settled ? read.pr : null };
}
