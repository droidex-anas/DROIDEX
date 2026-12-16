import { useEffect, useState } from 'react';
import { canonicalPrUrl, type ProjectWorkerView } from '@droidex/protocol';
import { useStoreSelector } from '../../hooks/useStore';
import { viewPullRequest } from '../../lib/github';
import { PullRequestCard } from '../../components/PullRequestCard';
import type { PullRequestDetail } from '../../types/vcs';
import { PanelSection } from './PanelSection';
import { shownPullRequest } from '../../lib/shownPullRequest';

/* The worker's pull request card, with what GitHub answers when the worker is
   opened for its checks and reviews. Nothing is drawn without a PR. */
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
  const shown = shownPullRequest(worker.pullRequestUrl, metadata, watch);
  const read = usePullRequestRead(cwd, shown?.pr);
  if (!shown) return null;
  const { pr } = shown;
  const detail = read.pr;
  // Merged or closed is final, so the chat's or Auto-fix's later word outranks
  // what GitHub answered when the worker was opened.
  const known = pr.state?.toUpperCase();
  const final = known === 'MERGED' || detail?.state.toUpperCase() === 'MERGED' ? 'MERGED' : known;
  const state = final === 'MERGED' || final === 'CLOSED' ? final : (detail?.state ?? pr.state);

  return (
    <PanelSection title="Pull request">
      <PullRequestCard
        data-testid="project-worker-pr"
        pr={{ ...pr, state, isDraft: detail?.isDraft ?? pr.isDraft }}
        detail={detail}
        loading={read.loading}
        watch={watch}
        // A merged PR has nothing left to fix.
        autoFixFor={watchable && shown.watchable ? appSessionId : undefined}
      />
    </PanelSection>
  );
}

/** The PR as GitHub has it now, read once when the worker is opened. */
function usePullRequestRead(
  cwd: string | undefined,
  pr: { url: string; number: number } | undefined,
) {
  const url = pr && canonicalPrUrl(pr.url);
  const number = pr?.number;
  const key = cwd && url && number ? `${cwd}#${url}` : undefined;
  const [read, setRead] = useState<{ key: string; pr: PullRequestDetail | null }>();
  useEffect(() => {
    if (!cwd || !key || !url || !number) return;
    let current = true;
    void viewPullRequest(cwd, number).then((result) => {
      if (!current) return;
      const detail = result.ok ? result.pr : null;
      const matches = detail && canonicalPrUrl(detail.url) === url;
      setRead({ key, pr: matches ? detail : null });
    });
    return () => {
      current = false;
    };
  }, [cwd, key, number, url]);
  const settled = read !== undefined && read.key === key;
  return { loading: key !== undefined && !settled, pr: settled ? read.pr : null };
}
