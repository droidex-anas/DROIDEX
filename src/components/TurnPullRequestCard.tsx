import { canonicalPrUrl } from '@droidex/protocol';
import { useStoreSelector } from '../hooks/useStore';
import { shownPullRequest } from '../lib/shownPullRequest';
import { PullRequestCard } from './PullRequestCard';
import type { PullRequestTurn } from './pullRequestTurn';

export interface TurnPullRequestItem {
  type: 'pullRequest';
  key: string;
  tailEventId: string;
  appSessionId: string;
  action?: PullRequestTurn['action'];
}

const ACTIVITY = {
  opened: 'Opened this pull request',
  pushed: 'Pushed to this pull request',
};

// The chat's pull request, under the reply of the turn that last worked on it.
export default function TurnPullRequestCard({ item }: { item: TurnPullRequestItem }) {
  const { appSessionId } = item;
  const metadata = useStoreSelector((state) => state.chatMetadata[appSessionId]);
  const watch = useStoreSelector((state) => state.prAutoFixWatches[appSessionId]);
  // The watch's newer read of the PR wins over the chat's link: a merged PR offers no Auto-fix.
  const shown = shownPullRequest(undefined, metadata, watch);
  if (!shown) return null;
  // While Auto-fix watches this PR the card lives in the Background tab, so it
  // folds away here and unfolds again when the watch ends.
  const moved =
    !!watch?.enabled &&
    !!watch.prUrl &&
    canonicalPrUrl(watch.prUrl) === canonicalPrUrl(shown.pr.url);
  return (
    <div
      inert={moved}
      data-open={!moved || undefined}
      className={`expand-rows ${moved ? 'opacity-0' : ''}`}
    >
      {/* The fold clips, with room for the card's shadow while it shows. */}
      <div
        className={`min-h-0 overflow-clip ${moved ? '' : '[overflow-clip-margin:theme(spacing.4)]'}`}
      >
        <PullRequestCard
          pr={shown.pr}
          watch={watch}
          activity={item.action && ACTIVITY[item.action]}
          autoFixFor={shown.watchable ? appSessionId : undefined}
        />
      </div>
    </div>
  );
}
